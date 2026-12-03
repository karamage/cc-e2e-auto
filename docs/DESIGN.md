# CC E2E Studio 設計メモ

## 全体像

```
crates/
  e2e-core      フロー DSL・lint・リプレイキャッシュ・書き込み境界・ワークスペース・静的スキャン・Playwright 書き出し・レポート型
  e2e-runtime   claude -p の呼び出し・プロンプト・AI 機能・Node ドライバ・アプリ起動・実行エンジン・シークレット
  e2e-studio    CLI（clap）・axum の REST/WebSocket・ジョブ・tao/wry のデスクトップ
driver/driver.mjs   Playwright を JSON Lines で操る Node ドライバ（バイナリに埋め込む）
ui/                 React 19 + Vite + Tailwind v4 + CodeMirror 6
```

e2e-core は I/O を最小限にした純粋なロジック層で、テストのほとんどはここにある。ブラウザと AI に触るのは e2e-runtime だけ。

## 対象リポジトリに置くもの（`.cc-e2e/`）

| パス | 内容 | コミット |
|---|---|---|
| `config.json` | baseURL か起動コマンド、モデル、タイムアウト | する |
| `profile.json` | AI 解析の結果（画面・ジャーニー・起動・認証・リスク） | する |
| `flows/<id>.yaml` | フロー | する |
| `cache/<id>.json` | act の記録 | する（CI の strict 実行に必要） |
| `export/<id>.spec.ts` | Playwright への書き出し | 任意 |

## リプレイキャッシュ

e2e の意味論に合わせている。

1. act は AI が画面（アクセシビリティツリーとスクリーンショット）を見て、決定論的なステップ列に解決する。1 回の act で最大 `max_act_rounds` 回、画面を見直す。
2. 解決結果はすぐには保存しない。その後に続く検証ステップ（expect / assert / 期待値つき wait）が通った時点で保存する。検証が無いまま終わった act は保存しない（lint の W001）。
3. 再生時は、記録の各ターゲットを先に probe する。見つからなければその act を AI に引き継ぐ（handed off）。strict と no-ai では引き継がずに失敗させる。
4. キャッシュキーは、`start`・`viewport`・その act より前の検証以外のステップの正規形・act 自身から作る sha256。前の手順が変わると記録は無効になり、検証や書式の変更では無効にならない。

## スマート解決

ロケーターが文字列だけのとき（`click: レジに進む`）は、次の順で最初に見えている要素を使う。ドライバと Playwright 書き出しで順序を揃えている。

role（button, link, menuitem, tab, checkbox, radio, option, textbox, combobox, searchbox, switch, heading）の完全一致 → label の完全一致 → placeholder の完全一致 → text の完全一致 → button/link の部分一致 → text の部分一致

## claude -p の境界

- フラグ: `--restricted --strict-mcp-config --tools <scope> --permission-mode dontAsk --settings <LOCKDOWN> --no-session-persistence --json-schema <schema> --output-format stream-json --verbose`。プロンプトは stdin で渡す。
- ツールの範囲は 3 種類だけ。act と assert は `Read`（スクリーンショットを読む）、解析・作成・レビュー・トリアージは `Read,Grep,Glob`（リポジトリを読む）、どちらも要らないときは無し。
- 結果は stream-json の `result` イベントの `structured_output` と `total_cost_usd` から取る。経過（ツール呼び出し）はジョブのログとして UI に流す。
- 画面や外部由来の文字列はデータとして渡し、`escape_tag` で包んで指示と区別する。

## 書き込み境界

- 書けるのは `.cc-e2e/**` だけ。絶対パス・`..`・シンボリックリンクでの脱出・秘密情報らしい名前（`.env`、`.pem`、`.key`、`id_rsa`、`credentials`、`.npmrc`、`.netrc`）は拒否する。
- AI の変更はすべて TransactionPlan（unified diff 付き）として作る。適用前に変更前の内容をツールホームにスナップショットし、`before` が現在の内容と違う古い計画は適用しない。
- Harden と act の展開は、元の YAML の対象ステップの行だけを置き換える（`splice_steps_text`）。置き換え後を読み直して期待したステップ列にならないときだけ、全体を書き直す方式にフォールバックする。

## 実行

- アプリは起動コマンドを `sh -c` で実行する。`$PORT` を含むとき（`env` の値に含む場合も）は空きポートを渡す。プロセスグループごと起動し、停止時は TERM、それでも残れば KILL を送る。スタジオは SIGINT と SIGTERM を受けたら起動したアプリを片付けてから終了する。
- 実行前に、フローが参照する `${env.*}` がシークレットにもプロセス環境にも無ければ、ブラウザを起動せずに止める。
- 失敗するとスタジオは自動でトリアージを走らせ、結果をレポートに保存する。

## UI

- 色に意味を持たせている。steel = 決定論、ember = AI、tide = 記録済み・再生、orchid = AI 判定、pass と fail は結果。
- 中心はステップレール。各ステップの決定論性と結果を 1 本の縦線の色で表し、エディタのガターにも同じ色のマーカーを出す。
- ショートカット: ⌘P パレット、⌘K AI 編集、⌘↵ 実行、⌘S 保存、⌘B サイドバー、⌘J 下部パネル、⌘L AI パネル、⌘W タブを閉じる。
