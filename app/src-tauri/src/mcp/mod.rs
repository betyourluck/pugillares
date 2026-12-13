//! MCP の口 (spec 03)。AI がメモを読み、新しいタブに書く。GUI のプロセスの中の Streamable HTTP (`127.0.0.1:{port}/mcp`)。
//!
//! Tauri に依存しない: 殻 (lib.rs) は置き場 [`Notes`]・「メモが足された」「状態が変わった」の知らせ先を渡し、[`McpHost`] を動かすだけ。

mod host;
mod server;
mod token;
mod tools;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;

use crate::note::Note;

pub use host::McpHost;

/// 既定のポート (data_contract McpServer.port — Fuseforks 39641・Lorelei 39642 の隣)
pub const DEFAULT_PORT: u16 = 39643;
pub const ENDPOINT: &str = "/mcp";

/// create_note がメモを足したときの知らせ先 (画面へ note_added を出す)
pub type OnAdded = Arc<dyn Fn(&Note) + Send + Sync>;
/// 待ち受けの状態が変わったときの知らせ先 (画面へ mcp_status を出す)
pub type OnStatus = Arc<dyn Fn(&McpStatus) + Send + Sync>;
/// replace_in_note の頼みの知らせ先 (画面へ replace_requested を出す — spec 03 D9)
pub type OnReplace = Arc<dyn Fn(&ReplaceRequest) + Send + Sync>;

/// 画面が答えるまで待つ長さの既定 (spec 03 D9)
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);

/// 道具から画面への道: 知らせと、頼んで答えを待つ口
#[derive(Clone)]
pub struct Screen {
    pub on_added: OnAdded,
    pub on_replace: OnReplace,
    pub asks: Arc<Asks>,
    /// これだけ待って答えが無ければ unavailable
    pub answer_timeout: Duration,
}

/// data_contract events.replace_requested
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReplaceRequest {
    pub request_id: String,
    pub id: String,
    pub pattern: String,
    pub replacement: String,
    pub flags: String,
}

/// 画面に頼んで答えを待っているもの (request_id → 答えを渡す口)
#[derive(Default)]
pub struct Asks {
    pending: Mutex<HashMap<String, oneshot::Sender<serde_json::Value>>>,
}

impl Asks {
    /// 新しい頼みの番号と、答えを受ける口
    pub fn open(&self) -> (String, oneshot::Receiver<serde_json::Value>) {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        (id, rx)
    }

    /// 画面の答えを渡す。知らない番号 (待ちすぎて捨てた) なら false
    pub fn answer(&self, request_id: &str, value: serde_json::Value) -> bool {
        match self.pending.lock().unwrap().remove(request_id) {
            Some(tx) => tx.send(value).is_ok(),
            None => false,
        }
    }

    /// 待つのをやめる (答えが来なかった)
    pub fn forget(&self, request_id: &str) {
        self.pending.lock().unwrap().remove(request_id);
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.pending.lock().unwrap().is_empty()
    }
}

/// data_contract McpStatus
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum McpStatus {
    Off,
    Listening { port: u16 },
    Failed { port: u16, message: String },
}
