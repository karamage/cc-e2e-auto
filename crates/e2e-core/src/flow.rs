//! フロー DSL（`.cc-e2e/flows/*.yaml`）のモデル・パーサ・シリアライザ。
//!
//! 1 つのフローは「自然言語ステップ（`act` / `assert`）」と「決定論的ステップ
//! （`click` / `fill` / `expect` など）」を自由に混在できるハイブリッド形式。
//!
//! ```yaml
//! title: ログインしてダッシュボードを表示する
//! tags: [smoke]
//! vars: { email: demo@example.com }
//! steps:
//!   - open: /login
//!   - act: メールアドレスに ${email} を入力してログインする
//!   - expect: { url: /dashboard }
//!   - assert: ようこそメッセージが表示されている
//! ```

use crate::i18n::{is_ja, tr};
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_yaml::{Mapping, Value};
use std::collections::BTreeMap;

/// 要素の指定方法。Playwright の推奨順（role → label → text → testId → css）に対応する。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Locator {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub test_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css: Option<String>,
    /// 「〜に合う要素」を指名で選ぶ（スマート解決）。`click: ログイン` の省略形がこれになる。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nth: Option<i64>,
    /// 親要素の絞り込み（ダイアログ内のボタンなど）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub within: Option<Box<Locator>>,
}

impl Locator {
    pub fn is_empty(&self) -> bool {
        self.role.is_none()
            && self.label.is_none()
            && self.placeholder.is_none()
            && self.text.is_none()
            && self.test_id.is_none()
            && self.alt.is_none()
            && self.title.is_none()
            && self.css.is_none()
            && self.target.is_none()
    }

    pub fn smart(text: impl Into<String>) -> Self {
        Self { target: Some(text.into()), ..Default::default() }
    }

    /// 人が読める短い説明（トレース・UI 表示用）。
    pub fn describe(&self) -> String {
        let mut s = if let Some(role) = &self.role {
            match &self.name {
                Some(n) => format!("{role} \"{n}\""),
                None => role.clone(),
            }
        } else if let Some(v) = &self.label {
            format!("label \"{v}\"")
        } else if let Some(v) = &self.placeholder {
            format!("placeholder \"{v}\"")
        } else if let Some(v) = &self.text {
            format!("text \"{v}\"")
        } else if let Some(v) = &self.test_id {
            format!("testId \"{v}\"")
        } else if let Some(v) = &self.alt {
            format!("alt \"{v}\"")
        } else if let Some(v) = &self.title {
            format!("title \"{v}\"")
        } else if let Some(v) = &self.css {
            format!("css `{v}`")
        } else if let Some(v) = &self.target {
            format!("\"{v}\"")
        } else {
            "(empty)".into()
        };
        if let Some(n) = self.nth {
            s.push_str(&format!(" [nth={n}]"));
        }
        if let Some(w) = &self.within {
            s = format!("{} › {s}", w.describe());
        }
        s
    }

    /// 壊れやすい指定（css / nth）かどうか。lint と UI の警告に使う。
    pub fn is_brittle(&self) -> bool {
        self.css.is_some() && self.role.is_none() && self.test_id.is_none()
    }
}

/// 決定論的な検証の種類。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Expectation {
    #[serde(flatten)]
    pub locator: Locator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    /// 完全一致のテキスト
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_text: Option<String>,
    /// 部分一致のテキスト
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contains: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    /// URL のパス（または完全 URL）に一致。正規表現は `/.../` で囲む
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_is: Option<String>,
}

impl Expectation {
    pub fn describe(&self) -> String {
        let ja = is_ja();
        let mut parts = Vec::new();
        if let Some(u) = &self.url {
            parts.push(format!("URL = {u}"));
        }
        if let Some(t) = &self.title_is {
            parts.push(format!("title = \"{t}\""));
        }
        if !self.locator.is_empty() {
            let target = self.locator.describe();
            if let Some(t) = &self.has_text {
                parts.push(if ja { format!("{target} のテキストが \"{t}\"") } else { format!("{target} has text \"{t}\"") });
            } else if let Some(t) = &self.contains {
                parts.push(if ja { format!("{target} が \"{t}\" を含む") } else { format!("{target} contains \"{t}\"") });
            } else if let Some(v) = &self.value {
                parts.push(if ja { format!("{target} の値が \"{v}\"") } else { format!("{target} has value \"{v}\"") });
            } else if let Some(c) = self.count {
                parts.push(if ja { format!("{target} が {c} 件") } else { format!("{target} count = {c}") });
            } else if self.hidden == Some(true) || self.visible == Some(false) {
                parts.push(if ja { format!("{target} が非表示") } else { format!("{target} is hidden") });
            } else if let Some(e) = self.enabled {
                parts.push(if ja {
                    format!("{target} が{}", if e { "有効" } else { "無効" })
                } else {
                    format!("{target} is {}", if e { "enabled" } else { "disabled" })
                });
            } else if let Some(c) = self.checked {
                parts.push(if ja {
                    format!("{target} が{}", if c { "チェック済み" } else { "未チェック" })
                } else {
                    format!("{target} is {}", if c { "checked" } else { "unchecked" })
                });
            } else {
                parts.push(if ja { format!("{target} が表示") } else { format!("{target} is visible") });
            }
        }
        if parts.is_empty() {
            tr("(検証なし)", "(no assertion)").into()
        } else {
            parts.join(" / ")
        }
    }

    pub fn is_empty(&self) -> bool {
        self.url.is_none() && self.title_is.is_none() && self.locator.is_empty()
    }
}

/// ステップの本体。YAML 上は 1 キーのマップ（`- click: {...}`）で表す。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StepKind {
    /// ページを開く（`/path` か完全 URL）
    Open { url: String },
    /// 自然言語の操作。AI が決定論的ステップに解決し、キャッシュに記録する
    Act { instruction: String },
    /// 自然言語の検証。AI が画面を見て判定する（毎回ライブ）
    Assert { claim: String },
    Click { target: Locator },
    DblClick { target: Locator },
    Fill { target: Locator, value: String },
    Press { key: String, target: Option<Locator> },
    Select { target: Locator, option: String },
    Check { target: Locator },
    Uncheck { target: Locator },
    Hover { target: Locator },
    Scroll { target: Option<Locator> },
    Expect { expect: Expectation },
    /// 要素・URL の出現を待つ（`ms` 指定は lint で警告）
    Wait { expect: Option<Expectation>, ms: Option<u64> },
    Screenshot { name: String },
}

impl StepKind {
    pub fn keyword(&self) -> &'static str {
        match self {
            StepKind::Open { .. } => "open",
            StepKind::Act { .. } => "act",
            StepKind::Assert { .. } => "assert",
            StepKind::Click { .. } => "click",
            StepKind::DblClick { .. } => "dblclick",
            StepKind::Fill { .. } => "fill",
            StepKind::Press { .. } => "press",
            StepKind::Select { .. } => "select",
            StepKind::Check { .. } => "check",
            StepKind::Uncheck { .. } => "uncheck",
            StepKind::Hover { .. } => "hover",
            StepKind::Scroll { .. } => "scroll",
            StepKind::Expect { .. } => "expect",
            StepKind::Wait { .. } => "wait",
            StepKind::Screenshot { .. } => "screenshot",
        }
    }

    pub fn is_ai(&self) -> bool {
        matches!(self, StepKind::Act { .. } | StepKind::Assert { .. })
    }

    /// 後続の `act` 記録を「確認済み」にできる検証ステップか（e2e のキャッシュ規約に準拠）。
    pub fn is_verification(&self) -> bool {
        matches!(
            self,
            StepKind::Expect { .. } | StepKind::Assert { .. } | StepKind::Wait { expect: Some(_), .. }
        )
    }

    pub fn describe(&self) -> String {
        match self {
            StepKind::Open { url } => format!("open {url}"),
            StepKind::Act { instruction } => instruction.clone(),
            StepKind::Assert { claim } => claim.clone(),
            StepKind::Click { target } => format!("click {}", target.describe()),
            StepKind::DblClick { target } => format!("dblclick {}", target.describe()),
            StepKind::Fill { target, value } => {
                format!("fill {} ← \"{}\"", target.describe(), value)
            }
            StepKind::Press { key, target } => match target {
                Some(t) => format!("press {key} on {}", t.describe()),
                None => format!("press {key}"),
            },
            StepKind::Select { target, option } => {
                format!("select \"{option}\" in {}", target.describe())
            }
            StepKind::Check { target } => format!("check {}", target.describe()),
            StepKind::Uncheck { target } => format!("uncheck {}", target.describe()),
            StepKind::Hover { target } => format!("hover {}", target.describe()),
            StepKind::Scroll { target } => match target {
                Some(t) => format!("scroll to {}", t.describe()),
                None => "scroll page".into(),
            },
            StepKind::Expect { expect } => format!("expect {}", expect.describe()),
            StepKind::Wait { expect, ms } => match (expect, ms) {
                (Some(e), _) => format!("wait {}", e.describe()),
                (None, Some(ms)) => format!("wait {ms}ms"),
                _ => "wait".into(),
            },
            StepKind::Screenshot { name } => format!("screenshot {name}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    #[serde(flatten)]
    pub kind: StepKind,
    /// 表示用ラベル（任意）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// YAML 上の行番号（1 始まり）。エディタのガター表示に使う
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

impl Step {
    pub fn new(kind: StepKind) -> Self {
        Self { kind, note: None, timeout_ms: None, line: None }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Viewport {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Flow {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub priority: Option<String>,
    /// 最初に開くパス（`open` ステップの省略形）
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub viewport: Option<Viewport>,
    #[serde(default)]
    pub vars: BTreeMap<String, String>,
    pub steps: Vec<Step>,
}

const STEP_KEYS: &[&str] = &[
    "open",
    "act",
    "assert",
    "click",
    "dblclick",
    "fill",
    "press",
    "select",
    "check",
    "uncheck",
    "hover",
    "scroll",
    "expect",
    "wait",
    "screenshot",
];
const STEP_META_KEYS: &[&str] = &["note", "timeout"];

/// パースエラー（行番号付き）。UI のエディタ診断に直結する。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParseIssue {
    pub message: String,
    pub line: Option<usize>,
}

/// YAML テキストをフローに変換する。`id` はファイル名から渡す。
pub fn parse_flow(id: &str, text: &str) -> Result<Flow, ParseIssue> {
    let ja = is_ja();
    let root: Value = serde_yaml::from_str(text).map_err(|e| ParseIssue {
        message: if ja { format!("YAML の構文エラー: {e}") } else { format!("YAML syntax error: {e}") },
        line: e.location().map(|l| l.line()),
    })?;
    let map = root.as_mapping().ok_or_else(|| ParseIssue {
        message: tr("フローのトップレベルはマップである必要があります", "Flow top level must be a YAML mapping").into(),
        line: Some(1),
    })?;
    let step_lines = locate_step_lines(text);

    let get_str = |k: &str| map.get(Value::from(k)).and_then(scalar_to_string);
    let title = get_str("title").unwrap_or_else(|| id.to_string());
    let description = get_str("description").unwrap_or_default();
    let priority = get_str("priority");
    let start = get_str("start");
    let tags = match map.get(Value::from("tags")) {
        Some(Value::Sequence(seq)) => seq.iter().filter_map(scalar_to_string).collect(),
        Some(v) => scalar_to_string(v).map(|s| vec![s]).unwrap_or_default(),
        None => Vec::new(),
    };
    let viewport = match map.get(Value::from("viewport")) {
        Some(v) => Some(serde_yaml::from_value::<Viewport>(v.clone()).map_err(|e| ParseIssue {
            message: if ja { format!("viewport の形式が不正です: {e}") } else { format!("Invalid `viewport`: {e}") },
            line: find_key_line(text, "viewport"),
        })?),
        None => None,
    };
    let mut vars = BTreeMap::new();
    if let Some(Value::Mapping(m)) = map.get(Value::from("vars")) {
        for (k, v) in m {
            if let (Some(k), Some(v)) = (scalar_to_string(k), scalar_to_string(v)) {
                vars.insert(k, v);
            }
        }
    }
    for key in map.keys().filter_map(|k| k.as_str()) {
        if !["title", "description", "tags", "priority", "start", "viewport", "vars", "steps", "id"]
            .contains(&key)
        {
            return Err(ParseIssue {
                message: if ja { format!("未知のトップレベルキー `{key}` です") } else { format!("Unknown top-level key `{key}`") },
                line: find_key_line(text, key),
            });
        }
    }

    let steps_val = map.get(Value::from("steps")).ok_or_else(|| ParseIssue {
        message: tr("`steps` がありません", "Missing `steps`").into(),
        line: Some(1),
    })?;
    let seq = match steps_val {
        Value::Sequence(s) => s.clone(),
        Value::Null => Vec::new(),
        _ => {
            return Err(ParseIssue {
                message: tr("`steps` は配列である必要があります", "`steps` must be a list").into(),
                line: find_key_line(text, "steps"),
            });
        }
    };
    let mut steps = Vec::with_capacity(seq.len());
    for (i, raw) in seq.iter().enumerate() {
        let line = step_lines.get(i).copied();
        let mut step = parse_step(raw).map_err(|e| ParseIssue {
            message: if ja { format!("ステップ {}: {e}", i + 1) } else { format!("Step {}: {e}", i + 1) },
            line,
        })?;
        step.line = line;
        steps.push(step);
    }

    Ok(Flow {
        id: id.to_string(),
        title,
        description,
        tags,
        priority,
        start,
        viewport,
        vars,
        steps,
    })
}

/// 1 ステップ（YAML 値）をパースする。AI の出力（決定論的ステップ配列）の検証にも使う。
pub fn parse_step(raw: &Value) -> Result<Step> {
    let ja = is_ja();
    let map = match raw {
        Value::Mapping(m) => m.clone(),
        Value::String(s) => {
            // `- act: ...` を書き忘れた素の文字列は自然言語の操作として扱う
            let mut m = Mapping::new();
            m.insert(Value::from("act"), Value::from(s.clone()));
            m
        }
        _ => bail!("{}", tr("ステップはマップで書いてください（例: `- click: ログイン`）", "Each step must be a mapping (e.g. `- click: Sign in`)")),
    };
    let mut primary: Option<(&str, &Value)> = None;
    for (k, v) in &map {
        let key = k.as_str().ok_or_else(|| anyhow!("{}", tr("キーは文字列である必要があります", "Key must be a string")))?;
        if STEP_KEYS.contains(&key) {
            if let Some((prev, _)) = primary {
                if ja {
                    bail!("1 ステップにアクションが 2 つあります（`{prev}` と `{key}`）。ステップを分けてください");
                } else {
                    bail!("Two actions in one step (`{prev}` and `{key}`). Split them into separate steps");
                }
            }
            primary = Some((key, v));
        } else if !STEP_META_KEYS.contains(&key) {
            if ja {
                bail!("未知のキー `{key}` です。使えるアクション: {}", STEP_KEYS.join(", "));
            } else {
                bail!("Unknown key `{key}`. Allowed actions: {}", STEP_KEYS.join(", "));
            }
        }
    }
    let (key, val) = primary.ok_or_else(|| anyhow!("{}", tr("アクションのキーがありません", "Missing action key")))?;
    let kind = match key {
        "open" => StepKind::Open { url: req_string(val, "open")? },
        "act" => StepKind::Act { instruction: req_string(val, "act")? },
        "assert" => StepKind::Assert { claim: req_string(val, "assert")? },
        "click" => StepKind::Click { target: parse_locator(val)? },
        "dblclick" => StepKind::DblClick { target: parse_locator(val)? },
        "hover" => StepKind::Hover { target: parse_locator(val)? },
        "check" => StepKind::Check { target: parse_locator(val)? },
        "uncheck" => StepKind::Uncheck { target: parse_locator(val)? },
        "fill" => {
            let (loc, rest) = split_locator(val, &["value"])?;
            let value = rest
                .get("value")
                .ok_or_else(|| anyhow!("{}", tr("fill には value が必要です", "`fill` requires `value`")))?
                .clone();
            StepKind::Fill { target: loc, value }
        }
        "select" => {
            let (loc, rest) = split_locator(val, &["option"])?;
            let option = rest
                .get("option")
                .ok_or_else(|| anyhow!("{}", tr("select には option が必要です", "`select` requires `option`")))?
                .clone();
            StepKind::Select { target: loc, option }
        }
        "press" => match val {
            Value::Mapping(_) => {
                let (loc, rest) = split_locator(val, &["key"])?;
                let key =
                    rest.get("key").ok_or_else(|| anyhow!("{}", tr("press には key が必要です", "`press` requires `key`")))?.clone();
                StepKind::Press { key, target: if loc.is_empty() { None } else { Some(loc) } }
            }
            other => StepKind::Press { key: req_string(other, "press")?, target: None },
        },
        "scroll" => match val {
            Value::Null => StepKind::Scroll { target: None },
            other => StepKind::Scroll { target: Some(parse_locator(other)?) },
        },
        "expect" => {
            let e = parse_expectation(val)?;
            if e.is_empty() {
                bail!("{}", tr("expect に検証対象（role / text / url など）がありません", "`expect` has no assertion target (role / text / url / etc.)"));
            }
            StepKind::Expect { expect: e }
        }
        "wait" => match val {
            Value::Number(n) => StepKind::Wait { expect: None, ms: n.as_u64() },
            Value::Mapping(m) if m.contains_key(Value::from("ms")) => StepKind::Wait {
                expect: None,
                ms: m.get(Value::from("ms")).and_then(|v| v.as_u64()),
            },
            other => {
                let e = parse_expectation(other)?;
                if e.is_empty() {
                    bail!("{}", tr("wait の対象がありません", "`wait` has no target"));
                }
                StepKind::Wait { expect: Some(e), ms: None }
            }
        },
        "screenshot" => StepKind::Screenshot {
            name: scalar_to_string(val).unwrap_or_else(|| "screenshot".into()),
        },
        _ => unreachable!(),
    };
    let note = map.get(Value::from("note")).and_then(scalar_to_string);
    let timeout_ms = map.get(Value::from("timeout")).and_then(|v| v.as_u64());
    Ok(Step { kind, note, timeout_ms, line: None })
}

fn req_string(v: &Value, key: &str) -> Result<String> {
    scalar_to_string(v)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            if is_ja() {
                anyhow!("`{key}` には文字列を指定してください")
            } else {
                anyhow!("`{key}` requires a non-empty string")
            }
        })
}

fn scalar_to_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

const LOCATOR_KEYS: &[&str] = &[
    "role",
    "name",
    "label",
    "placeholder",
    "text",
    "testId",
    "alt",
    "title",
    "css",
    "target",
    "exact",
    "nth",
    "within",
];

fn parse_locator(v: &Value) -> Result<Locator> {
    let (loc, rest) = split_locator(v, &[])?;
    if let Some(k) = rest.keys().next() {
        if is_ja() {
            bail!("未知のキー `{k}` です");
        } else {
            bail!("Unknown key `{k}`");
        }
    }
    if loc.is_empty() {
        bail!("{}", tr("要素の指定（role / label / text / testId など）がありません", "Missing locator (role / label / text / testId / etc.)"));
    }
    Ok(loc)
}

/// ロケーター部分と、それ以外の許可キー（value / option / key）を分離する。
fn split_locator(v: &Value, extra: &[&str]) -> Result<(Locator, BTreeMap<String, String>)> {
    let ja = is_ja();
    match v {
        Value::String(s) => Ok((Locator::smart(s.clone()), BTreeMap::new())),
        Value::Mapping(m) => {
            let mut loc_map = Mapping::new();
            let mut rest = BTreeMap::new();
            for (k, val) in m {
                let key = k.as_str().unwrap_or_default();
                if LOCATOR_KEYS.contains(&key) {
                    loc_map.insert(k.clone(), val.clone());
                } else if extra.contains(&key) {
                    rest.insert(key.to_string(), scalar_to_string(val).unwrap_or_default());
                } else if ja {
                    bail!(
                        "未知のキー `{key}` です（使えるキー: {}{}）",
                        LOCATOR_KEYS.join(", "),
                        if extra.is_empty() { String::new() } else { format!(", {}", extra.join(", ")) }
                    );
                } else {
                    bail!(
                        "Unknown key `{key}` (allowed keys: {}{})",
                        LOCATOR_KEYS.join(", "),
                        if extra.is_empty() { String::new() } else { format!(", {}", extra.join(", ")) }
                    );
                }
            }
            let loc: Locator = serde_yaml::from_value(Value::Mapping(loc_map)).map_err(|e| {
                if ja {
                    anyhow!("要素の指定が不正です: {e}")
                } else {
                    anyhow!("Invalid locator: {e}")
                }
            })?;
            Ok((loc, rest))
        }
        _ => bail!("{}", tr("要素の指定は文字列かマップで書いてください", "Locator must be a string or mapping")),
    }
}

fn parse_expectation(v: &Value) -> Result<Expectation> {
    let ja = is_ja();
    match v {
        Value::String(s) => {
            // `expect: ログアウト` は「その要素が表示されている」の省略形
            Ok(Expectation { locator: Locator::smart(s.clone()), ..Default::default() })
        }
        Value::Mapping(m) => {
            let mut mm = Mapping::new();
            for (k, val) in m {
                let key = k.as_str().unwrap_or_default();
                // YAML 上は短い名前を使い、内部表現にマップする
                // `expect: { title: ... }` 単独はページタイトル、ロケーターと併用なら title 属性
                let mapped = match key {
                    "title" if m.len() == 1 => "titleIs",
                    other => other,
                };
                mm.insert(Value::from(mapped), val.clone());
            }
            let allowed = [
                LOCATOR_KEYS,
                &["visible", "hidden", "hasText", "contains", "value", "count", "enabled", "checked", "url", "titleIs"],
            ]
            .concat();
            for k in mm.keys().filter_map(|k| k.as_str()) {
                if !allowed.contains(&k) {
                    if ja {
                        bail!("expect の未知のキー `{k}` です");
                    } else {
                        bail!("Unknown key `{k}` in `expect`");
                    }
                }
            }
            serde_yaml::from_value(Value::Mapping(mm)).map_err(|e| {
                if ja {
                    anyhow!("expect が不正です: {e}")
                } else {
                    anyhow!("Invalid `expect`: {e}")
                }
            })
        }
        _ => bail!("{}", tr("expect は文字列かマップで書いてください", "`expect` must be a string or mapping")),
    }
}

/// 各ステップの開始行（`  - ` で始まる行）を、`steps:` 以降から順に拾う。
fn locate_step_lines(text: &str) -> Vec<usize> {
    let mut lines = Vec::new();
    let mut in_steps = false;
    let mut indent: Option<usize> = None;
    for (i, line) in text.lines().enumerate() {
        let trimmed = line.trim_start();
        if !in_steps {
            if line.starts_with("steps:") {
                in_steps = true;
            }
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cur_indent = line.len() - trimmed.len();
        if cur_indent == 0 && !trimmed.starts_with('-') {
            break; // 次のトップレベルキー
        }
        if trimmed.starts_with("- ") || trimmed == "-" {
            match indent {
                None => {
                    indent = Some(cur_indent);
                    lines.push(i + 1);
                }
                Some(ind) if ind == cur_indent => lines.push(i + 1),
                _ => {}
            }
        }
    }
    lines
}

fn find_key_line(text: &str, key: &str) -> Option<usize> {
    let prefix = format!("{key}:");
    text.lines().position(|l| l.trim_start().starts_with(&prefix)).map(|i| i + 1)
}

// ───────────────────────── シリアライズ ─────────────────────────

/// ロケーターを YAML 値にする。スマート指定だけなら文字列 1 つに畳む。
pub fn locator_to_value(loc: &Locator) -> Value {
    if loc.target.is_some()
        && loc.role.is_none()
        && loc.label.is_none()
        && loc.placeholder.is_none()
        && loc.text.is_none()
        && loc.test_id.is_none()
        && loc.alt.is_none()
        && loc.title.is_none()
        && loc.css.is_none()
        && loc.nth.is_none()
        && loc.within.is_none()
        && loc.exact.is_none()
    {
        return Value::from(loc.target.clone().unwrap_or_default());
    }
    serde_yaml::to_value(loc).unwrap_or(Value::Null)
}

fn locator_mapping(loc: &Locator) -> Mapping {
    match serde_yaml::to_value(loc) {
        Ok(Value::Mapping(m)) => m,
        _ => Mapping::new(),
    }
}

fn expectation_to_value(e: &Expectation) -> Value {
    let mut m = Mapping::new();
    if let Some(u) = &e.url {
        m.insert("url".into(), u.clone().into());
    }
    if let Some(t) = &e.title_is {
        if e.locator.is_empty() {
            m.insert("title".into(), t.clone().into());
        } else {
            m.insert("titleIs".into(), t.clone().into());
        }
    }
    for (k, v) in locator_mapping(&e.locator) {
        m.insert(k, v);
    }
    let mut put_bool = |k: &str, v: Option<bool>| {
        if let Some(b) = v {
            m.insert(k.into(), b.into());
        }
    };
    put_bool("visible", e.visible);
    put_bool("hidden", e.hidden);
    put_bool("enabled", e.enabled);
    put_bool("checked", e.checked);
    if let Some(t) = &e.has_text {
        m.insert("hasText".into(), t.clone().into());
    }
    if let Some(t) = &e.contains {
        m.insert("contains".into(), t.clone().into());
    }
    if let Some(t) = &e.value {
        m.insert("value".into(), t.clone().into());
    }
    if let Some(c) = e.count {
        m.insert("count".into(), c.into());
    }
    if m.len() == 1 && !e.locator.is_empty() && e.locator.target.is_some() {
        return Value::from(e.locator.target.clone().unwrap_or_default());
    }
    Value::Mapping(m)
}

pub fn step_to_value(step: &Step) -> Value {
    let mut m = Mapping::new();
    let with_locator = |loc: &Locator, extra: &[(&str, &String)]| -> Value {
        if extra.is_empty() {
            return locator_to_value(loc);
        }
        let mut lm = locator_mapping(loc);
        for (k, v) in extra {
            lm.insert(Value::from(*k), Value::from((*v).clone()));
        }
        Value::Mapping(lm)
    };
    let (key, val): (&str, Value) = match &step.kind {
        StepKind::Open { url } => ("open", url.clone().into()),
        StepKind::Act { instruction } => ("act", instruction.clone().into()),
        StepKind::Assert { claim } => ("assert", claim.clone().into()),
        StepKind::Click { target } => ("click", locator_to_value(target)),
        StepKind::DblClick { target } => ("dblclick", locator_to_value(target)),
        StepKind::Hover { target } => ("hover", locator_to_value(target)),
        StepKind::Check { target } => ("check", locator_to_value(target)),
        StepKind::Uncheck { target } => ("uncheck", locator_to_value(target)),
        StepKind::Fill { target, value } => ("fill", with_locator(target, &[("value", value)])),
        StepKind::Select { target, option } => {
            ("select", with_locator(target, &[("option", option)]))
        }
        StepKind::Press { key, target } => match target {
            Some(t) => ("press", with_locator(t, &[("key", key)])),
            None => ("press", key.clone().into()),
        },
        StepKind::Scroll { target } => {
            ("scroll", target.as_ref().map(locator_to_value).unwrap_or(Value::Null))
        }
        StepKind::Expect { expect } => ("expect", expectation_to_value(expect)),
        StepKind::Wait { expect, ms } => match (expect, ms) {
            (Some(e), _) => ("wait", expectation_to_value(e)),
            (None, Some(ms)) => {
                let mut mm = Mapping::new();
                mm.insert("ms".into(), (*ms).into());
                ("wait", Value::Mapping(mm))
            }
            _ => ("wait", Value::Null),
        },
        StepKind::Screenshot { name } => ("screenshot", name.clone().into()),
    };
    m.insert(key.into(), val);
    if let Some(n) = &step.note {
        m.insert("note".into(), n.clone().into());
    }
    if let Some(t) = step.timeout_ms {
        m.insert("timeout".into(), t.into());
    }
    Value::Mapping(m)
}

/// フローを人が読みやすい YAML に書き出す（キー順を固定し、差分を安定させる）。
pub fn serialize_flow(flow: &Flow) -> String {
    let mut m = Mapping::new();
    m.insert("title".into(), flow.title.clone().into());
    if !flow.description.is_empty() {
        m.insert("description".into(), flow.description.clone().into());
    }
    if !flow.tags.is_empty() {
        m.insert(
            "tags".into(),
            Value::Sequence(flow.tags.iter().map(|t| Value::from(t.clone())).collect()),
        );
    }
    if let Some(p) = &flow.priority {
        m.insert("priority".into(), p.clone().into());
    }
    if let Some(s) = &flow.start {
        m.insert("start".into(), s.clone().into());
    }
    if let Some(vp) = &flow.viewport {
        m.insert("viewport".into(), serde_yaml::to_value(vp).unwrap_or(Value::Null));
    }
    if !flow.vars.is_empty() {
        let mut vm = Mapping::new();
        for (k, v) in &flow.vars {
            vm.insert(k.clone().into(), v.clone().into());
        }
        m.insert("vars".into(), Value::Mapping(vm));
    }
    m.insert("steps".into(), Value::Sequence(flow.steps.iter().map(step_to_value).collect()));
    let body = serde_yaml::to_string(&Value::Mapping(m)).unwrap_or_default();
    // steps の各要素の間に空行は入れないが、steps の前に 1 行空けて読みやすくする
    body.replacen("\nsteps:\n", "\n\nsteps:\n", 1)
}

/// YAML の値を 1 行のフロースタイルで書く（`{ role: button, name: 保存 }`）。
pub fn inline_yaml(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => yaml_scalar(s),
        Value::Sequence(xs) => format!("[{}]", xs.iter().map(inline_yaml).collect::<Vec<_>>().join(", ")),
        Value::Mapping(m) => {
            if m.is_empty() {
                return "{}".into();
            }
            let parts: Vec<String> = m.iter().map(|(k, v)| format!("{}: {}", inline_yaml(k), inline_yaml(v))).collect();
            format!("{{ {} }}", parts.join(", "))
        }
        Value::Tagged(t) => inline_yaml(&t.value),
    }
}

/// 文字列をプレーンスカラーで書けるならそのまま、危ういときは JSON 形式の二重引用符で書く。
fn yaml_scalar(s: &str) -> String {
    const SPECIAL: &[char] = &[':', '{', '}', '[', ']', ',', '#', '&', '*', '!', '|', '>', '\'', '"', '%', '@', '`', '\\', '\n', '\t'];
    let lower = s.to_ascii_lowercase();
    let ambiguous = matches!(lower.as_str(), "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "~" | "y" | "n")
        || s.parse::<f64>().is_ok();
    let plain = !s.is_empty()
        && !ambiguous
        && !s.contains(SPECIAL)
        && !s.starts_with(['-', '?', ' ', '$'])
        && !s.ends_with(' ');
    if plain { s.to_string() } else { serde_json::to_string(s).unwrap_or_else(|_| format!("{s:?}")) }
}

/// ステップを 1 項目分の YAML 行に書く（`indent` は `-` の前の空白）。注記はコメントにしない。
pub fn step_yaml_lines(step: &Step, indent: &str) -> Vec<String> {
    let mut plain = step.clone();
    plain.note = None;
    let Value::Mapping(m) = step_to_value(&plain) else { return vec![] };
    let mut out = Vec::new();
    for (i, (k, v)) in m.iter().enumerate() {
        let line = format!("{}: {}", inline_yaml(k), inline_yaml(v));
        if i == 0 {
            out.push(format!("{indent}- {line}"));
        } else {
            out.push(format!("{indent}  {line}"));
        }
    }
    out
}

/// 元のテキストの書式を保ったまま、`index` 番目のステップを置き換えた YAML を作る。
/// 置き換え後を読み直して期待どおりのステップ列にならなければ `None`（呼び出し側で全体を書き直す）。
pub fn splice_steps_text(text: &str, flow: &Flow, index: usize, replacement: &[Step], comment: Option<&str>) -> Option<String> {
    let step = flow.steps.get(index)?;
    let start_line = step.line?; // 1 始まり
    let lines: Vec<&str> = text.lines().collect();
    let first = *lines.get(start_line - 1)?;
    let dash_col = first.find('-')?;
    if !first[..dash_col].chars().all(|c| c == ' ') {
        return None;
    }
    let indent = &first[..dash_col];
    // ステップの終わり: 次のステップの行か、`-` 以下の字下げの行の直前
    let mut end = start_line; // 排他的（0 始まりの行番号で start_line は次の行）
    while end < lines.len() {
        let l = lines[end];
        let trimmed = l.trim_start();
        let col = l.len() - trimmed.len();
        if !trimmed.is_empty() && col <= dash_col {
            break;
        }
        end += 1;
    }
    // 末尾の空行・コメント行は次の要素側に残す
    while end > start_line && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    let mut new_lines: Vec<String> = lines[..start_line - 1].iter().map(|s| s.to_string()).collect();
    if let Some(c) = comment {
        new_lines.push(format!("{indent}# {}", c.replace('\n', " ")));
    }
    for st in replacement {
        new_lines.extend(step_yaml_lines(st, indent));
    }
    new_lines.extend(lines[end..].iter().map(|s| s.to_string()));
    let mut out = new_lines.join("\n");
    if text.ends_with('\n') {
        out.push('\n');
    }
    // 検証: 読み直したステップ列が期待どおりか
    let reparsed = parse_flow(&flow.id, &out).ok()?;
    let mut expected = flow.steps.clone();
    expected.splice(index..=index, replacement.iter().cloned());
    let same = reparsed.steps.len() == expected.len()
        && reparsed.steps.iter().zip(&expected).all(|(a, b)| canonical_step(a) == canonical_step(b) && a.timeout_ms == b.timeout_ms);
    let meta_same = reparsed.title == flow.title && reparsed.vars == flow.vars && reparsed.start == flow.start;
    (same && meta_same).then_some(out)
}

/// 決定論的ステップ配列（AI の出力・キャッシュ）を JSON 値から読む。
pub fn parse_steps_json(v: &serde_json::Value) -> Result<Vec<Step>> {
    let ja = is_ja();
    let arr = v.as_array().ok_or_else(|| anyhow!("{}", tr("steps は配列である必要があります", "`steps` must be an array")))?;
    let mut out = Vec::new();
    for (i, item) in arr.iter().enumerate() {
        let yaml: Value = serde_yaml::to_value(item)?;
        let step = parse_step(&yaml).map_err(|e| {
            if ja {
                anyhow!("ステップ {}: {e}", i + 1)
            } else {
                anyhow!("Step {}: {e}", i + 1)
            }
        })?;
        out.push(step);
    }
    Ok(out)
}

/// ステップを正規化した文字列（キャッシュキー計算用）。行番号は含めない。
pub fn canonical_step(step: &Step) -> String {
    let mut s = step.clone();
    s.line = None;
    serde_json::to_string(&s.kind).unwrap_or_default()
}

/// `${name}` / `${env.NAME}` を展開する。未定義の変数は `Err` で名前を返す。
pub fn interpolate(
    template: &str,
    vars: &BTreeMap<String, String>,
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<String, String> {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Ok(out);
        };
        let name = after[..end].trim();
        let value = if let Some(env_name) = name.strip_prefix("env.") {
            env(env_name)
        } else {
            vars.get(name).cloned()
        };
        match value {
            Some(v) => out.push_str(&v),
            None => return Err(name.to_string()),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// テンプレート中の変数参照の一覧。
pub fn referenced_vars(template: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else { break };
        out.push(after[..end].trim().to_string());
        rest = &after[end + 1..];
    }
    out
}

/// ステップ内のすべての文字列テンプレート（変数の検査に使う）。
pub fn step_templates(step: &Step) -> Vec<&str> {
    let mut v: Vec<&str> = Vec::new();
    match &step.kind {
        StepKind::Open { url } => v.push(url),
        StepKind::Act { instruction } => v.push(instruction),
        StepKind::Assert { claim } => v.push(claim),
        StepKind::Fill { value, .. } => v.push(value),
        StepKind::Select { option, .. } => v.push(option),
        StepKind::Expect { expect } | StepKind::Wait { expect: Some(expect), .. } => {
            if let Some(t) = &expect.has_text {
                v.push(t);
            }
            if let Some(t) = &expect.contains {
                v.push(t);
            }
            if let Some(t) = &expect.value {
                v.push(t);
            }
            if let Some(t) = &expect.url {
                v.push(t);
            }
        }
        _ => {}
    }
    v
}

/// ファイル名として安全なフロー ID にする（英小文字・数字・ハイフン）。
pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() { "flow".into() } else { out.chars().take(60).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"title: ログイン
tags: [smoke, auth]
vars:
  email: demo@example.com
steps:
  - open: /login
  - act: メールアドレスに ${email} を入力する
  - fill: { label: パスワード, value: "${env.PW}" }
  - click: ログイン
  - expect: { url: /dashboard }
  - expect: { role: heading, name: ダッシュボード }
  - assert: ようこそメッセージが表示されている
  - press: Enter
  - wait: { text: 保存しました }
  - screenshot: done
"#;

    #[test]
    fn parses_hybrid_flow_with_line_numbers() {
        let f = parse_flow("login", SAMPLE).unwrap();
        assert_eq!(f.title, "ログイン");
        assert_eq!(f.tags, vec!["smoke", "auth"]);
        assert_eq!(f.steps.len(), 10);
        assert_eq!(f.steps[0].line, Some(6));
        assert!(matches!(f.steps[1].kind, StepKind::Act { .. }));
        match &f.steps[3].kind {
            StepKind::Click { target } => assert_eq!(target.target.as_deref(), Some("ログイン")),
            k => panic!("unexpected {k:?}"),
        }
        match &f.steps[5].kind {
            StepKind::Expect { expect } => {
                assert_eq!(expect.locator.role.as_deref(), Some("heading"))
            }
            k => panic!("unexpected {k:?}"),
        }
    }

    #[test]
    fn roundtrip_is_stable() {
        let f = parse_flow("login", SAMPLE).unwrap();
        let yaml = serialize_flow(&f);
        let f2 = parse_flow("login", &yaml).unwrap();
        let strip = |f: &Flow| f.steps.iter().map(canonical_step).collect::<Vec<_>>();
        assert_eq!(strip(&f), strip(&f2));
        assert_eq!(serialize_flow(&f2), yaml);
    }

    #[test]
    fn rejects_two_actions_in_one_step() {
        let err = parse_flow("x", "title: x\nsteps:\n  - click: a\n    fill: b\n").unwrap_err();
        assert!(err.message.contains("click") && err.message.contains("fill"), "{}", err.message);
        assert_eq!(err.line, Some(3));
    }

    #[test]
    fn rejects_unknown_key_with_line() {
        let err = parse_flow("x", "title: x\nsteps:\n  - open: /\n  - tap: a\n").unwrap_err();
        assert!(err.message.contains("tap"));
        assert_eq!(err.line, Some(4));
    }

    #[test]
    fn interpolates_vars_and_env() {
        let mut vars = BTreeMap::new();
        vars.insert("a".into(), "X".into());
        let env = |k: &str| if k == "B" { Some("Y".to_string()) } else { None };
        assert_eq!(interpolate("${a}-${env.B}", &vars, &env).unwrap(), "X-Y");
        assert_eq!(interpolate("${missing}", &vars, &env).unwrap_err(), "missing");
    }

    #[test]
    fn parses_ai_steps_json() {
        let v = serde_json::json!([
            {"fill": {"label": "Email", "value": "a@b"}},
            {"click": {"role": "button", "name": "Sign in"}}
        ]);
        let steps = parse_steps_json(&v).unwrap();
        assert_eq!(steps.len(), 2);
    }

    #[test]
    fn slugify_handles_japanese() {
        assert_eq!(slugify("Login Flow!"), "login-flow");
        assert_eq!(slugify("ログイン"), "flow");
    }

    #[test]
    fn splice_keeps_surrounding_format() {
        let text = "title: t\nsteps:\n  # ログイン\n  - open: /login\n  - assert: 見出しが出ている\n  - click: { role: button, name: 送信 }   # 送信する\n";
        let f = parse_flow("t", text).unwrap();
        let repl = vec![
            Step::new(StepKind::Expect { expect: Expectation { locator: Locator { role: Some("heading".into()), name: Some("ログイン: 会員".into()), ..Default::default() }, ..Default::default() } }),
            Step::new(StepKind::Expect { expect: Expectation { url: Some("/login".into()), ..Default::default() } }),
        ];
        let out = splice_steps_text(text, &f, 1, &repl, Some("hardened: 見出しが出ている")).unwrap();
        assert!(out.contains("  # ログイン\n  - open: /login\n  # hardened: 見出しが出ている\n  - expect: { role: heading, name: \"ログイン: 会員\" }\n  - expect: { url: /login }\n  - click: { role: button, name: 送信 }   # 送信する\n"), "{out}");
    }

    #[test]
    fn splice_multiline_last_step() {
        let text = "title: t\nsteps:\n- open: /\n- fill:\n    label: 名前\n    value: \"${who}\"\nvars:\n  who: a\n";
        let f = parse_flow("t", text).unwrap();
        let repl = vec![Step::new(StepKind::Fill { target: Locator { label: Some("氏名".into()), ..Default::default() }, value: "${who}".into() })];
        let out = splice_steps_text(text, &f, 1, &repl, None).unwrap();
        assert!(out.contains("- fill: { label: 氏名, value: \"${who}\" }\nvars:\n"), "{out}");
    }

    #[test]
    fn inline_yaml_quotes_ambiguous_scalars() {
        assert_eq!(yaml_scalar("2"), "\"2\"");
        assert_eq!(yaml_scalar("yes"), "\"yes\"");
        assert_eq!(yaml_scalar("¥720"), "¥720");
        assert_eq!(yaml_scalar("注文番号:"), "\"注文番号:\"");
        assert_eq!(yaml_scalar("- x"), "\"- x\"");
    }
}
