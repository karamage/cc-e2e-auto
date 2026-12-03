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
#[command(name = "cc-e2e-studio", version, about = "AI で E2E テストを作成・レビュー・実行する IDE（自然言語 × 決定論のハイブリッド）")]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// デスクトップアプリを起動（既定）
    Desktop { path: Option<PathBuf> },
    /// ローカル Web スタジオを起動
    Studio {
        path: Option<PathBuf>,
        #[arg(long, default_value_t = 4180)]
        port: u16,
        #[arg(long)]
        open: bool,
    },
    /// フローを実行する（失敗があれば終了コード 1）
    Run {
        path: Option<PathBuf>,
        /// 実行するフロー ID（省略時はすべて）
        #[arg(long = "flow", short = 'f')]
        flows: Vec<String>,
        /// キャッシュ欠落・不一致を失敗にし、AI に引き継がない（CI 用）
        #[arg(long)]
        strict: bool,
        /// AI を一切呼ばない（act の記録欠落・自然言語 assert は失敗）
        #[arg(long)]
        no_ai: bool,
        /// ブラウザを表示する
        #[arg(long)]
        headed: bool,
        /// 既に起動しているアプリの URL（省略時は config の baseURL か起動コマンド）
        #[arg(long)]
        base_url: Option<String>,
        /// 結果を JSON で出力
        #[arg(long)]
        json: bool,
        /// 確認済みの記録をキャッシュに書かない
        #[arg(long)]
        no_write_cache: bool,
    },
    /// フローを静的診断する（エラーがあれば終了コード 2）
    Check {
        path: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// フローを Playwright spec にエクスポートする
    Export {
        path: Option<PathBuf>,
        #[arg(long = "flow", short = 'f')]
        flows: Vec<String>,
        /// `.cc-e2e/export/` に書き込む（省略時は標準出力）
        #[arg(long)]
        write: bool,
    },
    /// AI でリポジトリを解析し `.cc-e2e/profile.json` を作る
    Analyze {
        path: Option<PathBuf>,
        #[arg(long)]
        model: Option<String>,
    },
    /// リポジトリを静的スキャンする（AI 不使用）
    Scan {
        path: Option<PathBuf>,
    },
    /// Playwright ランタイムを導入する
    Setup {
        #[arg(long)]
        chromium: bool,
    },
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,wry=warn,tao=warn".into()))
        .with_writer(std::io::stderr)
        .init();
    let cli = Cli::parse();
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
    let ws = load_workspace(&repo);
    let ids = if flows.is_empty() { list_flow_ids(&repo) } else { flows };
    if ids.is_empty() {
        bail!("{} にフローがありません（.cc-e2e/flows/*.yaml）", repo.display());
    }
    let mut server: Option<AppServer> = None;
    let base = match base_url.or(ws.config.base_url.clone()) {
        Some(u) => u.trim_end_matches('/').to_string(),
        None => {
            let start = effective_start(&ws).ok_or_else(|| anyhow::anyhow!("baseURL も起動コマンドも未設定です（--base-url か .cc-e2e/config.json の start を指定してください）"))?;
            eprintln!("▶ アプリを起動: {}", start.command);
            let s = AppServer::start(&repo, &start, Duration::from_secs(180)).await?;
            let u = s.base_url.clone();
            server = Some(s);
            u
        }
    };
    eprintln!("▶ baseURL: {base}{}", if strict { "（strict: モデル無しで再生）" } else { "" });
    let mut reports = Vec::new();
    let mut failed = 0;
    for id in &ids {
        let text = std::fs::read_to_string(repo.join(flow_rel_path(id)))?;
        let flow = match parse_flow(id, &text) {
            Ok(f) => f,
            Err(e) => {
                eprintln!("✗ {id}: パースエラー（行 {}）{}", e.line.map(|l| l.to_string()).unwrap_or("-".into()), e.message);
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
    } else {
        eprintln!("\n{} / {} フロー成功", ids.len() - failed, ids.len());
    }
    Ok(if failed > 0 { 1 } else { 0 })
}

fn cli_check(repo: PathBuf, json_out: bool) -> Result<()> {
    let ws = load_workspace(&repo);
    let mut has_error = false;
    if json_out {
        println!("{}", serde_json::to_string_pretty(&ws.flows)?);
    }
    for f in &ws.flows {
        if let Some(e) = &f.parse_error {
            has_error = true;
            if !json_out {
                println!("✗ {} — パースエラー（行 {}）: {}", f.rel_path, e.line.map(|l| l.to_string()).unwrap_or("-".into()), e.message);
            }
            continue;
        }
        let Some(h) = &f.health else { continue };
        if h.diagnostics.iter().any(|d| d.severity == Severity::Error) {
            has_error = true;
        }
        if !json_out {
            println!("{} {} — 決定論性 {}% / act {}（記録済み {}）/ assert {}", if h.diagnostics.iter().any(|d| d.severity == Severity::Error) { "✗" } else { "✓" }, f.rel_path, h.determinism, h.act_steps, h.act_cached, h.assert_steps);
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
            eprintln!("✓ {rel}（決定論化 {}%）", r.coverage);
        } else {
            println!("{}", r.code);
        }
    }
    Ok(())
}

async fn cli_analyze(repo: PathBuf, model: Option<String>) -> Result<()> {
    let scan = e2e_core::scan::scan_repo(&repo);
    eprintln!("▶ 静的スキャン: {} ファイル / {:?} / ルート {} 件", scan.file_count, scan.frameworks, scan.routes.len());
    let progress: e2e_runtime::ai::ProgressFn = Arc::new(|p| eprintln!("   · {}", p.text.lines().next().unwrap_or("")));
    let (profile, resp) = e2e_runtime::ai::analyze_repo(&repo, &scan, model, &progress).await?;
    e2e_core::sandbox::write_file(&repo, e2e_core::workspace::PROFILE_REL, &format!("{}\n", serde_json::to_string_pretty(&profile)?))?;
    eprintln!("✓ .cc-e2e/profile.json（画面 {} / ジャーニー {}）${:.3}", profile.screens.len(), profile.journeys.len(), resp.cost_usd.unwrap_or(0.0));
    Ok(())
}

/// Ctrl+C か SIGTERM を待つ（どちらでも起動したアプリを片付けてから終わる）。
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM を購読できません");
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
