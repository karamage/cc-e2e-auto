<div align="center">
  <img src="crates/e2e-studio/assets/AppIcon.png" alt="CC E2E Studio のロゴ" width="120" height="120">

  <h1>CC E2E Studio</h1>

  <h3>E2E テストは日本語で書く。CI では AI を一度も呼ばずに回す。</h3>

  <p>
    <strong>壊れやすいセレクタ、不安定な E2E テスト、実行のたびに LLM を呼ぶ AI テストツールに疲れていませんか。</strong>
  </p>
  <p>
    CC E2E Studio は、ローカルで動く <strong>E2E テスト専用の AI IDE</strong> です。<code>act: クーポンコード SAVE10 を適用する</code> のように操作を日本語で書くと、Claude Code が初回だけ画面を見て Playwright の具体的な操作に解決します。記録に残すのは、直後の検証が通った操作だけです。2 回目からはその記録を決定論的に再生するので、モデルもトークンも使わず、LLM の出力の揺れでテストが不安定になることもありません。
  </p>
  <p>
    UI が変わって記録が合わなくなったら、その手順だけを AI に引き継いで記録し直します（自己修復）。テストが落ちたら、AI がソースコードまで読んで「テスト不備・アプリ不具合・不安定・環境」のどれかを根拠つきで判定します。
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

  <p><a href="README.md">English README</a> · <a href="docs/DESIGN.md">設計メモ</a> · <a href="examples/demo-shop">デモアプリ</a></p>

  <p>⭐ <strong>不安定な E2E テストを 1 つでも減らせたら、スターをもらえると他のエンジニアにも届きやすくなります。</strong><br>
  更新情報は X の <a href="https://x.com/kara_mage">@kara_mage</a> で流しています。</p>
</div>

<p align="center">
  <img src="docs/images/eyecatch.png" alt="CC E2E Studio のフローエディタ。左に YAML、右に決定論・AI 記録・キャッシュ再生を色分けしたステップレール" width="960">
</p>

> [!TIP]
> フロー、操作の記録、AI によるリポジトリ解析の結果は、すべて対象リポジトリの `.cc-e2e/` に置く普通のファイルです。プルリクエストでレビューでき、SaaS もデータベースも要りません。AI はログイン済みのローカルの `claude` CLI を読み取り専用で呼びます。CI では `cc-e2e-studio run --strict` で記録を再生するのでモデルを呼ばず、`export` を使えば素の Playwright spec にも書き出せます。特定のツールに縛られることはありません。

> [!NOTE]
> スタジオ UI・macOS メニュー・静的診断・CLI 出力・AI の生成出力は**日本語・英語**に対応しています（OS / ブラウザの言語を自動判定し、タイトルバー・設定・`--lang`・`CC_E2E_LANG` から切り替えられます）。
>
> 本プロジェクトは個人による独立したもので、Anthropic や Microsoft とは関係がなく、承認や支援も受けていません。Claude は Anthropic, PBC の商標で、Playwright は Microsoft Corporation の商標です。

## 🌟 なぜ作ったか

AI にブラウザテストを書かせたり操作させたりはできます。ただ、CI のたびに LLM にアプリをクリックさせると、遅く、お金がかかり、結果も毎回同じになるとは限りません。手書きの Playwright は決定論的ですが、セレクタはすぐ古くなり、誰も保守したがりません。

CC E2E Studio は役割を分けます。**テストを書く・直す・失敗を調べるのは AI、実行するのは決定論的な再生**です。考え方は [e2e-inc/e2e](https://github.com/e2e-inc/e2e) に合わせています。自然言語の `act` / `assert` と決定論的なロケーターを併用し、検証が通った操作だけをリプレイキャッシュに記録し、CI 用の strict モードを持つという点です。これを Rust + React のデスクトップ IDE として作り直し、AI には [Claude Code](https://claude.com/claude-code) を使っています。

## 🆚 ほかのやり方との違い

| | CC E2E Studio | Playwright / Cypress を手書き | 毎回 AI がブラウザを操作するツール |
|---|---|---|---|
| テストの書き方 | 自然言語と決定論ステップを混ぜて書く。AI がソースを読んでフローを書く | コードとセレクタを手で書く | 自然言語のプロンプト |
| CI での実行 | **決定論的な再生で、モデル呼び出しはゼロ**（`--strict`） | 決定論的 | 実行のたび、ステップごとに LLM を呼ぶ |
| UI が変わったとき | 壊れた `act` だけを解決し直して記録する | テストが壊れ、手で直す | 毎回プロンプトから解決する |
| テストが落ちたとき | **AI トリアージ**。テスト不備・アプリ不具合・不安定・環境を、ファイルと行番号の根拠つきで判定 | トレースを自分で読む | ツールによる |
| テストの置き場所 | リポジトリ内の YAML。差分でレビューでき、素の Playwright にも書き出せる | リポジトリ | ベンダーのクラウドが多い |
| AI の権限 | `claude -p` に `Read` / `Grep` / `Glob` だけを渡す。書き込みはレビュー済みの差分経由 | なし | 広いことが多い |

<sub>右 2 列は典型的な使い方を書いたもので、個々のツールによって違います。</sub>

## ✨ できること

### 1. 自然言語と決定論ステップを混ぜたフロー

- 1 つの YAML フローの中で、自然言語の `act`（操作）と `assert`（判定）を、決定論的な `click` / `fill` / `expect` と混ぜて書けます。
- 初回は Claude がアクセシビリティツリーとスクリーンショットを見て、`act` を具体的な操作に解決します。**記録を保存するのは、直後の検証が通ってから**です。推測のまま記録されることはありません。
- 2 回目からはモデル無しで再生します。ステップレールの色で、決定論（steel）、AI が解決（ember）、記録から再生（tide）、AI が判定（orchid）の区別がひと目でわかります。
- **自己修復**: 記録した要素が見つからなくなると、その `act` だけを AI に引き継いで記録し直します。strict モードでは引き継がずに失敗させます。

<p align="center">
  <img src="docs/images/flow.png" alt="フローエディタ。左に YAML とガターのマーカー、右にスクリーンショット付きのステップレールと「記録済み」「キャッシュ再生」のバッジ" width="880">
  <br>
  <sub>フローエディタ。左が YAML、右が色分けしたステップレールです。この実行では記録済みの <code>act</code> を 3 つ再生し、AI を呼んだのは自然言語の <code>assert</code> 1 つの判定だけでした（$0.017）。</sub>
</p>

### 2. 根拠つきの AI トリアージ

- 実行が失敗すると、Claude がスクリーンショット、アクセシビリティツリー、コンソールログ、**対象リポジトリのソースコード**を読み、**テスト不備・アプリ不具合・不安定・環境**のどれかを判定します。
- テスト不備なら修正したフローを差分で、アプリ不具合なら再現手順と `ファイル:行` の根拠つきの不具合報告を出します。

<p align="center">
  <img src="docs/images/triage.png" alt="アプリの不具合と判定された失敗。クーポンの割引が二重に引かれる原因を public/app.js:178 と特定している" width="880">
  <br>
  <sub>同梱のデモを <code>DEMO_BUG=1</code> で動かしたときのトリアージ。割引が二重に引かれる不具合を <code>public/app.js:178</code> と特定し、テストの期待値（¥720）は正しいと確認しています。</sub>
</p>

### 3. リポジトリ解析とジャーニーのカバレッジ

- git clone したリポジトリを登録すると、Claude がソースを読んで、画面、**優先度つきの守るべきユーザージャーニー**、起動コマンド、認証方式を洗い出します（`.cc-e2e/profile.json`）。
- カバレッジ画面で、どのジャーニーにテストがあるかがわかります。ジャーニーを選ぶ（または「優先度『高』の未カバーをまとめて作る」）と、Claude が**ソースにある実際の文言**を使ってフローを書きます。別の Claude が批判的にレビューし、直した版を差分で返します。

<p align="center">
  <img src="docs/images/coverage.png" alt="AI が見つけたユーザージャーニーを優先度付きで並べたカバレッジと、ジャーニーのカバー 2/11・決定論性 96% を示す概要" width="880">
  <br>
  <sub>カバレッジ。AI が見つけたジャーニーが優先度つきで並び、ワンクリックでテストを作れます。概要ではジャーニーのカバー率、成功率、テスト全体の決定論性を追えます。</sub>
</p>

### 4. 編集、Harden、静的診断

- **⌘K の AI 編集**: エディタで「ログイン失敗のケースも確かめる」と書くと、変更が差分で返ってきます。
- **Harden**: 自然言語の `assert` を、AI が判定したときに実際に見た内容をもとに決定論的な `expect` に固定します。差分はそのステップの行だけです。
- **静的診断**（`check`）: 検証の無いフロー、未定義の変数、後に検証が無い `act`（記録が保存されない）、固定時間の wait、壊れやすい CSS セレクタ、`nth` による指定、直書きのパスワードなどを指摘します。
- **書き出し**: `cc-e2e-studio export --write` で `.cc-e2e/export/<id>.spec.ts` を作ります。このツール無しで動く素の Playwright Test です。

### 5. デスクトップアプリ、Web スタジオ、CLI

- macOS ネイティブの `.app`（tao + wry の WKWebView。UI を埋め込んだ Rust のバイナリ 1 つ）、`127.0.0.1` で動く Web スタジオ、CI 用の CLI の 3 通りで使えます。
- キーボード中心の操作: ⌘P パレット、⌘K AI 編集、⌘↵ 実行、⌘S 保存、⌘B / ⌘J / ⌘L でパネルの開閉。
- AI の変更はすべて差分で確認してから適用し、適用のたびに取るスナップショットから設定画面で元に戻せます。

## 🚀 はじめかた

### 必要なもの

- **macOS 13 以降**
- **[Claude Code](https://claude.com/claude-code)**（`claude` コマンドにログイン済みであること。AI 機能に必要で、`--strict` / `--no-ai` の決定論的な再生には要りません）
- **Node.js 18 以降**（Playwright のドライバを動かすため）
- ビルドする場合: **Rust** stable（[rust-toolchain.toml](rust-toolchain.toml) で固定）と **npm**

### ビルドと起動

```bash
git clone https://github.com/karamage/cc-e2e-auto.git
cd cc-e2e-auto

# 1. 埋め込む UI をビルドしてから Rust をビルドする
cd ui && npm ci && npm run build && cd ..
cargo build --release

# 2. Playwright と Chromium をツールホームに入れる（初回だけ）
./target/release/cc-e2e-studio setup --chromium

# 3. 同梱のデモショップをスタジオで開く
./target/release/cc-e2e-studio studio examples/demo-shop --open
```

ほかの起動方法:

```bash
./target/release/cc-e2e-studio                 # デスクトップアプリ
./scripts/bundle.sh                            # target/CC E2E Studio.app を作る
```

### デモを試す

[`examples/demo-shop`](examples/demo-shop) は依存なしの小さな EC アプリで、フロー 2 本と AI 解析の結果が入っています。

```bash
# 決定論的な再生だけで実行する（記録が合わなければ AI に頼らず失敗する）
DEMO_PASSWORD=demo1234 ./target/release/cc-e2e-studio run examples/demo-shop --strict

# 割引が二重に引かれる不具合を仕込み、スタジオから実行して AI トリアージを見る
DEMO_BUG=1 ./target/release/cc-e2e-studio studio examples/demo-shop --open
```

## 📝 フローの書き方

フローは対象リポジトリの `.cc-e2e/flows/<id>.yaml` に置きます。git にコミットしてレビューする前提のファイルです。

```yaml
title: クーポンを使って注文を完了する
tags: [smoke]
vars:
  email: demo@example.com
steps:
  - open: /
  - click: { role: button, name: カフェラテをカートに追加 }
  - act: クロワッサンも 1 つカートに入れる          # AI が初回だけ解決し、以降は再生する
  - expect: { label: カートの商品数, hasText: "2" }   # これが通ると記録が保存される
  - open: /cart
  - act: クーポンコード SAVE10 を適用する
  - expect: { testId: total, hasText: "¥720" }
  - fill: { label: パスワード, value: "${env.DEMO_PASSWORD}" }
  - assert: 注文完了画面に注文番号が表示されている  # AI が判定する（Harden で expect にできる）
```

| 種類 | キー |
|---|---|
| 自然言語 | `act`（操作）、`assert`（判定） |
| 操作 | `open` `click` `dblclick` `fill` `press` `select` `check` `uncheck` `hover` `scroll` |
| 検証と待機 | `expect` `wait` `screenshot` |
| ロケーター | `role`+`name`、`label`、`placeholder`、`text`、`testId`、`alt`、`title`、`css`、`exact`、`nth`、`within`。文字列だけ書くと role → label → placeholder → text の順で探す |
| 期待値 | `url` `title` `hasText` `contains` `value` `count` `visible` `hidden` `enabled` `checked` |
| 変数 | `${name}`（`vars`）、`${env.NAME}`（シークレットか環境変数） |

`.cc-e2e/` に置くもの:

| パス | 内容 | コミット |
|---|---|---|
| `config.json` | baseURL か起動コマンド、モデル、タイムアウト | する |
| `profile.json` | AI 解析の結果（画面・ジャーニー・起動・認証・リスク） | する |
| `flows/<id>.yaml` | フロー | する |
| `cache/<id>.json` | `act` の記録 | する（CI の `--strict` に必要） |
| `export/<id>.spec.ts` | Playwright への書き出し | 任意 |

## 💻 CLI

```bash
cc-e2e-studio [--lang auto|en|ja]   # デスクトップアプリ（既定）
cc-e2e-studio studio [PATH] [--port 4180] [--open]
cc-e2e-studio run    [PATH] [--flow ID] [--strict] [--no-ai] [--headed] [--base-url URL] [--json]
cc-e2e-studio check  [PATH] [--json]        # 静的診断。エラーがあれば終了コード 2
cc-e2e-studio export [PATH] [--flow ID] [--write]
cc-e2e-studio analyze [PATH] [--model M]    # AI 解析して .cc-e2e/profile.json を作る
cc-e2e-studio scan   [PATH]                 # AI を使わない静的スキャン
cc-e2e-studio setup  [--chromium]           # Playwright ランタイムを入れる
```

| モード | 記録のある `act` | 記録が無い・合わない `act` | 自然言語の `assert` |
|---|---|---|---|
| 既定 | 再生 | AI が解決し、次の検証が通ったら記録 | AI が判定 |
| `--strict` | 再生 | **失敗**（引き継がない） | AI が判定 |
| `--no-ai` | 再生 | **失敗** | **失敗** |

## 🧪 CI（GitHub Actions）

`.cc-e2e/cache/` をコミットし、strict モードで実行します。自然言語の `assert` を Harden で `expect` にしておけば、**モデルを一度も呼ばずに**回り、CI に API キーも要りません。

```yaml
- run: cc-e2e-studio setup --chromium
- run: cc-e2e-studio run --strict
  env:
    DEMO_PASSWORD: ${{ secrets.DEMO_PASSWORD }}
```

CI では素の Playwright を使いたい場合は、`cc-e2e-studio export --write` で書き出したものを `npx playwright test` で実行してください。

## 🏗 仕組み

```
cc-e2e-studio（UI を埋め込んだ Rust のバイナリ 1 つ）
├── e2e-studio   clap の CLI・axum の REST/WebSocket・ジョブ・tao/wry のデスクトップ
├── e2e-runtime  claude -p の呼び出し・プロンプト・AI 機能（作成/レビュー/トリアージ/Harden）
│                Node ドライバとの橋渡し・アプリ起動・実行エンジン・シークレット
├── e2e-core     フロー DSL・lint・リプレイキャッシュ・書き込み境界・静的スキャン
│                Playwright 書き出し・レポート型（純粋なロジック層。テストの大半はここ）
├── driver/driver.mjs   Playwright を JSON Lines で操るドライバ（バイナリに埋め込む）
└── ui/                 React 19・Vite・Tailwind v4・CodeMirror 6
```

リプレイキャッシュとスマート解決の詳しい決まりは [docs/DESIGN.md](docs/DESIGN.md) にあります。

## 🔒 安全のための決まり

1. **AI は読み取り専用**: AI の呼び出しはすべて `claude -p --restricted --strict-mcp-config --permission-mode dontAsk --no-session-persistence` で、渡すツールは `Read`（スクリーンショット）、`Read,Grep,Glob`（リポジトリ）、無しの 3 通りだけです。`Write`・`Edit`・`Bash` は渡しません。設定ファイルで `.env*`、鍵、`.ssh`、`.aws`、`.npmrc`、`.netrc`、認証情報、`CLAUDE.local.md` の読み取りも拒否します。
2. **プロンプトインジェクション対策**: 画面の文字列など外から来た文字列は、タグで包んだデータとして渡し、指示と区別します。
3. **書き込みの範囲を限定**: 対象リポジトリに書くのは `.cc-e2e/**` だけです。絶対パス、`..`、シンボリックリンクでの脱出、秘密情報らしい名前のファイルは拒否します。AI の提案は差分（TransactionPlan）として確認してから適用し、古くなった差分は適用しません。適用前の内容はスナップショットに残します。
4. **シークレットは git に入れない**: `${env.NAME}` の値はツールホームに権限 600 で保存し、リポジトリには書きません。直書きのパスワードは lint で指摘します。
5. **ループバックのみ、テレメトリなし**: スタジオは `127.0.0.1` でだけ待ち受けます。解析用の送信は無く、バイナリに HTTP クライアントも入っていません。外部と通信するのは `setup`（npm で Playwright と Chromium を入れる）と、AI 機能を使ったときのローカルの `claude` CLI だけです。

ツールホームは `~/Library/Application Support/CC E2E Studio/` です（`CC_E2E_HOME` で変更可）。実行レポート、スクリーンショット、スナップショット、シークレット、Playwright ランタイムをここに置きます。

## 🛠 開発

```bash
cargo test                          # Rust のテスト
cargo clippy --all-targets          # 警告ゼロを保つ
cd ui && npm run build              # 型検査と本番ビルド

# UI をホットリロードで開発する（ターミナルを 2 つ使う）
./target/debug/cc-e2e-studio studio examples/demo-shop      # API は 4180 番
cd ui && npm run dev                                         # UI は 5180 番

./scripts/bundle.sh                 # macOS の .app を作る
```

## 🤝 コントリビュート

Issue とプルリクエストを歓迎します。PR を出す前に、`cargo test`、`cargo clippy --all-targets`（警告ゼロ）、`cd ui && npm run build` が通ることを確認してください。

特に手伝ってほしいこと:

- 🌐 英語 UI と多言語対応
- 🐧 Linux と 🪟 Windows への対応
- 🧪 lint ルール、ステップの種類、Playwright 書き出しの拡充
- 🐛 再現する最小のフローを添えた不具合報告

## 📄 ライセンス

MIT（[LICENSE](LICENSE)）

## 🙏 謝辞

- [e2e-inc/e2e](https://github.com/e2e-inc/e2e): `act` / `assert` とリプレイキャッシュの意味論はこのプロジェクトに倣っています
- Anthropic の [Claude Code](https://claude.com/claude-code)
- ブラウザ操作の土台である [Playwright](https://playwright.dev)
- [wry](https://github.com/tauri-apps/wry)、[tao](https://github.com/tauri-apps/tao)、[Axum](https://github.com/tokio-rs/axum)、[CodeMirror 6](https://codemirror.net)
- 姉妹プロジェクトの [cc-harness-studio](https://github.com/karamage/cc-harness-studio)（Claude Code のハーネスを設計するスタジオ）
