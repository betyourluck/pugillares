//! MCP の口 (spec 03)。AI がメモを読み、新しいタブに書く。GUI のプロセスの中の Streamable HTTP (`127.0.0.1:{port}/mcp`)。
//!
//! Tauri に依存しない: 殻 (lib.rs) は置き場 [`Notes`]・「メモが足された」「状態が変わった」の知らせ先を渡し、[`McpHost`] を動かすだけ。

mod host;
mod server;
mod token;
mod tools;

#[cfg(test)]
mod tests;

use std::sync::Arc;

use serde::Serialize;

use crate::note::Note;

pub use host::McpHost;

/// 既定のポート (data_contract McpServer.port — Fuseforks 39641・Lorelei 39642 の隣)
pub const DEFAULT_PORT: u16 = 39643;
pub const ENDPOINT: &str = "/mcp";

/// create_note がメモを足したときの知らせ先 (画面へ note_added を出す)
pub type OnAdded = Arc<dyn Fn(&Note) + Send + Sync>;
/// 待ち受けの状態が変わったときの知らせ先 (画面へ mcp_status を出す)
pub type OnStatus = Arc<dyn Fn(&McpStatus) + Send + Sync>;

/// data_contract McpStatus
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum McpStatus {
    Off,
    Listening { port: u16 },
    Failed { port: u16, message: String },
}
