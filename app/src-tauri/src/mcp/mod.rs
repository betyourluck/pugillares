//! MCP の口 (spec 03)。AI がメモを読み、新しいタブに書く。GUI のプロセスの中の Streamable HTTP (`127.0.0.1:{port}/mcp`)。
//!
//! Tauri に依存しない: 殻 (lib.rs) は置き場 [`Notes`]・「メモが足された」「状態が変わった」の知らせ先を渡し、[`McpHost`] を動かすだけ。

mod agents;
mod events;
mod host;
mod server;
mod token;
mod tools;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::oneshot;

use crate::i18n::Text;
use crate::note::Note;

pub use agents::{AgentEntry, AgentList, Agents};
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

/// 道具を呼んだのは誰か (data_contract McpServer.caller — spec 07 D7)。口が鍵で決めて、要求に付けて道具へ渡す
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// 名前の無い鍵 (今までの利用者の鍵 mcp_token)。ID に移すか止めるまで道具を全部使えるが、宛先付きタブの送り手にはなれない (spec 07 D13)
    Unnamed,
    /// ON の ID の鍵 (OFF の鍵は口で断る — spec 07 D14)。道具は全部使うが、自分宛ての承認待ち・却下は見えない (D5)
    Agent { id: String },
}

impl Caller {
    /// 宛先付きタブの from・to に入る名前。名前の無い鍵には無い
    pub fn id(&self) -> Option<&str> {
        match self {
            Caller::Unnamed => None,
            Caller::Agent { id } => Some(id),
        }
    }
}

/// 確認の窓を頼む知らせ先 (画面へ addressed_approval_requested を出し、窓を前に出す — spec 07 D3)
pub type OnApproval = Arc<dyn Fn(&Note) + Send + Sync>;

/// 道具から画面への道: 知らせと、頼んで答えを待つ口
#[derive(Clone)]
pub struct Screen {
    pub on_added: OnAdded,
    pub on_replace: OnReplace,
    pub asks: Arc<Asks>,
    /// これだけ待って答えが無ければ unavailable
    pub answer_timeout: Duration,
    /// AI が頼んだ実行の状態 (spec 05 D7)
    pub runs: Arc<RunRequests>,
    /// run_note の頼みの知らせ先 (画面へ run_requested を出す)
    pub on_run_request: OnRunRequest,
    /// 宛先付きタブが承認待ちで作られた (spec 07 D3)
    pub on_approval: OnApproval,
    /// AI の操作で宛先付きタブの状態が変わった (data_contract events.addressed_changed)。画面は札をそろえる
    pub on_changed: OnApproval,
    /// 往復の上限で断った (data_contract events.addressed_rate_limited — spec 07 D20)。画面は状態欄に出す
    pub on_rate_limited: OnRateLimited,
    /// 上限を知らせた ID の控え。同じ ID には、送れるようになるまで 1 回だけ知らせる
    pub rate_notices: Arc<RateNotices>,
}

pub type OnRateLimited = Arc<dyn Fn(&RateLimited) + Send + Sync>;

/// data_contract events.addressed_rate_limited (spec 07 D20)
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RateLimited {
    pub from: String,
    pub retry_after_ms: i64,
}

/// 往復の上限を画面に知らせた ID (spec 07 D20)。メモリの中だけ — 再起動で忘れても、知らせがもう 1 回出るだけ
#[derive(Debug, Default)]
pub struct RateNotices(Mutex<HashSet<String>>);

impl RateNotices {
    /// from を上限で断った。まだ知らせていなければ true (知らせる)
    pub fn refused(&self, from: &str) -> bool {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(from.to_owned())
    }

    /// from が宛先付きタブを作れた。次に上限に当たったらまた知らせる
    pub fn sent(&self, from: &str) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(from);
    }
}

pub type OnRunRequest = Arc<dyn Fn(&RunRequested) + Send + Sync>;

/// data_contract events.run_requested
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunRequested {
    pub request_id: String,
    pub id: String,
}

/// 覚えておく頼みの数 (spec 05 D10)。古いものから忘れる
const RUN_REQUESTS_KEPT: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RunState {
    Pending,
    Running,
    Done,
    Denied,
    Gone,
}

#[derive(Debug)]
struct RunRequest {
    request_id: String,
    state: RunState,
    stdout: String,
    stderr: String,
    used: usize,
    truncated: bool,
    exit_code: Option<i32>,
    duration_ms: u64,
    killed: bool,
    error: Option<String>,
}

/// AI が頼んだ実行の状態 (spec 05 D7・D10、data_contract RunRequestStatus)。保存しない — 再起動で消える
#[derive(Default)]
pub struct RunRequests {
    list: Mutex<std::collections::VecDeque<RunRequest>>,
}

impl RunRequests {
    /// 新しい頼み (承認待ち)。番号を返す
    pub fn open(&self, _id: &str) -> String {
        let request_id = uuid::Uuid::new_v4().to_string();
        let mut list = self.list.lock().unwrap();
        list.push_back(RunRequest {
            request_id: request_id.clone(),
            state: RunState::Pending,
            stdout: String::new(),
            stderr: String::new(),
            used: 0,
            truncated: false,
            exit_code: None,
            duration_ms: 0,
            killed: false,
            error: None,
        });
        while list.len() > RUN_REQUESTS_KEPT {
            list.pop_front();
        }
        request_id
    }

    fn with<T>(&self, rid: &str, f: impl FnOnce(&mut RunRequest) -> T) -> Option<T> {
        self.list.lock().unwrap().iter_mut().find(|r| r.request_id == rid).map(f)
    }

    /// 承認して起こす。承認待ちのときだけ true (終わった・断った頼みは二度と起こせない)
    pub fn started(&self, rid: &str) -> bool {
        self.with(rid, |r| {
            let ok = r.state == RunState::Pending;
            if ok {
                r.state = RunState::Running;
            }
            ok
        })
        .unwrap_or(false)
    }

    /// 出力を貯める (stdout と stderr を合わせて 1 MB まで。Lean の警告は stderr)
    pub fn output(&self, rid: &str, stream: crate::run::Stream, text: &str) {
        self.with(rid, |r| {
            if r.state != RunState::Running {
                return;
            }
            let room = crate::run::OUTPUT_LIMIT_BYTES - r.used;
            let mut cut = text.len().min(room);
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            if cut < text.len() {
                r.truncated = true;
            }
            r.used += cut;
            let to = if stream == crate::run::Stream::Stdout { &mut r.stdout } else { &mut r.stderr };
            to.push_str(&text[..cut]);
        });
    }

    /// 終わった
    pub fn finished(&self, rid: &str, result: &crate::run::RunResult) {
        self.with(rid, |r| {
            if r.state != RunState::Running {
                return;
            }
            r.state = RunState::Done;
            r.exit_code = result.exit_code;
            r.duration_ms = result.duration_ms;
            r.killed = result.killed;
            r.truncated |= result.truncated;
            r.error = result.error.clone();
        });
    }

    /// 起こせなかった (道が見つからない等)
    pub fn failed(&self, rid: &str, message: &str) {
        self.with(rid, |r| {
            if matches!(r.state, RunState::Pending | RunState::Running) {
                r.state = RunState::Done;
                r.error = Some(message.to_owned());
            }
        });
    }

    /// 断った (gone はタブが閉じられていた)。承認待ちでなければ何もしない
    pub fn deny(&self, rid: &str, gone: bool) {
        self.with(rid, |r| {
            if r.state == RunState::Pending {
                r.state = if gone { RunState::Gone } else { RunState::Denied };
            }
        });
    }

    /// まだ終わっていないか (承認待ち・実行中)
    pub fn waiting(&self, rid: &str) -> bool {
        self.with(rid, |r| matches!(r.state, RunState::Pending | RunState::Running)).unwrap_or(false)
    }

    /// data_contract RunRequestStatus。知らない番号は gone
    pub fn status(&self, rid: &str) -> serde_json::Value {
        use serde_json::json;
        self.with(rid, |r| {
            let mut v = json!({ "request_id": r.request_id });
            let status = match r.state {
                RunState::Pending => "pending",
                RunState::Running => "running",
                RunState::Done => "done",
                RunState::Denied => "denied",
                RunState::Gone => "gone",
            };
            v["status"] = json!(status);
            if matches!(r.state, RunState::Running | RunState::Done) {
                v["stdout"] = json!(r.stdout);
                v["stderr"] = json!(r.stderr);
                v["truncated"] = json!(r.truncated);
            }
            if r.state == RunState::Done {
                v["exit_code"] = json!(r.exit_code);
                v["duration_ms"] = json!(r.duration_ms);
                v["killed"] = json!(r.killed);
                if let Some(e) = &r.error {
                    v["error"] = json!(e);
                }
            }
            v
        })
        .unwrap_or_else(|| json!({ "request_id": rid, "status": "gone" }))
    }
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
    /// message は利用者に見せる文。画面へは今の表示の言語で送る (spec 06 D4)
    Failed { port: u16, message: Text },
}
