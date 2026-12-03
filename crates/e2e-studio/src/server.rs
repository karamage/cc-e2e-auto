//! Axum REST API + WebSocket + 埋め込み UI 配信。

use crate::jobs;
use crate::state::{StudioState, WsEvent};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use e2e_core::cache::FlowCache;
use e2e_core::export::{ExportResult, export_playwright};
use e2e_core::flow::{Step, parse_flow, slugify};
use e2e_core::i18n::{Lang, is_ja, tr};
use e2e_core::sandbox::{
    Snapshot, TransactionPlan, apply_plan, build_plan, list_snapshots, rollback, write_file,
};
use e2e_core::scan::{RepoScan, scan_repo};
use e2e_core::workspace::{
    AppProfile, CONFIG_REL, FlowEntry, PROFILE_REL, ProjectConfig, Workspace, analyze_flow_text,
    cache_rel_path, export_rel_path, flow_rel_path, list_flow_ids, load_cache, load_workspace,
};
use e2e_runtime::home::{repo_key, runs_dir, snapshots_dir};
use e2e_runtime::runner::{list_reports, load_report};
use futures_util::{SinkExt, StreamExt};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower_http::cors::CorsLayer;

#[derive(Embed)]
#[folder = "../../ui/dist"]
struct UiAssets;

pub type ApiError = (StatusCode, Json<Value>);
pub type ApiResult<T> = Result<Json<T>, ApiError>;

pub fn bad(msg: impl ToString) -> ApiError {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": msg.to_string() })))
}

pub fn build_router(state: Arc<StudioState>) -> Router {
    Router::new()
        .route("/api/state", get(api_state))
        .route("/api/preferences", post(api_save_preferences))
        .route("/api/repos/register", post(api_register))
        .route("/api/repos/remove", post(api_remove_repo))
        .route("/api/repos/activate", post(api_activate))
        .route("/api/workspace", get(api_workspace))
        .route("/api/scan", get(api_scan))
        .route("/api/flows/lint", post(api_lint))
        .route("/api/flows/save", post(api_save_flow))
        .route("/api/flows/delete", post(api_delete_flow))
        .route("/api/flows/rename", post(api_rename_flow))
        .route("/api/flows/harden", post(api_harden))
        .route("/api/flows/inline_act", post(api_inline_act))
        .route("/api/flows/export", post(api_export))
        .route("/api/cache", get(api_cache))
        .route("/api/cache/clear", post(api_cache_clear))
        .route("/api/plan/preview", post(api_plan_preview))
        .route("/api/plan/apply", post(api_plan_apply))
        .route("/api/snapshots", get(api_snapshots))
        .route("/api/snapshots/rollback", post(api_rollback))
        .route("/api/config/save", post(api_save_config))
        .route("/api/secrets", get(api_secrets))
        .route("/api/secrets/save", post(api_save_secrets))
        .route("/api/profile/save", post(api_save_profile))
        .route("/api/ai/analyze", post(jobs::api_analyze))
        .route("/api/ai/generate", post(jobs::api_generate))
        .route("/api/ai/edit", post(jobs::api_edit))
        .route("/api/ai/review", post(jobs::api_review))
        .route("/api/ai/triage", post(jobs::api_triage))
        .route("/api/runs/start", post(jobs::api_run))
        .route("/api/runs/batch", post(jobs::api_run_batch))
        .route("/api/runs", get(api_runs))
        .route("/api/runs/{id}", get(api_run_report))
        .route("/api/artifacts/{key}/{run}/{file}", get(api_artifact))
        .route("/api/jobs", get(api_jobs))
        .route("/api/jobs/{id}", get(api_job))
        .route("/api/jobs/{id}/cancel", post(api_cancel_job))
        .route("/api/runtime", get(api_runtime))
        .route("/api/runtime/install", post(jobs::api_install_runtime))
        .route("/api/app/status", get(jobs::api_app_status))
        .route("/api/app/start", post(jobs::api_app_start))
        .route("/api/app/stop", post(jobs::api_app_stop))
        .route("/ws", get(ws_handler))
        .fallback(serve_ui)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

/// リクエストのリポジトリパスが登録済みかを確かめる（任意パスの読み書きを防ぐ）。
pub async fn repo_of(st: &StudioState, repo: &str) -> Result<PathBuf, ApiError> {
    let repos = st.repos.read().await;
    if repos.iter().any(|r| r.path == repo) {
        Ok(PathBuf::from(repo))
    } else if is_ja() {
        Err(bad(format!("登録されていないリポジトリです: {repo}")))
    } else {
        Err(bad(format!("Repository is not registered: {repo}")))
    }
}

#[derive(Deserialize)]
pub struct RepoQuery {
    pub repo: String,
}

#[derive(Serialize)]
struct StateInfo {
    repos: Vec<crate::state::RepoEntry>,
    active: Option<String>,
    version: &'static str,
    home: String,
    desktop: bool,
    lang: Lang,
    lang_pref: Option<Lang>,
}

async fn api_state(State(st): State<Arc<StudioState>>) -> ApiResult<StateInfo> {
    Ok(Json(StateInfo {
        repos: st.repos.read().await.clone(),
        active: st.active.read().await.as_ref().map(|p| p.display().to_string()),
        version: env!("CARGO_PKG_VERSION"),
        home: e2e_runtime::home::home_dir().display().to_string(),
        desktop: crate::IS_DESKTOP.load(std::sync::atomic::Ordering::Relaxed),
        lang: st.current_lang(),
        lang_pref: *st.lang_pref.read().await,
    }))
}

#[derive(Deserialize)]
struct PreferencesReq {
    /// "ja", "en", "auto", or null (auto)
    lang: Option<String>,
}

async fn api_save_preferences(State(st): State<Arc<StudioState>>, Json(req): Json<PreferencesReq>) -> ApiResult<Value> {
    let pref = match req.lang.as_deref() {
        None | Some("") | Some("auto") => None,
        Some(raw) => match Lang::parse(raw) {
            Some(l) => Some(l),
            None => {
                return Err(bad(if is_ja() {
                    format!("未対応の言語です: {raw}")
                } else {
                    format!("Unsupported language: {raw}")
                }));
            }
        },
    };
    let lang = st.set_lang_pref(pref).await;
    Ok(Json(json!({ "lang": lang, "lang_pref": pref })))
}

#[derive(Deserialize)]
struct RegisterReq {
    path: Option<String>,
    #[serde(default)]
    pick_dialog: bool,
    /// 登録と同時に AI 解析を始める
    #[serde(default = "yes")]
    analyze: bool,
}
fn yes() -> bool {
    true
}

async fn api_register(State(st): State<Arc<StudioState>>, Json(req): Json<RegisterReq>) -> ApiResult<Value> {
    let target = if req.pick_dialog {
        let title = tr("E2E テストを作るリポジトリ（git clone したフォルダ）を選択", "Select a repository folder for E2E tests").to_string();
        let picked = tokio::task::spawn_blocking(move || rfd::FileDialog::new().set_title(title).pick_folder())
            .await
            .map_err(bad)?;
        match picked {
            Some(p) => p,
            None => return Err(bad(tr("キャンセルされました", "Cancelled"))),
        }
    } else {
        PathBuf::from(req.path.ok_or_else(|| bad(tr("path を指定してください", "Please specify a path")))?.trim())
    };
    let expanded = if let Some(rest) = target.to_str().and_then(|s| s.strip_prefix("~/")) {
        dirs::home_dir().map(|h| h.join(rest)).unwrap_or(target)
    } else {
        target
    };
    st.activate(&expanded).await.map_err(bad)?;
    let path = st.active.read().await.clone().unwrap_or(expanded);
    let has_profile = path.join(PROFILE_REL).exists();
    let job = if req.analyze && !has_profile {
        Some(jobs::spawn_analyze(st.clone(), path.clone(), None).await)
    } else {
        None
    };
    Ok(Json(json!({ "path": path.display().to_string(), "analyze_job": job })))
}

#[derive(Deserialize)]
struct PathReq {
    path: String,
}

async fn api_remove_repo(State(st): State<Arc<StudioState>>, Json(req): Json<PathReq>) -> ApiResult<Value> {
    st.unregister(&req.path).await;
    Ok(Json(json!({ "ok": true })))
}

async fn api_activate(State(st): State<Arc<StudioState>>, Json(req): Json<PathReq>) -> ApiResult<Value> {
    st.activate(Path::new(&req.path)).await.map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

async fn api_workspace(State(st): State<Arc<StudioState>>, Query(q): Query<RepoQuery>) -> ApiResult<Workspace> {
    let repo = repo_of(&st, &q.repo).await?;
    let ws = tokio::task::spawn_blocking(move || load_workspace(&repo)).await.map_err(bad)?;
    Ok(Json(ws))
}

async fn api_scan(State(st): State<Arc<StudioState>>, Query(q): Query<RepoQuery>) -> ApiResult<RepoScan> {
    let repo = repo_of(&st, &q.repo).await?;
    let scan = tokio::task::spawn_blocking(move || scan_repo(&repo)).await.map_err(bad)?;
    Ok(Json(scan))
}

#[derive(Deserialize)]
struct FlowTextReq {
    repo: String,
    id: String,
    #[serde(default)]
    text: String,
}

/// 入力中のフローを保存せずに解析する（エディタのライブ診断）。
async fn api_lint(State(st): State<Arc<StudioState>>, Json(req): Json<FlowTextReq>) -> ApiResult<FlowEntry> {
    let repo = repo_of(&st, &req.repo).await?;
    let id = req.id.clone();
    Ok(Json(analyze_flow_text(&repo, &id, &flow_rel_path(&id), req.text)))
}

fn valid_id(id: &str) -> Result<(), ApiError> {
    if id.is_empty() || slugify(id) != id {
        return Err(bad(if is_ja() {
            format!("フロー ID は英小文字・数字・ハイフンで書いてください: {id}")
        } else {
            format!("Flow ID must contain only lowercase letters, numbers, and hyphens: {id}")
        }));
    }
    Ok(())
}

async fn api_save_flow(State(st): State<Arc<StudioState>>, Json(req): Json<FlowTextReq>) -> ApiResult<FlowEntry> {
    let repo = repo_of(&st, &req.repo).await?;
    valid_id(&req.id)?;
    write_file(&repo, &flow_rel_path(&req.id), &req.text).map_err(bad)?;
    // フローの変更で孤立したキャッシュを掃除する
    if let Ok(flow) = parse_flow(&req.id, &req.text) {
        let mut c = load_cache(&repo, &req.id);
        if c.prune(&flow) > 0 {
            let _ = write_file(&repo, &cache_rel_path(&req.id), &c.to_pretty_json());
        }
    }
    Ok(Json(analyze_flow_text(&repo, &req.id, &flow_rel_path(&req.id), req.text)))
}

#[derive(Deserialize)]
struct FlowIdReq {
    repo: String,
    id: String,
}

async fn api_delete_flow(State(st): State<Arc<StudioState>>, Json(req): Json<FlowIdReq>) -> ApiResult<Snapshot> {
    let repo = repo_of(&st, &req.repo).await?;
    valid_id(&req.id)?;
    let mut writes = vec![(flow_rel_path(&req.id), None)];
    if repo.join(cache_rel_path(&req.id)).exists() {
        writes.push((cache_rel_path(&req.id), None));
    }
    let title = if is_ja() { format!("フロー {} を削除", req.id) } else { format!("Delete flow {}", req.id) };
    let plan = build_plan(&repo, title, "", writes).map_err(bad)?;
    let snap = apply_plan(&repo, &plan, Some(&snapshots_dir(&repo))).map_err(bad)?;
    Ok(Json(snap))
}

#[derive(Deserialize)]
struct RenameReq {
    repo: String,
    id: String,
    new_id: String,
}

async fn api_rename_flow(State(st): State<Arc<StudioState>>, Json(req): Json<RenameReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    valid_id(&req.id)?;
    valid_id(&req.new_id)?;
    if repo.join(flow_rel_path(&req.new_id)).exists() {
        return Err(bad(if is_ja() {
            format!("{} は既に存在します", req.new_id)
        } else {
            format!("{} already exists", req.new_id)
        }));
    }
    let text = std::fs::read_to_string(repo.join(flow_rel_path(&req.id))).map_err(bad)?;
    let mut writes = vec![(flow_rel_path(&req.new_id), Some(text)), (flow_rel_path(&req.id), None)];
    if let Ok(c) = std::fs::read_to_string(repo.join(cache_rel_path(&req.id))) {
        let mut cache = FlowCache::parse(&req.id, &c);
        cache.flow_id = req.new_id.clone();
        writes.push((cache_rel_path(&req.new_id), Some(cache.to_pretty_json())));
        writes.push((cache_rel_path(&req.id), None));
    }
    let title = if is_ja() {
        format!("{} を {} に名前変更", req.id, req.new_id)
    } else {
        format!("Rename {} to {}", req.id, req.new_id)
    };
    let plan = build_plan(&repo, title, "", writes).map_err(bad)?;
    apply_plan(&repo, &plan, Some(&snapshots_dir(&repo))).map_err(bad)?;
    Ok(Json(json!({ "id": req.new_id })))
}

#[derive(Deserialize)]
struct HardenReq {
    repo: String,
    id: String,
    text: String,
    step_index: usize,
    steps: Vec<Step>,
}

/// 自然言語 assert を決定論的 expect に置き換えた YAML を返す（保存は UI が差分確認後に行う）。
async fn api_harden(State(st): State<Arc<StudioState>>, Json(req): Json<HardenReq>) -> ApiResult<Value> {
    repo_of(&st, &req.repo).await?;
    let flow = parse_flow(&req.id, &req.text).map_err(|e| bad(e.message))?;
    let yaml = e2e_runtime::ai::harden_flow_text(&flow, Some(&req.text), req.step_index, &req.steps).map_err(bad)?;
    Ok(Json(json!({ "yaml": yaml })))
}

#[derive(Deserialize)]
struct InlineActReq {
    repo: String,
    id: String,
    text: String,
    step_index: usize,
}

/// キャッシュ済みの act を決定論的ステップに展開した YAML を返す。
async fn api_inline_act(State(st): State<Arc<StudioState>>, Json(req): Json<InlineActReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let flow = parse_flow(&req.id, &req.text).map_err(|e| bad(e.message))?;
    let cache = load_cache(&repo, &req.id);
    let key = e2e_core::cache::step_cache_key(&flow, req.step_index);
    let entry = cache.entries.get(&key).ok_or_else(|| bad(tr("この act はまだ記録されていません。一度実行してください", "This act has not been recorded yet. Run the flow once first")))?;
    let yaml = e2e_runtime::ai::inline_act_text(&flow, Some(&req.text), req.step_index, &entry.steps).map_err(bad)?;
    Ok(Json(json!({ "yaml": yaml })))
}

#[derive(Deserialize)]
struct ExportReq {
    repo: String,
    id: String,
    #[serde(default)]
    write: bool,
}

#[derive(Serialize)]
struct ExportResp {
    #[serde(flatten)]
    result: ExportResult,
    rel_path: String,
    written: bool,
}

async fn api_export(State(st): State<Arc<StudioState>>, Json(req): Json<ExportReq>) -> ApiResult<ExportResp> {
    let repo = repo_of(&st, &req.repo).await?;
    let text = std::fs::read_to_string(repo.join(flow_rel_path(&req.id))).map_err(bad)?;
    let flow = parse_flow(&req.id, &text).map_err(|e| bad(e.message))?;
    let result = export_playwright(&flow, &load_cache(&repo, &req.id));
    let rel = export_rel_path(&req.id);
    if req.write {
        write_file(&repo, &rel, &result.code).map_err(bad)?;
    }
    Ok(Json(ExportResp { result, rel_path: rel, written: req.write }))
}

#[derive(Deserialize)]
struct CacheQuery {
    repo: String,
    id: String,
}

async fn api_cache(State(st): State<Arc<StudioState>>, Query(q): Query<CacheQuery>) -> ApiResult<FlowCache> {
    let repo = repo_of(&st, &q.repo).await?;
    Ok(Json(load_cache(&repo, &q.id)))
}

#[derive(Deserialize)]
struct CacheClearReq {
    repo: String,
    id: String,
    key: Option<String>,
}

async fn api_cache_clear(State(st): State<Arc<StudioState>>, Json(req): Json<CacheClearReq>) -> ApiResult<FlowCache> {
    let repo = repo_of(&st, &req.repo).await?;
    let mut c = load_cache(&repo, &req.id);
    match &req.key {
        Some(k) => {
            c.entries.remove(k);
        }
        None => c.entries.clear(),
    }
    write_file(&repo, &cache_rel_path(&req.id), &c.to_pretty_json()).map_err(bad)?;
    ws_workspace_changed(&st, &repo);
    Ok(Json(c))
}

#[derive(Deserialize)]
struct PlanWrite {
    rel_path: String,
    content: Option<String>,
}

#[derive(Deserialize)]
struct PlanPreviewReq {
    repo: String,
    title: String,
    #[serde(default)]
    summary: String,
    writes: Vec<PlanWrite>,
}

async fn api_plan_preview(State(st): State<Arc<StudioState>>, Json(req): Json<PlanPreviewReq>) -> ApiResult<TransactionPlan> {
    let repo = repo_of(&st, &req.repo).await?;
    let writes = req.writes.into_iter().map(|w| (w.rel_path, w.content)).collect();
    Ok(Json(build_plan(&repo, req.title, req.summary, writes).map_err(bad)?))
}

#[derive(Deserialize)]
struct PlanApplyReq {
    repo: String,
    plan: TransactionPlan,
}

async fn api_plan_apply(State(st): State<Arc<StudioState>>, Json(req): Json<PlanApplyReq>) -> ApiResult<Snapshot> {
    let repo = repo_of(&st, &req.repo).await?;
    let snap = apply_plan(&repo, &req.plan, Some(&snapshots_dir(&repo))).map_err(bad)?;
    // 適用したフローの孤立キャッシュも掃除する
    for ch in &req.plan.changes {
        if let Some(id) = ch.rel_path.strip_prefix(".cc-e2e/flows/").and_then(|s| s.strip_suffix(".yaml"))
            && let Some(text) = &ch.after
                && let Ok(flow) = parse_flow(id, text) {
                    let mut c = load_cache(&repo, id);
                    if c.prune(&flow) > 0 {
                        let _ = write_file(&repo, &cache_rel_path(id), &c.to_pretty_json());
                    }
                }
    }
    Ok(Json(snap))
}

async fn api_snapshots(State(st): State<Arc<StudioState>>, Query(q): Query<RepoQuery>) -> ApiResult<Vec<Snapshot>> {
    let repo = repo_of(&st, &q.repo).await?;
    Ok(Json(list_snapshots(&snapshots_dir(&repo)).into_iter().take(50).collect()))
}

#[derive(Deserialize)]
struct RollbackReq {
    repo: String,
    id: String,
}

async fn api_rollback(State(st): State<Arc<StudioState>>, Json(req): Json<RollbackReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let snap = list_snapshots(&snapshots_dir(&repo)).into_iter().find(|s| s.id == req.id).ok_or_else(|| bad(tr("スナップショットが見つかりません", "Snapshot not found")))?;
    rollback(&repo, &snap).map_err(bad)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ConfigReq {
    repo: String,
    config: ProjectConfig,
}

async fn api_save_config(State(st): State<Arc<StudioState>>, Json(req): Json<ConfigReq>) -> ApiResult<ProjectConfig> {
    let repo = repo_of(&st, &req.repo).await?;
    write_file(&repo, CONFIG_REL, &format!("{}\n", serde_json::to_string_pretty(&req.config).map_err(bad)?)).map_err(bad)?;
    Ok(Json(req.config))
}

#[derive(Serialize)]
struct SecretInfo {
    name: String,
    /// スタジオに値が登録されているか（値そのものは返さない）
    stored: bool,
    /// スタジオのプロセス環境に同名の変数があるか
    in_env: bool,
    used_by: Vec<String>,
}

/// フローが参照する `${env.*}` と、登録済みシークレットの一覧。値は返さない。
async fn api_secrets(State(st): State<Arc<StudioState>>, Query(q): Query<RepoQuery>) -> ApiResult<Vec<SecretInfo>> {
    let repo = repo_of(&st, &q.repo).await?;
    let stored = e2e_runtime::secrets::load_secrets(&repo);
    let ws = load_workspace(&repo);
    let mut used: std::collections::BTreeMap<String, Vec<String>> = stored.keys().map(|k| (k.clone(), vec![])).collect();
    for f in &ws.flows {
        if let Some(flow) = &f.flow {
            for n in e2e_runtime::secrets::referenced_env(flow) {
                used.entry(n).or_default().push(f.id.clone());
            }
        }
    }
    Ok(Json(
        used.into_iter()
            .map(|(name, used_by)| SecretInfo { stored: stored.contains_key(&name), in_env: std::env::var(&name).is_ok(), name, used_by })
            .collect(),
    ))
}

#[derive(Deserialize)]
struct SecretsReq {
    repo: String,
    /// 値が null なら削除
    values: std::collections::BTreeMap<String, Option<String>>,
}

async fn api_save_secrets(State(st): State<Arc<StudioState>>, Json(req): Json<SecretsReq>) -> ApiResult<Value> {
    let repo = repo_of(&st, &req.repo).await?;
    let mut cur = e2e_runtime::secrets::load_secrets(&repo);
    for (k, v) in req.values {
        if !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || k.is_empty() {
            return Err(bad(if is_ja() {
                format!("環境変数名として使えません: {k}")
            } else {
                format!("Invalid environment variable name: {k}")
            }));
        }
        match v {
            Some(v) => {
                cur.insert(k, v);
            }
            None => {
                cur.remove(&k);
            }
        }
    }
    e2e_runtime::secrets::save_secrets(&repo, &cur).map_err(bad)?;
    Ok(Json(json!({ "ok": true, "count": cur.len() })))
}

#[derive(Deserialize)]
struct ProfileReq {
    repo: String,
    profile: AppProfile,
}

async fn api_save_profile(State(st): State<Arc<StudioState>>, Json(req): Json<ProfileReq>) -> ApiResult<AppProfile> {
    let repo = repo_of(&st, &req.repo).await?;
    write_file(&repo, PROFILE_REL, &format!("{}\n", serde_json::to_string_pretty(&req.profile).map_err(bad)?)).map_err(bad)?;
    Ok(Json(req.profile))
}

#[derive(Deserialize)]
struct RunsQuery {
    repo: String,
    flow: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Serialize)]
struct RunSummary {
    id: String,
    flow_id: String,
    flow_title: String,
    status: e2e_core::report::RunStatus,
    started_at: String,
    duration_ms: u64,
    cache: e2e_core::cache::CacheStats,
    passed: usize,
    failed: usize,
    total: usize,
    cost_usd: f64,
    ai_calls: usize,
    strict_cache: bool,
    has_triage: bool,
}

async fn api_runs(State(st): State<Arc<StudioState>>, Query(q): Query<RunsQuery>) -> ApiResult<Vec<RunSummary>> {
    let repo = repo_of(&st, &q.repo).await?;
    let limit = q.limit.unwrap_or(100);
    let flow = q.flow.clone();
    let list = tokio::task::spawn_blocking(move || list_reports(&runs_dir(&repo), 500))
        .await
        .map_err(bad)?
        .into_iter()
        .filter(|r| flow.as_ref().is_none_or(|f| &r.flow_id == f))
        .take(limit)
        .map(|r| RunSummary {
            passed: r.steps.iter().filter(|s| s.status == e2e_core::report::StepStatus::Passed).count(),
            failed: r.steps.iter().filter(|s| s.status == e2e_core::report::StepStatus::Failed).count(),
            total: r.steps.len(),
            cost_usd: r.total_cost(),
            ai_calls: r.ai_calls.len(),
            has_triage: r.triage.is_some(),
            id: r.id,
            flow_id: r.flow_id,
            flow_title: r.flow_title,
            status: r.status,
            started_at: r.started_at,
            duration_ms: r.duration_ms,
            cache: r.cache,
            strict_cache: r.strict_cache,
        })
        .collect();
    Ok(Json(list))
}

async fn api_run_report(State(st): State<Arc<StudioState>>, AxPath(id): AxPath<String>, Query(q): Query<RepoQuery>) -> ApiResult<Value> {
    let repo = repo_of(&st, &q.repo).await?;
    if id.contains('/') || id.contains("..") {
        return Err(bad(tr("不正な ID です", "Invalid ID")));
    }
    let report = load_report(&runs_dir(&repo).join(&id)).map_err(bad)?;
    let mut v = serde_json::to_value(&report).map_err(bad)?;
    v["artifact_base"] = json!(format!("/api/artifacts/{}/{}", repo_key(&repo), id));
    Ok(Json(v))
}

/// 実行のスクリーンショットを配信する（ツールのホーム配下のみ）。
async fn api_artifact(AxPath((key, run, file)): AxPath<(String, String, String)>) -> Response {
    for part in [&key, &run, &file] {
        if part.contains('/') || part.contains("..") || part.starts_with('.') {
            return StatusCode::BAD_REQUEST.into_response();
        }
    }
    let path = e2e_runtime::home::home_dir().join("runs").join(&key).join(&run).join(&file);
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mime = mime_guess::from_path(&path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, "max-age=3600".to_string())], bytes).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn api_jobs(State(st): State<Arc<StudioState>>) -> ApiResult<Vec<crate::state::Job>> {
    // 一覧ではログを省いて軽くする
    let jobs = st.jobs.read().await.iter().map(|j| {
        let mut j = j.clone();
        let n = j.logs.len();
        if n > 20 {
            j.logs = j.logs.split_off(n - 20);
        }
        j
    }).collect();
    Ok(Json(jobs))
}

async fn api_job(State(st): State<Arc<StudioState>>, AxPath(id): AxPath<String>) -> ApiResult<crate::state::Job> {
    st.jobs.read().await.iter().find(|j| j.id == id).cloned().map(Json).ok_or_else(|| bad(tr("ジョブが見つかりません", "Job not found")))
}

async fn api_cancel_job(State(st): State<Arc<StudioState>>, AxPath(id): AxPath<String>) -> ApiResult<Value> {
    Ok(Json(json!({ "cancelled": st.cancel_job(&id).await })))
}

async fn api_runtime() -> ApiResult<Value> {
    let (rt, claude) = tokio::join!(e2e_runtime::node_runtime::runtime_status(), e2e_runtime::claude::preflight());
    Ok(Json(json!({ "runtime": rt, "claude": claude })))
}

async fn ws_handler(ws: WebSocketUpgrade, State(st): State<Arc<StudioState>>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| ws_loop(socket, st))
}

async fn ws_loop(socket: WebSocket, st: Arc<StudioState>) {
    let (mut tx, mut rx) = socket.split();
    let mut events = st.ws_tx.subscribe();
    let send_task = tokio::spawn(async move {
        loop {
            match events.recv().await {
                Ok(ev) => {
                    let Ok(text) = serde_json::to_string(&ev) else { continue };
                    if tx.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
    while let Some(Ok(msg)) = rx.next().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }
    send_task.abort();
}

async fn serve_ui(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match UiAssets::get(path) {
        Some(f) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref().to_string())], f.data.into_owned()).into_response()
        }
        None => match UiAssets::get("index.html") {
            Some(f) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8".to_string())], f.data.into_owned()).into_response(),
            None => (StatusCode::NOT_FOUND, tr("UI がビルドされていません（cd ui && npm run build）", "UI is not built yet (run `cd ui && npm run build`)")).into_response(),
        },
    }
}

/// 既存フロー ID と重ならない ID を作る。
pub fn unique_id(repo: &Path, base: &str) -> String {
    let ids = list_flow_ids(repo);
    let base = slugify(base);
    if !ids.contains(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|c| !ids.contains(c)).unwrap_or(base)
}

pub fn ws_workspace_changed(st: &StudioState, repo: &Path) {
    st.broadcast(WsEvent::WorkspaceChanged { repo: repo.display().to_string() });
}
