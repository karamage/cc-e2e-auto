//! フロー＋キャッシュ → Playwright テスト（`.spec.ts`）へのエクスポート。
//!
//! キャッシュ済みの `act` は決定論的な操作に展開されるので、生成した spec はモデル無しで
//! 動く。未記録の `act` と自然言語の `assert` は `test.fixme` 相当の TODO として残し、
//! 何が決定論化できていないかを警告として返す。

use crate::cache::{FlowCache, step_cache_key};
use crate::flow::{Expectation, Flow, Locator, Step, StepKind};
use crate::i18n::{is_ja, tr};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportResult {
    pub code: String,
    pub warnings: Vec<String>,
    /// 決定論化できたステップの割合（%）
    pub coverage: u8,
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// `${name}` / `${env.NAME}` を JS のテンプレートリテラルに変換する。
fn js_template(s: &str, flow: &Flow) -> String {
    if !s.contains("${") {
        return js_str(s);
    }
    let mut out = String::from("`");
    let mut rest = s;
    while let Some(start) = rest.find("${") {
        out.push_str(&escape_tpl(&rest[..start]));
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&escape_tpl(&rest[start..]));
            rest = "";
            break;
        };
        let name = after[..end].trim();
        if let Some(env) = name.strip_prefix("env.") {
            out.push_str(&format!("${{process.env.{env} ?? ''}}"));
        } else if flow.vars.contains_key(name) {
            out.push_str(&format!("${{vars[{}]}}", js_str(name)));
        } else {
            out.push_str(&escape_tpl(&rest[start..start + 2 + end + 1]));
        }
        rest = &after[end + 1..];
    }
    out.push_str(&escape_tpl(rest));
    out.push('`');
    out
}

fn escape_tpl(s: &str) -> String {
    s.replace('\\', "\\\\").replace('`', "\\`").replace("${", "\\${")
}

pub fn locator_js(loc: &Locator, root: &str) -> String {
    let base = match &loc.within {
        Some(w) => locator_js(w, root),
        None => root.to_string(),
    };
    let exact = loc.exact.map(|e| format!(", exact: {e}")).unwrap_or_default();
    let mut s = if let Some(role) = &loc.role {
        match &loc.name {
            Some(n) => format!("{base}.getByRole({}, {{ name: {}{exact} }})", js_str(role), js_str(n)),
            None => format!("{base}.getByRole({})", js_str(role)),
        }
    } else if let Some(v) = &loc.label {
        format!("{base}.getByLabel({}{})", js_str(v), loc.exact.map(|e| format!(", {{ exact: {e} }}")).unwrap_or_default())
    } else if let Some(v) = &loc.placeholder {
        format!("{base}.getByPlaceholder({})", js_str(v))
    } else if let Some(v) = &loc.text {
        format!("{base}.getByText({}{})", js_str(v), loc.exact.map(|e| format!(", {{ exact: {e} }}")).unwrap_or_default())
    } else if let Some(v) = &loc.test_id {
        format!("{base}.getByTestId({})", js_str(v))
    } else if let Some(v) = &loc.alt {
        format!("{base}.getByAltText({})", js_str(v))
    } else if let Some(v) = &loc.title {
        format!("{base}.getByTitle({})", js_str(v))
    } else if let Some(v) = &loc.css {
        format!("{base}.locator({})", js_str(v))
    } else if let Some(v) = &loc.target {
        format!("(await smart({base}, {}))", js_str(v))
    } else {
        base
    };
    if let Some(n) = loc.nth {
        s = if n < 0 { format!("{s}.last()") } else { format!("{s}.nth({n})") };
    } else if loc.target.is_none() {
        // ランタイムと同じく「見えている最初の要素」を使う
        s = format!("{s}.filter({{ visible: true }}).first()");
    }
    s
}

fn url_matcher(u: &str, flow: &Flow) -> String {
    if u.len() > 2 && u.starts_with('/') && u.ends_with('/') && !u.ends_with("//") && u[1..u.len() - 1].contains(['\\', '.', '*', '+', '(', '[', '^', '$']) {
        return u.to_string(); // 正規表現リテラル
    }
    if u.starts_with("http") {
        return js_template(u, flow);
    }
    // パスは「末尾がそのパスで終わる（クエリ・ハッシュ可）」として照合する
    let escaped = regex::escape(u).replace('/', "\\/");
    format!("/{escaped}(?:[?#].*)?$/")
}

fn expect_js(e: &Expectation, flow: &Flow, timeout: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(u) = &e.url {
        out.push(format!("await expect(page).toHaveURL({}{timeout});", url_matcher(u, flow)));
    }
    if let Some(t) = &e.title_is {
        out.push(format!("await expect(page).toHaveTitle({}{timeout});", js_template(t, flow)));
    }
    if !e.locator.is_empty() {
        let loc = locator_js(&e.locator, "page");
        if let Some(t) = &e.has_text {
            out.push(format!("await expect({loc}).toHaveText({}{timeout});", js_template(t, flow)));
        } else if let Some(t) = &e.contains {
            out.push(format!("await expect({loc}).toContainText({}{timeout});", js_template(t, flow)));
        } else if let Some(v) = &e.value {
            out.push(format!("await expect({loc}).toHaveValue({}{timeout});", js_template(v, flow)));
        } else if let Some(c) = e.count {
            let loc_all = loc.trim_end_matches(".filter({ visible: true }).first()").to_string();
            out.push(format!("await expect({loc_all}).toHaveCount({c}{timeout});"));
        } else if e.hidden == Some(true) || e.visible == Some(false) {
            out.push(format!("await expect({loc}).toBeHidden({{ timeout: T }});"));
        } else if let Some(en) = e.enabled {
            out.push(format!("await expect({loc}).{}({{ timeout: T }});", if en { "toBeEnabled" } else { "toBeDisabled" }));
        } else if let Some(c) = e.checked {
            out.push(format!("await expect({loc}){}.toBeChecked({{ timeout: T }});", if c { "" } else { ".not" }));
        } else {
            out.push(format!("await expect({loc}).toBeVisible({{ timeout: T }});"));
        }
    }
    out
}

fn step_js(step: &Step, flow: &Flow) -> Vec<String> {
    let t = ", { timeout: T }";
    match &step.kind {
        StepKind::Open { url } => vec![format!("await page.goto({});", js_template(url, flow))],
        StepKind::Click { target } => vec![format!("await {}.click({{ timeout: T }});", locator_js(target, "page"))],
        StepKind::DblClick { target } => vec![format!("await {}.dblclick({{ timeout: T }});", locator_js(target, "page"))],
        StepKind::Hover { target } => vec![format!("await {}.hover({{ timeout: T }});", locator_js(target, "page"))],
        StepKind::Check { target } => vec![format!("await {}.check({{ timeout: T }});", locator_js(target, "page"))],
        StepKind::Uncheck { target } => vec![format!("await {}.uncheck({{ timeout: T }});", locator_js(target, "page"))],
        StepKind::Fill { target, value } => vec![format!("await {}.fill({}{t});", locator_js(target, "page"), js_template(value, flow))],
        StepKind::Select { target, option } => vec![format!("await {}.selectOption({}{t});", locator_js(target, "page"), js_template(option, flow))],
        StepKind::Press { key, target } => match target {
            Some(l) => vec![format!("await {}.press({}{t});", locator_js(l, "page"), js_str(key))],
            None => vec![format!("await page.keyboard.press({});", js_str(key))],
        },
        StepKind::Scroll { target } => match target {
            Some(l) => vec![format!("await {}.scrollIntoViewIfNeeded({{ timeout: T }});", locator_js(l, "page"))],
            None => vec!["await page.mouse.wheel(0, 800);".into()],
        },
        StepKind::Expect { expect } => expect_js(expect, flow, t),
        StepKind::Wait { expect: Some(e), .. } => expect_js(e, flow, t),
        StepKind::Wait { expect: None, ms } => vec![format!("await page.waitForTimeout({});", ms.unwrap_or(0))],
        StepKind::Screenshot { name } => vec![format!(
            "await page.screenshot({{ path: test.info().outputPath({}), fullPage: true }});",
            js_str(&format!("{name}.png"))
        )],
        StepKind::Act { .. } | StepKind::Assert { .. } => vec![],
    }
}

const SMART_HELPER_JA: &str = r#"/** cc-e2e のスマート解決（ランタイムと同じ優先順）: role(button/link/…) → label → placeholder → text */
async function smart(root: Page | Locator, name: string, timeout = T): Promise<Locator> {
  const roles = ['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'option', 'textbox', 'combobox', 'searchbox', 'switch', 'heading'] as const;
  const cands: Locator[] = [
    ...roles.map((r) => root.getByRole(r, { name, exact: true })),
    root.getByLabel(name, { exact: true }),
    root.getByPlaceholder(name, { exact: true }),
    root.getByText(name, { exact: true }),
    root.getByRole('button', { name }),
    root.getByRole('link', { name }),
    root.getByText(name),
  ];
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const c of cands) {
      const v = c.filter({ visible: true });
      if ((await v.count()) > 0) return v.first();
    }
    if (Date.now() > deadline) throw new Error(`要素が見つかりません: "${name}"`);
    await new Promise((r) => setTimeout(r, 150));
  }
}"#;

const SMART_HELPER_EN: &str = r#"/** cc-e2e smart locator resolution (same priority as runtime): role(button/link/…) -> label -> placeholder -> text */
async function smart(root: Page | Locator, name: string, timeout = T): Promise<Locator> {
  const roles = ['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'option', 'textbox', 'combobox', 'searchbox', 'switch', 'heading'] as const;
  const cands: Locator[] = [
    ...roles.map((r) => root.getByRole(r, { name, exact: true })),
    root.getByLabel(name, { exact: true }),
    root.getByPlaceholder(name, { exact: true }),
    root.getByText(name, { exact: true }),
    root.getByRole('button', { name }),
    root.getByRole('link', { name }),
    root.getByText(name),
  ];
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const c of cands) {
      const v = c.filter({ visible: true });
      if ((await v.count()) > 0) return v.first();
    }
    if (Date.now() > deadline) throw new Error(`Element not found: "${name}"`);
    await new Promise((r) => setTimeout(r, 150));
  }
}"#;

pub fn export_playwright(flow: &Flow, cache: &FlowCache) -> ExportResult {
    let mut warnings = Vec::new();
    let mut body: Vec<String> = Vec::new();
    let mut resolved = 0usize;
    let ja = is_ja();

    if let Some(start) = &flow.start {
        body.push(format!("await page.goto({});", js_template(start, flow)));
    }
    for (i, step) in flow.steps.iter().enumerate() {
        let n = i + 1;
        match &step.kind {
            StepKind::Act { instruction } => {
                let key = step_cache_key(flow, i);
                match cache.entries.get(&key) {
                    Some(entry) => {
                        resolved += 1;
                        body.push(format!("// [{n}] act: {}", instruction.replace('\n', " ")));
                        for s in &entry.steps {
                            body.extend(step_js(s, flow));
                        }
                    }
                    None => {
                        if ja {
                            warnings.push(format!("ステップ {n}: act「{instruction}」は未記録のため TODO として出力しました（一度実行して記録してください）"));
                            body.push(format!("// TODO [{n}] act（未記録）: {}", instruction.replace('\n', " ")));
                            body.push(format!("test.fixme(true, {});", js_str(&format!("未記録の act: {instruction}"))));
                        } else {
                            warnings.push(format!("Step {n}: act \"{instruction}\" is unrecorded and exported as TODO (run once to record)"));
                            body.push(format!("// TODO [{n}] act (unrecorded): {}", instruction.replace('\n', " ")));
                            body.push(format!("test.fixme(true, {});", js_str(&format!("Unrecorded act: {instruction}"))));
                        }
                    }
                }
            }
            StepKind::Assert { claim } => {
                if ja {
                    warnings.push(format!("ステップ {n}: 自然言語の assert「{claim}」は AI 判定のため出力していません（Harden で expect に固定できます）"));
                    body.push(format!("// TODO [{n}] assert（AI 判定・未固定化）: {}", claim.replace('\n', " ")));
                } else {
                    warnings.push(format!("Step {n}: natural-language assert \"{claim}\" requires AI judgment and was omitted (use Harden to convert to expect)"));
                    body.push(format!("// TODO [{n}] assert (AI-judged, not hardened): {}", claim.replace('\n', " ")));
                }
            }
            _ => {
                resolved += 1;
                let note = step.note.as_ref().map(|n| format!(" — {n}")).unwrap_or_default();
                body.push(format!("// [{n}] {}{note}", step.kind.keyword()));
                body.extend(step_js(step, flow));
            }
        }
    }
    let coverage = if flow.steps.is_empty() { 100 } else { ((resolved as f64 / flow.steps.len() as f64) * 100.0).round() as u8 };

    let vars = if flow.vars.is_empty() {
        String::new()
    } else {
        let entries: Vec<String> = flow.vars.iter().map(|(k, v)| format!("  {}: {},", js_str(k), js_str(v))).collect();
        format!("const vars: Record<string, string> = {{\n{}\n}};\n\n", entries.join("\n"))
    };
    let uses_smart = body.iter().any(|l| l.contains("smart("));
    let viewport = flow
        .viewport
        .as_ref()
        .map(|v| format!("test.use({{ viewport: {{ width: {}, height: {} }} }});\n\n", v.width, v.height))
        .unwrap_or_default();
    let indented: Vec<String> = body.iter().map(|l| format!("  {l}")).collect();
    let tags = if flow.tags.is_empty() {
        String::new()
    } else {
        format!(", {{ tag: [{}] }}", flow.tags.iter().map(|t| js_str(&format!("@{t}"))).collect::<Vec<_>>().join(", "))
    };
    let header_note = tr(
        "手で編集せず、フローを直して再エクスポートしてください。",
        "Do not edit by hand; update the flow and re-export.",
    );
    let helper_src = if ja { SMART_HELPER_JA } else { SMART_HELPER_EN };
    let code = format!(
        "// Generated by CC E2E Studio from .cc-e2e/flows/{id}.yaml — {header_note}\nimport {{ test, expect{extra} }} from '@playwright/test';\n\nconst T = {timeout};\n{vars}{helper}{viewport}test({title}{tags}, async ({{ page }}) => {{\n{body}\n}});\n",
        id = flow.id,
        extra = if uses_smart { ", type Page, type Locator" } else { "" },
        timeout = 10_000,
        vars = vars,
        helper = if uses_smart { format!("{helper_src}\n\n") } else { String::new() },
        viewport = viewport,
        title = js_str(&flow.title),
        tags = tags,
        body = indented.join("\n"),
    );
    ExportResult { code, warnings, coverage }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::CacheEntry;
    use crate::flow::parse_flow;

    #[test]
    fn exports_cached_act_and_flags_assert() {
        let f = parse_flow(
            "login",
            "title: Login\nvars: { email: a@b.c }\nsteps:\n  - open: /login\n  - act: sign in as ${email}\n  - expect: { url: /dashboard }\n  - assert: greeting shown\n",
        )
        .unwrap();
        let mut c = FlowCache::new("login");
        c.entries.insert(
            step_cache_key(&f, 1),
            CacheEntry {
                instruction: "sign in".into(),
                steps: vec![
                    Step::new(StepKind::Fill { target: Locator { label: Some("Email".into()), ..Default::default() }, value: "${email}".into() }),
                    Step::new(StepKind::Click { target: Locator::smart("Sign in") }),
                ],
                recorded_at: String::new(),
                model: None,
                url_path: None,
                hits: 0,
            },
        );
        let r = export_playwright(&f, &c);
        assert!(r.code.contains("getByLabel(\"Email\").filter({ visible: true }).first().fill(`${vars[\"email\"]}`"), "{}", r.code);
        assert!(r.code.contains("(await smart(page, \"Sign in\")).click"), "{}", r.code);
        assert!(r.code.contains("toHaveURL(/\\/dashboard(?:[?#].*)?$/"), "{}", r.code);
        assert_eq!(r.warnings.len(), 1);
        assert_eq!(r.coverage, 75);
    }
}
