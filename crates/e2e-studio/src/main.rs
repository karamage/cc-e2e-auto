//! CC E2E Studio — エントリポイント。
//!
//! - 既定 / `desktop`: macOS ネイティブデスクトップアプリ（WKWebView + ローカルサーバー）
//! - `studio`: ローカル Web スタジオ（http://127.0.0.1:4180）
//! - `run`: ヘッドレス実行（CI では `--strict` でモデル無しに再生）
//! - `check`: フローの静的診断
//! - `export`: Playwright spec へのエクスポート
//! - `analyze` / `scan`: AI 解析・静的スキャン
//! - `setup`: Playwright ランタイムの導入

mod desktop;
mod jobs;
mod server;
mod state;

use anyhow::{Result, bail};
use clap::{Parser, Subcommand};
use e2e_core::flow::parse_flow;
use e2e_core::i18n::{Lang, apply_lang_pref, is_ja, set_lang};
use e2e_core::lint::Severity;
use e2e_core::report::{RunEvent, RunStatus, StepSource, StepStatus};
use e2e_core::workspace::{effective_start, flow_rel_path, list_flow_ids, load_cache, load_workspace};
use e2e_runtime::app_server::AppServer;
use e2e_runtime::runner::{RunOptions, run_flow};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::net::TcpListener;

pub static IS_DESKTOP: AtomicBool = AtomicBool::new(false);

#[derive(Parser)]
#[command(name = "cc-e2e-studio", version, about = "Local-first AI-native IDE for E2E testing (hybrid natural language + deterministic replay)")]
struct Cli {
    /// Display & AI output language (auto / en / ja; overrides CC_E2E_LANG and saved preference)
    #[arg(long, global = true, value_name = "LANG")]
    lang: Option<String>,
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Launch the desktop app (default)
    Desktop { path: Option<PathBuf> },
    /// Start the local web studio
    Studio {
        path: Option<PathBuf>,
        #[arg(long, default_value_t = 4180)]
        port: u16,
        #[arg(long)]
        open: bool,
    },
    /// Run flows (exits with code 1 on failure)
    Run {
        path: Option<PathBuf>,
        /// Flow IDs to run (all flows if omitted)
        #[arg(long = "flow", short = 'f')]
        flows: Vec<String>,
        /// Fail on cache miss/mismatch without handing off to AI (for CI)
        #[arg(long)]
        strict: bool,
        /// Never call AI (fail on uncached act or natural-language assert)
        #[arg(long)]
        no_ai: bool,
        /// Show browser window
        #[arg(long)]
        headed: bool,
        /// URL of an already running app (overrides config baseURL / start command)
        #[arg(long)]
        base_url: Option<String>,
        /// Output JSON report
        #[arg(long)]
        json: bool,
        /// Do not write verified recordings to cache
        #[arg(long)]
        no_write_cache: bool,
    },
    /// Lint flows statically (exits with code 2 on errors)
    Check {
        path: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// Export flows to Playwright specs
    Export {
        path: Option<PathBuf>,
        #[arg(long = "flow", short = 'f')]
        flows: Vec<String>,
        /// Write to `.cc-e2e/export/` (stdout if omitted)
        #[arg(long)]
        write: bool,
    },
    /// Analyze repository with AI and write `.cc-e2e/profile.json`
    Analyze {
        path: Option<PathBuf>,
        #[arg(long)]
        model: Option<String>,
    },
    /// Statically scan repository (no AI)
    Scan {
        path: Option<PathBuf>,
    },
    /// Install Playwright runtime
    Setup {
        #[arg(long)]
        chromium: bool,
    },
}

fn init_language(cli_lang: Option<&str>) {
    if let Some(raw) = cli_lang {
        if raw.trim().eq_ignore_ascii_case("auto") {
            apply_lang_pref(None);
            return;
        }
        if let Some(l) = Lang::parse(raw) {
            set_lang(l);
            return;
        }
    }
    if let Ok(env_lang) = std::env::var("CC_E2E_LANG")
        && let Some(l) = Lang::parse(&env_lang) {
            set_lang(l);
            return;
        }
    let prefs = state::load_preferences();
    apply_lang_pref(prefs.lang);
}

fn main() -> Result<()> {
    // Finder から起動した .app でも node / claude を見つけられるように、スレッドを立てる前に PATH を補う
    e2e_runtime::shell_env::ensure_user_path();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,wry=warn,tao=warn".into()))
        .with_writer(std::io::stderr)
        .init();
    let cli = Cli::parse();
    init_language(cli.lang.as_deref());
    match cli.command {
        None => run_desktop(None),
        Some(Commands::Desktop { path }) => run_desktop(path),
        Some(Commands::Studio { path, port, open }) => tokio::runtime::Runtime::new()?.block_on(run_studio(path, port, open)),
        Some(Commands::Run { path, flows, strict, no_ai, headed, base_url, json, no_write_cache }) => {
            let code = tokio::runtime::Runtime::new()?.block_on(cli_run(repo_path(path), flows, strict, no_ai, headed, base_url, json, !no_write_cache))?;
            std::process::exit(code);
        }
        Some(Commands::Check { path, json }) => cli_check(repo_path(path), json),
        Some(Commands::Export { path, flows, write }) => cli_export(repo_path(path), flows, write),
        Some(Commands::Analyze { path, model }) => tokio::runtime::Runtime::new()?.block_on(cli_analyze(repo_path(path), model)),
        Some(Commands::Scan { path }) => {
            let scan = e2e_core::scan::scan_repo(&repo_path(path));
            println!("{}", serde_json::to_string_pretty(&scan)?);
            Ok(())
        }
        Some(Commands::Setup { chromium }) => tokio::runtime::Runtime::new()?.block_on(async {
            let log = e2e_runtime::node_runtime::install_runtime(chromium).await?;
            println!("{log}");
            let st = e2e_runtime::node_runtime::runtime_status().await;
            println!("{}", serde_json::to_string_pretty(&st)?);
            Ok(())
        }),
    }
}

fn repo_path(p: Option<PathBuf>) -> PathBuf {
    let p = p.unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    p.canonicalize().unwrap_or(p)
}

fn run_desktop(path: Option<PathBuf>) -> Result<()> {
    IS_DESKTOP.store(true, Ordering::Relaxed);
    let initial = path.map(|p| p.canonicalize().unwrap_or(p));
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async move {
            let st = state::StudioState::new(initial);
            let app = server::build_router(st.clone());
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind loopback");
            let url = format!("http://127.0.0.1:{}", listener.local_addr().expect("addr").port());
            let _ = tx.send((url, tokio::runtime::Handle::current(), st));
            let _ = axum::serve(listener, app).await;
        });
    });
    let (url, handle, st) = rx.recv()?;
    desktop::launch(&url, handle, st)
}

async fn run_studio(path: Option<PathBuf>, port: u16, open: bool) -> Result<()> {
    let initial = path.map(|p| p.canonicalize().unwrap_or(p));
    let st = state::StudioState::new(initial);
    let app = server::build_router(st.clone());
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await?;
    let url = format!("http://127.0.0.1:{port}");
    println!("CC E2E Studio: {url}");
    if open {
        let _ = open::that(&url);
    }
    let st2 = st.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            st2.stop_all_servers().await;
            // WebSocket が開いたままだと graceful shutdown が終わらないので、片付け後はすぐ終了する
            std::process::exit(0);
        })
        .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn cli_run(repo: PathBuf, flows: Vec<String>, strict: bool, no_ai: bool, headed: bool, base_url: Option<String>, json_out: bool, write_cache: bool) -> Result<i32> {
    let ja = is_ja();
    let ws = load_workspace(&repo);
    let ids = if flows.is_empty() { list_flow_ids(&repo) } else { flows };
    if ids.is_empty() {
        if ja {
            bail!("{} にフローがありません（.cc-e2e/flows/*.yaml）", repo.display());
        } else {
            bail!("No flows found in {} (.cc-e2e/flows/*.yaml)", repo.display());
        }
    }
    let mut server: Option<AppServer> = None;
    let base = match base_url.or(ws.config.base_url.clone()) {
        Some(u) => u.trim_end_matches('/').to_string(),
        None => {
            let start = effective_start(&ws).ok_or_else(|| {
                if ja {
                    anyhow::anyhow!("baseURL も起動コマンドも未設定です（--base-url か .cc-e2e/config.json の start を指定してください）")
                } else {
                    anyhow::anyhow!("Neither baseURL nor start command is configured (pass --base-url or set `start` in .cc-e2e/config.json)")
                }
            })?;
            if ja {
                eprintln!("▶ アプリを起動: {}", start.command);
            } else {
                eprintln!("▶ Starting app: {}", start.command);
            }
            let s = AppServer::start(&repo, &start, Duration::from_secs(180)).await?;
            let u = s.base_url.clone();
            server = Some(s);
            u
        }
    };
    let strict_suffix = if strict {
        if ja { "（strict: モデル無しで再生）" } else { " (strict: model-free replay)" }
    } else {
        ""
    };
    eprintln!("▶ baseURL: {base}{strict_suffix}");
    let mut reports = Vec::new();
    let mut failed = 0;
    for id in &ids {
        let text = std::fs::read_to_string(repo.join(flow_rel_path(id)))?;
        let flow = match parse_flow(id, &text) {
            Ok(f) => f,
            Err(e) => {
                let line = e.line.map(|l| l.to_string()).unwrap_or("-".into());
                if ja {
                    eprintln!("✗ {id}: パースエラー（行 {line}）{}", e.message);
                } else {
                    eprintln!("✗ {id}: parse error (line {line}): {}", e.message);
                }
                failed += 1;
                continue;
            }
        };
        let run_id = format!("{}-cli-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"), &uuid::Uuid::new_v4().to_string()[..6]);
        let run_dir = e2e_runtime::home::runs_dir(&repo).join(&run_id);
        let quiet = json_out;
        let on_event: e2e_runtime::runner::EventFn = Arc::new(move |ev| {
            if quiet {
                return;
            }
            match ev {
                RunEvent::StepFinished { result, .. } => {
                    let mark = match result.status {
                        StepStatus::Passed => "✓",
                        StepStatus::Failed => "✗",
                        _ => "·",
                    };
                    let src = match result.source {
                        StepSource::Deterministic => "",
                        StepSource::Replayed => " [cache]",
                        StepSource::Ai => " [ai]",
                        StepSource::HandedOff => " [handed off]",
                        StepSource::AiJudge => " [ai judge]",
                    };
                    eprintln!("   {mark} {:>2}. {}{src} ({} ms)", result.index + 1, result.label, result.duration_ms);
                    if let Some(e) = result.error {
                        eprintln!("        {e}");
                    }
                }
                RunEvent::Log { level, message, .. } if level == "warn" => eprintln!("      ⚠ {message}"),
                _ => {}
            }
        });
        if !json_out {
            eprintln!("\n● {} ({id})", flow.title);
        }
        let cfg = &ws.config;
        let model = cfg.act_model.clone().or(Some(jobs::DEFAULT_RUNTIME_MODEL.into()));
        let report = run_flow(
            RunOptions {
                run_id,
                repo: repo.clone(),
                flow,
                flow_text: text,
                base_url: base.clone(),
                run_dir,
                headless: !headed,
                strict_cache: strict,
                no_ai,
                write_cache,
                act_model: model.clone(),
                judge_model: model,
                step_timeout_ms: cfg.step_timeout_ms,
                max_act_rounds: cfg.max_act_rounds,
                locale: cfg.locale.clone(),
                env: e2e_runtime::secrets::run_env(&repo),
                cancel: Arc::new(AtomicBool::new(false)),
                on_event,
                stop_after: None,
            },
            e2e_runtime::ai::noop_progress(),
        )
        .await;
        if report.status != RunStatus::Passed {
            failed += 1;
        }
        if !json_out {
            let c = &report.cache;
            eprintln!(
                "  → {:?} {} ms | Cache {} replayed · {} handed off · {} missed · {} saved | AI {} calls ${:.3}",
                report.status, report.duration_ms, c.replayed, c.handed_off, c.missed, c.saved, report.ai_calls.len(), report.total_cost()
            );
            if let Some(e) = &report.error {
                eprintln!("  {e}");
            }
        }
        reports.push(report);
    }
    if let Some(mut s) = server {
        s.stop().await;
    }
    if json_out {
        println!("{}", serde_json::to_string_pretty(&reports)?);
    } else if ja {
        eprintln!("\n{} / {} フロー成功", ids.len() - failed, ids.len());
    } else {
        eprintln!("\n{} / {} flows passed", ids.len() - failed, ids.len());
    }
    Ok(if failed > 0 { 1 } else { 0 })
}

fn cli_check(repo: PathBuf, json_out: bool) -> Result<()> {
    let ja = is_ja();
    let ws = load_workspace(&repo);
    let mut has_error = false;
    if json_out {
        println!("{}", serde_json::to_string_pretty(&ws.flows)?);
    }
    for f in &ws.flows {
        if let Some(e) = &f.parse_error {
            has_error = true;
            if !json_out {
                let line = e.line.map(|l| l.to_string()).unwrap_or("-".into());
                if ja {
                    println!("✗ {} — パースエラー（行 {line}）: {}", f.rel_path, e.message);
                } else {
                    println!("✗ {} — parse error (line {line}): {}", f.rel_path, e.message);
                }
            }
            continue;
        }
        let Some(h) = &f.health else { continue };
        let err = h.diagnostics.iter().any(|d| d.severity == Severity::Error);
        if err {
            has_error = true;
        }
        if !json_out {
            let mark = if err { "✗" } else { "✓" };
            if ja {
                println!("{mark} {} — 決定論性 {}% / act {}（記録済み {}）/ assert {}", f.rel_path, h.determinism, h.act_steps, h.act_cached, h.assert_steps);
            } else {
                println!("{mark} {} — determinism {}% / act {} (cached {}) / assert {}", f.rel_path, h.determinism, h.act_steps, h.act_cached, h.assert_steps);
            }
            for d in &h.diagnostics {
                println!("   [{:?}] {}{} {}", d.severity, d.code, d.line.map(|l| format!(" L{l}")).unwrap_or_default(), d.message);
            }
        }
    }
    if has_error {
        std::process::exit(2);
    }
    Ok(())
}

fn cli_export(repo: PathBuf, flows: Vec<String>, write: bool) -> Result<()> {
    let ja = is_ja();
    let ids = if flows.is_empty() { list_flow_ids(&repo) } else { flows };
    for id in ids {
        let text = std::fs::read_to_string(repo.join(flow_rel_path(&id)))?;
        let flow = parse_flow(&id, &text).map_err(|e| anyhow::anyhow!("{id}: {}", e.message))?;
        let r = e2e_core::export::export_playwright(&flow, &load_cache(&repo, &id));
        for w in &r.warnings {
            eprintln!("⚠ {id}: {w}");
        }
        if write {
            let rel = e2e_core::workspace::export_rel_path(&id);
            e2e_core::sandbox::write_file(&repo, &rel, &r.code)?;
            if ja {
                eprintln!("✓ {rel}（決定論化 {}%）", r.coverage);
            } else {
                eprintln!("✓ {rel} (deterministic {}%)", r.coverage);
            }
        } else {
            println!("{}", r.code);
        }
    }
    Ok(())
}

async fn cli_analyze(repo: PathBuf, model: Option<String>) -> Result<()> {
    let ja = is_ja();
    let scan = e2e_core::scan::scan_repo(&repo);
    if ja {
        eprintln!("▶ 静的スキャン: {} ファイル / {:?} / ルート {} 件", scan.file_count, scan.frameworks, scan.routes.len());
    } else {
        eprintln!("▶ Static scan: {} files / {:?} / {} routes", scan.file_count, scan.frameworks, scan.routes.len());
    }
    let progress: e2e_runtime::ai::ProgressFn = Arc::new(|p| eprintln!("   · {}", p.text.lines().next().unwrap_or("")));
    let (profile, resp) = e2e_runtime::ai::analyze_repo(&repo, &scan, model, &progress).await?;
    e2e_core::sandbox::write_file(&repo, e2e_core::workspace::PROFILE_REL, &format!("{}\n", serde_json::to_string_pretty(&profile)?))?;
    if ja {
        eprintln!("✓ .cc-e2e/profile.json（画面 {} / ジャーニー {}）${:.3}", profile.screens.len(), profile.journeys.len(), resp.cost_usd.unwrap_or(0.0));
    } else {
        eprintln!("✓ .cc-e2e/profile.json ({} screens / {} journeys) ${:.3}", profile.screens.len(), profile.journeys.len(), resp.cost_usd.unwrap_or(0.0));
    }
    Ok(())
}

/// Ctrl+C か SIGTERM を待つ（どちらでも起動したアプリを片付けてから終わる）。
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("failed to listen for SIGTERM");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
