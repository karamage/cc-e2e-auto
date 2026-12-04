//! GUI 起動時の PATH 補正。
//!
//! Finder / Dock から起動した .app は launchd の最小 PATH（`/usr/bin:/bin:/usr/sbin:/sbin`）で動くため、
//! Homebrew・nvm・volta などで入れた `node` / `npm` / `claude` が見つからない。
//! ユーザーのログインシェルから PATH を読み取り、よく使われる場所と合わせて補う。

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MARKER: &str = "__CC_E2E_PATH__";

fn on_path(path: &OsString, bin: &str) -> bool {
    std::env::split_paths(path).any(|p| p.join(bin).is_file())
}

/// ログインシェル（対話モード）で PATH を出力させる。rc ファイルの雑音はマーカーで切り出す。
fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
    let script = format!("printf '{MARKER}%s{MARKER}' \"$PATH\"");
    let mut child = Command::new(&shell)
        .args(["-ilc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let start = text.find(MARKER)? + MARKER.len();
    let end = start + text[start..].find(MARKER)?;
    Some(text[start..end].to_string())
}

fn fallback_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin"].iter().map(PathBuf::from).collect();
    if let Some(home) = dirs::home_dir() {
        for d in [".volta/bin", ".local/bin", ".bun/bin", ".asdf/shims", ".local/share/mise/shims", ".nodenv/shims"] {
            dirs.push(home.join(d));
        }
        // nvm: 既定バージョン（無ければ最新）の bin
        if let Ok(rd) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut vs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
            vs.sort();
            if let Some(v) = vs.last() {
                dirs.push(v.join("bin"));
            }
        }
    }
    dirs
}

/// `node` か `claude` が PATH に無いとき、ログインシェルの PATH とよく使われる場所を補う。
///
/// `std::env::set_var` を使うため、スレッドを立てる前（main の先頭）で呼ぶこと。
pub fn ensure_user_path() {
    let current = std::env::var_os("PATH").unwrap_or_default();
    if on_path(&current, "node") && on_path(&current, "claude") {
        return;
    }
    let mut merged: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !merged.contains(&p) {
            merged.push(p);
        }
    };
    if let Some(shell_path) = login_shell_path() {
        std::env::split_paths(&shell_path).for_each(&mut push);
    }
    std::env::split_paths(&current).for_each(&mut push);
    fallback_dirs().into_iter().filter(|d| d.is_dir()).for_each(&mut push);
    if let Ok(joined) = std::env::join_paths(merged) {
        // SAFETY: main の先頭、他スレッドが存在しない時点で呼ばれる前提。
        unsafe { std::env::set_var("PATH", joined) };
    }
}
