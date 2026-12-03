//! ツール自身の状態置き場（対象リポジトリには書かないもの）。
//!
//! 既定は `~/Library/Application Support/CC E2E Studio/`。`CC_E2E_HOME` で上書きできる。
//! - `repos.json`      登録済みリポジトリ
//! - `runs/<repo-key>/<run-id>/` 実行レポートとスクリーンショット
//! - `snapshots/<repo-key>/`     変更適用前のスナップショット
//! - `runtime/`        Playwright ドライバのランタイム（node_modules）

use sha2_lite::short_hash;
use std::path::{Path, PathBuf};

pub fn home_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("CC_E2E_HOME") {
        return PathBuf::from(dir);
    }
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("CC E2E Studio")
}

/// リポジトリパスから衝突しにくいディレクトリ名を作る（`<name>-<hash>`）。
pub fn repo_key(repo: &Path) -> String {
    let name = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "repo".into());
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    format!("{safe}-{}", short_hash(&repo.display().to_string()))
}

pub fn runs_dir(repo: &Path) -> PathBuf {
    home_dir().join("runs").join(repo_key(repo))
}

pub fn snapshots_dir(repo: &Path) -> PathBuf {
    home_dir().join("snapshots").join(repo_key(repo))
}

pub fn runtime_dir() -> PathBuf {
    home_dir().join("runtime")
}

mod sha2_lite {
    /// 依存を増やさないための簡易ハッシュ（FNV-1a 64bit）。衝突回避用途のみ。
    pub fn short_hash(s: &str) -> String {
        let mut h: u64 = 0xcbf29ce484222325;
        for b in s.as_bytes() {
            h ^= *b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("{:08x}", (h >> 32) as u32 ^ (h as u32))
    }
}
