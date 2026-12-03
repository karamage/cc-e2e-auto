//! 実行レポート・ライブイベントの型（ランナー → UI / CLI / JSON レポート）。

use crate::cache::CacheStats;
use crate::flow::Step;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Queued,
    Running,
    Passed,
    Failed,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Running,
    Passed,
    Failed,
    Skipped,
}

/// ステップをどう実行したか（決定論性の可視化に使う）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepSource {
    /// 決定論的ステップをそのまま実行
    Deterministic,
    /// キャッシュから再生（モデル呼び出しなし）
    Replayed,
    /// AI がライブで解決（初回・キャッシュ不一致）
    Ai,
    /// 再生が崩れて AI に引き継いだ
    HandedOff,
    /// 自然言語の assert を AI が判定
    AiJudge,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiCallInfo {
    pub purpose: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub cost_usd: Option<f64>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub index: usize,
    pub keyword: String,
    pub label: String,
    pub status: StepStatus,
    pub source: StepSource,
    pub duration_ms: u64,
    #[serde(default)]
    pub url: Option<String>,
    /// 実行後のスクリーンショット（レポートディレクトリからの相対パス）
    #[serde(default)]
    pub screenshot: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// act を解決・再生した決定論的ステップ
    #[serde(default)]
    pub resolved: Vec<Step>,
    /// AI の判断理由（act の計画・assert の判定根拠）
    #[serde(default)]
    pub ai_reason: Option<String>,
    /// 自然言語 assert を固定化するための決定論的 expect 案
    #[serde(default)]
    pub harden_suggestion: Vec<Step>,
    #[serde(default)]
    pub line: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleEntry {
    pub level: String,
    pub text: String,
}

/// 失敗時の AI トリアージ結果。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Triage {
    /// test_bug / app_bug / flaky / environment
    pub verdict: String,
    pub confidence: String,
    pub summary: String,
    pub evidence: Vec<String>,
    /// test_bug のときの修正版フロー YAML
    #[serde(default)]
    pub fixed_flow: Option<String>,
    /// app_bug のときの再現手順・不具合報告の下書き
    #[serde(default)]
    pub bug_report: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunReport {
    pub id: String,
    pub flow_id: String,
    pub flow_title: String,
    pub repo_root: String,
    pub status: RunStatus,
    pub started_at: String,
    #[serde(default)]
    pub finished_at: Option<String>,
    pub duration_ms: u64,
    pub base_url: String,
    pub strict_cache: bool,
    pub steps: Vec<StepResult>,
    pub cache: CacheStats,
    pub ai_calls: Vec<AiCallInfo>,
    #[serde(default)]
    pub console_errors: Vec<ConsoleEntry>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub triage: Option<Triage>,
    /// 実行に使ったフローの YAML（後から差分を見るため）
    #[serde(default)]
    pub flow_text: String,
}

impl RunReport {
    pub fn total_cost(&self) -> f64 {
        // 空の f64 の sum は -0.0 になるので 0.0 を足して正規化する
        self.ai_calls.iter().filter_map(|c| c.cost_usd).sum::<f64>() + 0.0
    }
}

/// UI へ配信するライブイベント。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RunEvent {
    RunStarted { run_id: String, flow_id: String, total_steps: usize },
    StepStarted { run_id: String, index: usize, label: String },
    StepFinished { run_id: String, result: StepResult },
    Log { run_id: String, level: String, message: String },
    RunFinished { run_id: String, status: RunStatus },
}
