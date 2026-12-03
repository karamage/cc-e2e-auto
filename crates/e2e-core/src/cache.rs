//! リプレイキャッシュ（`.cc-e2e/cache/<flow>.json`）。
//!
//! e2e-inc/e2e のキャッシュ規約に倣う:
//! - `act` を AI が解決した決定論的ステップ列を記録し、次回はモデルを呼ばずに再生する。
//! - 記録は「後続の検証ステップが通った」ときだけ保存する（未確認の記録は残さない）。
//! - 再生中に要素が見つからない・検証が崩れたら AI に引き継ぐ（handed off）。
//! - `strict` モードではキャッシュ欠落・不一致を失敗にし、モデルに引き継がない（CI 用）。

use crate::flow::{Flow, Step, StepKind, canonical_step};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub const CACHE_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CacheEntry {
    /// 記録時の自然言語指示（人が読むため・差分レビュー用）
    pub instruction: String,
    /// 解決された決定論的ステップ列
    pub steps: Vec<Step>,
    pub recorded_at: String,
    #[serde(default)]
    pub model: Option<String>,
    /// 記録開始時の URL のパス（再生前の状態確認に使う）
    #[serde(default)]
    pub url_path: Option<String>,
    /// この記録で再生に成功した回数
    #[serde(default)]
    pub hits: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FlowCache {
    pub version: u32,
    pub flow_id: String,
    #[serde(default)]
    pub entries: BTreeMap<String, CacheEntry>,
}

impl FlowCache {
    pub fn new(flow_id: &str) -> Self {
        Self { version: CACHE_VERSION, flow_id: flow_id.into(), entries: BTreeMap::new() }
    }

    pub fn parse(flow_id: &str, text: &str) -> Self {
        serde_json::from_str::<FlowCache>(text)
            .ok()
            .filter(|c| c.version == CACHE_VERSION)
            .unwrap_or_else(|| Self::new(flow_id))
    }

    pub fn to_pretty_json(&self) -> String {
        let mut s = serde_json::to_string_pretty(self).unwrap_or_default();
        s.push('\n');
        s
    }

    /// 現在のフローで参照されないエントリを捨てる（指示の変更で孤立した記録の掃除）。
    pub fn prune(&mut self, flow: &Flow) -> usize {
        let live: std::collections::HashSet<String> = flow
            .steps
            .iter()
            .enumerate()
            .filter(|(_, s)| matches!(s.kind, StepKind::Act { .. }))
            .map(|(i, _)| step_cache_key(flow, i))
            .collect();
        let before = self.entries.len();
        self.entries.retain(|k, _| live.contains(k));
        before - self.entries.len()
    }
}

/// `act` ステップのキャッシュキー。
/// 指示文と「それより前の状態を変えるステップ」の正規形から決まる。前の操作が変われば
/// 画面の状態も変わるので記録は無効になる。検証ステップは状態を変えないので含めない。
pub fn step_cache_key(flow: &Flow, index: usize) -> String {
    let mut h = Sha256::new();
    h.update(b"cc-e2e/v1\n");
    if let Some(start) = &flow.start {
        h.update(format!("start:{start}\n").as_bytes());
    }
    if let Some(vp) = &flow.viewport {
        h.update(format!("vp:{}x{}\n", vp.width, vp.height).as_bytes());
    }
    for s in flow.steps.iter().take(index) {
        if s.kind.is_verification() || matches!(s.kind, StepKind::Screenshot { .. }) {
            continue;
        }
        h.update(canonical_step(s).as_bytes());
        h.update(b"\n");
    }
    if let Some(step) = flow.steps.get(index) {
        h.update(b"@");
        h.update(canonical_step(step).as_bytes());
    }
    let digest = h.finalize();
    digest.iter().take(10).map(|b| format!("{b:02x}")).collect()
}

/// 1 回の実行中のキャッシュ統計（e2e の `Cache 4 replayed · 1 handed off · ...` 表示に対応）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CacheStats {
    pub replayed: u32,
    pub handed_off: u32,
    pub missed: u32,
    pub saved: u32,
    pub not_saved: u32,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::parse_flow;

    #[test]
    fn key_is_stable_across_verification_edits() {
        let a = parse_flow("f", "title: f\nsteps:\n  - open: /\n  - expect: A\n  - act: do it\n  - expect: B\n").unwrap();
        let b = parse_flow("f", "title: f\nsteps:\n  - open: /\n  - expect: Changed\n  - act: do it\n  - expect: B\n").unwrap();
        assert_eq!(step_cache_key(&a, 2), step_cache_key(&b, 2));
    }

    #[test]
    fn key_changes_when_prior_action_changes() {
        let a = parse_flow("f", "title: f\nsteps:\n  - open: /\n  - act: do it\n  - expect: B\n").unwrap();
        let b = parse_flow("f", "title: f\nsteps:\n  - open: /other\n  - act: do it\n  - expect: B\n").unwrap();
        assert_ne!(step_cache_key(&a, 1), step_cache_key(&b, 1));
    }

    #[test]
    fn prune_drops_orphans() {
        let f = parse_flow("f", "title: f\nsteps:\n  - open: /\n  - act: do it\n  - expect: B\n").unwrap();
        let mut c = FlowCache::new("f");
        c.entries.insert(
            "orphan".into(),
            CacheEntry { instruction: "x".into(), steps: vec![], recorded_at: String::new(), model: None, url_path: None, hits: 0 },
        );
        c.entries.insert(
            step_cache_key(&f, 1),
            CacheEntry { instruction: "do it".into(), steps: vec![], recorded_at: String::new(), model: None, url_path: None, hits: 0 },
        );
        assert_eq!(c.prune(&f), 1);
        assert_eq!(c.entries.len(), 1);
    }
}
