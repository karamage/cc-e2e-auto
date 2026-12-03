<div align="center">
  <img src="crates/e2e-studio/assets/AppIcon.png" alt="CC E2E Studio logo" width="120" height="120">

  <h1>CC E2E Studio</h1>

  <h3>Write E2E tests in plain language. Replay them with zero AI calls.</h3>

  <p>
    <strong>Tired of brittle selectors, flaky end-to-end tests, and AI test tools that call an LLM on every run?</strong>
  </p>
  <p>
    CC E2E Studio is a local-first <strong>AI-native IDE for end-to-end testing</strong>. You describe a step in plain language (<code>act: apply coupon SAVE10</code>), Claude Code resolves it into concrete Playwright actions <strong>once</strong>, and only actions that pass the following assertion are recorded. Every later run replays the recording deterministically &mdash; no model, no tokens, no flakiness from LLM output.
  </p>
  <p>
    When the UI changes, only the broken step is handed back to AI and re-recorded (self-healing). When a test fails, AI triages it as <em>test bug</em>, <em>app bug</em>, <em>flaky</em>, or <em>environment</em> &mdash; with evidence pulled from your source code.
  </p>

  <p>
    <a href="#-features"><img src="https://img.shields.io/badge/Features-✨-blue?style=for-the-badge" alt="Features"></a>
    <a href="#-quick-start"><img src="https://img.shields.io/badge/Quick_Start-🚀-green?style=for-the-badge" alt="Quick Start"></a>
    <a href="#-writing-flows"><img src="https://img.shields.io/badge/Flow_DSL-📖-purple?style=for-the-badge" alt="Flow DSL"></a>
    <a href="#-ci-github-actions"><img src="https://img.shields.io/badge/CI-🧪-orange?style=for-the-badge" alt="CI"></a>
  </p>
  <p>
    <a href="https://github.com/karamage/cc-e2e-auto/actions/workflows/ci.yml"><img src="https://github.com/karamage/cc-e2e-auto/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
    <img src="https://img.shields.io/badge/macOS-13%2B-000000?logo=apple&logoColor=white" alt="macOS 13+">
    <img src="https://img.shields.io/badge/Rust-Edition_2024-DEA584?logo=rust&logoColor=black" alt="Rust">
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19">
    <img src="https://img.shields.io/badge/Playwright-driver-2EAD33?logo=playwright&logoColor=white" alt="Playwright">
    <img src="https://img.shields.io/badge/Claude_Code-claude_--p-D97757" alt="Claude Code">
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License"></a>
  </p>

  <p><a href="README.ja.md">日本語の README はこちら</a> · <a href="docs/DESIGN.md">Design notes (JA)</a> · <a href="examples/demo-shop">Demo app</a></p>

  <p>⭐ <strong>If it saves you from one more flaky E2E suite, a star helps other engineers find it.</strong><br>
  Follow <a href="https://x.com/kara_mage">@kara_mage</a> on X for updates.</p>
</div>

<p align="center">
  <img src="docs/images/eyecatch.png" alt="CC E2E Studio — write E2E tests in plain language, replay them with zero AI calls. Flow editor with YAML on the left and a color-coded step rail showing deterministic, AI-recorded and cache-replayed steps." width="960">
</p>

> [!TIP]
> Flows, recordings and the AI's repository analysis are plain files under `.cc-e2e/` in **your** repo &mdash; reviewable in pull requests, no SaaS, no database. AI runs through your local, already-logged-in `claude` CLI in a read-only sandbox. `cc-e2e-studio run --strict` replays recordings in CI without calling any model, and `export` turns every flow into a plain Playwright spec, so there is no lock-in.

> [!NOTE]
> **English and Japanese** are supported across the Studio UI, macOS menus, diagnostics, CLI output, and AI authoring. The language is auto-detected from your OS/browser locale and can be switched anytime from the title bar, Settings, `--lang <en|ja|auto>`, or `CC_E2E_LANG`. Flows themselves can be written in any language (`act: apply coupon SAVE10` works fine).
>
> This is an independent project, not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft. Claude is a trademark of Anthropic, PBC. Playwright is a trademark of Microsoft Corporation.

## 🌟 Why

AI can write and drive browser tests, but letting an LLM click through your app on every CI run is slow, costly, and non-deterministic. Hand-written Playwright is deterministic, but selectors rot and nobody wants to maintain them.

CC E2E Studio splits the work: **AI for authoring, healing, and diagnosis &mdash; deterministic replay for execution.** It follows the semantics of [e2e-inc/e2e](https://github.com/e2e-inc/e2e) (natural-language `act` / `assert` mixed with deterministic locators, a replay cache that stores only verified actions, and a strict mode for CI) and rebuilds them as a desktop IDE in Rust + React, powered by [Claude Code](https://claude.com/claude-code).

## 🆚 How it differs

| | CC E2E Studio | Hand-written Playwright / Cypress | "AI drives the browser every run" tools |
|---|---|---|---|
| Authoring | Plain language + deterministic steps; AI reads your source and writes the flow | Code and selectors by hand | Plain-language prompts |
| CI run | **Deterministic replay, zero model calls** (`--strict`) | Deterministic | LLM call per step, per run |
| UI changes | Only the broken `act` is re-resolved and re-recorded | Tests break, fix by hand | Re-prompted every run |
| Failed test | **AI triage**: test bug / app bug / flaky / environment, with file:line evidence | Read the trace yourself | Varies |
| Where tests live | YAML in your repo, reviewed as diffs; exports to plain Playwright | Your repo | Often a vendor cloud |
| AI permissions | `claude -p` with `Read`/`Grep`/`Glob` only; writes go through reviewed diffs | n/a | Often broad |

<sub>The other columns describe typical workflows; individual tools differ.</sub>

## 📋 Table of Contents

- [🌟 Why](#-why)
- [🆚 How it differs](#-how-it-differs)
- [✨ Features](#-features)
- [🚀 Quick Start](#-quick-start)
- [📝 Writing flows](#-writing-flows)
- [💻 CLI](#-cli)
- [🧪 CI (GitHub Actions)](#-ci-github-actions)
- [🏗 How it works](#-how-it-works)
- [🔒 Security](#-security)
- [🛠 Development](#-development)
- [🤝 Contributing](#-contributing)
- [📄 License](#-license)
- [🙏 Acknowledgments](#-acknowledgments)

## ✨ Features

### 1. Hybrid flows: natural language meets deterministic steps

- Mix `act` (do something) and `assert` (judge something) in plain language with deterministic `click` / `fill` / `expect` steps in one YAML flow.
- The first run lets Claude look at the accessibility tree and screenshot and resolve each `act` into concrete steps. **A recording is saved only after the next assertion passes**, so the cache never stores a guess.
- From the second run on, recordings replay without any model. The step rail shows exactly which steps are deterministic (steel), AI-resolved (ember), replayed from recording (tide), and AI-judged (orchid).
- **Self-healing**: if a recorded target no longer exists, just that `act` is handed back to AI and re-recorded. Strict mode refuses the handoff and fails instead.

<p align="center">
  <img src="docs/images/flow.png" alt="Flow editor: YAML flow on the left with gutter markers, step rail on the right with per-step screenshots, 'recorded' and 'cache replay' badges, and a summary of 3 replays, 0 handoffs, 1 AI call" width="880">
  <br>
  <sub>Flow editor &mdash; YAML on the left, the color-coded step rail with per-step screenshots on the right. This run replayed 3 recorded <code>act</code>s and made a single AI call ($0.017) for the one natural-language <code>assert</code>.</sub>
</p>

### 2. AI failure triage with evidence

- When a run fails, Claude reads the screenshot, accessibility tree, console log and **your source code**, then classifies the failure as **test bug**, **app bug**, **flaky**, or **environment**.
- Test bug &rarr; a fixed flow as a diff. App bug &rarr; a ready-to-paste bug report with reproduction steps and `file:line` evidence.

<p align="center">
  <img src="docs/images/triage.png" alt="Failed run triaged as an app bug: the coupon discount is subtracted twice, traced to public/app.js:178, with evidence bullets and a 'copy bug report' button" width="880">
  <br>
  <sub>Triage on the bundled demo with <code>DEMO_BUG=1</code>: AI pinpoints the double-discount bug at <code>public/app.js:178</code> and confirms the test's expected total (¥720) is correct.</sub>
</p>

### 3. Repository analysis & journey coverage

- Register any cloned repo and Claude reads the source to list screens, **prioritized user journeys** worth protecting, the start command, and the auth scheme (`.cc-e2e/profile.json`).
- The coverage view shows which journeys have tests. Pick one (or "all high-priority uncovered") and Claude writes the flow using the **actual labels from your source**; a second Claude reviews it critically and returns an improved version as a diff.

<p align="center">
  <img src="docs/images/coverage.png" alt="Coverage sidebar listing AI-discovered user journeys with high/medium priority badges and 'create test' buttons next to the project overview with journey coverage 2/11 and determinism 96%" width="880">
  <br>
  <sub>Coverage &mdash; AI-discovered journeys with priorities, one click to generate a test. The overview tracks journey coverage, pass rate and how deterministic your suite is.</sub>
</p>

### 4. Editing, hardening & static checks

- **⌘K AI edit**: type "also check the login failure case" in the editor and get the change back as a diff.
- **Harden**: pin a natural-language `assert` into a deterministic `expect`, based on what the AI actually saw when it judged. The diff touches only that step's lines.
- **Lint** (`check`): flows with no assertions, undefined variables, an `act` with no following assertion (it would never be cached), fixed-time waits, brittle CSS selectors, `nth`-based locators, hardcoded passwords, and more.
- **Export**: `cc-e2e-studio export --write` writes `.cc-e2e/export/<id>.spec.ts` &mdash; plain Playwright Test you can run without this tool.

### 5. Desktop app, web studio, headless CLI

- Native macOS `.app` (tao + wry WKWebView, single Rust binary with the UI embedded), a local web studio on `127.0.0.1`, or a headless CLI for CI.
- Keyboard-first: ⌘P palette, ⌘K AI edit, ⌘↵ run, ⌘S save, ⌘B / ⌘J / ⌘L panels.
- Every AI change is a reviewed diff; every apply takes a snapshot you can roll back from Settings.

## 🚀 Quick Start

### Prerequisites

- **macOS 13+**
- **[Claude Code](https://claude.com/claude-code)** &mdash; the `claude` command, logged in (needed for AI features; deterministic replay with `--strict` / `--no-ai` runs without it)
- **Node.js 18+** (runs the Playwright driver)
- **Rust** stable (pinned via [rust-toolchain.toml](rust-toolchain.toml)) and **npm** to build from source

### Build & run

```bash
git clone https://github.com/karamage/cc-e2e-auto.git
cd cc-e2e-auto

# 1. Build the embedded studio UI, then the Rust binary
cd ui && npm ci && npm run build && cd ..
cargo build --release

# 2. Install Playwright + Chromium into the tool home (one time)
./target/release/cc-e2e-studio setup --chromium

# 3. Open the bundled demo shop in the studio
./target/release/cc-e2e-studio studio examples/demo-shop --open
```

Other ways to launch:

```bash
./target/release/cc-e2e-studio                 # native desktop app
./scripts/bundle.sh                            # build "target/CC E2E Studio.app"
```

### Try the demo

[`examples/demo-shop`](examples/demo-shop) is a dependency-free shop app with two ready-made flows and an AI repository profile.

```bash
# Deterministic replay, no AI involved (fails instead of handing off)
DEMO_PASSWORD=demo1234 ./target/release/cc-e2e-studio run examples/demo-shop --strict

# Plant a bug (coupon discount applied twice), run from the studio, and watch AI triage it
DEMO_BUG=1 ./target/release/cc-e2e-studio studio examples/demo-shop --open
```

## 📝 Writing flows

Flows live at `.cc-e2e/flows/<id>.yaml` in the repository under test and are meant to be committed and reviewed.

```yaml
title: Check out with a coupon
tags: [smoke]
vars:
  email: demo@example.com
steps:
  - open: /
  - click: { role: button, name: Add latte to cart }
  - act: Add one croissant to the cart too          # AI resolves once, then replays
  - expect: { label: Cart count, hasText: "2" }     # passing this saves the recording
  - open: /cart
  - act: Apply coupon code SAVE10
  - expect: { testId: total, hasText: "$7.20" }
  - fill: { label: Password, value: "${env.DEMO_PASSWORD}" }
  - assert: The order confirmation shows an order number   # AI judges (Harden pins it to expect)
```

| Kind | Keys |
|---|---|
| Natural language | `act` (do), `assert` (judge) |
| Actions | `open` `click` `dblclick` `fill` `press` `select` `check` `uncheck` `hover` `scroll` |
| Checks & waits | `expect` `wait` `screenshot` |
| Locators | `role`+`name`, `label`, `placeholder`, `text`, `testId`, `alt`, `title`, `css`, `exact`, `nth`, `within`. A bare string tries role &rarr; label &rarr; placeholder &rarr; text |
| Expectations | `url` `title` `hasText` `contains` `value` `count` `visible` `hidden` `enabled` `checked` |
| Variables | `${name}` (from `vars`), `${env.NAME}` (from stored secrets or the environment) |

What lives in `.cc-e2e/`:

| Path | Contents | Commit? |
|---|---|---|
| `config.json` | base URL or start command, models, timeouts | yes |
| `profile.json` | AI analysis: screens, journeys, start command, auth, risks | yes |
| `flows/<id>.yaml` | flows | yes |
| `cache/<id>.json` | recorded `act` resolutions | yes (needed for `--strict` in CI) |
| `export/<id>.spec.ts` | Playwright export | optional |

## 💻 CLI

```bash
cc-e2e-studio [--lang auto|en|ja]   # desktop app (default)
cc-e2e-studio studio [PATH] [--port 4180] [--open]
cc-e2e-studio run    [PATH] [--flow ID] [--strict] [--no-ai] [--headed] [--base-url URL] [--json]
cc-e2e-studio check  [PATH] [--json]        # static diagnostics, exit 2 on errors
cc-e2e-studio export [PATH] [--flow ID] [--write]
cc-e2e-studio analyze [PATH] [--model M]    # AI repository analysis -> .cc-e2e/profile.json
cc-e2e-studio scan   [PATH]                 # static scan, no AI
cc-e2e-studio setup  [--chromium]           # install the Playwright runtime
```

| Mode | `act` with a recording | `act` without / broken recording | Natural-language `assert` |
|---|---|---|---|
| default | replay | AI resolves, records after the next check passes | AI judges |
| `--strict` | replay | **fail** (no handoff) | AI judges |
| `--no-ai` | replay | **fail** | **fail** |

## 🧪 CI (GitHub Actions)

Commit `.cc-e2e/cache/` and run in strict mode. Once natural-language asserts are hardened into `expect`, the suite runs with **zero model calls** &mdash; no API key needed in CI.

```yaml
- run: cc-e2e-studio setup --chromium
- run: cc-e2e-studio run --strict
  env:
    DEMO_PASSWORD: ${{ secrets.DEMO_PASSWORD }}
```

Prefer pure Playwright in CI? `cc-e2e-studio export --write` and run the generated specs with `npx playwright test`.

## 🏗 How it works

```
cc-e2e-studio (single Rust binary + embedded UI)
├── e2e-studio   clap CLI · axum REST/WebSocket · job runner · tao/wry desktop shell
├── e2e-runtime  claude -p runner · prompts · AI features (author/review/triage/harden)
│                Node driver bridge · app launcher · run engine · secrets
├── e2e-core     flow DSL · lint · replay cache · write sandbox · static scan
│                Playwright export · report types   (pure logic, most tests live here)
├── driver/driver.mjs   Playwright over JSON Lines (embedded in the binary)
└── ui/                 React 19 · Vite · Tailwind v4 · CodeMirror 6
```

**Replay cache semantics**

1. An `act` is resolved by AI from the accessibility tree and a screenshot, re-looking up to `max_act_rounds` times.
2. The resolution is saved only when the next check (`expect` / `assert` / `wait` with an expectation) passes.
3. On replay, every recorded target is probed first. Missing &rarr; hand off to AI (default) or fail (`--strict`, `--no-ai`).
4. The cache key hashes the start config, viewport, the normalized non-check steps before the `act`, and the `act` itself &mdash; editing earlier actions invalidates it; editing checks or formatting does not.

**Smart locator resolution** for bare strings (`click: Checkout`) uses the same priority in the driver and in Playwright export: exact role (button, link, menuitem, tab, checkbox, radio, option, textbox, combobox, searchbox, switch, heading) &rarr; exact label &rarr; exact placeholder &rarr; exact text &rarr; partial button/link &rarr; partial text.

More in [docs/DESIGN.md](docs/DESIGN.md) (Japanese).

## 🔒 Security

1. **Read-only AI.** Every AI call is `claude -p --restricted --strict-mcp-config --permission-mode dontAsk --no-session-persistence` with one of three tool scopes: `Read` (screenshots), `Read,Grep,Glob` (repository), or none. `Write`, `Edit` and `Bash` are never granted. A lockdown settings file denies reading `.env*`, keys, `.ssh`, `.aws`, `.npmrc`, `.netrc`, credentials and `CLAUDE.local.md`.
2. **Prompt-injection hygiene.** Page text and other external strings are passed as tagged data, separated from instructions.
3. **Scoped writes.** The tool writes only to `.cc-e2e/**` in your repo. Absolute paths, `..`, symlink escapes and secret-looking filenames are rejected. AI proposals are a `TransactionPlan` (unified diff) you approve; stale plans are refused, and the previous content is snapshotted for rollback.
4. **Secrets stay out of git.** `${env.NAME}` values are stored in the tool home with `0600` permissions, never in the repository. The linter flags hardcoded passwords.
5. **Loopback only, no telemetry.** The studio binds to `127.0.0.1`. There is no analytics and no HTTP client in the binary. Outbound traffic comes only from `setup` (npm installs Playwright and Chromium) and from your own `claude` CLI when an AI feature runs.

Tool home: `~/Library/Application Support/CC E2E Studio/` (override with `CC_E2E_HOME`) &mdash; run reports, screenshots, snapshots, secrets and the Playwright runtime.

## 🛠 Development

### Tech stack

- **Core & runtime**: Rust (Edition 2024), `tokio`, `serde_yaml`, `similar`, `sha2`, `ignore`
- **Server & desktop**: `axum` 0.8 (REST + WebSocket), `notify`, `rust-embed`, `tao` + `wry`, `muda`, `rfd`
- **Browser**: Playwright via a JSON Lines Node driver
- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS v4 + CodeMirror 6 + `lucide-react`

### Commands

```bash
cargo test                          # Rust tests
cargo clippy --all-targets          # keep it warning-free
cd ui && npm run build              # typecheck + production UI

# UI hot reload (two terminals)
./target/debug/cc-e2e-studio studio examples/demo-shop      # API on :4180
cd ui && npm run dev                                         # UI on :5180

./scripts/bundle.sh                 # macOS .app
```

### Project structure

```
cc-e2e-auto/
├── crates/
│   ├── e2e-core/        # flow DSL, lint, replay cache, sandbox, scan, Playwright export
│   ├── e2e-runtime/     # claude -p, prompts, AI features, driver bridge, run engine, secrets
│   └── e2e-studio/      # CLI, axum server, jobs, desktop shell, app icon
├── driver/driver.mjs    # Playwright driver (JSON Lines)
├── ui/                  # React studio
├── examples/demo-shop/  # dependency-free demo app with flows, cache and AI profile
└── scripts/             # bundle.sh, gen_icon.py
```

## 🤝 Contributing

Issues and pull requests are welcome. Before opening a PR, please make sure `cargo test`, `cargo clippy --all-targets` (no warnings) and `cd ui && npm run build` pass.

Areas where help is especially welcome:

- 🌐 Additional languages / i18n (English & Japanese are built in)
- 🐧 Linux & 🪟 Windows support
- 🧪 More lint rules, step kinds and Playwright export coverage
- 🐛 Bug reports with a minimal flow that reproduces them

## 📄 License

MIT &mdash; see [LICENSE](LICENSE).

## 🙏 Acknowledgments

- [e2e-inc/e2e](https://github.com/e2e-inc/e2e) for the `act` / `assert` + replay-cache semantics this project follows
- [Claude Code](https://claude.com/claude-code) by Anthropic
- [Playwright](https://playwright.dev) for the browser automation underneath
- [wry](https://github.com/tauri-apps/wry), [tao](https://github.com/tauri-apps/tao), [Axum](https://github.com/tokio-rs/axum) and [CodeMirror 6](https://codemirror.net)
- [cc-harness-studio](https://github.com/karamage/cc-harness-studio), the sibling project for designing Claude Code harnesses

---

<div align="center">
  <a href="https://github.com/karamage/cc-e2e-auto/issues/new?template=bug_report.yml">Report Bug</a>
  ·
  <a href="https://github.com/karamage/cc-e2e-auto/issues/new?template=feature_request.yml">Request Feature</a>
</div>
