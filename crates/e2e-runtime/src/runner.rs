//! ハイブリッド実行エンジン。
//!
//! - 決定論的ステップ: ドライバでそのまま実行
//! - `act`: キャッシュがあれば再生 → 崩れたら AI に引き継ぎ（strict なら失敗）→ 無ければ AI が解決
//! - `assert`: AI が画面を判定し、固定化用の expect 案も返す
//! - 後続の検証が通った `act` の記録だけをキャッシュに保存する（e2e-inc/e2e と同じ規約）

use crate::ai::{ActInput, ProgressFn, judge_assert, resolve_act};
use crate::driver::{Driver, DriverError, LaunchOptions};
use anyhow::{Result, anyhow};
use e2e_core::cache::{CacheEntry, CacheStats, FlowCache, step_cache_key};
use e2e_core::flow::{Flow, Step, StepKind, interpolate};
use e2e_core::i18n::{is_ja, tr};
use e2e_core::report::{
    AiCallInfo, RunEvent, RunReport, RunStatus, StepResult, StepSource, StepStatus,
};
use e2e_core::sandbox::write_file;
use e2e_core::workspace::cache_rel_path;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub type EventFn = Arc<dyn Fn(RunEvent) + Send + Sync>;

#[derive(Clone)]
pub struct RunOptions {
    pub run_id: String,
    pub repo: PathBuf,
    pub flow: Flow,
    pub flow_text: String,
    pub base_url: String,
    pub run_dir: PathBuf,
    pub headless: bool,
    /// キャッシュ欠落・不一致を失敗にし、AI に引き継がない（CI 用）
    pub strict_cache: bool,
    /// AI を一切呼ばない（act の欠落・assert は失敗）
    pub no_ai: bool,
    /// 確認済みの記録をキャッシュに書く
    pub write_cache: bool,
    pub act_model: Option<String>,
    pub judge_model: Option<String>,
    pub step_timeout_ms: u64,
    pub max_act_rounds: u32,
    pub locale: Option<String>,
    pub env: BTreeMap<String, String>,
    pub cancel: Arc<AtomicBool>,
    pub on_event: EventFn,
    /// 指定したステップ番号（0 始まり）まで実行して止める（エディタの「ここまで実行」）
    pub stop_after: Option<usize>,
}

struct PendingRecord {
    key: String,
    entry: CacheEntry,
    /// 再生しただけ（新規記録ではない）
    replayed: bool,
}

struct Ctx<'a> {
    opts: &'a RunOptions,
    driver: &'a Driver,
    report: &'a mut RunReport,
    progress: ProgressFn,
}

fn emit_log(opts: &RunOptions, level: &str, message: impl Into<String>) {
    (opts.on_event)(RunEvent::Log { run_id: opts.run_id.clone(), level: level.into(), message: message.into() });
}

/// ステップ内のすべての文字列の `${...}` を展開する。
pub fn interpolate_step(step: &Step, vars: &BTreeMap<String, String>, env: &dyn Fn(&str) -> Option<String>) -> Result<Step, String> {
    let mut v = serde_json::to_value(step).map_err(|e| e.to_string())?;
    fn walk(v: &mut Value, vars: &BTreeMap<String, String>, env: &dyn Fn(&str) -> Option<String>) -> Result<(), String> {
        match v {
            Value::String(s) => {
                if s.contains("${") {
                    *s = interpolate(s, vars, env).map_err(|name| format!("変数 `${{{name}}}` が未定義です（vars か環境変数で渡してください）"))?;
                }
            }
            Value::Array(a) => {
                for x in a {
                    walk(x, vars, env)?;
                }
            }
            Value::Object(o) => {
                for (k, x) in o.iter_mut() {
                    if k == "kind" {
                        continue;
                    }
                    walk(x, vars, env)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    walk(&mut v, vars, env)?;
    serde_json::from_value(v).map_err(|e| e.to_string())
}

fn step_target(step: &Step) -> Option<&e2e_core::flow::Locator> {
    match &step.kind {
        StepKind::Click { target }
        | StepKind::DblClick { target }
        | StepKind::Hover { target }
        | StepKind::Check { target }
        | StepKind::Uncheck { target }
        | StepKind::Fill { target, .. }
        | StepKind::Select { target, .. } => Some(target),
        StepKind::Press { target: Some(t), .. } => Some(t),
        _ => None,
    }
}

fn url_path(url: &str) -> Option<String> {
    let rest = url.split_once("://")?.1;
    let p = rest.find('/').map(|i| &rest[i..]).unwrap_or("/");
    Some(p.split(['?', '#']).next().unwrap_or("/").to_string())
}

impl Ctx<'_> {
    fn env_lookup(&self) -> impl Fn(&str) -> Option<String> + '_ {
        move |k: &str| self.opts.env.get(k).cloned().or_else(|| std::env::var(k).ok())
    }

    async fn perform(&self, step: &Step) -> Result<String, String> {
        let env = self.env_lookup();
        let concrete = interpolate_step(step, &self.opts.flow.vars, &env)?;
        let timeout = step.timeout_ms.unwrap_or(self.opts.step_timeout_ms);
        self.driver.perform(&concrete, timeout).await.map_err(|e: DriverError| e.message)
    }

    fn record_ai(&mut self, purpose: &str, resp: &crate::claude::ClaudeResponse) {
        self.report.ai_calls.push(AiCallInfo {
            purpose: purpose.into(),
            duration_ms: resp.duration_ms,
            cost_usd: resp.cost_usd,
            model: resp.model.clone(),
        });
    }

    fn shot_path(&self, name: &str) -> PathBuf {
        self.opts.run_dir.join(name)
    }

    /// act を実行する。戻り値: (結果の種類, 実行した決定論的ステップ, AI の理由, 保存候補)
    async fn run_act(
        &mut self,
        index: usize,
        instruction: &str,
        cache: &FlowCache,
    ) -> (Result<(), String>, StepSource, Vec<Step>, Option<String>, Option<PendingRecord>) {
        let key = step_cache_key(&self.opts.flow, index);
        let mut executed: Vec<(Step, Result<(), String>)> = Vec::new();
        let mut source = StepSource::Ai;
        let start_url = self.driver.observe(None).await.ok().map(|o| o.url).unwrap_or_default();

        if let Some(entry) = cache.entries.get(&key) {
            let ja = is_ja();
            emit_log(
                self.opts,
                "info",
                if ja {
                    format!("キャッシュから再生: {}（{} 操作）", instruction, entry.steps.len())
                } else {
                    format!("Replaying from cache: {} ({} actions)", instruction, entry.steps.len())
                },
            );
            let mut broken: Option<String> = None;
            for s in &entry.steps {
                if let Some(t) = step_target(s) {
                    let env = self.env_lookup();
                    let concrete_t = interpolate_step(s, &self.opts.flow.vars, &env).ok().and_then(|cs| step_target(&cs).cloned()).unwrap_or_else(|| t.clone());
                    if !self.driver.probe(&concrete_t, self.opts.step_timeout_ms.min(5000)).await {
                        broken = Some(if ja {
                            format!("記録の要素が見つかりません: {}", t.describe())
                        } else {
                            format!("Recorded element not found: {}", t.describe())
                        });
                        break;
                    }
                }
                match self.perform(s).await {
                    Ok(_) => executed.push((s.clone(), Ok(()))),
                    Err(e) => {
                        broken = Some(e);
                        break;
                    }
                }
            }
            match broken {
                None => {
                    self.report.cache.replayed += 1;
                    let mut e = entry.clone();
                    e.hits += 1;
                    let steps = entry.steps.clone();
                    return (Ok(()), StepSource::Replayed, steps, None, Some(PendingRecord { key, entry: e, replayed: true }));
                }
                Some(reason) => {
                    if self.opts.strict_cache || self.opts.no_ai {
                        let msg = if ja {
                            format!("キャッシュの再生が崩れました（strict のため AI に引き継ぎません）: {reason}")
                        } else {
                            format!("Cache replay broke (not handing off to AI in strict mode): {reason}")
                        };
                        return (Err(msg), StepSource::Replayed, executed.into_iter().map(|(s, _)| s).collect(), None, None);
                    }
                    emit_log(
                        self.opts,
                        "warn",
                        if ja {
                            format!("再生が崩れたため AI に引き継ぎます: {reason}")
                        } else {
                            format!("Replay broke; handing off to AI: {reason}")
                        },
                    );
                    self.report.cache.handed_off += 1;
                    source = StepSource::HandedOff;
                }
            }
        } else {
            self.report.cache.missed += 1;
            if self.opts.strict_cache || self.opts.no_ai {
                return (
                    Err(tr(
                        "キャッシュに記録がありません（strict モード）。一度通常モードで実行して記録してください",
                        "No cached recording (strict mode). Run once in normal mode to record",
                    )
                    .into()),
                    StepSource::Ai,
                    vec![],
                    None,
                    None,
                );
            }
        }

        // AI による解決ループ
        let vars_hint = self.opts.flow.vars.keys().map(|k| format!("${{{k}}}")).chain(["${env.NAME}".to_string()]).collect::<Vec<_>>().join(", ");
        let mut last_reason = None;
        for round in 0..self.opts.max_act_rounds.max(1) {
            let ja = is_ja();
            if self.opts.cancel.load(Ordering::Relaxed) {
                return (Err(tr("キャンセルされました", "Cancelled").into()), source, vec![], last_reason, None);
            }
            let shot = self.shot_path(&format!("act-{:02}-r{}.jpg", index + 1, round + 1));
            let obs = match self.driver.observe(Some(&shot)).await {
                Ok(o) => o,
                Err(e) => {
                    let msg = if ja { format!("画面を観測できません: {}", e.message) } else { format!("Failed to observe page: {}", e.message) };
                    return (Err(msg), source, vec![], None, None);
                }
            };
            // アクセシビリティツリーが乏しい画面（canvas など）や 2 ラウンド目以降は画像も見せる
            let use_shot = round > 0 || obs.aria.len() < 400;
            emit_log(
                self.opts,
                "ai",
                if ja {
                    format!("AI が act を解決中（ラウンド {}）: {instruction}", round + 1)
                } else {
                    format!("AI resolving act (round {}): {instruction}", round + 1)
                },
            );
            let decision = resolve_act(
                ActInput {
                    instruction,
                    flow: &self.opts.flow,
                    step_index: index,
                    url: &obs.url,
                    title: &obs.title,
                    aria: &obs.aria,
                    screenshot: if use_shot { Some(&shot) } else { None },
                    history: &executed,
                    vars_hint: &vars_hint,
                    model: self.opts.act_model.clone(),
                },
                &self.progress,
            )
            .await;
            let decision = match decision {
                Ok(d) => d,
                Err(e) => {
                    let msg = if ja { format!("AI の呼び出しに失敗しました: {e}") } else { format!("AI call failed: {e}") };
                    return (Err(msg), source, vec![], None, None);
                }
            };
            self.record_ai("act", &decision.response);
            last_reason = Some(decision.reason.clone());
            match decision.status.as_str() {
                "done" => break,
                "impossible" => {
                    let msg = if ja {
                        format!("AI がこの画面では達成できないと判断しました: {}", decision.reason)
                    } else {
                        format!("AI determined this cannot be achieved from the current screen: {}", decision.reason)
                    };
                    return (Err(msg), source, executed.into_iter().filter(|(_, r)| r.is_ok()).map(|(s, _)| s).collect(), last_reason, None);
                }
                _ => {
                    if decision.steps.is_empty() {
                        break;
                    }
                    for s in decision.steps {
                        emit_log(self.opts, "info", format!("→ {}", s.kind.describe()));
                        match self.perform(&s).await {
                            Ok(_) => executed.push((s, Ok(()))),
                            Err(e) => {
                                emit_log(self.opts, "warn", if ja { format!("操作に失敗: {e}") } else { format!("Action failed: {e}") });
                                executed.push((s, Err(e)));
                                break; // 残りは画面を見直してから決め直す
                            }
                        }
                    }
                }
            }
            if round + 1 == self.opts.max_act_rounds.max(1) {
                // 最終ラウンドの後にもう一度だけ完了を確かめる機会は与えず、成功扱いで後続の検証に委ねる
                emit_log(
                    self.opts,
                    "warn",
                    tr(
                        "act の最大ラウンドに達しました。後続の検証で結果を確かめます",
                        "Reached max rounds for act. Deferring verification to subsequent assertions",
                    ),
                );
            }
        }
        let ok_steps: Vec<Step> = executed.iter().filter(|(_, r)| r.is_ok()).map(|(s, _)| s.clone()).collect();
        let record = if ok_steps.is_empty() {
            None
        } else {
            Some(PendingRecord {
                key,
                entry: CacheEntry {
                    instruction: instruction.to_string(),
                    steps: ok_steps.clone(),
                    recorded_at: chrono::Utc::now().to_rfc3339(),
                    model: self.report.ai_calls.last().and_then(|c| c.model.clone()),
                    url_path: url_path(&start_url),
                    hits: 0,
                },
                replayed: false,
            })
        };
        (Ok(()), source, ok_steps, last_reason, record)
    }
}

/// フローを 1 回実行する。
pub async fn run_flow(opts: RunOptions, progress: ProgressFn) -> RunReport {
    let t0 = Instant::now();
    let flow = opts.flow.clone();
    let mut report = RunReport {
        id: opts.run_id.clone(),
        flow_id: flow.id.clone(),
        flow_title: flow.title.clone(),
        repo_root: opts.repo.display().to_string(),
        status: RunStatus::Running,
        started_at: chrono::Utc::now().to_rfc3339(),
        finished_at: None,
        duration_ms: 0,
        base_url: opts.base_url.clone(),
        strict_cache: opts.strict_cache,
        steps: flow
            .steps
            .iter()
            .enumerate()
            .map(|(i, s)| StepResult {
                index: i,
                keyword: s.kind.keyword().into(),
                label: s.note.clone().unwrap_or_else(|| s.kind.describe()),
                status: StepStatus::Pending,
                source: match s.kind {
                    StepKind::Act { .. } => StepSource::Ai,
                    StepKind::Assert { .. } => StepSource::AiJudge,
                    _ => StepSource::Deterministic,
                },
                duration_ms: 0,
                url: None,
                screenshot: None,
                error: None,
                resolved: vec![],
                ai_reason: None,
                harden_suggestion: vec![],
                line: s.line,
            })
            .collect(),
        cache: CacheStats::default(),
        ai_calls: vec![],
        console_errors: vec![],
        error: None,
        triage: None,
        flow_text: opts.flow_text.clone(),
    };
    let _ = std::fs::create_dir_all(&opts.run_dir);
    (opts.on_event)(RunEvent::RunStarted { run_id: opts.run_id.clone(), flow_id: flow.id.clone(), total_steps: flow.steps.len() });

    // 参照している環境変数が無いと途中で必ず落ちるので、ブラウザを起動する前に止める
    let missing = crate::secrets::missing_env(&flow, &opts.env);
    if !missing.is_empty() {
        let names = missing.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ");
        let msg = if is_ja() {
            format!("環境変数 {names} が未設定です。スタジオの 設定 › シークレット で値を登録するか、起動前に export してください")
        } else {
            format!("Environment variable(s) {names} not set. Add them in Studio under Settings › Secrets or export them before running")
        };
        return finish(report, &opts, RunStatus::Error, Some(msg), t0);
    }

    let driver = match Driver::spawn().await {
        Ok(d) => d,
        Err(e) => return finish(report, &opts, RunStatus::Error, Some(e.to_string()), t0),
    };
    if let Err(e) = driver
        .launch(&LaunchOptions { base_url: opts.base_url.clone(), headless: opts.headless, viewport: flow.viewport.clone(), locale: opts.locale.clone() })
        .await
    {
        driver.close().await;
        return finish(report, &opts, RunStatus::Error, Some(e.message), t0);
    }

    let cache = crate_load_cache(&opts.repo, &flow.id);
    let mut pending: Vec<PendingRecord> = Vec::new();
    let mut confirmed: Vec<PendingRecord> = Vec::new();
    let mut status = RunStatus::Passed;

    {
        let mut ctx = Ctx { opts: &opts, driver: &driver, report: &mut report, progress: progress.clone() };
        if let Some(start) = &flow.start
            && let Err(e) = ctx.perform(&Step::new(StepKind::Open { url: start.clone() })).await {
                status = RunStatus::Failed;
                ctx.report.error = Some(if is_ja() {
                    format!("start のページを開けません: {e}")
                } else {
                    format!("Failed to open `start` page: {e}")
                });
            }
        if status == RunStatus::Passed {
            for (i, step) in flow.steps.iter().enumerate() {
                if opts.cancel.load(Ordering::Relaxed) {
                    status = RunStatus::Cancelled;
                    break;
                }
                if opts.stop_after.is_some_and(|s| i > s) {
                    break;
                }
                let label = ctx.report.steps[i].label.clone();
                (opts.on_event)(RunEvent::StepStarted { run_id: opts.run_id.clone(), index: i, label });
                ctx.report.steps[i].status = StepStatus::Running;
                let st = Instant::now();
                let (res, source, resolved, reason, harden) = match &step.kind {
                    StepKind::Act { instruction } => {
                        let (res, src, steps, reason, rec) = ctx.run_act(i, instruction, &cache).await;
                        if let (Ok(()), Some(r)) = (&res, rec) {
                            pending.push(r);
                        }
                        (res, src, steps, reason, vec![])
                    }
                    StepKind::Assert { claim } => {
                        let ja = is_ja();
                        if opts.no_ai {
                            (
                                Err(tr(
                                    "AI 無しモードでは自然言語の assert を判定できません（Harden で expect に固定してください）",
                                    "Cannot judge natural-language assert in --no-ai mode (use Harden to convert to expect)",
                                )
                                .to_string()),
                                StepSource::AiJudge,
                                vec![],
                                None,
                                vec![],
                            )
                        } else {
                            let shot = ctx.shot_path(&format!("assert-{:02}.jpg", i + 1));
                            match driver.observe(Some(&shot)).await {
                                Err(e) => (Err(e.message), StepSource::AiJudge, vec![], None, vec![]),
                                Ok(obs) => {
                                    emit_log(&opts, "ai", if ja { format!("AI が判定中: {claim}") } else { format!("AI judging: {claim}") });
                                    let claim_i = {
                                        let env = ctx.env_lookup();
                                        interpolate(claim, &flow.vars, &env).unwrap_or_else(|_| claim.clone())
                                    };
                                    match judge_assert(&claim_i, &obs.url, &obs.title, &obs.aria, &shot, opts.judge_model.clone(), &progress).await {
                                        Ok(v) => {
                                            ctx.record_ai("assert", &v.response);
                                            let r = if v.pass {
                                                Ok(())
                                            } else if ja {
                                                Err(format!("主張が満たされていません: {}", v.reason))
                                            } else {
                                                Err(format!("Assertion failed: {}", v.reason))
                                            };
                                            let reason = if v.evidence.is_empty() {
                                                v.reason.clone()
                                            } else if ja {
                                                format!("{}（根拠: {}）", v.reason, v.evidence.join(" / "))
                                            } else {
                                                format!("{} (evidence: {})", v.reason, v.evidence.join(" / "))
                                            };
                                            (r, StepSource::AiJudge, vec![], Some(reason), v.harden)
                                        }
                                        Err(e) => (
                                            Err(if ja { format!("AI の判定に失敗しました: {e}") } else { format!("AI judgment failed: {e}") }),
                                            StepSource::AiJudge,
                                            vec![],
                                            None,
                                            vec![],
                                        ),
                                    }
                                }
                            }
                        }
                    }
                    StepKind::Screenshot { name } => {
                        let p = ctx.shot_path(&format!("{}.png", e2e_core::flow::slugify(name)));
                        (driver.screenshot(&p, true).await.map_err(|e| e.message), StepSource::Deterministic, vec![], None, vec![])
                    }
                    _ => (ctx.perform(step).await.map(|_| ()), StepSource::Deterministic, vec![], None, vec![]),
                };
                // ステップ後のスクリーンショット（タイムライン表示用）
                let shot_name = format!("step-{:02}.jpg", i + 1);
                let shot_ok = driver.screenshot(&ctx.shot_path(&shot_name), false).await.is_ok();
                let url = driver.observe(None).await.ok().map(|o| o.url);
                let r = &mut ctx.report.steps[i];
                r.duration_ms = st.elapsed().as_millis() as u64;
                r.source = source;
                r.resolved = resolved;
                r.ai_reason = reason;
                r.harden_suggestion = harden;
                r.url = url;
                r.screenshot = if shot_ok { Some(shot_name) } else { None };
                match res {
                    Ok(()) => {
                        r.status = StepStatus::Passed;
                        if step.kind.is_verification() {
                            // 検証が通った: それまでの act の記録を確認済みにする
                            confirmed.append(&mut pending);
                        }
                    }
                    Err(e) => {
                        r.status = StepStatus::Failed;
                        r.error = Some(e);
                        status = RunStatus::Failed;
                    }
                }
                let result = r.clone();
                (opts.on_event)(RunEvent::StepFinished { run_id: opts.run_id.clone(), result });
                if status != RunStatus::Passed {
                    break;
                }
            }
        }
        for r in ctx.report.steps.iter_mut() {
            if r.status == StepStatus::Pending {
                r.status = StepStatus::Skipped;
            }
        }
    }

    report.console_errors = driver.take_console().await;
    // 失敗時の画面をトリアージ用に残す
    if status == RunStatus::Failed
        && let Ok(obs) = driver.observe(None).await {
            let _ = std::fs::write(opts.run_dir.join("failure-aria.txt"), &obs.aria);
        }
    driver.close().await;

    // キャッシュの保存（確認済みの新規記録と、再生回数の更新）
    report.cache.not_saved = pending.iter().filter(|p| !p.replayed).count() as u32;
    if opts.write_cache && !opts.strict_cache && !confirmed.is_empty() {
        let mut c = crate_load_cache(&opts.repo, &flow.id);
        let mut changed = false;
        for rec in confirmed {
            // 再生しただけの記録は書かない（再生回数の更新は差分のノイズになる）
            if rec.replayed {
                continue;
            }
            report.cache.saved += 1;
            c.entries.insert(rec.key, rec.entry);
            changed = true;
        }
        if changed
            && let Err(e) = write_file(&opts.repo, &cache_rel_path(&flow.id), &c.to_pretty_json()) {
                emit_log(
                    &opts,
                    "warn",
                    if is_ja() { format!("キャッシュを保存できません: {e}") } else { format!("Failed to save cache: {e}") },
                );
            }
    }
    finish(report, &opts, status, None, t0)
}

fn crate_load_cache(repo: &Path, id: &str) -> FlowCache {
    e2e_core::workspace::load_cache(repo, id)
}

fn finish(mut report: RunReport, opts: &RunOptions, status: RunStatus, error: Option<String>, t0: Instant) -> RunReport {
    report.status = status;
    if error.is_some() {
        report.error = error;
        for r in report.steps.iter_mut() {
            if matches!(r.status, StepStatus::Pending | StepStatus::Running) {
                r.status = StepStatus::Skipped;
            }
        }
    }
    report.finished_at = Some(chrono::Utc::now().to_rfc3339());
    report.duration_ms = t0.elapsed().as_millis() as u64;
    let _ = save_report(&opts.run_dir, &report);
    (opts.on_event)(RunEvent::RunFinished { run_id: opts.run_id.clone(), status });
    report
}

pub fn save_report(run_dir: &Path, report: &RunReport) -> Result<()> {
    std::fs::create_dir_all(run_dir)?;
    std::fs::write(run_dir.join("report.json"), serde_json::to_string_pretty(report)?)?;
    Ok(())
}

pub fn load_report(run_dir: &Path) -> Result<RunReport> {
    let t = std::fs::read_to_string(run_dir.join("report.json"))?;
    serde_json::from_str(&t).map_err(|e| anyhow!(e))
}

/// リポジトリの実行履歴（新しい順）。
pub fn list_reports(runs_root: &Path, limit: usize) -> Vec<RunReport> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(runs_root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("report.json").exists())
        .collect();
    dirs.sort();
    dirs.reverse();
    dirs.into_iter().take(limit).filter_map(|d| load_report(&d).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use e2e_core::flow::Locator;

    #[test]
    fn interpolates_nested_fields() {
        let step = Step::new(StepKind::Fill { target: Locator { label: Some("${who}".into()), ..Default::default() }, value: "${env.PW}".into() });
        let mut vars = BTreeMap::new();
        vars.insert("who".into(), "Email".into());
        let env = |k: &str| if k == "PW" { Some("secret".into()) } else { None };
        let out = interpolate_step(&step, &vars, &env).unwrap();
        match out.kind {
            StepKind::Fill { target, value } => {
                assert_eq!(target.label.as_deref(), Some("Email"));
                assert_eq!(value, "secret");
            }
            _ => panic!(),
        }
        let missing = Step::new(StepKind::Open { url: "${nope}".into() });
        assert!(interpolate_step(&missing, &vars, &env).is_err());
    }

    #[test]
    fn url_path_extracts_path() {
        assert_eq!(url_path("http://localhost:3000/a/b?x=1#h").as_deref(), Some("/a/b"));
        assert_eq!(url_path("http://localhost:3000").as_deref(), Some("/"));
    }
}
