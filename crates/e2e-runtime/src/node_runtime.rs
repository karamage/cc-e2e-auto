//! Playwright ドライバのランタイム準備（Node・playwright パッケージ・ブラウザ）。
//!
//! 対象リポジトリに Playwright が無くても動くよう、ツールのホームに専用の
//! `node_modules` を作る。ドライバ本体（driver.mjs）はバイナリに埋め込み、起動のたびに書き出す。

use crate::home::runtime_dir;
use anyhow::{Context, Result, bail};
use e2e_core::i18n::{is_ja, tr};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tokio::process::Command;

pub const DRIVER_JS: &str = include_str!("../../../driver/driver.mjs");
pub const PLAYWRIGHT_VERSION: &str = "1.65.2";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeStatus {
    pub node: Option<String>,
    pub npm: bool,
    pub playwright_installed: bool,
    pub playwright_version: Option<String>,
    pub chromium_installed: bool,
    pub chrome_available: bool,
    pub runtime_dir: String,
    pub ready: bool,
    pub hint: Option<String>,
}

async fn cmd_out(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().await.ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        None
    }
}

fn playwright_pkg_version() -> Option<String> {
    let p = runtime_dir().join("node_modules/playwright/package.json");
    let text = std::fs::read_to_string(p).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("version").and_then(|v| v.as_str()).map(String::from)
}

fn chromium_installed() -> bool {
    let base = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH")
        .map(PathBuf::from)
        .or_else(|| dirs::cache_dir().map(|c| c.join("ms-playwright")));
    base.and_then(|b| std::fs::read_dir(b).ok())
        .map(|rd| rd.flatten().any(|e| e.file_name().to_string_lossy().starts_with("chromium")))
        .unwrap_or(false)
}

fn chrome_available() -> bool {
    if cfg!(target_os = "macos") {
        std::path::Path::new("/Applications/Google Chrome.app").exists()
    } else {
        which("google-chrome").is_some() || which("google-chrome-stable").is_some()
    }
}

fn which(bin: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths).map(|p| p.join(bin)).find(|p| p.is_file())
    })
}

pub async fn runtime_status() -> RuntimeStatus {
    let node = cmd_out("node", &["--version"]).await;
    let npm = cmd_out("npm", &["--version"]).await.is_some();
    let pv = playwright_pkg_version();
    let chromium = chromium_installed();
    let chrome = chrome_available();
    let ready = node.is_some() && pv.is_some() && (chromium || chrome);
    let hint = if node.is_none() {
        Some(tr("Node.js が見つかりません。Node 18 以上をインストールしてください", "Node.js not found. Please install Node 18 or later").into())
    } else if pv.is_none() {
        Some(tr("Playwright ランタイムが未導入です。「ランタイムを準備」を実行してください", "Playwright runtime is not installed. Run \"Install Playwright\"").into())
    } else if !(chromium || chrome) {
        Some(tr("ブラウザがありません。「Chromium を導入」を実行するか Google Chrome を入れてください", "No browser found. Run \"Install Chromium\" or install Google Chrome").into())
    } else {
        None
    };
    RuntimeStatus {
        node,
        npm,
        playwright_installed: pv.is_some(),
        playwright_version: pv,
        chromium_installed: chromium,
        chrome_available: chrome,
        runtime_dir: runtime_dir().display().to_string(),
        ready,
        hint,
    }
}

/// ランタイムを準備する（package.json の作成と npm install）。
pub async fn install_runtime(with_chromium: bool) -> Result<String> {
    let dir = runtime_dir();
    std::fs::create_dir_all(&dir)?;
    let pkg = serde_json::json!({
        "name": "cc-e2e-runtime",
        "private": true,
        "type": "module",
        "dependencies": { "playwright": PLAYWRIGHT_VERSION }
    });
    std::fs::write(dir.join("package.json"), serde_json::to_string_pretty(&pkg)?)?;
    let mut log = String::new();
    if playwright_pkg_version().is_none() {
        let out = Command::new("npm")
            .args(["install", "--no-audit", "--no-fund", "--loglevel=error"])
            .current_dir(&dir)
            .output()
            .await
            .with_context(|| tr("npm を起動できません", "Failed to start `npm`"))?;
        log.push_str(&String::from_utf8_lossy(&out.stdout));
        log.push_str(&String::from_utf8_lossy(&out.stderr));
        if !out.status.success() {
            if is_ja() {
                bail!("npm install に失敗しました:\n{log}");
            } else {
                bail!("npm install failed:\n{log}");
            }
        }
    }
    if with_chromium {
        let out = Command::new("node")
            .args(["node_modules/playwright/cli.js", "install", "chromium"])
            .current_dir(&dir)
            .output()
            .await
            .with_context(|| tr("playwright install を起動できません", "Failed to start `playwright install`"))?;
        log.push_str(&String::from_utf8_lossy(&out.stdout));
        log.push_str(&String::from_utf8_lossy(&out.stderr));
        if !out.status.success() {
            if is_ja() {
                bail!("Chromium の導入に失敗しました:\n{log}");
            } else {
                bail!("Failed to install Chromium:\n{log}");
            }
        }
    }
    Ok(log)
}

/// ドライバスクリプトを書き出し、そのパスを返す。
pub fn ensure_driver_script() -> Result<PathBuf> {
    let dir = runtime_dir();
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("driver.mjs");
    let current = std::fs::read_to_string(&path).ok();
    if current.as_deref() != Some(DRIVER_JS) {
        std::fs::write(&path, DRIVER_JS)?;
    }
    if playwright_pkg_version().is_none() {
        bail!("{}", tr(
            "Playwright ランタイムが未導入です（`cc-e2e-studio setup` か UI の「ランタイムを準備」を実行してください）",
            "Playwright runtime is not installed (run `cc-e2e-studio setup` or click \"Install Playwright\" in Settings)"
        ));
    }
    Ok(path)
}
