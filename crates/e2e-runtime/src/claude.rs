//! `claude -p --output-format stream-json` の隔離実行器。
//!
//! セキュリティ境界（cc-harness-studio / ai-i18n-auto と同じ方針）:
//! - `Write` / `Edit` / `Bash` は絶対に許可しない。読み取り専用ツール（`Read,Grep,Glob`）か、ツール無し。
//! - `--restricted` でユーザー・プロジェクトの settings / hook を無視し、対象 repo から権限を広げさせない。
//! - `--strict-mcp-config` で MCP サーバーを読み込まない。
//! - `LOCKDOWN_SETTINGS` で `.env`・秘密鍵などの読み取りを拒否する。
//! - 出力は `--json-schema` の構造化 JSON で受け取り、ファイル変更はツール側が差分承認後に行う。

use anyhow::{Context, Result, anyhow, bail};
use e2e_core::i18n::{is_ja, tr};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

pub const LOCKDOWN_SETTINGS: &str = r#"{"permissions":{"deny":["Read(//**/.env)","Read(//**/.env.*)","Read(//**/*.pem)","Read(//**/*.key)","Read(//**/*.p12)","Read(//**/id_rsa*)","Read(//**/id_ed25519*)","Read(//**/.aws/**)","Read(//**/.ssh/**)","Read(//**/.npmrc)","Read(//**/.netrc)","Read(//**/credentials*)","Read(//**/secrets*)","Read(//**/CLAUDE.local.md)"]}}"#;

/// 許可するツールの組み合わせ。書き込み系は列挙すらできない。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolScope {
    /// ツール無し（プロンプトだけで判断）
    None,
    /// `Read` のみ（スクリーンショット画像の読み取り用）
    ReadOnlyImages,
    /// `Read,Grep,Glob`（リポジトリ解析用）
    ReadOnlyRepo,
}

impl ToolScope {
    pub fn tools(self) -> &'static str {
        match self {
            ToolScope::None => "",
            ToolScope::ReadOnlyImages => "Read",
            ToolScope::ReadOnlyRepo => "Read,Grep,Glob",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ClaudeRequest {
    pub purpose: String,
    pub prompt: String,
    pub schema: &'static str,
    pub tools: ToolScope,
    /// 読ませるディレクトリ（`--add-dir`）
    pub add_dirs: Vec<PathBuf>,
    /// 作業ディレクトリ（None なら空の一時ディレクトリ）
    pub cwd: Option<PathBuf>,
    pub model: Option<String>,
    pub timeout: Duration,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudeResponse {
    pub value: Value,
    pub model: Option<String>,
    pub cost_usd: Option<f64>,
    pub duration_ms: u64,
    pub num_turns: Option<u64>,
}

/// 実行中の進捗（UI のライブログ用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudeProgress {
    /// tool_use / thought / init
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudePreflight {
    pub available: bool,
    pub version: Option<String>,
}

pub async fn preflight() -> ClaudePreflight {
    match Command::new("claude").arg("--version").output().await {
        Ok(o) if o.status.success() => ClaudePreflight {
            available: true,
            version: Some(String::from_utf8_lossy(&o.stdout).trim().to_string()),
        },
        _ => ClaudePreflight { available: false, version: None },
    }
}

/// 読み取り専用の引数列を作る。プロンプトは引数長の上限を避けて stdin で渡す。
pub fn build_args(req: &ClaudeRequest) -> Vec<String> {
    let tools = req.tools.tools();
    let mut args: Vec<String> = vec![
        "-p".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--verbose".into(),
        "--restricted".into(),
        "--strict-mcp-config".into(),
        "--tools".into(),
        tools.into(),
        "--permission-mode".into(),
        "dontAsk".into(),
        "--settings".into(),
        LOCKDOWN_SETTINGS.into(),
        "--no-session-persistence".into(),
        "--json-schema".into(),
        req.schema.into(),
    ];
    if !tools.is_empty() {
        args.push("--allowedTools".into());
        args.push(tools.into());
    }
    for d in &req.add_dirs {
        args.push("--add-dir".into());
        args.push(d.display().to_string());
    }
    if let Some(m) = req.model.as_deref().filter(|m| !m.trim().is_empty()) {
        args.push("--model".into());
        args.push(m.trim().into());
    }
    args
}

/// stream-json の 1 行から進捗を取り出す。
fn progress_of(v: &Value) -> Option<ClaudeProgress> {
    match v.get("type").and_then(|t| t.as_str())? {
        "system" if v.get("subtype").and_then(|s| s.as_str()) == Some("init") => Some(ClaudeProgress {
            kind: "init".into(),
            text: format!("model: {}", v.get("model").and_then(|m| m.as_str()).unwrap_or("?")),
        }),
        "assistant" => {
            let content = v.get("message")?.get("content")?.as_array()?;
            for item in content {
                match item.get("type").and_then(|t| t.as_str()) {
                    Some("tool_use") => {
                        let name = item.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                        if name == "StructuredOutput" {
                            return Some(ClaudeProgress { kind: "result".into(), text: tr("結果を出力", "Outputting result").into() });
                        }
                        let input = item.get("input").cloned().unwrap_or(Value::Null);
                        let hint = input
                            .get("file_path")
                            .or_else(|| input.get("pattern"))
                            .or_else(|| input.get("path"))
                            .and_then(|x| x.as_str())
                            .map(String::from)
                            .unwrap_or_else(|| input.to_string().chars().take(120).collect());
                        return Some(ClaudeProgress { kind: "tool_use".into(), text: format!("{name}: {hint}") });
                    }
                    Some("text") => {
                        let t = item.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
                        if !t.is_empty() {
                            return Some(ClaudeProgress { kind: "thought".into(), text: t.chars().take(400).collect() });
                        }
                    }
                    _ => {}
                }
            }
            None
        }
        _ => None,
    }
}

/// `claude -p` を実行し、構造化出力を返す。`on_progress` で途中経過を受け取れる。
pub async fn run_claude(
    req: &ClaudeRequest,
    mut on_progress: impl FnMut(ClaudeProgress) + Send,
) -> Result<ClaudeResponse> {
    let args = build_args(req);
    let tmp;
    let cwd: &Path = match &req.cwd {
        Some(c) => c,
        None => {
            tmp = tempfile::tempdir()?;
            tmp.path()
        }
    };
    let t0 = Instant::now();
    let mut child = Command::new("claude")
        .args(&args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| tr("`claude` CLI を起動できません（インストールとログイン状態を確認してください）", "Failed to start `claude` CLI (check installation and login status)"))?;
    {
        let mut stdin = child.stdin.take().ok_or_else(|| anyhow!("{}", tr("stdin を取得できません", "Failed to open stdin")))?;
        stdin.write_all(req.prompt.as_bytes()).await?;
        stdin.shutdown().await?;
    }
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("{}", tr("stdout を取得できません", "Failed to open stdout")))?;
    let stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(se) = stderr {
            let mut lines = BufReader::new(se).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                if buf.len() < 4000 {
                    buf.push_str(&l);
                    buf.push('\n');
                }
            }
        }
        buf
    });

    let mut model = None;
    let mut result: Option<Value> = None;
    let read = async {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
            if v.get("type").and_then(|t| t.as_str()) == Some("system")
                && v.get("subtype").and_then(|s| s.as_str()) == Some("init")
            {
                model = v.get("model").and_then(|m| m.as_str()).map(String::from);
            }
            if let Some(p) = progress_of(&v) {
                on_progress(p);
            }
            if v.get("type").and_then(|t| t.as_str()) == Some("result") {
                result = Some(v);
            }
        }
    };
    if tokio::time::timeout(req.timeout, read).await.is_err() {
        let _ = child.kill().await;
        if is_ja() {
            bail!("claude（{}）が {} 秒で終わらなかったため中断しました", req.purpose, req.timeout.as_secs());
        } else {
            bail!("claude ({}) timed out after {}s and was aborted", req.purpose, req.timeout.as_secs());
        }
    }
    let status = child.wait().await?;
    let stderr_text = stderr_task.await.unwrap_or_default();
    let duration_ms = t0.elapsed().as_millis() as u64;

    let Some(res) = result else {
        if is_ja() {
            bail!(
                "claude（{}）の出力に結果がありません（終了コード {:?}）\n{}",
                req.purpose,
                status.code(),
                stderr_text.trim()
            );
        } else {
            bail!(
                "claude ({}) produced no result (exit code {:?})\n{}",
                req.purpose,
                status.code(),
                stderr_text.trim()
            );
        }
    };
    if res.get("is_error").and_then(|e| e.as_bool()) == Some(true) {
        let msg: String = res.get("result").and_then(|r| r.as_str()).unwrap_or("").chars().take(800).collect();
        if is_ja() {
            bail!("claude（{}）がエラーで終了しました: {msg}", req.purpose);
        } else {
            bail!("claude ({}) exited with error: {msg}", req.purpose);
        }
    }
    let value = match res.get("structured_output") {
        Some(v) if !v.is_null() => v.clone(),
        _ => {
            let text = res.get("result").and_then(|r| r.as_str()).unwrap_or("");
            extract_json(text).ok_or_else(|| {
                if is_ja() {
                    anyhow!("claude（{}）の出力を JSON として読めません", req.purpose)
                } else {
                    anyhow!("Failed to parse JSON from claude ({}) output", req.purpose)
                }
            })?
        }
    };
    Ok(ClaudeResponse {
        value,
        model,
        cost_usd: res.get("total_cost_usd").and_then(|c| c.as_f64()),
        duration_ms,
        num_turns: res.get("num_turns").and_then(|n| n.as_u64()),
    })
}

/// テキストから最初の JSON オブジェクトを取り出す（コードフェンス付きでも可）。
pub fn extract_json(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    serde_json::from_str(&text[start..=end]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_never_grant_write_tools() {
        for scope in [ToolScope::None, ToolScope::ReadOnlyImages, ToolScope::ReadOnlyRepo] {
            let req = ClaudeRequest {
                purpose: "t".into(),
                prompt: "p".into(),
                schema: "{}",
                tools: scope,
                add_dirs: vec![PathBuf::from("/repo")],
                cwd: None,
                model: Some("sonnet".into()),
                timeout: Duration::from_secs(1),
            };
            let args = build_args(&req);
            let joined = args.join(" ");
            assert!(joined.contains("--restricted"));
            assert!(joined.contains("--strict-mcp-config"));
            assert!(joined.contains("--permission-mode dontAsk"));
            let non_settings: Vec<_> = args.iter().filter(|a| *a != LOCKDOWN_SETTINGS).collect();
            for banned in ["Write", "Edit", "Bash", "WebFetch", "NotebookEdit"] {
                assert!(!non_settings.iter().any(|a| a.contains(banned)), "{banned} in {joined}");
            }
        }
    }

    #[test]
    fn extracts_fenced_json() {
        let v = extract_json("```json\n{\"a\":1}\n```").unwrap();
        assert_eq!(v["a"], 1);
    }
}
