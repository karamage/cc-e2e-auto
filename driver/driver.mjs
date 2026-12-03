// CC E2E Studio — Playwright ドライバ。
// Rust のランナーから stdin/stdout の JSON Lines で制御される。
//   要求: {"id":1,"method":"launch","params":{...}}
//   応答: {"id":1,"result":{...}} / {"id":1,"error":{"message":"...","code":"..."}}
//   通知: {"event":"console","level":"error","text":"..."}
// ブラウザ操作の意味論（ロケーター解決・スマート解決・検証のポーリング）はここに集約し、
// Playwright エクスポート（crates/e2e-core/src/export.rs）と一致させる。

import { createInterface } from 'node:readline';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const IS_JA = (process.env.CC_E2E_LANG || '').toLowerCase().startsWith('ja');
const tr = (ja, en) => (IS_JA ? ja : en);

let pw;
try {
  pw = await import('playwright');
} catch (e) {
  process.stdout.write(JSON.stringify({ event: 'fatal', message: tr(`playwright を読み込めません: ${e.message}`, `Failed to load playwright: ${e.message}`) }) + '\n');
  process.exit(3);
}

let browser = null;
let context = null;
let page = null;
let baseUrl = '';

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

class DriverError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SMART_ROLES = ['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'option', 'textbox', 'combobox', 'searchbox', 'switch', 'heading'];

/** ロケーター JSON → Playwright Locator の候補列（優先順）。通常は 1 つ、スマート解決は複数。 */
function candidates(root, loc) {
  if (loc.within) {
    const parents = candidates(root, loc.within);
    root = parents[0];
  }
  const exactOpt = loc.exact === undefined ? {} : { exact: loc.exact };
  let list;
  if (loc.role) {
    list = [root.getByRole(loc.role, loc.name !== undefined ? { name: loc.name, ...exactOpt } : {})];
  } else if (loc.label !== undefined) list = [root.getByLabel(loc.label, exactOpt)];
  else if (loc.placeholder !== undefined) list = [root.getByPlaceholder(loc.placeholder, exactOpt)];
  else if (loc.text !== undefined) list = [root.getByText(loc.text, exactOpt)];
  else if (loc.testId !== undefined) list = [root.getByTestId(loc.testId)];
  else if (loc.alt !== undefined) list = [root.getByAltText(loc.alt, exactOpt)];
  else if (loc.title !== undefined) list = [root.getByTitle(loc.title, exactOpt)];
  else if (loc.css !== undefined) list = [root.locator(loc.css)];
  else if (loc.target !== undefined) {
    const n = loc.target;
    list = [
      ...SMART_ROLES.map((r) => root.getByRole(r, { name: n, exact: true })),
      root.getByLabel(n, { exact: true }),
      root.getByPlaceholder(n, { exact: true }),
      root.getByText(n, { exact: true }),
      root.getByRole('button', { name: n }),
      root.getByRole('link', { name: n }),
      root.getByText(n),
    ];
  } else throw new DriverError('bad_locator', tr('要素の指定が空です', 'Locator is empty'));

  const pick = (l) => {
    if (loc.nth === undefined || loc.nth === null) return l;
    return loc.nth < 0 ? l.last() : l.nth(loc.nth);
  };
  return list.map(pick);
}

function describe(loc) {
  if (!loc) return '(none)';
  if (loc.role) return loc.name !== undefined ? `${loc.role} "${loc.name}"` : loc.role;
  for (const k of ['label', 'placeholder', 'text', 'testId', 'alt', 'title', 'css', 'target']) {
    if (loc[k] !== undefined) return `${k} "${loc[k]}"`;
  }
  return JSON.stringify(loc);
}

/**
 * 候補を優先順に見て、最初に 1 件以上見つかったものを返す（見つかるまで timeout ms ポーリング）。
 * 単一指定で複数件マッチしたときは先頭を使う（Playwright エクスポートの .first() と同じ）。
 */
async function resolve(loc, timeout, { visibleOnly = true } = {}) {
  const deadline = Date.now() + timeout;
  const cands = candidates(page, loc);
  let lastCounts = [];
  while (true) {
    lastCounts = [];
    for (const c of cands) {
      let n = 0;
      try {
        n = await c.count();
      } catch {
        n = 0;
      }
      lastCounts.push(n);
      if (n > 0) {
        const first = loc.nth === undefined || loc.nth === null ? c.first() : c;
        if (!visibleOnly) return first;
        // 見えている要素を優先する（非表示のテンプレートなどを避ける）
        for (let i = 0; i < Math.min(n, 10); i++) {
          const item = loc.nth === undefined || loc.nth === null ? c.nth(i) : c;
          if (await item.isVisible().catch(() => false)) return item;
          if (loc.nth !== undefined && loc.nth !== null) break;
        }
      }
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new DriverError('not_found', tr(`要素が見つかりません: ${describe(loc)}（${timeout}ms 待機）`, `Element not found: ${describe(loc)} (waited ${timeout}ms)`));
}

function toUrl(u) {
  if (/^https?:\/\//.test(u)) return u;
  return new URL(u, baseUrl).toString();
}

function urlMatches(expected, actual) {
  if (expected.length > 2 && expected.startsWith('/') && expected.endsWith('/') && /[\\.*+(\[^$]/.test(expected.slice(1, -1))) {
    return new RegExp(expected.slice(1, -1)).test(actual);
  }
  if (/^https?:\/\//.test(expected)) return actual === expected || actual.startsWith(expected);
  try {
    const a = new URL(actual);
    const path = a.pathname + a.search + a.hash;
    return a.pathname === expected || path === expected || a.pathname.replace(/\/$/, '') === expected.replace(/\/$/, '') || path.startsWith(expected + '?') || path.startsWith(expected + '#');
  } catch {
    return actual.endsWith(expected);
  }
}

const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

/** 決定論的な検証。成立するまで timeout ms ポーリングし、失敗時は実際の値を添えて返す。 */
async function check(e, timeout) {
  const deadline = Date.now() + timeout;
  let lastDetail = '';
  while (true) {
    const r = await checkOnce(e).catch((err) => ({ ok: false, detail: err.message }));
    if (r.ok) return { ok: true };
    lastDetail = r.detail;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new DriverError('assertion_failed', lastDetail);
}

async function checkOnce(e) {
  if (e.url !== undefined) {
    const actual = page.url();
    if (!urlMatches(e.url, actual)) return { ok: false, detail: tr(`URL が一致しません: 期待 ${e.url} / 実際 ${actual}`, `URL mismatch: expected ${e.url} / actual ${actual}`) };
  }
  if (e.titleIs !== undefined) {
    const t = await page.title();
    if (norm(t) !== norm(e.titleIs)) return { ok: false, detail: tr(`タイトルが一致しません: 期待 "${e.titleIs}" / 実際 "${t}"`, `Title mismatch: expected "${e.titleIs}" / actual "${t}"`) };
  }
  const hasLocator = ['role', 'label', 'placeholder', 'text', 'testId', 'alt', 'title', 'css', 'target'].some((k) => e[k] !== undefined) && !(e.titleIs !== undefined && Object.keys(e).length === 1);
  if (!hasLocator) return { ok: true };
  const locFields = {};
  for (const k of ['role', 'name', 'label', 'placeholder', 'text', 'testId', 'alt', 'title', 'css', 'target', 'exact', 'nth', 'within']) {
    if (e[k] !== undefined) locFields[k] = e[k];
  }
  const cands = candidates(page, locFields);
  const wantHidden = e.hidden === true || e.visible === false;
  if (e.count !== undefined) {
    let n = 0;
    for (const c of cands) {
      n = await c.count();
      if (n > 0) break;
    }
    return n === e.count ? { ok: true } : { ok: false, detail: tr(`${describe(locFields)} の件数: 期待 ${e.count} / 実際 ${n}`, `Count for ${describe(locFields)}: expected ${e.count} / actual ${n}`) };
  }
  // 見えている最初の要素を探す
  let el = null;
  for (const c of cands) {
    const n = await c.count();
    for (let i = 0; i < Math.min(n, 10); i++) {
      const item = locFields.nth === undefined ? c.nth(i) : c;
      if (await item.isVisible().catch(() => false)) {
        el = item;
        break;
      }
      if (locFields.nth !== undefined) break;
    }
    if (el) break;
  }
  if (wantHidden) return el ? { ok: false, detail: tr(`${describe(locFields)} が表示されたままです`, `${describe(locFields)} is still visible`) } : { ok: true };
  if (!el) return { ok: false, detail: tr(`${describe(locFields)} が表示されていません`, `${describe(locFields)} is not visible`) };
  if (e.hasText !== undefined) {
    const t = norm(await el.innerText());
    if (t !== norm(e.hasText)) return { ok: false, detail: tr(`${describe(locFields)} のテキスト: 期待 "${e.hasText}" / 実際 "${t.slice(0, 200)}"`, `Text of ${describe(locFields)}: expected "${e.hasText}" / actual "${t.slice(0, 200)}"`) };
  }
  if (e.contains !== undefined) {
    const t = norm(await el.innerText());
    if (!t.includes(norm(e.contains))) return { ok: false, detail: tr(`${describe(locFields)} に "${e.contains}" が含まれません（実際 "${t.slice(0, 200)}"）`, `${describe(locFields)} does not contain "${e.contains}" (actual "${t.slice(0, 200)}")`) };
  }
  if (e.value !== undefined) {
    const v = await el.inputValue();
    if (v !== e.value) return { ok: false, detail: tr(`${describe(locFields)} の値: 期待 "${e.value}" / 実際 "${v}"`, `Value of ${describe(locFields)}: expected "${e.value}" / actual "${v}"`) };
  }
  if (e.enabled !== undefined) {
    const en = await el.isEnabled();
    if (en !== e.enabled) return { ok: false, detail: tr(`${describe(locFields)} が${e.enabled ? '無効' : '有効'}です`, `${describe(locFields)} is ${e.enabled ? 'disabled' : 'enabled'}`) };
  }
  if (e.checked !== undefined) {
    const c = await el.isChecked();
    if (c !== e.checked) return { ok: false, detail: tr(`${describe(locFields)} が${e.checked ? '未チェック' : 'チェック済み'}です`, `${describe(locFields)} is ${e.checked ? 'unchecked' : 'checked'}`) };
  }
  return { ok: true };
}

/** 決定論的ステップ（Rust の StepKind を JSON 化したもの）を 1 つ実行する。 */
async function perform(step, timeout) {
  const t = { timeout };
  switch (step.kind) {
    case 'open':
      await page.goto(toUrl(step.url), { timeout: Math.max(timeout, 30000), waitUntil: 'load' });
      break;
    case 'click':
      await (await resolve(step.target, timeout)).click(t);
      break;
    case 'dbl_click':
      await (await resolve(step.target, timeout)).dblclick(t);
      break;
    case 'hover':
      await (await resolve(step.target, timeout)).hover(t);
      break;
    case 'check':
      await (await resolve(step.target, timeout)).check(t);
      break;
    case 'uncheck':
      await (await resolve(step.target, timeout)).uncheck(t);
      break;
    case 'fill':
      await (await resolve(step.target, timeout)).fill(step.value, t);
      break;
    case 'select': {
      const el = await resolve(step.target, timeout);
      try {
        await el.selectOption({ label: step.option }, t);
      } catch {
        await el.selectOption(step.option, t);
      }
      break;
    }
    case 'press':
      if (step.target) await (await resolve(step.target, timeout)).press(step.key, t);
      else await page.keyboard.press(step.key);
      break;
    case 'scroll':
      if (step.target) await (await resolve(step.target, timeout)).scrollIntoViewIfNeeded(t);
      else await page.mouse.wheel(0, 800);
      break;
    case 'expect':
      await check(step.expect, timeout);
      break;
    case 'wait':
      if (step.expect) await check(step.expect, timeout);
      else await page.waitForTimeout(step.ms ?? 0);
      break;
    case 'screenshot':
      break;
    default:
      throw new DriverError('bad_step', tr(`ドライバが扱えないステップです: ${step.kind}`, `Unsupported step kind: ${step.kind}`));
  }
  // 遷移や再描画が落ち着くのを短く待つ（networkidle は待たない: SSE などで終わらないため）
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
}

/** AI に渡す画面の観測（URL・タイトル・アクセシビリティツリー・スクリーンショット）。 */
async function observe(params) {
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
  let aria = '';
  try {
    aria = await page.locator('body').ariaSnapshot({ timeout: 5000 });
  } catch (e) {
    aria = tr(`(aria snapshot 取得失敗: ${e.message})`, `(failed to capture aria snapshot: ${e.message})`);
  }
  if (params?.screenshot) {
    mkdirSync(dirname(params.screenshot), { recursive: true });
    await page.screenshot({ path: params.screenshot, type: 'jpeg', quality: 70 }).catch(() => {});
  }
  return { url: page.url(), title: await page.title().catch(() => ''), aria };
}

const consoleErrors = [];

async function launch(p) {
  baseUrl = p.baseUrl;
  const opts = { headless: p.headless !== false };
  try {
    browser = await pw.chromium.launch(opts);
  } catch (e) {
    // Playwright 同梱の Chromium が未導入なら、インストール済みの Google Chrome を使う
    try {
      browser = await pw.chromium.launch({ ...opts, channel: 'chrome' });
    } catch {
      const detail = e.message.split('\n')[0];
      throw new DriverError('browser_missing', tr(
        `ブラウザを起動できません。\`npx playwright install chromium\` を実行するか Google Chrome を入れてください（${detail}）`,
        `Failed to launch browser. Run \`npx playwright install chromium\` or install Google Chrome (${detail})`,
      ));
    }
  }
  context = await browser.newContext({
    viewport: p.viewport ?? { width: 1280, height: 800 },
    baseURL: baseUrl,
    locale: p.locale ?? undefined,
    ignoreHTTPSErrors: true,
  });
  page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') {
      const entry = { level: m.type(), text: m.text().slice(0, 500) };
      consoleErrors.push(entry);
      send({ event: 'console', ...entry });
    }
  });
  page.on('pageerror', (err) => {
    const entry = { level: 'pageerror', text: String(err.message).slice(0, 500) };
    consoleErrors.push(entry);
    send({ event: 'console', ...entry });
  });
  return { browser: browser.version() };
}

const handlers = {
  launch,
  async perform({ step, timeout }) {
    await perform(step, timeout ?? 10000);
    return { url: page.url() };
  },
  async probe({ locator, timeout }) {
    // 再生前の確認: 要素が見つかるか（見つからなければ AI に引き継ぐ）
    try {
      await resolve(locator, timeout ?? 3000);
      return { found: true };
    } catch {
      return { found: false };
    }
  },
  observe,
  async screenshot({ path, fullPage }) {
    mkdirSync(dirname(path), { recursive: true });
    await page.screenshot({ path, type: path.endsWith('.png') ? 'png' : 'jpeg', ...(path.endsWith('.png') ? {} : { quality: 70 }), fullPage: !!fullPage });
    return { path };
  },
  async console() {
    return { entries: consoleErrors.splice(0) };
  },
  async close() {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    return {};
  },
  async ping() {
    return { pong: true, version: pw.chromium ? 'ok' : 'none' };
  },
};

const rl = createInterface({ input: process.stdin });
let queue = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  // 要求は 1 つずつ順に処理する（ブラウザ操作の順序を保証）
  queue = queue.then(async () => {
    const h = handlers[msg.method];
    if (!h) return send({ id: msg.id, error: { code: 'unknown_method', message: `unknown method ${msg.method}` } });
    try {
      const result = await h(msg.params ?? {});
      send({ id: msg.id, result });
    } catch (e) {
      send({ id: msg.id, error: { code: e.code ?? 'error', message: String(e.message ?? e).split('\n').slice(0, 6).join('\n') } });
    }
    if (msg.method === 'close') process.exit(0);
  });
});
rl.on('close', async () => {
  await browser?.close().catch(() => {});
  process.exit(0);
});
send({ event: 'ready' });
