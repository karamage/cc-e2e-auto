# Pocket Shop（デモアプリ）

CC E2E Studio の動作確認用の小さな SPA。依存なしで `PORT=5179 node server.mjs` で起動する。

- 商品一覧・検索・カテゴリ絞り込み・商品詳細
- カート（数量変更・削除・クーポン `SAVE10` で 10% OFF）
- ログイン（`demo@example.com` / `demo1234`）→ お届け先入力 → 注文完了
- 設定（表示名・お知らせメール）

`DEMO_BUG=1` で「クーポン適用後の合計が誤る」不具合を仕込める（AI トリアージのデモ用）。

## CC E2E Studio で試す

```sh
cc-e2e-studio studio examples/demo-shop --open
```

- `.cc-e2e/profile.json` は AI 解析の結果（画面 8・ジャーニー 11）。カバレッジから未カバーのジャーニーのテストを作れる。
- `coupon-checkout` は act（自然言語の操作）と決定論ステップを混ぜたフロー。パスワードは `${env.DEMO_PASSWORD}` から読むので、設定 › シークレットに `demo1234` を登録する（CLI なら `DEMO_PASSWORD=demo1234 cc-e2e-studio run examples/demo-shop`）。
- `login-errors` は AI がソースを読んで書いた、全ステップ決定論のフロー。
