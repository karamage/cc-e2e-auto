//! テスト対象アプリの起動・待機・停止。
//!
//! 起動コマンドはリポジトリで `sh -c` 実行し、環境変数 `PORT` を渡す。プロセスグループごと
//! 停止するので、`npm run dev` が生んだ子プロセス（vite など）も残らない。

use anyhow::{Context, Result, bail};
use e2e_core::i18n::is_ja;
use e2e_core::workspace::StartCommand;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppServerStatus {
    pub running: bool,
    pub base_url: Option<String>,
    pub command: Option<String>,
    pub pid: Option<u32>,
    /// 既に動いていたアプリに繋いだ（自分では起動していない）
    pub external: bool,
    pub logs: Vec<String>,
}

pub struct AppServer {
    child: Option<Child>,
    pub base_url: String,
    pub command: String,
    pub external: bool,
    logs: Arc<Mutex<VecDeque<String>>>,
}

const MAX_LOG_LINES: usize = 400;

/// 空いているポートを OS に選ばせる。
pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(4300)
}

/// HTTP で応答があるか（ステータス 5xx 未満なら起動済みとみなす）。
pub async fn http_ready(base_url: &str, path: &str) -> bool {
    let Some((host, port, prefix)) = split_url(base_url) else { return false };
    let target = format!("{}{}", prefix.trim_end_matches('/'), if path.starts_with('/') { path.to_string() } else { format!("/{path}") });
    let fut = async {
        let mut stream = TcpStream::connect((host.as_str(), port)).await.ok()?;
        let req = format!("GET {target} HTTP/1.0\r\nHost: {host}:{port}\r\nUser-Agent: cc-e2e-studio\r\n\r\n");
        stream.write_all(req.as_bytes()).await.ok()?;
        let mut buf = [0u8; 64];
        let n = stream.read(&mut buf).await.ok()?;
        let head = String::from_utf8_lossy(&buf[..n]).to_string();
        let code: u16 = head.split_whitespace().nth(1)?.parse().ok()?;
        Some(code < 500)
    };
    tokio::time::timeout(Duration::from_secs(3), fut).await.ok().flatten().unwrap_or(false)
}

fn split_url(url: &str) -> Option<(String, u16, String)> {
    let (scheme, rest) = url.split_once("://")?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], rest[i..].to_string()),
        None => (rest, String::new()),
    };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h.to_string(), p.parse().ok()?),
        None => (hostport.to_string(), if scheme == "https" { 443 } else { 80 }),
    };
    let host = if host == "localhost" { "127.0.0.1".to_string() } else { host };
    Some((host, port, path))
}

impl AppServer {
    /// 既に動いているアプリに繋ぐ（起動しない）。
    pub fn external(base_url: &str) -> Self {
        Self {
            child: None,
            base_url: base_url.trim_end_matches('/').to_string(),
            command: String::new(),
            external: true,
            logs: Arc::new(Mutex::new(VecDeque::new())),
        }
    }

    pub async fn start(repo: &Path, start: &StartCommand, timeout: Duration) -> Result<Self> {
        let has_var = |s: &str| s.contains("$PORT") || s.contains("${PORT}");
        // AI の提案は `env: { PORT: "$PORT" }` の形になることもあるので、env の値も見る
        let uses_port_var = has_var(&start.command) || start.env.values().any(|v| has_var(v));
        let port = if uses_port_var { free_port() } else { start.port.unwrap_or(3000) };
        let base_url = format!("http://localhost:{port}");
        if !uses_port_var && http_ready(&base_url, &start.ready_path).await {
            // 固定ポートで既に動いているなら、それを使う（二重起動でポート競合させない）
            let mut s = Self::external(&base_url);
            s.command = start.command.clone();
            return Ok(s);
        }
        let cwd = match &start.cwd {
            Some(c) => repo.join(c),
            None => repo.to_path_buf(),
        };
        let mut cmd = Command::new("sh");
        cmd.arg("-c")
            .arg(&start.command)
            .current_dir(&cwd)
            .env("PORT", port.to_string())
            .env("BROWSER", "none")
            .env("FORCE_COLOR", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (k, v) in &start.env {
            cmd.env(k, v.replace("${PORT}", &port.to_string()).replace("$PORT", &port.to_string()));
        }
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd.spawn().with_context(|| {
            if is_ja() {
                format!("起動コマンドを実行できません: {}", start.command)
            } else {
                format!("Failed to start command: {}", start.command)
            }
        })?;
        let logs = Arc::new(Mutex::new(VecDeque::new()));
        for pipe in [child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)].into_iter().flatten() {
            let logs = logs.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(pipe).lines();
                while let Ok(Some(l)) = lines.next_line().await {
                    let mut g = logs.lock().await;
                    if g.len() >= MAX_LOG_LINES {
                        g.pop_front();
                    }
                    g.push_back(l);
                }
            });
        }
        let mut server = Self { child: Some(child), base_url: base_url.clone(), command: start.command.clone(), external: false, logs };
        let t0 = Instant::now();
        loop {
            if http_ready(&base_url, &start.ready_path).await {
                return Ok(server);
            }
            if let Some(c) = server.child.as_mut()
                && let Ok(Some(status)) = c.try_wait() {
                    let tail = server.log_tail(30).await.join("\n");
                    if is_ja() {
                        bail!("アプリが起動中に終了しました（{status}）。\n{tail}");
                    } else {
                        bail!("App exited during startup ({status}).\n{tail}");
                    }
                }
            if t0.elapsed() > timeout {
                let tail = server.log_tail(30).await.join("\n");
                server.stop().await;
                if is_ja() {
                    bail!("アプリが {} 秒以内に {}{} で応答しませんでした。\n{tail}", timeout.as_secs(), base_url, start.ready_path);
                } else {
                    bail!("App did not respond at {}{} within {}s.\n{tail}", base_url, start.ready_path, timeout.as_secs());
                }
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }

    pub async fn log_tail(&self, n: usize) -> Vec<String> {
        let g = self.logs.lock().await;
        g.iter().rev().take(n).rev().cloned().collect()
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref().and_then(|c| c.id())
    }

    pub async fn is_alive(&mut self) -> bool {
        match self.child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => true,
        }
    }

    pub async fn status(&mut self) -> AppServerStatus {
        let alive = self.is_alive().await;
        AppServerStatus {
            running: alive,
            base_url: Some(self.base_url.clone()),
            command: Some(self.command.clone()).filter(|c| !c.is_empty()),
            pid: self.pid(),
            external: self.external,
            logs: self.log_tail(200).await,
        }
    }

    /// プロセスグループごと停止する（SIGTERM → 3 秒待って SIGKILL）。
    pub async fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).status().await;
                if tokio::time::timeout(Duration::from_secs(3), child.wait()).await.is_ok() {
                    return;
                }
                let _ = Command::new("kill").args(["-KILL", &format!("-{pid}")]).status().await;
            }
            let _ = child.kill().await;
        }
    }
}

impl Drop for AppServer {
    fn drop(&mut self) {
        // 非同期で止められない場面（パニックなど）でもプロセスグループを残さない
        #[cfg(unix)]
        if let Some(child) = self.child.as_ref()
            && let Some(pid) = child.id() {
                let _ = std::process::Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
            }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_urls() {
        assert_eq!(split_url("http://localhost:5173"), Some(("127.0.0.1".into(), 5173, String::new())));
        assert_eq!(split_url("https://example.com/app"), Some(("example.com".into(), 443, "/app".into())));
    }

    #[tokio::test]
    async fn starts_and_stops_a_server() {
        let dir = tempfile::tempdir().unwrap();
        let start = StartCommand {
            command: "exec python3 -m http.server $PORT --bind 127.0.0.1".into(),
            port: None,
            ready_path: "/".into(),
            env: Default::default(),
            cwd: None,
        };
        let Ok(mut s) = AppServer::start(dir.path(), &start, Duration::from_secs(20)).await else {
            return; // python3 が無い環境ではスキップ
        };
        assert!(http_ready(&s.base_url, "/").await);
        let url = s.base_url.clone();
        s.stop().await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!http_ready(&url, "/").await);
    }

    #[tokio::test]
    async fn expands_port_in_env_values() {
        // `env: { PORT: "$PORT" }` 形式でも空きポートが渡ること
        let dir = tempfile::tempdir().unwrap();
        let mut env = std::collections::BTreeMap::new();
        env.insert("PORT".to_string(), "$PORT".to_string());
        let start = StartCommand {
            command: "exec python3 -m http.server \"$PORT\" --bind 127.0.0.1".replace("\"$PORT\"", "$(printenv PORT)"),
            port: Some(5179),
            ready_path: "/".into(),
            env,
            cwd: None,
        };
        let Ok(mut s) = AppServer::start(dir.path(), &start, Duration::from_secs(20)).await else {
            return;
        };
        assert!(!s.base_url.ends_with(":5179"));
        assert!(http_ready(&s.base_url, "/").await);
        s.stop().await;
    }
}
