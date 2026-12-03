//! CC E2E Studio のコアエンジン（UI・ネットワーク・ブラウザ非依存）。
//!
//! - `flow`: 自然言語＋決定論のハイブリッド・フロー DSL
//! - `lint`: 静的診断と決定論性スコア
//! - `cache`: act のリプレイキャッシュ（e2e-inc/e2e の規約に準拠）
//! - `export`: Playwright spec へのエクスポート
//! - `scan`: リポジトリの静的スキャン
//! - `sandbox`: `.cc-e2e/**` に限定した書き込み・差分・スナップショット
//! - `workspace`: `.cc-e2e/` の読み込み
//! - `report`: 実行レポートとライブイベント

pub mod cache;
pub mod export;
pub mod flow;
pub mod i18n;
pub mod lint;
pub mod report;
pub mod sandbox;
pub mod scan;
pub mod workspace;
