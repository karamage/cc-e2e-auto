# CLAUDE.md

E2E テスト専用の AI IDE「CC E2E Studio」。Rust（crates/）+ React（ui/）。設計は docs/DESIGN.md。

## コマンド

- ビルド: `cd ui && npm run build && cd .. && cargo build`（UI は rust-embed で埋め込む。debug ビルドは ui/dist を実行時に読む）
- テスト: `cargo test`、`cargo clippy --all-targets`（警告ゼロを保つ）
- スタジオ: `./target/debug/cc-e2e-studio studio examples/demo-shop`（4180 番）
- UI 開発: スタジオを起動したまま `cd ui && npm run dev`（5180 番）
- デモの実行: `DEMO_PASSWORD=demo1234 ./target/debug/cc-e2e-studio run examples/demo-shop [--strict]`
- .app: `./scripts/bundle.sh`

## 守ること

- AI はすべて `claude -p` で呼ぶ（e2e-runtime/src/claude.rs）。ツールは `Read` / `Read,Grep,Glob` / 無しのどれかで、Write・Edit・Bash は渡さない。
- 対象リポジトリへの書き込みは `.cc-e2e/**` に限る。AI の提案は TransactionPlan（差分）にして、適用時にスナップショットを取る（e2e-core/src/sandbox.rs）。
- リプレイキャッシュの意味論（検証が通ってから保存する、再生が崩れたら AI に引き継ぐ、strict では引き継がない）を変えない。
- スマート解決の優先順位は driver/driver.mjs と e2e-core/src/export.rs で揃える。
- UI の文言・診断・CLI 出力・AI プロンプトは多言語対応（日本語 / 英語: `e2e-core::i18n` / `ui/src/lib/i18n.ts`）。新しい文言は必ず `en` と `ja` の両方に追加する。
- UI の色は意味で使う（steel = 決定論、ember = AI、tide = 記録済み、orchid = AI 判定）。
