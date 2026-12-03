//! AI タスク（すべて `claude -p` の読み取り専用モード）。
//!
//! - `analyze_repo`: リポジトリを読み、画面・ジャーニー・起動方法・認証を解析する
//! - `generate_flow`: ジャーニーや自然言語の要望からフローを作る（ソースを読んで実際の文言を使う）
//! - `edit_flow`: 指示でフローを書き換える（Cmd+K）
//! - `review_flow`: 別の立場でフローを批判的にレビューし、直した版を出す
//! - `resolve_act`: 画面を観測して自然言語の操作を決定論的ステップに解決する
//! - `judge_assert`: 自然言語の主張を判定し、固定化（Harden）用の expect 案を出す
//! - `triage_failure`: 失敗の原因（テスト不備 / アプリ不具合 / 不安定 / 環境）を判定する

use crate::claude::{ClaudeProgress, ClaudeRequest, ClaudeResponse, ToolScope, run_claude};
use crate::prompts::*;
use anyhow::{Result, anyhow, bail};
use e2e_core::flow::{Flow, Step, parse_flow, parse_steps_json, serialize_flow, slugify, splice_steps_text};
use e2e_core::lint::lint_flow;
use e2e_core::report::{RunReport, StepStatus, Triage};
use e2e_core::scan::RepoScan;
use e2e_core::workspace::{AppProfile, AuthInfo, Journey, ScreenInfo, StartCommand};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub type ProgressFn = Arc<dyn Fn(ClaudeProgress) + Send + Sync>;

pub fn noop_progress() -> ProgressFn {
    Arc::new(|_| {})
}

async fn call(req: ClaudeRequest, progress: &ProgressFn) -> Result<ClaudeResponse> {
    let p = progress.clone();
    run_claude(&req, move |ev| p(ev)).await
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string()
}

// ───────────────────────── 解析 ─────────────────────────

pub async fn analyze_repo(
    repo: &Path,
    scan: &RepoScan,
    model: Option<String>,
    progress: &ProgressFn,
) -> Result<(AppProfile, ClaudeResponse)> {
    let routes: String = scan
        .routes
        .iter()
        .take(80)
        .map(|r| format!("- {} ({}: {})", r.path, r.kind, r.source))
        .collect::<Vec<_>>()
        .join("\n");
    let scripts: String = scan.scripts.iter().map(|(k, v)| format!("- {k}: {v}")).collect::<Vec<_>>().join("\n");
    let prompt = format!(
        r#"あなたは E2E テスト設計のエキスパートです。カレントディレクトリのリポジトリ（{name}）の Web アプリを読み解き、E2E テストの計画に必要な情報をまとめてください。

## 静的スキャンで分かっている事実
- フレームワーク: {fw}
- パッケージマネージャ: {pm}
- 起動コマンド候補: {dev}
- 既存の E2E テスト: {tests}
- package.json の scripts:
{scripts}
- 検出したルート（画面）の候補:
{routes}

## やること
1. ルーティング・画面コンポーネント・フォーム・API 呼び出しを Read / Grep / Glob で読み、ユーザーが触る主要な画面を `screens` にまとめる（path は実際の URL パス。動的セグメントは `:id`）。
2. アプリをローカルで起動するコマンドを `start` に書く。ポートは環境変数 PORT で渡すので、可能なら PORT を読むコマンドにする（Vite なら `npm run dev -- --port $PORT --strictPort`、Next.js なら `npm run dev -- -p $PORT`）。PORT を読めない場合は固定ポートを `port` に書く。`ready_path` は起動完了を確かめるパス。
3. 認証が必要か、どう通すか（テスト用アカウント・モック・シード）を `auth` に書く。
4. ビジネス上の重要度と壊れやすさから、E2E で守るべきユーザージャーニーを 5〜12 個 `journeys` に挙げる。`id` は英小文字・数字・ハイフンで一意に。`outline` は 3〜8 手順の日本語の箇条書き（画面上の実際の文言を「」で引用する）。`priority` は high / medium / low。
5. テストデータの前提（シード・固定アカウント・外部 API への依存）を `test_data_notes` に、E2E 化のリスク（外部決済・メール送信・時刻依存など）を `risks` に書く。

## 制約
- 推測で書かず、読んだソースに基づく。根拠ファイルは screens の `source` に書く。
- 出力は日本語。ただし画面上の文言・パス・コマンドは原文のまま。
- ファイルの変更はしない（読み取り専用）。

README の抜粋:
<readme>
{readme}
</readme>
{notice}
"#,
        name = scan.name,
        fw = if scan.frameworks.is_empty() { "不明".into() } else { scan.frameworks.join(", ") },
        pm = scan.package_manager.as_deref().unwrap_or("不明"),
        dev = if scan.dev_commands.is_empty() { "なし".into() } else { scan.dev_commands.join(" / ") },
        tests = if scan.existing_tests.is_empty() { "なし".into() } else { scan.existing_tests.iter().take(10).cloned().collect::<Vec<_>>().join(", ") },
        scripts = if scripts.is_empty() { "（なし）".into() } else { scripts },
        routes = if routes.is_empty() { "（検出なし）".into() } else { routes },
        readme = escape_tag(&clip(&scan.readme_excerpt, 1500), "readme"),
        notice = DATA_NOTICE,
    );
    let resp = call(
        ClaudeRequest {
            purpose: "リポジトリ解析".into(),
            prompt,
            schema: ANALYZE_SCHEMA,
            tools: ToolScope::ReadOnlyRepo,
            add_dirs: vec![],
            cwd: Some(repo.to_path_buf()),
            model,
            timeout: Duration::from_secs(900),
        },
        progress,
    )
    .await?;
    let v = &resp.value;
    let start = v.get("start").map(|st| StartCommand {
        command: s(st, "command"),
        port: st.get("port").and_then(|p| p.as_u64()).map(|p| p as u16).filter(|p| *p > 0),
        ready_path: Some(s(st, "ready_path")).filter(|x| !x.is_empty()).unwrap_or_else(|| "/".into()),
        env: st
            .get("env")
            .and_then(|e| e.as_object())
            .map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect())
            .unwrap_or_default(),
        cwd: Some(s(st, "cwd")).filter(|x| !x.is_empty() && x != "."),
    }).filter(|st| !st.command.trim().is_empty());
    let auth = v.get("auth").map(|a| AuthInfo {
        required: a.get("required").and_then(|r| r.as_bool()).unwrap_or(false),
        method: s(a, "method"),
        notes: s(a, "notes"),
    }).unwrap_or_default();
    let screens = v.get("screens").and_then(|x| x.as_array()).map(|arr| {
        arr.iter().map(|it| ScreenInfo {
            path: s(it, "path"),
            name: s(it, "name"),
            purpose: s(it, "purpose"),
            source: Some(s(it, "source")).filter(|x| !x.is_empty()),
        }).collect()
    }).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let journeys = v.get("journeys").and_then(|x| x.as_array()).map(|arr| {
        arr.iter().map(|it| {
            let mut id = slugify(&s(it, "id"));
            if id == "flow" {
                id = slugify(&s(it, "title"));
            }
            while !seen.insert(id.clone()) {
                id.push_str("-2");
            }
            Journey {
                id,
                title: s(it, "title"),
                priority: s(it, "priority"),
                rationale: s(it, "rationale"),
                outline: it.get("outline").and_then(|o| o.as_array()).map(|o| o.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
                covered_by: None,
            }
        }).collect()
    }).unwrap_or_default();
    let profile = AppProfile {
        summary: s(v, "summary"),
        framework: s(v, "framework"),
        start,
        auth,
        screens,
        journeys,
        test_data_notes: s(v, "test_data_notes"),
        risks: v.get("risks").and_then(|r| r.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        model: resp.model.clone(),
    };
    Ok((profile, resp))
}

// ───────────────────────── 作成・編集 ─────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedFlow {
    pub id: String,
    pub yaml: String,
    pub summary: String,
    pub assumptions: Vec<String>,
    pub cost_usd: Option<f64>,
    pub model: Option<String>,
}

fn profile_section(profile: Option<&AppProfile>) -> String {
    match profile {
        Some(p) => {
            let screens: String = p.screens.iter().take(40).map(|sc| format!("- {} {}: {}", sc.path, sc.name, sc.purpose)).collect::<Vec<_>>().join("\n");
            format!(
                "## アプリの解析結果\n{}\nフレームワーク: {}\n認証: {}（{}）{}\nテストデータ: {}\n画面:\n{}\n",
                p.summary,
                p.framework,
                if p.auth.required { "必要" } else { "不要" },
                p.auth.method,
                if p.auth.notes.is_empty() { String::new() } else { format!(" — {}", p.auth.notes) },
                p.test_data_notes,
                screens
            )
        }
        None => "## アプリの解析結果\n（未解析。必要ならソースを読んで把握してください）\n".into(),
    }
}

/// 生成された YAML を検証し、エラーがあれば 1 回だけ AI に直させる。
async fn validated_flow(
    mut req: ClaudeRequest,
    progress: &ProgressFn,
    fallback_id: &str,
) -> Result<GeneratedFlow> {
    let mut last_err = String::new();
    let mut total_cost = 0.0;
    for attempt in 0..2 {
        if attempt == 1 {
            req.prompt.push_str(&format!(
                "\n\n## 前回の出力の問題\n前回の YAML は次の理由で読み込めませんでした。DSL リファレンスに従って直し、全文を出し直してください:\n{last_err}\n"
            ));
        }
        let resp = call(req.clone(), progress).await?;
        total_cost += resp.cost_usd.unwrap_or(0.0);
        let v = &resp.value;
        let mut id = slugify(&s(v, "id"));
        if id == "flow" {
            id = slugify(fallback_id);
        }
        let yaml = s(v, "yaml");
        match parse_flow(&id, &yaml) {
            Ok(flow) => {
                let health = lint_flow(&flow, None);
                let errors: Vec<String> = health
                    .diagnostics
                    .iter()
                    .filter(|d| d.severity == e2e_core::lint::Severity::Error)
                    .map(|d| format!("{}: {}", d.code, d.message))
                    .collect();
                if !errors.is_empty() && attempt == 0 {
                    last_err = errors.join("\n");
                    continue;
                }
                return Ok(GeneratedFlow {
                    id,
                    yaml: normalize_yaml(&yaml),
                    summary: s(v, "summary"),
                    assumptions: v.get("assumptions").and_then(|a| a.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
                    cost_usd: Some(total_cost),
                    model: resp.model,
                });
            }
            Err(e) => {
                last_err = format!("{}（行 {:?}）", e.message, e.line);
            }
        }
    }
    bail!("AI が有効なフローを出力できませんでした: {last_err}")
}

fn normalize_yaml(yaml: &str) -> String {
    let mut y = yaml.trim().trim_start_matches("```yaml").trim_start_matches("```").trim_end_matches("```").trim().to_string();
    y.push('\n');
    y
}

pub struct GenerateInput<'a> {
    pub repo: &'a Path,
    pub profile: Option<&'a AppProfile>,
    pub journey: Option<&'a Journey>,
    pub request: &'a str,
    pub existing_ids: &'a [String],
    pub base_url: Option<&'a str>,
    pub model: Option<String>,
}

pub async fn generate_flow(input: GenerateInput<'_>, progress: &ProgressFn) -> Result<GeneratedFlow> {
    let goal = match input.journey {
        Some(j) => format!(
            "ジャーニー「{}」（id: {}、優先度: {}）\n理由: {}\n手順の概略:\n{}\n{}",
            j.title,
            j.id,
            j.priority,
            j.rationale,
            j.outline.iter().map(|o| format!("- {o}")).collect::<Vec<_>>().join("\n"),
            if input.request.trim().is_empty() { String::new() } else { format!("\n追加の要望: {}", input.request) }
        ),
        None => input.request.to_string(),
    };
    let prompt = format!(
        r#"あなたは E2E テストを書くシニア QA エンジニアです。次のテスト対象を、下の DSL でフローとして書いてください。

## テスト対象
<goal>
{goal}
</goal>

{profile}
## 書き方の手順
1. 該当する画面のコンポーネント・ルーティング・フォームのソースを Read / Grep で読み、ボタンの文言・ラベル・見出し・ロール・data-testid を確かめる。
2. ソースで確定できた要素は決定論的ステップ（role+name / label / testId）で書く。確定できない操作だけ `act` にする。
3. 各操作のまとまりの後に、ユーザーに見える結果を確かめる検証を置く。最後は必ずジャーニーのゴールを確かめる検証で終える。
4. テストデータの前提（ログインアカウントなど）は vars と ${{env.NAME}} にまとめ、assumptions に書く。
5. `id` は英小文字・数字・ハイフン。既存の ID（{existing}）と重ならないようにする{jid}。

{dsl}
## 制約
- 出力の `yaml` はフロー YAML の全文だけ（コードフェンス無し）。タイトル・説明・act / assert は日本語。
- 画面に表示される文言は翻訳・言い換えせず原文どおりに書く。
- ファイルは変更しない（読み取り専用）。
{base}{notice}
"#,
        goal = escape_tag(&goal, "goal"),
        profile = profile_section(input.profile),
        existing = if input.existing_ids.is_empty() { "なし".into() } else { input.existing_ids.join(", ") },
        jid = input.journey.map(|j| format!("。可能なら `{}` を使う", j.id)).unwrap_or_default(),
        dsl = DSL_REFERENCE,
        base = input.base_url.map(|b| format!("- アプリは {b} で動いている。open にはパスを書く。\n")).unwrap_or_default(),
        notice = DATA_NOTICE,
    );
    let fallback = input.journey.map(|j| j.id.clone()).unwrap_or_else(|| "new-flow".into());
    validated_flow(
        ClaudeRequest {
            purpose: "フロー作成".into(),
            prompt,
            schema: FLOW_SCHEMA,
            tools: ToolScope::ReadOnlyRepo,
            add_dirs: vec![],
            cwd: Some(input.repo.to_path_buf()),
            model: input.model,
            timeout: Duration::from_secs(600),
        },
        progress,
        &fallback,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn edit_flow(
    repo: &Path,
    flow_id: &str,
    current_yaml: &str,
    instruction: &str,
    profile: Option<&AppProfile>,
    selection: Option<&str>,
    model: Option<String>,
    progress: &ProgressFn,
) -> Result<GeneratedFlow> {
    let prompt = format!(
        r#"あなたは E2E テストを書くシニア QA エンジニアです。次のフローを、指示に従って書き換えてください。

## 指示
<instruction>
{instruction}
</instruction>
{selection}
## 現在のフロー（{flow_id}）
<flow>
{current}
</flow>

{profile}
## 書き換えの方針
- 指示に関係しない部分は変えない（差分を最小にする）。
- 新しい要素を参照するときは、ソースを Read / Grep で読んで実際の文言・ロールを確かめる。
- `id` は「{flow_id}」のまま返す。

{dsl}
## 制約
- 出力の `yaml` は書き換え後のフロー全文（コードフェンス無し）。`summary` に変更点を 1〜3 文で書く。
- ファイルは変更しない（読み取り専用）。
{notice}
"#,
        instruction = escape_tag(instruction, "instruction"),
        selection = selection.filter(|x| !x.trim().is_empty()).map(|sel| format!("\n## 特に対象とする部分（エディタで選択中）\n<selection>\n{}\n</selection>\n", escape_tag(sel, "selection"))).unwrap_or_default(),
        flow_id = flow_id,
        current = escape_tag(current_yaml, "flow"),
        profile = profile_section(profile),
        dsl = DSL_REFERENCE,
        notice = DATA_NOTICE,
    );
    let mut out = validated_flow(
        ClaudeRequest {
            purpose: "フロー編集".into(),
            prompt,
            schema: FLOW_SCHEMA,
            tools: ToolScope::ReadOnlyRepo,
            add_dirs: vec![],
            cwd: Some(repo.to_path_buf()),
            model,
            timeout: Duration::from_secs(600),
        },
        progress,
        flow_id,
    )
    .await?;
    out.id = flow_id.to_string();
    Ok(out)
}

// ───────────────────────── レビュー ─────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewFinding {
    pub severity: String,
    pub step: Option<usize>,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewResult {
    pub summary: String,
    pub score: u8,
    pub findings: Vec<ReviewFinding>,
    pub revised_yaml: Option<String>,
    pub cost_usd: Option<f64>,
    pub model: Option<String>,
}

pub async fn review_flow(
    repo: &Path,
    flow_id: &str,
    yaml: &str,
    profile: Option<&AppProfile>,
    last_run: Option<&RunReport>,
    model: Option<String>,
    progress: &ProgressFn,
) -> Result<ReviewResult> {
    let lint = match parse_flow(flow_id, yaml) {
        Ok(f) => lint_flow(&f, None)
            .diagnostics
            .iter()
            .map(|d| format!("- [{:?}] {}{}: {}", d.severity, d.code, d.step.map(|s| format!(" (ステップ {})", s + 1)).unwrap_or_default(), d.message))
            .collect::<Vec<_>>()
            .join("\n"),
        Err(e) => format!("- パースエラー: {}", e.message),
    };
    let run = last_run.map(|r| {
        let steps: String = r.steps.iter().map(|st| format!("  {}. [{:?}/{:?}] {}{}", st.index + 1, st.status, st.source, st.label, st.error.as_ref().map(|e| format!(" — {e}")).unwrap_or_default())).collect::<Vec<_>>().join("\n");
        format!("## 直近の実行結果（{:?}）\n{steps}\n", r.status)
    }).unwrap_or_default();
    let prompt = format!(
        r#"あなたは E2E テストのレビュアーです。テストを書いた人とは別の立場で、問題を探すつもりでフロー「{flow_id}」をレビューしてください。

<flow>
{yaml}
</flow>

## 静的診断の結果
{lint}
{run}
{profile}
## 観点
- ジャーニーのゴールを本当に確かめているか（検証が弱い・見た目だけ・常に通る検証は blocker）。
- 要素の指定が実際のソースの文言・ロールと一致しているか（Read / Grep で確かめる。食い違いは blocker）。
- act の直後に結果を確かめる検証があるか（無ければ記録がキャッシュされない）。
- 前のテストの状態・データの順序・時刻に依存していないか。秘密情報を直書きしていないか。
- 壊れやすい指定（css・nth・長いテキストの完全一致）を避けているか。
- 自然言語の assert のうち、決定論的な expect に置き換えられるものはないか（should）。
- ステップの粒度が適切か（1 つの act に複数の目的を詰めていないか）。

## 出力
- `findings`: blocker（テストとして誤り・偽陽性/偽陰性）/ should（壊れやすさ・保守性）/ nit（好み）。step は 1 始まり。
- `score`: 0〜100（E2E テストとしての信頼性。blocker があれば 60 未満）。
- `revised_yaml`: blocker と should をすべて直したフロー全文。直すものが無ければ空文字。指摘と関係ない部分は変えない。

{dsl}
{notice}
"#,
        flow_id = flow_id,
        yaml = escape_tag(yaml, "flow"),
        lint = if lint.is_empty() { "（指摘なし）".into() } else { lint },
        run = run,
        profile = profile_section(profile),
        dsl = DSL_REFERENCE,
        notice = DATA_NOTICE,
    );
    let resp = call(
        ClaudeRequest {
            purpose: "フローレビュー".into(),
            prompt,
            schema: REVIEW_SCHEMA,
            tools: ToolScope::ReadOnlyRepo,
            add_dirs: vec![],
            cwd: Some(repo.to_path_buf()),
            model,
            timeout: Duration::from_secs(600),
        },
        progress,
    )
    .await?;
    let v = &resp.value;
    let findings = v.get("findings").and_then(|f| f.as_array()).map(|arr| {
        arr.iter().map(|it| ReviewFinding {
            severity: s(it, "severity"),
            step: it.get("step").and_then(|x| x.as_u64()).map(|x| x as usize),
            title: s(it, "title"),
            detail: s(it, "detail"),
        }).collect()
    }).unwrap_or_default();
    let revised = Some(s(v, "revised_yaml")).filter(|y| !y.trim().is_empty()).map(|y| normalize_yaml(&y));
    // 直した版が壊れていたら採用しない（レビュー結果だけ返す）
    let revised = revised.filter(|y| parse_flow(flow_id, y).is_ok());
    Ok(ReviewResult {
        summary: s(v, "summary"),
        score: v.get("score").and_then(|x| x.as_u64()).unwrap_or(0).min(100) as u8,
        findings,
        revised_yaml: revised,
        cost_usd: resp.cost_usd,
        model: resp.model,
    })
}

// ───────────────────────── 実行時: act / assert ─────────────────────────

#[derive(Debug, Clone)]
pub struct ActDecision {
    /// actions / done / impossible
    pub status: String,
    pub steps: Vec<Step>,
    pub reason: String,
    pub response: ClaudeResponse,
}

pub struct ActInput<'a> {
    pub instruction: &'a str,
    pub flow: &'a Flow,
    pub step_index: usize,
    pub url: &'a str,
    pub title: &'a str,
    pub aria: &'a str,
    pub screenshot: Option<&'a Path>,
    /// この act で既に実行したステップと結果
    pub history: &'a [(Step, Result<(), String>)],
    pub vars_hint: &'a str,
    pub model: Option<String>,
}

pub async fn resolve_act(input: ActInput<'_>, progress: &ProgressFn) -> Result<ActDecision> {
    let history = if input.history.is_empty() {
        "（まだ何もしていません）".to_string()
    } else {
        input
            .history
            .iter()
            .map(|(st, r)| format!("- {} → {}", st.kind.describe(), match r { Ok(()) => "成功".to_string(), Err(e) => format!("失敗: {e}") }))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let prior: String = input.flow.steps.iter().take(input.step_index).map(|st| format!("- {}", st.kind.describe())).collect::<Vec<_>>().join("\n");
    let shot = input.screenshot.map(|p| format!("\n画面のスクリーンショット: {}（アクセシビリティツリーで判断できないときだけ Read で見る）\n", p.display())).unwrap_or_default();
    let prompt = format!(
        r#"あなたは E2E テストの実行エージェントです。ブラウザの現在の画面を見て、次の指示を達成する操作を決定論的ステップで出してください。

## 指示
<instruction>
{instruction}
</instruction>

## フロー「{title}」でこれまでに実行したステップ
{prior}

## この指示のために既に実行した操作
{history}

## 現在の画面
URL: {url}
タイトル: {ptitle}
{shot}
アクセシビリティツリー（Playwright の aria snapshot）:
<aria>
{aria}
</aria>

## 出力
- 指示がまだ達成されていなければ `status: "actions"` とし、次に行う操作を `steps` に出す。画面遷移やダイアログの表示で画面が変わる操作の後ろには何も続けない（変わった画面を見てから次を決める）。同じ画面で完結する入力・クリックはまとめてよい。
- 指示が既に達成されていれば `status: "done"`、`steps` は空配列。
- この画面からは達成できない（必要な要素が無い・エラー表示など）なら `status: "impossible"`、理由を `reason` に書く。
- `reason` に判断の根拠を日本語で 1〜2 文。

## ステップの JSON 形式（DSL の 1 ステップと同じ）
- {{"click": {{"role": "button", "name": "保存"}}}}
- {{"fill": {{"label": "メールアドレス", "value": "user@example.com"}}}}
- {{"fill": {{"role": "textbox", "name": "検索", "value": "abc"}}}}
- {{"select": {{"label": "国", "option": "日本"}}}}
- {{"press": {{"role": "textbox", "name": "検索", "key": "Enter"}}}} / {{"press": "Escape"}}
- {{"check": {{"role": "checkbox", "name": "同意する"}}}}
- {{"hover": {{"role": "link", "name": "メニュー"}}}}
- {{"open": "/path"}}
- {{"click": {{"role": "button", "name": "削除", "within": {{"role": "row", "name": "項目A"}}}}}}
- 要素は aria snapshot に現れる role と name をそのまま使う（name は一字一句同じ）。role+name で一意にならないときは `within` で親（row / listitem / dialog / region）を絞る。`css` と `nth` は最後の手段。
- 入力値に変数を使う場合は `${{name}}` / `${{env.NAME}}` の形のまま書く（使える変数: {vars}）。秘密の値を推測して書かない。
- 検証ステップ（expect / wait / assert）は出さない。
{notice}
"#,
        instruction = escape_tag(input.instruction, "instruction"),
        title = input.flow.title,
        prior = if prior.is_empty() { "（なし）".into() } else { prior },
        history = history,
        url = input.url,
        ptitle = input.title,
        shot = shot,
        aria = escape_tag(&clip(input.aria, 24_000), "aria"),
        vars = if input.vars_hint.is_empty() { "なし" } else { input.vars_hint },
        notice = DATA_NOTICE,
    );
    let mut add_dirs = Vec::new();
    let tools = match input.screenshot {
        Some(p) => {
            if let Some(dir) = p.parent() {
                add_dirs.push(dir.to_path_buf());
            }
            ToolScope::ReadOnlyImages
        }
        None => ToolScope::None,
    };
    let mut req = ClaudeRequest {
        purpose: "act の解決".into(),
        prompt,
        schema: ACT_SCHEMA,
        tools,
        add_dirs,
        cwd: None,
        model: input.model,
        timeout: Duration::from_secs(240),
    };
    for attempt in 0..2 {
        let resp = call(req.clone(), progress).await?;
        let status = s(&resp.value, "status");
        let reason = s(&resp.value, "reason");
        let steps_v = resp.value.get("steps").cloned().unwrap_or(Value::Array(vec![]));
        match parse_steps_json(&steps_v) {
            Ok(steps) => {
                let bad = steps.iter().find(|st| st.kind.is_verification() || st.kind.is_ai());
                if let Some(b) = bad
                    && attempt == 0 {
                        req.prompt.push_str(&format!("\n\n前回の出力に操作以外のステップ（{}）が含まれていました。操作ステップだけを出してください。\n", b.kind.keyword()));
                        continue;
                    }
                let steps = steps.into_iter().filter(|st| !st.kind.is_verification() && !st.kind.is_ai()).collect();
                return Ok(ActDecision { status, steps, reason, response: resp });
            }
            Err(e) if attempt == 0 => {
                req.prompt.push_str(&format!("\n\n前回の steps は次の理由で読めませんでした。形式を直してください: {e}\n"));
            }
            Err(e) => return Err(anyhow!("AI の出力したステップを読めません: {e}")),
        }
    }
    unreachable!()
}

#[derive(Debug, Clone)]
pub struct AssertVerdict {
    pub pass: bool,
    pub reason: String,
    pub evidence: Vec<String>,
    pub harden: Vec<Step>,
    pub response: ClaudeResponse,
}

pub async fn judge_assert(
    claim: &str,
    url: &str,
    title: &str,
    aria: &str,
    screenshot: &Path,
    model: Option<String>,
    progress: &ProgressFn,
) -> Result<AssertVerdict> {
    let prompt = format!(
        r#"あなたは E2E テストの判定者です。ブラウザの現在の画面が、次の主張を満たしているかを厳密に判定してください。

## 主張
<claim>
{claim}
</claim>

## 現在の画面
URL: {url}
タイトル: {title}
スクリーンショット: {shot}（必ず Read で見る）
アクセシビリティツリー:
<aria>
{aria}
</aria>

## 判定の基準
- 主張のすべての要素が画面上で確認できたときだけ `pass: true`。曖昧・一部だけ・確認できないときは false。
- `reason` に判定の根拠を日本語で 1〜3 文。`evidence` に根拠となった画面上の文言・要素を引用する。
- `harden`: 同じ主張を AI 無しで確かめられる決定論的な expect ステップ（JSON）を 1〜3 個。aria snapshot に現れる role / name / テキストをそのまま使う。例: {{"expect": {{"role": "heading", "name": "注文完了"}}}}、{{"expect": {{"role": "status", "contains": "保存しました"}}}}、{{"expect": {{"url": "/orders/complete"}}}}。主張が満たされていないときも、満たされていれば成り立つはずの expect を出す。決定論的に表せないなら空配列。
{notice}
"#,
        claim = escape_tag(claim, "claim"),
        url = url,
        title = title,
        shot = screenshot.display(),
        aria = escape_tag(&clip(aria, 24_000), "aria"),
        notice = DATA_NOTICE,
    );
    let resp = call(
        ClaudeRequest {
            purpose: "assert の判定".into(),
            prompt,
            schema: ASSERT_SCHEMA,
            tools: ToolScope::ReadOnlyImages,
            add_dirs: screenshot.parent().map(|p| vec![p.to_path_buf()]).unwrap_or_default(),
            cwd: None,
            model,
            timeout: Duration::from_secs(240),
        },
        progress,
    )
    .await?;
    let v = &resp.value;
    let harden = v
        .get("harden")
        .map(|h| parse_steps_json(h).unwrap_or_default())
        .unwrap_or_default()
        .into_iter()
        .filter(|st| st.kind.is_verification() && !st.kind.is_ai())
        .collect();
    Ok(AssertVerdict {
        pass: v.get("pass").and_then(|p| p.as_bool()).unwrap_or(false),
        reason: s(v, "reason"),
        evidence: v.get("evidence").and_then(|e| e.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        harden,
        response: resp,
    })
}

// ───────────────────────── トリアージ ─────────────────────────

pub async fn triage_failure(
    repo: &Path,
    report: &RunReport,
    run_dir: &Path,
    aria_at_failure: &str,
    model: Option<String>,
    progress: &ProgressFn,
) -> Result<(Triage, ClaudeResponse)> {
    let failed = report.steps.iter().find(|s| s.status == StepStatus::Failed);
    let steps: String = report
        .steps
        .iter()
        .map(|st| format!("{}. [{:?}/{:?}] {}{}{}", st.index + 1, st.status, st.source, st.label, st.error.as_ref().map(|e| format!("\n   エラー: {e}")).unwrap_or_default(), st.ai_reason.as_ref().map(|r| format!("\n   AI: {r}")).unwrap_or_default()))
        .collect::<Vec<_>>()
        .join("\n");
    let console: String = report.console_errors.iter().take(20).map(|c| format!("- [{}] {}", c.level, c.text)).collect::<Vec<_>>().join("\n");
    let shot = failed.and_then(|f| f.screenshot.as_ref()).map(|p| run_dir.join(p));
    let prompt = format!(
        r#"あなたは E2E テストの失敗を切り分けるエンジニアです。次の実行が失敗した原因を判定してください。

## フロー
<flow>
{flow}
</flow>

## 実行結果（{status:?}、baseURL {base}）
{steps}

## ブラウザのコンソールエラー
{console}

## 失敗時の画面
{shot}
アクセシビリティツリー:
<aria>
{aria}
</aria>

## 判定
- `test_bug`: テストの書き方が誤り（文言・ロールの食い違い、手順の不足、検証が厳しすぎる）。`fixed_yaml` に直したフロー全文を書く。
- `app_bug`: アプリが期待どおりに動いていない（エラー表示・機能が動かない・コンソールの例外）。`bug_report` に再現手順・期待結果・実際の結果を Markdown で書く。
- `flaky`: タイミング依存。`fixed_yaml` に待機（wait / expect）を足した版を書く。
- `environment`: サーバー未起動・ネットワーク・認証情報の不足など。
- ソースを Read / Grep で読み、アプリの意図した挙動を確かめてから判定する。`evidence` に根拠（ファイルと行、画面の文言）を挙げる。
{notice}
"#,
        flow = escape_tag(&report.flow_text, "flow"),
        status = report.status,
        base = report.base_url,
        steps = steps,
        console = if console.is_empty() { "（なし）".into() } else { console },
        shot = shot.as_ref().map(|p| format!("スクリーンショット: {}（Read で見る）", p.display())).unwrap_or_else(|| "（スクリーンショットなし）".into()),
        aria = escape_tag(&clip(aria_at_failure, 16_000), "aria"),
        notice = DATA_NOTICE,
    );
    let resp = call(
        ClaudeRequest {
            purpose: "失敗のトリアージ".into(),
            prompt,
            schema: TRIAGE_SCHEMA,
            tools: ToolScope::ReadOnlyRepo,
            add_dirs: vec![run_dir.to_path_buf()],
            cwd: Some(repo.to_path_buf()),
            model,
            timeout: Duration::from_secs(600),
        },
        progress,
    )
    .await?;
    let v = &resp.value;
    let fixed = Some(s(v, "fixed_yaml")).filter(|y| !y.trim().is_empty()).map(|y| normalize_yaml(&y)).filter(|y| parse_flow(&report.flow_id, y).is_ok());
    let triage = Triage {
        verdict: s(v, "verdict"),
        confidence: s(v, "confidence"),
        summary: s(v, "summary"),
        evidence: v.get("evidence").and_then(|e| e.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        fixed_flow: fixed,
        bug_report: Some(s(v, "bug_report")).filter(|b| !b.trim().is_empty()),
    };
    Ok((triage, resp))
}

/// 自然言語 assert を Harden 案の expect で置き換えた YAML を作る。
pub fn harden_flow_text(flow: &Flow, flow_text: Option<&str>, step_index: usize, replacement: &[Step]) -> Result<String> {
    if replacement.is_empty() {
        bail!("置き換える expect がありません");
    }
    let mut f = flow.clone();
    if step_index >= f.steps.len() {
        bail!("ステップ番号が範囲外です");
    }
    let original = f.steps[step_index].clone();
    let comment = format!("hardened: {}", original.kind.describe());
    if let Some(text) = flow_text
        && let Some(out) = splice_steps_text(text, flow, step_index, replacement, Some(&comment))
    {
        return Ok(out);
    }
    let mut repl: Vec<Step> = replacement.to_vec();
    if let Some(first) = repl.first_mut() {
        first.note = Some(comment);
    }
    f.steps.splice(step_index..=step_index, repl);
    Ok(serialize_flow(&f))
}

/// キャッシュ済み act を決定論的ステップに展開した YAML を作る（act の固定化）。
pub fn inline_act_text(flow: &Flow, flow_text: Option<&str>, step_index: usize, steps: &[Step]) -> Result<String> {
    if steps.is_empty() {
        bail!("展開する記録がありません");
    }
    if step_index >= flow.steps.len() {
        bail!("ステップ番号が範囲外です");
    }
    let mut f = flow.clone();
    let original = f.steps[step_index].clone();
    let comment = format!("from act: {}", original.kind.describe());
    if let Some(text) = flow_text
        && let Some(out) = splice_steps_text(text, flow, step_index, steps, Some(&comment))
    {
        return Ok(out);
    }
    let mut repl: Vec<Step> = steps.to_vec();
    if let Some(first) = repl.first_mut() {
        first.note = Some(comment);
    }
    f.steps.splice(step_index..=step_index, repl);
    Ok(serialize_flow(&f))
}

pub fn runs_root_for(repo: &Path) -> PathBuf {
    crate::home::runs_dir(repo)
}
