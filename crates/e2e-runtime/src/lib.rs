//! CC E2E Studio の非同期実行エンジン。
//!
//! - `claude`: `claude -p` の読み取り専用隔離実行器
//! - `ai`: 解析・作成・編集・レビュー・act 解決・assert 判定・トリアージ
//! - `driver`: Playwright ドライバ（Node 子プロセス）との RPC
//! - `runner`: ハイブリッド実行エンジン（キャッシュ再生 / AI 引き継ぎ / 記録保存）
//! - `app_server`: テスト対象アプリの起動・停止
//! - `node_runtime`: Playwright ランタイムの準備
//! - `home`: ツール自身の状態置き場
//! - `shell_env`: GUI 起動時の PATH 補正

pub mod ai;
pub mod app_server;
pub mod claude;
pub mod driver;
pub mod home;
pub mod node_runtime;
pub mod prompts;
pub mod runner;
pub mod secrets;
pub mod shell_env;
