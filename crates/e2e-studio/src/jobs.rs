//! 時間のかかる処理（AI タスク・実行・ランタイム導入）をジョブとして非同期に走らせる。
//! 進捗は WebSocket でライブ配信し、AI の提案はすべて `TransactionPlan`（差分）として返す。

use crate::server::{ApiResult, RepoQuery, bad, repo_of, unique_id, ws_workspace_changed};
use crate::state::{StudioState, WsEvent};
use anyhow::{Result, anyhow, bail};
use axum::Json;
use axum::extract::{Query, State};
use e2e_core::flow::parse_flow;
use e2e_core::report::{RunReport, RunStatus};
use e2e_core::sandbox::{apply_plan, build_plan};
use e2e_core::scan::scan_repo;
use e2e_core::workspace::{
    AppProfile, CONFIG_REL, PROFILE_REL, effective_start, flow_rel_path, list_flow_ids,
    load_workspace,
};
use e2e_runtime::ai::{self, GenerateInput, ProgressFn};
use e2e_runtime::app_server::{AppServer, AppServerStatus};
use e2e_runtime::home::{runs_dir, snapshots_dir};
use e2e_runtime::runner::{RunOptions, load_report, run_flow, save_report};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

pub const DEFAULT_RUNTIME_MODEL: &str = "sonnet";

fn progress_to_job(st: Arc<StudioState>, job_id: String) -> ProgressFn {
    Arc::new(move |p| {
        let level = match p.kind.as_str() {
            "tool_use" => "tool",
            "thought" => "ai",
            _ => "info",
        };
        let st = st.clone();
        let id = job_id.clone();
        tokio::spawn(async move { st.job_log(&id, level, p.text).await });
    })
}

// ───────────────────────── 解析 ─────────────────────────

#[derive(Deserialize)]
pub struct AnalyzeReq {
    repo: String,
    model: Option<String>,
}

pub async fn api_analyze(State(st): State<Arc<StudioState>>, Json(req): Json<AnalyzeReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let job = spawn_analyze(st, repo, req.model).await;
    Ok(Json(json!({ "job_id": job })))
}

pub async fn spawn_analyze(st: Arc<StudioState>, repo: PathBuf, model: Option<String>) -> String {
    let name = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let (id, _cancel) = st.create_job("analyze", Some(&repo), format!("{name} を AI で解析"), None).await;
    let st2 = st.clone();
    let job_id = id.clone();
    tokio::spawn(async move {
        let res = async {
            st2.job_log(&job_id, "info", "静的スキャン中（ルート・フレームワーク・スクリプト）").await;
            let r = repo.clone();
            let scan = tokio::task::spawn_blocking(move || scan_repo(&r)).await?;
            st2.job_log(&job_id, "info", format!("{} ファイル / フレームワーク: {} / ルート候補 {} 件", scan.file_count, if scan.frameworks.is_empty() { "不明".into() } else { scan.frameworks.join(", ") }, scan.routes.len())).await;
            st2.job_log(&job_id, "info", "claude がソースを読んで画面・ジャーニーを解析中…").await;
            let cfg = e2e_core::workspace::load_config(&repo);
            let model = model.or(cfg.author_model.clone());
            let (mut profile, resp) = ai::analyze_repo(&repo, &scan, model, &progress_to_job(st2.clone(), job_id.clone())).await?;
            // 既存のカバー状況は引き継ぐ
            if let Some(old) = e2e_core::workspace::load_profile(&repo) {
                for j in &mut profile.journeys {
                    if let Some(o) = old.journeys.iter().find(|o| o.id == j.id) {
                        j.covered_by = o.covered_by.clone();
                    }
                }
            }
            let mut writes = vec![(PROFILE_REL.to_string(), Some(format!("{}\n", serde_json::to_string_pretty(&profile)?)))];
            // 起動設定が未設定なら AI の案を config に入れる（UI で確認・変更できる）
            if cfg.start.is_none() && cfg.base_url.is_none()
                && let Some(start) = &profile.start {
                    let mut c = cfg.clone();
                    c.start = Some(start.clone());
                    writes.push((CONFIG_REL.to_string(), Some(format!("{}\n", serde_json::to_string_pretty(&c)?))));
                }
            let plan = build_plan(&repo, "AI 解析結果を保存", profile.summary.clone(), writes)?;
            apply_plan(&repo, &plan, Some(&snapshots_dir(&repo)))?;
            st2.job_log(&job_id, "info", format!("画面 {} 件・ジャーニー {} 件を検出しました", profile.screens.len(), profile.journeys.len())).await;
            ws_workspace_changed(&st2, &repo);
            Ok::<_, anyhow::Error>((json!({ "profile": profile }), resp.cost_usd))
        }
        .await;
        match res {
            Ok((v, cost)) => st2.finish_job(&job_id, Ok(v), cost).await,
            Err(e) => st2.finish_job(&job_id, Err(e.to_string()), None).await,
        }
    });
    id
}

// ───────────────────────── 作成 ─────────────────────────

#[derive(Deserialize)]
pub struct GenerateReq {
    repo: String,
    journey_id: Option<String>,
    #[serde(default)]
    request: String,
    model: Option<String>,
    /// 生成後に自動でレビューにかける
    #[serde(default)]
    review: bool,
}

pub async fn api_generate(State(st): State<Arc<StudioState>>, Json(req): Json<GenerateReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let ws = load_workspace(&repo);
    let journey = match &req.journey_id {
        Some(jid) => Some(ws.profile.as_ref().and_then(|p| p.journeys.iter().find(|j| &j.id == jid).cloned()).ok_or_else(|| bad("ジャーニーが見つかりません"))?),
        None => None,
    };
    if journey.is_none() && req.request.trim().is_empty() {
        return Err(bad("作りたいテストの内容を入力してください"));
    }
    let title = match &journey {
        Some(j) => format!("フロー作成: {}", j.title),
        None => format!("フロー作成: {}", req.request.chars().take(40).collect::<String>()),
    };
    let (id, _c) = st.create_job("generate", Some(&repo), title, journey.as_ref().map(|j| j.id.clone())).await;
    let st2 = st.clone();
    let job_id = id.clone();
    tokio::spawn(async move {
        let res = async {
            let progress = progress_to_job(st2.clone(), job_id.clone());
            let model = req.model.clone().or(ws.config.author_model.clone());
            st2.job_log(&job_id, "info", "claude がソースを読み、実際の文言でフローを書いています…").await;
            let ids = list_flow_ids(&repo);
            let base_url = ws.config.base_url.clone();
            let mut generated = ai::generate_flow(
                GenerateInput {
                    repo: &repo,
                    profile: ws.profile.as_ref(),
                    journey: journey.as_ref(),
                    request: &req.request,
                    existing_ids: &ids,
                    base_url: base_url.as_deref(),
                    model: model.clone(),
                },
                &progress,
            )
            .await?;
            let mut cost = generated.cost_usd.unwrap_or(0.0);
            generated.id = unique_id(&repo, &generated.id);
            let mut review_v = Value::Null;
            if req.review {
                st2.job_log(&job_id, "info", "別の claude が批判的にレビューしています…").await;
                let r = ai::review_flow(&repo, &generated.id, &generated.yaml, ws.profile.as_ref(), None, model, &progress).await?;
                cost += r.cost_usd.unwrap_or(0.0);
                st2.job_log(&job_id, "info", format!("レビュー: {} 点 / 指摘 {} 件", r.score, r.findings.len())).await;
                if let Some(rev) = &r.revised_yaml {
                    generated.yaml = rev.clone();
                }
                review_v = serde_json::to_value(&r)?;
            }
            let mut writes = vec![(flow_rel_path(&generated.id), Some(generated.yaml.clone()))];
            if let (Some(j), Some(mut profile)) = (&journey, ws.profile.clone()) {
                if let Some(pj) = profile.journeys.iter_mut().find(|x| x.id == j.id) {
                    pj.covered_by = Some(generated.id.clone());
                }
                writes.push((PROFILE_REL.into(), Some(format!("{}\n", serde_json::to_string_pretty(&profile)?))));
            }
            let plan = build_plan(&repo, format!("新しいフロー {}", generated.id), generated.summary.clone(), writes)?;
            Ok::<_, anyhow::Error>((json!({ "flow": generated, "plan": plan, "review": review_v }), Some(cost)))
        }
        .await;
        match res {
            Ok((v, cost)) => st2.finish_job(&job_id, Ok(v), cost).await,
            Err(e) => st2.finish_job(&job_id, Err(e.to_string()), None).await,
        }
    });
    Ok(Json(json!({ "job_id": id })))
}

// ───────────────────────── 編集 ─────────────────────────

#[derive(Deserialize)]
pub struct EditReq {
    repo: String,
    id: String,
    text: String,
    instruction: String,
    selection: Option<String>,
    model: Option<String>,
}

pub async fn api_edit(State(st): State<Arc<StudioState>>, Json(req): Json<EditReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    if req.instruction.trim().is_empty() {
        return Err(bad("指示を入力してください"));
    }
    let (id, _c) = st.create_job("edit", Some(&repo), format!("AI 編集: {}", req.instruction.chars().take(40).collect::<String>()), Some(req.id.clone())).await;
    let st2 = st.clone();
    let job_id = id.clone();
    tokio::spawn(async move {
        let res = async {
            let ws = load_workspace(&repo);
            let model = req.model.clone().or(ws.config.author_model.clone());
            let out = ai::edit_flow(&repo, &req.id, &req.text, &req.instruction, ws.profile.as_ref(), req.selection.as_deref(), model, &progress_to_job(st2.clone(), job_id.clone())).await?;
            // 計画の「変更前」はディスク上の内容。エディタ側の未保存の内容との差分は UI が出す
            let plan = build_plan(&repo, format!("{} の AI 編集", req.id), out.summary.clone(), vec![(flow_rel_path(&req.id), Some(out.yaml.clone()))])?;
            let cost = out.cost_usd;
            Ok::<_, anyhow::Error>((json!({ "flow": out, "plan": plan, "base_text": req.text }), cost))
        }
        .await;
        match res {
            Ok((v, cost)) => st2.finish_job(&job_id, Ok(v), cost).await,
            Err(e) => st2.finish_job(&job_id, Err(e.to_string()), None).await,
        }
    });
    Ok(Json(json!({ "job_id": id })))
}

// ───────────────────────── レビュー ─────────────────────────

#[derive(Deserialize)]
pub struct ReviewReq {
    repo: String,
    id: String,
    text: String,
    model: Option<String>,
}

pub async fn api_review(State(st): State<Arc<StudioState>>, Json(req): Json<ReviewReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let (id, _c) = st.create_job("review", Some(&repo), format!("AI レビュー: {}", req.id), Some(req.id.clone())).await;
    let st2 = st.clone();
    let job_id = id.clone();
    tokio::spawn(async move {
        let res = async {
            let ws = load_workspace(&repo);
            let model = req.model.clone().or(ws.config.author_model.clone());
            let last_run = e2e_runtime::runner::list_reports(&runs_dir(&repo), 50).into_iter().find(|r| r.flow_id == req.id);
            let r = ai::review_flow(&repo, &req.id, &req.text, ws.profile.as_ref(), last_run.as_ref(), model, &progress_to_job(st2.clone(), job_id.clone())).await?;
            let plan = match &r.revised_yaml {
                Some(y) => Some(build_plan(&repo, format!("{} のレビュー修正", req.id), r.summary.clone(), vec![(flow_rel_path(&req.id), Some(y.clone()))])?),
                None => None,
            };
            let cost = r.cost_usd;
            Ok::<_, anyhow::Error>((json!({ "review": r, "plan": plan, "base_text": req.text }), cost))
        }
        .await;
        match res {
            Ok((v, cost)) => st2.finish_job(&job_id, Ok(v), cost).await,
            Err(e) => st2.finish_job(&job_id, Err(e.to_string()), None).await,
        }
    });
    Ok(Json(json!({ "job_id": id })))
}

// ───────────────────────── トリアージ ─────────────────────────

#[derive(Deserialize)]
pub struct TriageReq {
    repo: String,
    run_id: String,
    model: Option<String>,
}

pub async fn api_triage(State(st): State<Arc<StudioState>>, Json(req): Json<TriageReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    if req.run_id.contains('/') || req.run_id.contains("..") {
        return Err(bad("不正な ID です"));
    }
    let run_dir = runs_dir(&repo).join(&req.run_id);
    let report = load_report(&run_dir).map_err(bad)?;
    let (id, _c) = st.create_job("triage", Some(&repo), format!("AI トリアージ: {}", report.flow_title), Some(report.flow_id.clone())).await;
    let job_id = id.clone();
    let st2 = st.clone();
    tokio::spawn(async move {
        let r = triage_report(&st2, &job_id, &repo, &run_dir, report, req.model).await;
        match r {
            Ok((v, cost)) => st2.finish_job(&job_id, Ok(v), cost).await,
            Err(e) => st2.finish_job(&job_id, Err(e.to_string()), None).await,
        }
    });
    Ok(Json(json!({ "job_id": id })))
}

async fn triage_report(st: &Arc<StudioState>, job_id: &str, repo: &Path, run_dir: &Path, mut report: RunReport, model: Option<String>) -> Result<(Value, Option<f64>)> {
    st.job_log(job_id, "info", "claude が失敗の原因を切り分けています（テスト不備 / アプリ不具合 / 不安定 / 環境）…").await;
    let aria = std::fs::read_to_string(run_dir.join("failure-aria.txt")).unwrap_or_default();
    let cfg = e2e_core::workspace::load_config(repo);
    let (triage, resp) = ai::triage_failure(repo, &report, run_dir, &aria, model.or(cfg.author_model), &progress_to_job(st.clone(), job_id.to_string())).await?;
    st.job_log(job_id, "info", format!("判定: {}（確度 {}）— {}", triage.verdict, triage.confidence, triage.summary)).await;
    let plan = match &triage.fixed_flow {
        Some(y) => Some(build_plan(repo, format!("{} の修正（トリアージ）", report.flow_id), triage.summary.clone(), vec![(flow_rel_path(&report.flow_id), Some(y.clone()))])?),
        None => None,
    };
    report.triage = Some(triage.clone());
    save_report(run_dir, &report)?;
    let current = std::fs::read_to_string(repo.join(flow_rel_path(&report.flow_id))).unwrap_or_default();
    Ok((json!({ "triage": triage, "plan": plan, "run_id": report.id, "base_text": current }), resp.cost_usd))
}

// ───────────────────────── アプリ起動 ─────────────────────────

/// 実行に使う baseURL を決める: config.base_url → 起動中のアプリ → 起動コマンドで起動。
pub async fn ensure_base_url(st: &Arc<StudioState>, repo: &Path, log: impl Fn(String)) -> Result<String> {
    let ws = load_workspace(repo);
    if let Some(u) = ws.config.base_url.clone().filter(|u| !u.trim().is_empty()) {
        return Ok(u.trim_end_matches('/').to_string());
    }
    {
        let mut servers = st.app_servers.lock().await;
        if let Some(s) = servers.get_mut(repo) {
            if s.is_alive().await {
                return Ok(s.base_url.clone());
            }
            servers.remove(repo);
        }
    }
    let start = effective_start(&ws).ok_or_else(|| anyhow!("アプリの起動方法が未設定です。設定で baseURL か起動コマンドを指定してください（AI 解析で自動提案されます）"))?;
    log(format!("アプリを起動中: {}", start.command));
    let server = AppServer::start(repo, &start, Duration::from_secs(180)).await?;
    let url = server.base_url.clone();
    log(format!("アプリが起動しました: {url}"));
    st.app_servers.lock().await.insert(repo.to_path_buf(), server);
    Ok(url)
}

pub async fn api_app_status(State(st): State<Arc<StudioState>>, Query(q): Query<RepoQuery>) -> ApiResult<AppServerStatus> {
    let repo = repo_of(&st, &q.repo).await?;
    let mut servers = st.app_servers.lock().await;
    match servers.get_mut(&repo) {
        Some(s) => Ok(Json(s.status().await)),
        None => Ok(Json(AppServerStatus { running: false, base_url: None, command: None, pid: None, external: false, logs: vec![] })),
    }
}

#[derive(Deserialize)]
pub struct RepoReq {
    repo: String,
}

pub async fn api_app_start(State(st): State<Arc<StudioState>>, Json(req): Json<RepoReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let url = ensure_base_url(&st, &repo, |_| {}).await.map_err(bad)?;
    Ok(Json(json!({ "base_url": url })))
}

pub async fn api_app_stop(State(st): State<Arc<StudioState>>, Json(req): Json<RepoReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    if let Some(mut s) = st.app_servers.lock().await.remove(&repo) {
        s.stop().await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ───────────────────────── 実行 ─────────────────────────

#[derive(Deserialize, Clone)]
pub struct RunReq {
    repo: String,
    id: String,
    /// エディタの未保存の内容で実行する場合
    text: Option<String>,
    #[serde(default)]
    strict: bool,
    #[serde(default)]
    no_ai: bool,
    #[serde(default)]
    headed: bool,
    stop_after: Option<usize>,
    #[serde(default = "default_true")]
    auto_triage: bool,
}
fn default_true() -> bool {
    true
}

pub async fn api_run(State(st): State<Arc<StudioState>>, Json(req): Json<RunReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let req_repo = req.repo.clone();
    let text = match &req.text {
        Some(t) => t.clone(),
        None => std::fs::read_to_string(repo.join(flow_rel_path(&req.id))).map_err(bad)?,
    };
    let flow = parse_flow(&req.id, &text).map_err(|e| bad(format!("フローを読めません: {}", e.message)))?;
    let (job_id, cancel) = st.create_job("run", Some(&repo), format!("実行: {}", flow.title), Some(req.id.clone())).await;
    let run_id = format!("{}-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"), &job_id[..6]);
    let st2 = st.clone();
    let jid = job_id.clone();
    let rid = run_id.clone();
    tokio::spawn(async move {
        let r = execute_run(&st2, &jid, &repo, flow, text, &rid, req, cancel).await;
        match r {
            Ok((v, cost)) => st2.finish_job(&jid, Ok(v), cost).await,
            Err(e) => st2.finish_job(&jid, Err(e.to_string()), None).await,
        }
    });
    let artifact_base = format!("/api/artifacts/{}/{}", e2e_runtime::home::repo_key(&PathBuf::from(&req_repo)), run_id);
    Ok(Json(json!({ "job_id": job_id, "run_id": run_id, "artifact_base": artifact_base })))
}

#[allow(clippy::too_many_arguments)]
async fn execute_run(
    st: &Arc<StudioState>,
    job_id: &str,
    repo: &Path,
    flow: e2e_core::flow::Flow,
    text: String,
    run_id: &str,
    req: RunReq,
    cancel: Arc<std::sync::atomic::AtomicBool>,
) -> Result<(Value, Option<f64>)> {
    let ws = load_workspace(repo);
    let st_log = st.clone();
    let jid = job_id.to_string();
    let base_url = ensure_base_url(st, repo, move |m| {
        let st = st_log.clone();
        let id = jid.clone();
        tokio::spawn(async move { st.job_log(&id, "info", m).await });
    })
    .await?;
    let run_dir = runs_dir(repo).join(run_id);
    let st_ev = st.clone();
    let jid2 = job_id.to_string();
    let on_event: e2e_runtime::runner::EventFn = Arc::new(move |ev| {
        if let e2e_core::report::RunEvent::Log { level, message, .. } = &ev {
            let st = st_ev.clone();
            let id = jid2.clone();
            let (l, m) = (level.clone(), message.clone());
            tokio::spawn(async move { st.job_log(&id, &l, m).await });
        }
        st_ev.broadcast(WsEvent::Run(ev));
    });
    let act_model = ws.config.act_model.clone().or(Some(DEFAULT_RUNTIME_MODEL.into()));
    let opts = RunOptions {
        run_id: run_id.to_string(),
        repo: repo.to_path_buf(),
        flow,
        flow_text: text,
        base_url,
        run_dir: run_dir.clone(),
        headless: !req.headed && ws.config.headless,
        strict_cache: req.strict,
        no_ai: req.no_ai,
        write_cache: true,
        act_model: act_model.clone(),
        judge_model: act_model,
        step_timeout_ms: ws.config.step_timeout_ms,
        max_act_rounds: ws.config.max_act_rounds,
        locale: ws.config.locale.clone(),
        env: e2e_runtime::secrets::run_env(repo),
        cancel: cancel.clone(),
        on_event,
        stop_after: req.stop_after,
    };
    let report = run_flow(opts, progress_to_job(st.clone(), job_id.to_string())).await;
    ws_workspace_changed(st, repo);
    let mut cost = report.total_cost();
    st.job_log(job_id, if report.status == RunStatus::Passed { "info" } else { "error" }, format!(
        "{:?} — {} ms / Cache {} replayed · {} handed off · {} missed · {} saved / AI {} 回 ${:.3}",
        report.status, report.duration_ms, report.cache.replayed, report.cache.handed_off, report.cache.missed, report.cache.saved, report.ai_calls.len(), cost
    )).await;
    let mut triage_v = Value::Null;
    if report.status == RunStatus::Failed && req.auto_triage && !req.no_ai && !cancel.load(Ordering::Relaxed) {
        match triage_report(st, job_id, repo, &run_dir, report.clone(), None).await {
            Ok((v, c)) => {
                cost += c.unwrap_or(0.0);
                triage_v = v;
            }
            Err(e) => st.job_log(job_id, "warn", format!("トリアージに失敗しました: {e}")).await,
        }
    }
    if let Some(err) = &report.error
        && report.status == RunStatus::Error {
            bail!("{err}");
        }
    Ok((json!({ "run_id": run_id, "status": report.status, "triage": triage_v }), Some(cost)))
}

#[derive(Deserialize)]
pub struct BatchReq {
    repo: String,
    ids: Vec<String>,
    #[serde(default)]
    strict: bool,
}

pub async fn api_run_batch(State(st): State<Arc<StudioState>>, Json(req): Json<BatchReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let ids = if req.ids.is_empty() { list_flow_ids(&repo) } else { req.ids.clone() };
    if ids.is_empty() {
        return Err(bad("実行するフローがありません"));
    }
    let (job_id, cancel) = st.create_job("batch", Some(&repo), format!("一括実行（{} フロー）", ids.len()), None).await;
    let st2 = st.clone();
    let jid = job_id.clone();
    tokio::spawn(async move {
        let mut results = Vec::new();
        let mut total_cost = 0.0;
        for (n, id) in ids.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            st2.job_log(&jid, "info", format!("[{}/{}] {id}", n + 1, ids.len())).await;
            let Ok(text) = std::fs::read_to_string(repo.join(flow_rel_path(id))) else { continue };
            let Ok(flow) = parse_flow(id, &text) else {
                results.push(json!({ "id": id, "status": "error", "error": "パースエラー" }));
                continue;
            };
            let run_id = format!("{}-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"), &uuid::Uuid::new_v4().to_string()[..6]);
            let rr = RunReq { repo: req.repo.clone(), id: id.clone(), text: None, strict: req.strict, no_ai: false, headed: false, stop_after: None, auto_triage: false };
            match execute_run(&st2, &jid, &repo, flow, text, &run_id, rr, cancel.clone()).await {
                Ok((v, c)) => {
                    total_cost += c.unwrap_or(0.0);
                    results.push(json!({ "id": id, "run_id": run_id, "status": v["status"] }));
                }
                Err(e) => results.push(json!({ "id": id, "run_id": run_id, "status": "error", "error": e.to_string() })),
            }
        }
        let passed = results.iter().filter(|r| r["status"] == "passed").count();
        st2.job_log(&jid, "info", format!("完了: {passed}/{} 件成功", results.len())).await;
        st2.finish_job(&jid, Ok(json!({ "results": results, "passed": passed })), Some(total_cost)).await;
    });
    Ok(Json(json!({ "job_id": job_id })))
}

// ───────────────────────── ランタイム ─────────────────────────

#[derive(Deserialize)]
pub struct InstallReq {
    #[serde(default)]
    chromium: bool,
}

pub async fn api_install_runtime(State(st): State<Arc<StudioState>>, Json(req): Json<InstallReq>) -> ApiResult<Value> {
    let (id, _c) = st.create_job("setup", None, if req.chromium { "Playwright と Chromium を導入" } else { "Playwright ランタイムを導入" }, None).await;
    let st2 = st.clone();
    let jid = id.clone();
    tokio::spawn(async move {
        st2.job_log(&jid, "info", "npm install playwright を実行中…（初回は数分かかります）").await;
        match e2e_runtime::node_runtime::install_runtime(req.chromium).await {
            Ok(log) => {
                for l in log.lines().filter(|l| !l.contains('■')).take(40) {
                    st2.job_log(&jid, "info", l.to_string()).await;
                }
                st2.finish_job(&jid, Ok(json!({ "ok": true })), None).await
            }
            Err(e) => st2.finish_job(&jid, Err(e.to_string()), None).await,
        }
    });
    Ok(Json(json!({ "job_id": id })))
}

#[allow(dead_code)]
pub fn profile_for(repo: &Path) -> Option<AppProfile> {
    e2e_core::workspace::load_profile(repo)
}
