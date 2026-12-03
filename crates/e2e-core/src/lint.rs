//! フローの静的診断。AI を呼ばずに「壊れやすさ」「決定論性」「キャッシュ可能性」を検査する。

use crate::cache::{FlowCache, step_cache_key};
use crate::flow::{Flow, StepKind, referenced_vars, step_templates};
use crate::i18n::{is_ja, tr};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Diagnostic {
    pub code: String,
    pub severity: Severity,
    pub message: String,
    /// 0 始まりのステップ番号（フロー全体なら None）
    pub step: Option<usize>,
    pub line: Option<usize>,
    /// UI の Quick Fix ボタンに出す提案の種類
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
}

/// 決定論性スコア（0〜100）。AI 依存のステップが少ないほど高い。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowHealth {
    pub total_steps: usize,
    pub deterministic_steps: usize,
    pub act_steps: usize,
    pub act_cached: usize,
    pub assert_steps: usize,
    pub verification_steps: usize,
    /// CI でモデル無しに再生できる割合（%）
    pub determinism: u8,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn lint_flow(flow: &Flow, cache: Option<&FlowCache>) -> FlowHealth {
    let mut d = Vec::new();
    let steps = &flow.steps;
    let push = |d: &mut Vec<Diagnostic>,
                code: &str,
                sev: Severity,
                msg: String,
                step: Option<usize>,
                fix: Option<&str>| {
        let line = step.and_then(|i| steps.get(i)).and_then(|s| s.line);
        d.push(Diagnostic {
            code: code.into(),
            severity: sev,
            message: msg,
            step,
            line,
            fix: fix.map(String::from),
        });
    };

    if steps.is_empty() {
        push(&mut d, "E001", Severity::Error, tr("ステップがありません", "No steps defined").into(), None, None);
    }

    if flow.start.is_none() && !matches!(steps.first().map(|s| &s.kind), Some(StepKind::Open { .. }))
    {
        push(
            &mut d,
            "W010",
            Severity::Warning,
            tr(
                "最初に開くページ（`start` か先頭の `open`）がありません。前のテストの状態に依存します",
                "No initial page (`start` or leading `open`). The flow may depend on prior test state",
            )
            .into(),
            None,
            Some("add_open"),
        );
    }

    let verification_count = steps.iter().filter(|s| s.kind.is_verification()).count();
    if verification_count == 0 && !steps.is_empty() {
        push(
            &mut d,
            "E002",
            Severity::Error,
            tr(
                "検証（expect / assert / wait）が 1 つもありません。何も確かめないテストは常に通ります",
                "No verification step (expect / assert / wait). A test that verifies nothing always passes",
            )
            .into(),
            None,
            None,
        );
    }

    // 最後の検証より後ろにある act は記録が確認されず、キャッシュに保存されない
    let last_verify = steps.iter().rposition(|s| s.kind.is_verification());
    let mut cached = 0;
    for (i, s) in steps.iter().enumerate() {
        match &s.kind {
            StepKind::Act { instruction } => {
                if last_verify.is_none_or(|lv| i > lv) {
                    push(
                        &mut d,
                        "W001",
                        Severity::Warning,
                        tr(
                            "この act の後に検証がないため、操作の記録が確認されずキャッシュに保存されません（毎回 AI を呼びます）",
                            "No verification follows this act, so its recording will not be verified or cached (AI will be called on every run)",
                        )
                        .into(),
                        Some(i),
                        Some("add_verification"),
                    );
                }
                if instruction.chars().count() > 160 {
                    push(
                        &mut d,
                        "W002",
                        Severity::Warning,
                        tr(
                            "act の指示が長すぎます。1 つの act は 1 つの目的に絞ると、記録と再生が安定します",
                            "This act instruction is too long. Keep each act focused on one goal for reliable recording and replay",
                        )
                        .into(),
                        Some(i),
                        Some("split_act"),
                    );
                }
                let key = step_cache_key(flow, i);
                if cache.and_then(|c| c.entries.get(&key)).is_some() {
                    cached += 1;
                }
            }
            StepKind::Assert { .. } => {
                push(
                    &mut d,
                    "I001",
                    Severity::Info,
                    tr(
                        "自然言語の assert は毎回 AI が判定します。Harden で決定論的な expect に固定できます",
                        "Natural-language assert calls AI on every run. Use Harden to turn it into a deterministic expect",
                    )
                    .into(),
                    Some(i),
                    Some("harden"),
                );
            }
            StepKind::Wait { expect: None, ms } => {
                let n = ms.unwrap_or(0);
                push(
                    &mut d,
                    "W003",
                    Severity::Warning,
                    if is_ja() {
                        format!("固定時間の待機（{n}ms）は不安定さの原因です。要素や URL の出現を待ってください")
                    } else {
                        format!("Fixed sleep ({n}ms) causes flakiness. Wait for an element or URL instead")
                    },
                    Some(i),
                    Some("replace_wait"),
                );
            }
            StepKind::Click { target }
            | StepKind::DblClick { target }
            | StepKind::Hover { target }
            | StepKind::Check { target }
            | StepKind::Uncheck { target }
            | StepKind::Fill { target, .. }
            | StepKind::Select { target, .. } => {
                if target.is_brittle() {
                    let css = target.css.as_deref().unwrap_or_default();
                    push(
                        &mut d,
                        "W004",
                        Severity::Warning,
                        if is_ja() {
                            format!("CSS セレクタ `{css}` は DOM 変更で壊れやすい指定です。role / label / testId を優先してください")
                        } else {
                            format!("CSS selector `{css}` is brittle against DOM changes. Prefer role / label / testId")
                        },
                        Some(i),
                        None,
                    );
                }
                if target.nth.is_some() && target.role.is_none() && target.test_id.is_none() {
                    push(
                        &mut d,
                        "I002",
                        Severity::Info,
                        tr(
                            "nth（順番）による指定は並び替えで壊れます。within で親要素を絞り込むと安定します",
                            "Targeting by `nth` breaks when order changes. Scope with `within` on a parent element instead",
                        )
                        .into(),
                        Some(i),
                        None,
                    );
                }
            }
            _ => {}
        }

        if let StepKind::Fill { target, value } = &s.kind {
            let looks_secret = [target.label.as_deref(), target.name.as_deref(), target.placeholder.as_deref(), target.target.as_deref()]
                .iter()
                .flatten()
                .any(|t| {
                    let t = t.to_lowercase();
                    t.contains("password") || t.contains("パスワード") || t.contains("secret") || t.contains("token")
                });
            if looks_secret && !value.contains("${") {
                push(
                    &mut d,
                    "W005",
                    Severity::Warning,
                    tr(
                        "パスワードらしき値がフローに直書きされています。`${env.NAME}` で環境変数から渡してください",
                        "A secret-like value appears to be hardcoded. Pass it via `${env.NAME}` instead",
                    )
                    .into(),
                    Some(i),
                    None,
                );
            }
        }

        // 未定義の変数参照
        for t in step_templates(s) {
            for name in referenced_vars(t) {
                if name.starts_with("env.") {
                    continue;
                }
                if !flow.vars.contains_key(&name) {
                    push(
                        &mut d,
                        "E003",
                        Severity::Error,
                        if is_ja() {
                            format!("変数 `${{{name}}}` が vars に定義されていません")
                        } else {
                            format!("Variable `${{{name}}}` is not defined in `vars`")
                        },
                        Some(i),
                        None,
                    );
                }
            }
        }
    }

    if steps.len() > 40 {
        let len = steps.len();
        push(
            &mut d,
            "I003",
            Severity::Info,
            if is_ja() {
                format!("ステップが {len} 個あります。ジャーニーごとにフローを分けると失敗箇所が絞り込みやすくなります")
            } else {
                format!("This flow has {len} steps. Splitting by user journey makes failures easier to isolate")
            },
            None,
            None,
        );
    }

    let act_steps = steps.iter().filter(|s| matches!(s.kind, StepKind::Act { .. })).count();
    let assert_steps = steps.iter().filter(|s| matches!(s.kind, StepKind::Assert { .. })).count();
    let deterministic = steps.len() - act_steps - assert_steps;
    // キャッシュ済み act は CI で再生できるので決定論的に数える
    let replayable = deterministic + cached;
    let determinism = if steps.is_empty() {
        0
    } else {
        ((replayable as f64 / steps.len() as f64) * 100.0).round() as u8
    };
    d.sort_by_key(|x| (x.severity, x.step.unwrap_or(0)));
    FlowHealth {
        total_steps: steps.len(),
        deterministic_steps: deterministic,
        act_steps,
        act_cached: cached,
        assert_steps,
        verification_steps: verification_count,
        determinism,
        diagnostics: d,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::parse_flow;

    #[test]
    fn flags_unverified_act_and_hard_wait() {
        let f = parse_flow(
            "x",
            "title: x\nsteps:\n  - open: /\n  - expect: ホーム\n  - act: 何かする\n  - wait: 500\n",
        )
        .unwrap();
        let h = lint_flow(&f, None);
        let codes: Vec<_> = h.diagnostics.iter().map(|d| d.code.as_str()).collect();
        assert!(codes.contains(&"W001"), "{codes:?}");
        assert!(codes.contains(&"W003"), "{codes:?}");
        assert_eq!(h.act_steps, 1);
    }

    #[test]
    fn flags_missing_verification_and_undefined_var() {
        let f = parse_flow("x", "title: x\nsteps:\n  - open: /${nope}\n").unwrap();
        let h = lint_flow(&f, None);
        let codes: Vec<_> = h.diagnostics.iter().map(|d| d.code.as_str()).collect();
        assert!(codes.contains(&"E002"));
        assert!(codes.contains(&"E003"));
    }

    #[test]
    fn determinism_counts_deterministic_steps() {
        let f = parse_flow(
            "x",
            "title: x\nsteps:\n  - open: /\n  - click: a\n  - act: b\n  - expect: c\n",
        )
        .unwrap();
        let h = lint_flow(&f, None);
        assert_eq!(h.determinism, 75);
    }
}
