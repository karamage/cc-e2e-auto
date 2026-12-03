//! リポジトリごとのシークレット（`${env.NAME}` に渡す値）。
//!
//! 対象リポジトリには書かず、ツールホームの `secrets/<repo-key>.json` に権限 600 で置く。
//! 実行時は「シークレット → プロセスの環境変数」の順に解決する。

use crate::home::{home_dir, repo_key};
use anyhow::{Context, Result};
use e2e_core::flow::{Flow, referenced_vars, step_templates};
use e2e_core::i18n::tr;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub fn secrets_path(repo: &Path) -> PathBuf {
    home_dir().join("secrets").join(format!("{}.json", repo_key(repo)))
}

pub fn load_secrets(repo: &Path) -> BTreeMap<String, String> {
    std::fs::read_to_string(secrets_path(repo)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn save_secrets(repo: &Path, values: &BTreeMap<String, String>) -> Result<()> {
    let path = secrets_path(repo);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(values)?).with_context(|| tr("シークレットを書けません", "Failed to write secrets"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

/// フローが参照する `${env.NAME}` の名前。
pub fn referenced_env(flow: &Flow) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut scan = |t: &str| {
        for name in referenced_vars(t) {
            if let Some(n) = name.strip_prefix("env.") {
                out.insert(n.to_string());
            }
        }
    };
    if let Some(s) = &flow.start {
        scan(s);
    }
    for v in flow.vars.values() {
        scan(v);
    }
    for step in &flow.steps {
        for t in step_templates(step) {
            scan(t);
        }
    }
    out
}

/// 実行に渡す環境（シークレットのみ。未設定の名前はプロセス環境から引く）。
pub fn run_env(repo: &Path) -> BTreeMap<String, String> {
    load_secrets(repo)
}

/// フローが参照するのに、シークレットにもプロセス環境にも無い名前。
pub fn missing_env(flow: &Flow, env: &BTreeMap<String, String>) -> Vec<String> {
    referenced_env(flow).into_iter().filter(|n| !env.contains_key(n) && std::env::var(n).is_err()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use e2e_core::flow::parse_flow;

    #[test]
    fn finds_env_references() {
        let f = parse_flow("x", "title: x\nvars:\n  who: ${env.USER_A}\nsteps:\n  - open: /\n  - fill: { label: pw, value: \"${env.PW}\" }\n  - expect: { text: ok }\n").unwrap();
        let names: Vec<_> = referenced_env(&f).into_iter().collect();
        assert_eq!(names, vec!["PW".to_string(), "USER_A".to_string()]);
        let mut env = BTreeMap::new();
        env.insert("PW".to_string(), "x".to_string());
        let missing = missing_env(&f, &env);
        assert!(missing.contains(&"USER_A".to_string()) || std::env::var("USER_A").is_ok());
        assert!(!missing.contains(&"PW".to_string()));
    }
}
