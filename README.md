# CC E2E Studio

E2E テストを自然言語で書いて、決定論で回す IDE。テストを書くのも、レビューも、失敗の切り分けもローカルの `claude -p` がやり、人間は差分を見て適用するだけにする。

[e2e-inc/e2e](https://github.com/e2e-inc/e2e) の考え方（自然言語の `act` / `assert` と決定論的なロケーターの併用、検証が通った操作だけを記録するリプレイキャッシュ、CI 用の strict モード）を下敷きに、Rust + React のデスクトップ IDE として作り直した。

## できること

- **リポジトリの AI 解析**: git clone したリポジトリを登録すると、claude がソースを読んで画面・守るべきユーザージャーニー（優先度つき）・起動コマンド・認証方式を洗い出す。
- **テストの作成**: ジャーニーを選ぶか、確かめたいことを日本語で書くと、claude がソースの実際の文言を引いてフローを書く。別の claude が批判的にレビューし、直した版を差分で出す。
- **⌘K の AI 編集**: エディタで「ログイン失敗のケースも確かめる」のように書くと、変更が差分で返る。
- **ハイブリッド実行**: `act: クーポンコード SAVE10 を適用する` は初回だけ AI が画面を見て解決する。後続の検証が通った操作だけを `.cc-e2e/cache/` に記録し、2 回目からはモデル無しで再生する。
- **自己修復**: UI が変わって記録が合わなくなると、その act だけ AI に引き継いで記録し直す。
- **失敗のトリアージ**: 失敗すると claude がスクリーンショット・アクセシビリティツリー・コンソール・ソースを見て、テスト不備・アプリ不具合・不安定・環境のどれかを判定する。テスト不備なら修正版のフローを、アプリ不具合なら再現手順つきの不具合報告を出す。
- **Harden**: 自然言語の `assert` を、AI が判定時に見た根拠から `expect` に固定する。差分はそのステップの行だけになる。
- **CI**: `cc-e2e-studio run --strict` は act を記録だけで再生し、記録が合わなければ AI に頼らず失敗する。自然言語の `assert` も Harden で `expect` にしておけば、モデルを一度も呼ばずに回る。`export` を使えば素の Playwright spec にも書き出せる。

## 必要なもの

- macOS 13 以降
- [Claude Code](https://claude.com/claude-code)（`claude` コマンドにログイン済みであること）
- Node.js 18 以降（Playwright を動かすため）
- ビルドする場合: Rust stable と npm

## ビルドと起動

```sh
cd ui && npm ci && npm run build && cd ..
cargo build --release
./target/release/cc-e2e-studio setup --chromium   # Playwright と Chromium をツールホームに導入

./target/release/cc-e2e-studio                     # デスクトップアプリ
./target/release/cc-e2e-studio studio . --open     # ブラウザで開く Web スタジオ（127.0.0.1:4180）
./scripts/bundle.sh                                # target/CC E2E Studio.app を作る
```

UI を開発するときは、`cc-e2e-studio studio` を起動したまま `cd ui && npm run dev` を実行する（5180 番、API は 4180 番に中継）。

## フローの書き方

フローは対象リポジトリの `.cc-e2e/flows/<id>.yaml` に置く。git にコミットしてレビューする前提のファイル。

```yaml
title: クーポンを使って注文を完了する
tags: [smoke]
vars:
  email: demo@example.com
steps:
  - open: /
  - click: { role: button, name: カフェラテをカートに追加 }
  - act: クロワッサンも 1 つカートに入れる          # AI が解決し、記録して再生する
  - expect: { label: カートの商品数, hasText: "2" }   # act の直後に検証を置くと記録が保存される
  - open: /cart
  - act: クーポンコード SAVE10 を適用する
  - expect: { testId: total, hasText: "¥720" }
  - fill: { label: パスワード, value: "${env.DEMO_PASSWORD}" }
  - assert: 注文完了画面に注文番号が表示されている  # AI が画面を見て判定する（Harden で expect にできる）
```

| 種類 | キー |
|---|---|
| 自然言語 | `act`（操作）、`assert`（判定） |
| 操作 | `open` `click` `dblclick` `fill` `press` `select` `check` `uncheck` `hover` `scroll` |
| 検証と待機 | `expect` `wait` `screenshot` |
| ロケーター | `role`+`name`、`label`、`placeholder`、`text`、`testId`、`alt`、`title`、`css`、`exact`、`nth`、`within`。文字列だけ書くと role → label → placeholder → text の順で探す |
| 期待値 | `url` `title` `hasText` `contains` `value` `count` `visible` `hidden` `enabled` `checked` |
| 変数 | `${name}`（`vars`）、`${env.NAME}`（シークレットか環境変数） |

`cc-e2e-studio check` で静的診断ができる。検証の無いフロー、未定義の変数、検証が後に続かない act、固定時間の wait、ハードコードされた秘密情報などを指摘する。

## CLI

```sh
cc-e2e-studio run [PATH] [--flow ID] [--strict] [--no-ai] [--headed] [--base-url URL] [--json]
cc-e2e-studio check [PATH]           # エラーがあれば終了コード 2
cc-e2e-studio export [PATH] --write  # .cc-e2e/export/<id>.spec.ts
cc-e2e-studio analyze [PATH]         # AI 解析して .cc-e2e/profile.json を作る
cc-e2e-studio scan [PATH]            # AI を使わない静的スキャン
```

GitHub Actions の例:

```yaml
- run: cc-e2e-studio setup --chromium
- run: cc-e2e-studio run --strict
  env:
    DEMO_PASSWORD: ${{ secrets.DEMO_PASSWORD }}
```

## 安全のための決まり

- `claude -p` に渡すツールは `Read`・`Grep`・`Glob` だけ。`Write`・`Edit`・`Bash` は渡さない。`--restricted` と `--strict-mcp-config` を付け、設定ファイルで `.env` や鍵ファイルの読み取りも拒否する。
- ツールが対象リポジトリに書くのは `.cc-e2e/` の中だけ。AI の提案は差分として見せ、適用する前の内容はスナップショットに残して、設定画面から戻せる。
- シークレットはリポジトリに書かず、ツールホームに権限 600 で保存する。
- 実行レポート・スクリーンショット・スナップショット・Playwright ランタイムはツールホーム（`~/Library/Application Support/CC E2E Studio/`、`CC_E2E_HOME` で変更可）に置く。

## デモ

`examples/demo-shop` は依存なしの小さな EC アプリ。`DEMO_BUG=1` で割引が二重に引かれる不具合を仕込めるので、トリアージを試せる。詳しくは [examples/demo-shop/README.md](examples/demo-shop/README.md)。

設計の詳細は [docs/DESIGN.md](docs/DESIGN.md) を参照。

## ライセンス

MIT（[LICENSE](LICENSE)）
