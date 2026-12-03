//! 対象リポジトリへの書き込み境界。
//!
//! - 書き込めるのは `.cc-e2e/**` だけ（フロー・キャッシュ・プロファイル・エクスポート）。
//! - `..`・絶対パス・シンボリックリンク経由の脱出・秘密ファイル名を拒否する。
//! - すべての変更は `TransactionPlan`（ユニファイド Diff）として提示してから適用する。
//! - 適用時は変更前の内容をスナップショットとして保存し、1 クリックで戻せる。

use crate::i18n::is_ja;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use similar::TextDiff;
use std::path::{Component, Path, PathBuf};

pub const WORKSPACE_DIR: &str = ".cc-e2e";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileOperation {
    Create,
    Update,
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChange {
    pub rel_path: String,
    pub operation: FileOperation,
    pub before: Option<String>,
    pub after: Option<String>,
    pub diff: String,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionPlan {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub changes: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub files: Vec<SnapshotFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotFile {
    pub rel_path: String,
    /// 変更前の内容（None は「存在しなかった」）
    pub before: Option<String>,
}

const SECRET_NAMES: &[&str] = &[".env", "id_rsa", "id_ed25519", "credentials", ".npmrc", ".netrc"];

/// 書き込みを許すパスか（相対パス・`.cc-e2e/` 配下・秘密ファイル名でない）。
pub fn is_allowed_path(rel: &str) -> bool {
    let p = Path::new(rel);
    if p.is_absolute() || rel.contains('\\') {
        return false;
    }
    let mut comps = p.components();
    match comps.next() {
        Some(Component::Normal(first)) if first == WORKSPACE_DIR => {}
        _ => return false,
    }
    let mut depth = 0;
    for c in comps {
        match c {
            Component::Normal(name) => {
                depth += 1;
                let n = name.to_string_lossy().to_lowercase();
                if SECRET_NAMES.iter().any(|s| n == *s || n.starts_with(&format!("{s}.")))
                    || n.ends_with(".pem")
                    || n.ends_with(".key")
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    depth > 0
}

/// 実パスを解決し、シンボリックリンクでリポジトリ外へ出ないことを確かめる。
pub fn resolve_safe(repo_root: &Path, rel: &str) -> Result<PathBuf> {
    let ja = is_ja();
    if !is_allowed_path(rel) {
        if ja {
            bail!("書き込みが許可されていないパスです: {rel}（`.cc-e2e/` 配下のみ書き込めます）");
        } else {
            bail!("Write path not allowed: {rel} (only paths under `.cc-e2e/` are writable)");
        }
    }
    let root = repo_root.canonicalize().with_context(|| {
        if ja {
            format!("{} を開けません", repo_root.display())
        } else {
            format!("Cannot open {}", repo_root.display())
        }
    })?;
    let target = root.join(rel);
    // 既存の祖先ディレクトリをたどって実パスを確かめる
    let mut probe = target.clone();
    while !probe.exists() {
        match probe.parent() {
            Some(p) => probe = p.to_path_buf(),
            None => break,
        }
    }
    let real = probe.canonicalize()?;
    if !real.starts_with(&root) {
        if ja {
            bail!("リポジトリ外を指すパスです（シンボリックリンク経由の脱出）: {rel}");
        } else {
            bail!("Path escapes repository root via symlink: {rel}");
        }
    }
    if target.is_symlink() {
        if ja {
            bail!("シンボリックリンクには書き込めません: {rel}");
        } else {
            bail!("Cannot write to symlink: {rel}");
        }
    }
    Ok(target)
}

pub fn unified_diff(path: &str, before: &str, after: &str) -> (String, usize, usize) {
    let diff = TextDiff::from_lines(before, after);
    let mut adds = 0;
    let mut dels = 0;
    for change in diff.iter_all_changes() {
        match change.tag() {
            similar::ChangeTag::Insert => adds += 1,
            similar::ChangeTag::Delete => dels += 1,
            _ => {}
        }
    }
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{path}"), &format!("b/{path}"))
        .to_string();
    (text, adds, dels)
}

/// 書き込み候補（相対パス → 新しい内容。None は削除）から差分付きの計画を作る。
pub fn build_plan(
    repo_root: &Path,
    title: impl Into<String>,
    summary: impl Into<String>,
    writes: Vec<(String, Option<String>)>,
) -> Result<TransactionPlan> {
    let mut changes = Vec::new();
    for (rel, after) in writes {
        let path = resolve_safe(repo_root, &rel)?;
        let before = std::fs::read_to_string(&path).ok();
        let operation = match (&before, &after) {
            (None, Some(_)) => FileOperation::Create,
            (Some(_), Some(_)) => FileOperation::Update,
            (Some(_), None) => FileOperation::Delete,
            (None, None) => continue,
        };
        if before == after {
            continue;
        }
        let (diff, additions, deletions) = unified_diff(
            &rel,
            before.as_deref().unwrap_or(""),
            after.as_deref().unwrap_or(""),
        );
        changes.push(FileChange { rel_path: rel, operation, before, after, diff, additions, deletions });
    }
    Ok(TransactionPlan {
        id: uuid::Uuid::new_v4().to_string(),
        title: title.into(),
        summary: summary.into(),
        changes,
    })
}

/// 計画を適用する。`snapshot_dir` に変更前の内容を保存してから書き込む。
pub fn apply_plan(repo_root: &Path, plan: &TransactionPlan, snapshot_dir: Option<&Path>) -> Result<Snapshot> {
    let mut files = Vec::new();
    // 先にすべてのパスを検証し、途中で失敗して半端に書かれる状態を避ける
    let mut resolved = Vec::new();
    for ch in &plan.changes {
        let p = resolve_safe(repo_root, &ch.rel_path)?;
        let current = std::fs::read_to_string(&p).ok();
        if current != ch.before {
            if is_ja() {
                bail!("{} が計画の作成後に変更されています。差分を作り直してから適用してください", ch.rel_path);
            } else {
                bail!("{} changed after this plan was created. Regenerate the diff before applying", ch.rel_path);
            }
        }
        resolved.push((p, ch));
    }
    for (p, ch) in resolved {
        files.push(SnapshotFile { rel_path: ch.rel_path.clone(), before: ch.before.clone() });
        match &ch.after {
            Some(content) => {
                if let Some(parent) = p.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                // 一時ファイルに書いてから rename し、書きかけのファイルを残さない
                let tmp = p.with_extension("cc-e2e-tmp");
                std::fs::write(&tmp, content)?;
                std::fs::rename(&tmp, &p)?;
            }
            None => {
                if p.exists() {
                    std::fs::remove_file(&p)?;
                }
            }
        }
    }
    let snap = Snapshot {
        id: format!("{}-{}", chrono::Utc::now().format("%Y%m%d%H%M%S"), &plan.id[..8]),
        title: plan.title.clone(),
        created_at: chrono::Utc::now().to_rfc3339(),
        files,
    };
    if let Some(dir) = snapshot_dir {
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join(format!("{}.json", snap.id)), serde_json::to_string_pretty(&snap)?)?;
    }
    Ok(snap)
}

/// 直接書き込み（キャッシュの自動保存など、レビュー不要な機械生成物用）。境界検査は同じ。
pub fn write_file(repo_root: &Path, rel: &str, content: &str) -> Result<()> {
    let p = resolve_safe(repo_root, rel)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = p.with_extension("cc-e2e-tmp");
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, &p)?;
    Ok(())
}

pub fn list_snapshots(dir: &Path) -> Vec<Snapshot> {
    let mut out: Vec<Snapshot> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|t| serde_json::from_str(&t).ok())
        .collect();
    out.sort_by(|a: &Snapshot, b| b.created_at.cmp(&a.created_at));
    out
}

pub fn rollback(repo_root: &Path, snap: &Snapshot) -> Result<()> {
    for f in &snap.files {
        let p = resolve_safe(repo_root, &f.rel_path)?;
        match &f.before {
            Some(c) => {
                if let Some(parent) = p.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(&p, c)?;
            }
            None => {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_blocks_escape_and_secrets() {
        assert!(is_allowed_path(".cc-e2e/flows/login.yaml"));
        assert!(!is_allowed_path(".cc-e2e"));
        assert!(!is_allowed_path("src/main.rs"));
        assert!(!is_allowed_path(".cc-e2e/../src/main.rs"));
        assert!(!is_allowed_path("/etc/passwd"));
        assert!(!is_allowed_path(".cc-e2e/.env"));
        assert!(!is_allowed_path(".cc-e2e/keys/server.pem"));
    }

    #[test]
    fn plan_apply_and_rollback() {
        let dir = tempfile::tempdir().unwrap();
        let snaps = dir.path().join("snaps");
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let plan = build_plan(&repo, "t", "s", vec![(".cc-e2e/flows/a.yaml".into(), Some("x\n".into()))]).unwrap();
        assert_eq!(plan.changes[0].operation, FileOperation::Create);
        let snap = apply_plan(&repo, &plan, Some(&snaps)).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join(".cc-e2e/flows/a.yaml")).unwrap(), "x\n");
        rollback(&repo, &snap).unwrap();
        assert!(!repo.join(".cc-e2e/flows/a.yaml").exists());
        assert_eq!(list_snapshots(&snaps).len(), 1);
    }

    #[test]
    fn stale_plan_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        let plan = build_plan(repo, "t", "s", vec![(".cc-e2e/a.yaml".into(), Some("x".into()))]).unwrap();
        write_file(repo, ".cc-e2e/a.yaml", "other").unwrap();
        assert!(apply_plan(repo, &plan, None).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_escape_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join(".cc-e2e")).unwrap();
        assert!(resolve_safe(dir.path(), ".cc-e2e/a.yaml").is_err());
    }
}
