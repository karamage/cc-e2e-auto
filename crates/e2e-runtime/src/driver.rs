//! Playwright ドライバ（Node 子プロセス）との JSON Lines RPC クライアント。

use crate::node_runtime::ensure_driver_script;
use anyhow::{Context, Result, anyhow, bail};
use e2e_core::flow::{Locator, Step, Viewport};
use e2e_core::i18n::{current_lang, is_ja, tr};
use e2e_core::report::ConsoleEntry;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Mutex, oneshot};

/// ドライバが返したエラー（コード付き）。`not_found` / `assertion_failed` はテスト失敗として扱う。
#[derive(Debug, Clone)]
pub struct DriverError {
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for DriverError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for DriverError {}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Observation {
    pub url: String,
    pub title: String,
    pub aria: String,
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, DriverError>>>>>;

pub struct Driver {
    child: Child,
    stdin: Mutex<ChildStdin>,
    pending: Pending,
    next_id: AtomicU64,
    console: Arc<Mutex<Vec<ConsoleEntry>>>,
}

#[derive(Debug, Clone)]
pub struct LaunchOptions {
    pub base_url: String,
    pub headless: bool,
    pub viewport: Option<Viewport>,
    pub locale: Option<String>,
}

impl Driver {
    pub async fn spawn() -> Result<Self> {
        let script = ensure_driver_script()?;
        let runtime = script.parent().map(Path::to_path_buf).unwrap_or_default();
        let mut child = Command::new("node")
            .arg(&script)
            .current_dir(&runtime)
            .env("CC_E2E_LANG", current_lang().code())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| tr("node を起動できません（Node.js がインストールされているか確認してください）", "Failed to start `node` (check that Node.js is installed)"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("{}", tr("stdout を取得できません", "Failed to open stdout")))?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("{}", tr("stdin を取得できません", "Failed to open stdin")))?;
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let console = Arc::new(Mutex::new(Vec::new()));
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();

        {
            let pending = pending.clone();
            let console = console.clone();
            tokio::spawn(async move {
                let mut ready_tx = Some(ready_tx);
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                    if let Some(ev) = v.get("event").and_then(|e| e.as_str()) {
                        match ev {
                            "ready" => {
                                if let Some(tx) = ready_tx.take() {
                                    let _ = tx.send(Ok(()));
                                }
                            }
                            "fatal" => {
                                if let Some(tx) = ready_tx.take() {
                                    let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string();
                                    let _ = tx.send(Err(msg));
                                }
                            }
                            "console" => {
                                console.lock().await.push(ConsoleEntry {
                                    level: v.get("level").and_then(|x| x.as_str()).unwrap_or("").into(),
                                    text: v.get("text").and_then(|x| x.as_str()).unwrap_or("").into(),
                                });
                            }
                            _ => {}
                        }
                        continue;
                    }
                    let Some(id) = v.get("id").and_then(|i| i.as_u64()) else { continue };
                    let tx = pending.lock().await.remove(&id);
                    if let Some(tx) = tx {
                        let res = if let Some(err) = v.get("error") {
                            Err(DriverError {
                                code: err.get("code").and_then(|c| c.as_str()).unwrap_or("error").into(),
                                message: err.get("message").and_then(|c| c.as_str()).unwrap_or("").into(),
                            })
                        } else {
                            Ok(v.get("result").cloned().unwrap_or(Value::Null))
                        };
                        let _ = tx.send(res);
                    }
                }
                // ドライバが落ちたら待っている要求をすべて失敗させる
                for (_, tx) in pending.lock().await.drain() {
                    let _ = tx.send(Err(DriverError { code: "driver_exited".into(), message: tr("ドライバが終了しました", "Driver exited").into() }));
                }
            });
        }
        let stderr = child.stderr.take();
        if let Some(stderr) = stderr {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    tracing::debug!(target: "driver", "{line}");
                }
            });
        }
        match tokio::time::timeout(Duration::from_secs(20), ready_rx).await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(msg))) => {
                if is_ja() {
                    bail!("ドライバの起動に失敗しました: {msg}");
                } else {
                    bail!("Driver failed to start: {msg}");
                }
            }
            _ => bail!("{}", tr("ドライバが応答しません（node と playwright を確認してください）", "Driver did not respond (check Node.js and Playwright)")),
        }
        Ok(Self { child, stdin: Mutex::new(stdin), pending, next_id: AtomicU64::new(1), console })
    }

    async fn call(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, DriverError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        let line = format!("{}\n", json!({ "id": id, "method": method, "params": params }));
        {
            let mut stdin = self.stdin.lock().await;
            if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                self.pending.lock().await.remove(&id);
                return Err(DriverError { code: "driver_exited".into(), message: tr("ドライバに書き込めません", "Cannot write to driver").into() });
            }
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err(DriverError { code: "driver_exited".into(), message: tr("ドライバが終了しました", "Driver exited").into() }),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                let msg = if is_ja() {
                    format!("ドライバの `{method}` が {}s で応答しません", timeout.as_secs())
                } else {
                    format!("Driver method `{method}` timed out after {}s", timeout.as_secs())
                };
                Err(DriverError { code: "timeout".into(), message: msg })
            }
        }
    }

    pub async fn launch(&self, opts: &LaunchOptions) -> Result<String, DriverError> {
        let v = self
            .call(
                "launch",
                json!({ "baseUrl": opts.base_url, "headless": opts.headless, "viewport": opts.viewport, "locale": opts.locale }),
                Duration::from_secs(60),
            )
            .await?;
        Ok(v.get("browser").and_then(|b| b.as_str()).unwrap_or("").to_string())
    }

    /// 決定論的ステップを実行する（変数は展開済みのものを渡す）。
    pub async fn perform(&self, step: &Step, timeout_ms: u64) -> Result<String, DriverError> {
        let v = self
            .call("perform", json!({ "step": step, "timeout": timeout_ms }), Duration::from_millis(timeout_ms.max(30_000) + 15_000))
            .await?;
        Ok(v.get("url").and_then(|u| u.as_str()).unwrap_or("").to_string())
    }

    pub async fn probe(&self, locator: &Locator, timeout_ms: u64) -> bool {
        self.call("probe", json!({ "locator": locator, "timeout": timeout_ms }), Duration::from_millis(timeout_ms + 10_000))
            .await
            .ok()
            .and_then(|v| v.get("found").and_then(|f| f.as_bool()))
            .unwrap_or(false)
    }

    pub async fn observe(&self, screenshot: Option<&Path>) -> Result<Observation, DriverError> {
        let v = self
            .call("observe", json!({ "screenshot": screenshot.map(|p| p.display().to_string()) }), Duration::from_secs(30))
            .await?;
        serde_json::from_value(v).map_err(|e| DriverError { code: "protocol".into(), message: e.to_string() })
    }

    pub async fn screenshot(&self, path: &Path, full_page: bool) -> Result<(), DriverError> {
        self.call("screenshot", json!({ "path": path.display().to_string(), "fullPage": full_page }), Duration::from_secs(30))
            .await
            .map(|_| ())
    }

    pub async fn take_console(&self) -> Vec<ConsoleEntry> {
        std::mem::take(&mut *self.console.lock().await)
    }

    pub async fn close(mut self) {
        let _ = self.call("close", json!({}), Duration::from_secs(10)).await;
        let _ = tokio::time::timeout(Duration::from_secs(5), self.child.wait()).await;
        let _ = self.child.kill().await;
    }
}
