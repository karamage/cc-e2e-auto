//! 対象リポジトリの `.cc-e2e/` ワークスペース（フロー・キャッシュ・設定・AI 解析結果）。
//!
//! ```text
//! .cc-e2e/
//!   config.json          起動コマンド・baseURL・既定モデルなどの実行設定
//!   profile.json         AI によるアプリ解析結果（画面・ジャーニー・認証）
//!   flows/<id>.yaml      テストフロー（自然言語＋決定論のハイブリッド）
//!   cache/<id>.json      act のリプレイ記録
//!   export/<id>.spec.ts  Playwright へのエクスポート（CI 用・任意）
//! ```

use crate::cache::{CacheEntry, FlowCache};
use crate::flow::{Flow, ParseIssue, parse_flow};
use crate::lint::{FlowHealth, lint_flow};
use crate::sandbox::WORKSPACE_DIR;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct StartCommand {
    /// 例: `npm run dev -- --port $PORT`
    pub command: String,
    /// 待ち受けポート。`$PORT` に渡す
    #[serde(default)]
    pub port: Option<u16>,
    /// 起動完了を待つパス
    #[serde(default = "default_ready_path")]
    pub ready_path: String,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// リポジトリルートからの相対ディレクトリ（モノレポ用）
    #[serde(default)]
    pub cwd: Option<String>,
}

fn default_ready_path() -> String {
    "/".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProjectConfig {
    /// 既に起動しているアプリに繋ぐ場合の URL（あれば起動コマンドより優先）
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub start: Option<StartCommand>,
    #[serde(default = "default_true")]
    pub headless: bool,
    /// act の解決に使うモデル（sonnet / haiku / opus など。空なら claude の既定）
    #[serde(default)]
    pub act_model: Option<String>,
    /// 作成・レビュー・解析に使うモデル
    #[serde(default)]
    pub author_model: Option<String>,
    #[serde(default = "default_timeout")]
    pub step_timeout_ms: u64,
    /// AI が 1 つの act で試行できる最大ラウンド数
    #[serde(default = "default_rounds")]
    pub max_act_rounds: u32,
    #[serde(default)]
    pub locale: Option<String>,
}

fn default_true() -> bool {
    true
}
fn default_timeout() -> u64 {
    10_000
}
fn default_rounds() -> u32 {
    4
}

impl Default for ProjectConfig {
    fn default() -> Self {
        Self {
            base_url: None,
            start: None,
            headless: true,
            act_model: None,
            author_model: None,
            step_timeout_ms: default_timeout(),
            max_act_rounds: default_rounds(),
            locale: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ScreenInfo {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub purpose: String,
    /// 根拠となるソースファイル
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct Journey {
    pub id: String,
    pub title: String,
    /// high / medium / low
    #[serde(default)]
    pub priority: String,
    #[serde(default)]
    pub rationale: String,
    #[serde(default)]
    pub outline: Vec<String>,
    /// このジャーニーを実装したフロー ID（あればカバー済み）
    #[serde(default)]
    pub covered_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct AuthInfo {
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub notes: String,
}

/// AI によるアプリ解析結果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct AppProfile {
    pub summary: String,
    #[serde(default)]
    pub framework: String,
    #[serde(default)]
    pub start: Option<StartCommand>,
    #[serde(default)]
    pub auth: AuthInfo,
    #[serde(default)]
    pub screens: Vec<ScreenInfo>,
    #[serde(default)]
    pub journeys: Vec<Journey>,
    #[serde(default)]
    pub test_data_notes: String,
    #[serde(default)]
    pub risks: Vec<String>,
    #[serde(default)]
    pub generated_at: String,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepCacheInfo {
    pub key: String,
    pub entry: CacheEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowEntry {
    pub id: String,
    pub rel_path: String,
    pub text: String,
    pub flow: Option<Flow>,
    pub parse_error: Option<ParseIssue>,
    pub health: Option<FlowHealth>,
    pub cached_entries: usize,
    /// キャッシュ済みの act ステップ番号（0 始まり）
    #[serde(default)]
    pub cached_steps: Vec<usize>,
    /// キャッシュ済み act ステップのキーと記録詳細（ステップ番号 → 詳細）
    #[serde(default)]
    pub cached_step_details: BTreeMap<usize, StepCacheInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub repo_root: String,
    pub repo_name: String,
    pub initialized: bool,
    pub config: ProjectConfig,
    pub profile: Option<AppProfile>,
    pub flows: Vec<FlowEntry>,
}

pub fn flow_rel_path(id: &str) -> String {
    format!("{WORKSPACE_DIR}/flows/{id}.yaml")
}
pub fn cache_rel_path(id: &str) -> String {
    format!("{WORKSPACE_DIR}/cache/{id}.json")
}
pub fn export_rel_path(id: &str) -> String {
    format!("{WORKSPACE_DIR}/export/{id}.spec.ts")
}
pub const CONFIG_REL: &str = ".cc-e2e/config.json";
pub const PROFILE_REL: &str = ".cc-e2e/profile.json";

pub fn load_config(repo: &Path) -> ProjectConfig {
    std::fs::read_to_string(repo.join(CONFIG_REL))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub fn load_profile(repo: &Path) -> Option<AppProfile> {
    std::fs::read_to_string(repo.join(PROFILE_REL)).ok().and_then(|t| serde_json::from_str(&t).ok())
}

pub fn load_cache(repo: &Path, id: &str) -> FlowCache {
    match std::fs::read_to_string(repo.join(cache_rel_path(id))) {
        Ok(t) => FlowCache::parse(id, &t),
        Err(_) => FlowCache::new(id),
    }
}

pub fn flows_dir(repo: &Path) -> PathBuf {
    repo.join(WORKSPACE_DIR).join("flows")
}

/// 1 フローを読み、パース・lint まで済ませる。
pub fn load_flow_entry(repo: &Path, id: &str) -> Option<FlowEntry> {
    let rel = flow_rel_path(id);
    let text = std::fs::read_to_string(repo.join(&rel)).ok()?;
    Some(analyze_flow_text(repo, id, &rel, text))
}

pub fn analyze_flow_text(repo: &Path, id: &str, rel: &str, text: String) -> FlowEntry {
    let cache = load_cache(repo, id);
    match parse_flow(id, &text) {
        Ok(flow) => {
            let health = lint_flow(&flow, Some(&cache));
            let mut cached_steps = Vec::new();
            let mut cached_step_details = BTreeMap::new();
            for (i, st) in flow.steps.iter().enumerate() {
                if matches!(st.kind, crate::flow::StepKind::Act { .. }) {
                    let key = crate::cache::step_cache_key(&flow, i);
                    if let Some(entry) = cache.entries.get(&key) {
                        cached_steps.push(i);
                        cached_step_details.insert(i, StepCacheInfo { key, entry: entry.clone() });
                    }
                }
            }
            FlowEntry {
                id: id.into(),
                rel_path: rel.into(),
                text,
                cached_entries: health.act_cached,
                cached_steps,
                cached_step_details,
                health: Some(health),
                flow: Some(flow),
                parse_error: None,
            }
        }
        Err(e) => FlowEntry {
            id: id.into(),
            rel_path: rel.into(),
            text,
            flow: None,
            parse_error: Some(e),
            health: None,
            cached_entries: 0,
            cached_steps: vec![],
            cached_step_details: BTreeMap::new(),
        },
    }
}

pub fn list_flow_ids(repo: &Path) -> Vec<String> {
    let mut ids: Vec<String> = std::fs::read_dir(flows_dir(repo))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let ext = p.extension()?.to_str()?;
            if ext == "yaml" || ext == "yml" {
                Some(p.file_stem()?.to_string_lossy().to_string())
            } else {
                None
            }
        })
        .collect();
    ids.sort();
    ids
}

pub fn load_workspace(repo: &Path) -> Workspace {
    let flows = list_flow_ids(repo).iter().filter_map(|id| load_flow_entry(repo, id)).collect();
    let mut profile = load_profile(repo);
    // ジャーニーのカバー状況をフロー ID と突き合わせて更新する
    if let Some(p) = profile.as_mut() {
        let ids = list_flow_ids(repo);
        for j in &mut p.journeys {
            if j.covered_by.as_ref().is_some_and(|c| !ids.contains(c)) {
                j.covered_by = None;
            }
            if j.covered_by.is_none() && ids.contains(&j.id) {
                j.covered_by = Some(j.id.clone());
            }
        }
    }
    Workspace {
        repo_root: repo.display().to_string(),
        repo_name: repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        initialized: repo.join(WORKSPACE_DIR).is_dir(),
        config: load_config(repo),
        profile,
        flows,
    }
}

/// 実行に使う起動設定（config を優先し、無ければ AI 解析結果の案を使う）。
pub fn effective_start(ws: &Workspace) -> Option<StartCommand> {
    ws.config.start.clone().or_else(|| ws.profile.as_ref().and_then(|p| p.start.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::write_file;

    #[test]
    fn loads_workspace_and_coverage() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path();
        write_file(repo, ".cc-e2e/flows/login.yaml", "title: L\nsteps:\n  - open: /\n  - expect: X\n").unwrap();
        write_file(repo, ".cc-e2e/flows/bad.yaml", "title: B\nsteps:\n  - tap: x\n").unwrap();
        let profile = AppProfile {
            summary: "s".into(),
            journeys: vec![Journey { id: "login".into(), title: "Login".into(), ..Default::default() }],
            ..Default::default()
        };
        write_file(repo, PROFILE_REL, &serde_json::to_string(&profile).unwrap()).unwrap();
        let ws = load_workspace(repo);
        assert_eq!(ws.flows.len(), 2);
        assert!(ws.flows.iter().any(|f| f.parse_error.is_some()));
        assert_eq!(ws.profile.unwrap().journeys[0].covered_by.as_deref(), Some("login"));
    }
}
