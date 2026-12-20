//! 通知の口 (data_contract McpEvents — spec 07 D15・D16)。`GET /events` に ON の ID の鍵でつなぐと、その ID 宛ての宛先付きタブの
//! 状態を SSE で流す。つないだらまず未読 (届けてよい) を全部、その後は状態が変わるたびに。イベントは `{ tab_id, to, from, state, approved, outcome? }` だけ
//! (題も本文も入れない — 宛先が read_note で読む)。15 秒ごとに心拍のコメント行。
//!
//! 守りは `/mcp` と同じ順 (パス → 鍵 → Host → Origin) を自分で見る (rmcp を通らないため)。Host の比べ方は rmcp と同じ
//! (名前は小文字、ポートは書いてあるときだけ比べる)。そのうえで名前の無い鍵は 403、GET 以外は 405。
//!
//! 数え直しの合図は置き場の書き換えの版 ([`Notes::changes`]) と ID の版 ([`Agents::changes`])。前に送った状態と比べて、変わった分だけ送る
//! (連番もイベントの記録も持たない — D5)。同じ ID の購読は 1 本で、後からつないだ方を残す。

use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body::{Body as HttpBody, Frame};
use http_body_util::BodyExt as _;
use hyper::{Request, Response, StatusCode};
use serde::Serialize;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::Caller;
use super::agents::Agents;
use super::server::{Body, plain};
use crate::note::{DeliveryState, Outcome};
use crate::notes::Notes;
use crate::store::system_now_ms;

pub const EVENTS_PATH: &str = "/events";
/// 心拍の間隔 (spec 07 D16)。受け手は 2 回分届かなければ切ってつなぎ直す
pub const HEARTBEAT: Duration = Duration::from_secs(15);
/// 受け手が読まずにためられる数。あふれた接続は詰まったとみなして切る (D16)
const BACKLOG: usize = 64;

/// data_contract McpEvents.payload
#[derive(Serialize)]
struct Event<'a> {
    tab_id: &'a str,
    to: &'a str,
    from: &'a str,
    state: DeliveryState,
    /// 人が確かめて届けたか (spec 07 D17)。受け手は本文を読む前に、自動で進めるか止まるかを決められる
    approved: bool,
    /// 返信の結果の状態 (spec 07 D24)。返信で付いているときだけ
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<Outcome>,
}

/// 購読の帳面 (口 1 つに 1 つ)。ID ごとに今の購読の番号と止める合図
#[derive(Default)]
pub struct Subscriptions {
    book: Mutex<Book>,
}

#[derive(Default)]
struct Book {
    /// 最後に配った購読の番号
    last: u64,
    /// ID → (今の購読の番号, 止める合図)
    by_id: HashMap<String, (u64, CancellationToken)>,
}

impl Subscriptions {
    /// 新しい購読を記す。同じ ID の前の購読は止める
    fn begin(&self, id: &str, parent: &CancellationToken) -> (u64, CancellationToken) {
        let mut g = self.book.lock().unwrap_or_else(|e| e.into_inner());
        g.last += 1;
        let n = g.last;
        let token = parent.child_token();
        if let Some((_, old)) = g.by_id.insert(id.to_owned(), (n, token.clone())) {
            old.cancel();
        }
        (n, token)
    }

    /// 終わった購読を消す (後からつないだ方が入れ替わっていれば触らない)
    fn end(&self, id: &str, n: u64) {
        let mut g = self.book.lock().unwrap_or_else(|e| e.into_inner());
        if g.by_id.get(id).is_some_and(|(m, _)| *m == n) {
            g.by_id.remove(id);
        }
    }
}

/// 口に共通の持ち物 (server.rs が作って要求ごとに渡す)
#[derive(Clone)]
pub struct EventsContext {
    pub notes: Arc<Notes>,
    pub agents: Arc<Agents>,
    pub hosts: Arc<Vec<String>>,
    pub heartbeat: Duration,
    pub subscriptions: Arc<Subscriptions>,
    pub cancel: CancellationToken,
}

/// `/events` の要求。鍵で決まった呼び手 (無ければ None) を受け取る
pub fn handle<B>(req: &Request<B>, caller: Option<Caller>, cx: &EventsContext) -> Response<Body> {
    let Some(caller) = caller else {
        return plain(StatusCode::UNAUTHORIZED, "unauthorized");
    };
    if !host_allowed(req, &cx.hosts) {
        return plain(StatusCode::FORBIDDEN, "Forbidden: Host header is not allowed");
    }
    if req.headers().contains_key(hyper::header::ORIGIN) {
        return plain(StatusCode::FORBIDDEN, "Forbidden: Origin header is not allowed");
    }
    if req.method() != hyper::Method::GET {
        let mut r = plain(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
        r.headers_mut().insert(hyper::header::ALLOW, hyper::header::HeaderValue::from_static("GET"));
        return r;
    }
    let Caller::Agent { id } = caller else {
        return plain(StatusCode::FORBIDDEN, "this key has no ID; create an ID in Settings → MCP to subscribe");
    };
    let (tx, rx) = mpsc::channel(BACKLOG);
    let (n, stop) = cx.subscriptions.begin(&id, &cx.cancel);
    tokio::spawn(run(id, n, stop, tx, cx.clone()));
    let mut r = Response::new(Stream { rx }.boxed());
    let h = r.headers_mut();
    h.insert(hyper::header::CONTENT_TYPE, hyper::header::HeaderValue::from_static("text/event-stream"));
    h.insert(hyper::header::CACHE_CONTROL, hyper::header::HeaderValue::from_static("no-cache, no-transform"));
    h.insert("x-accel-buffering", hyper::header::HeaderValue::from_static("no"));
    r
}

/// 購読 1 本。版が進むたびに数え直し、変わった分だけ送る。切られる・ID が OFF か消える・受け手が去る・詰まる で終わる
async fn run(id: String, n: u64, stop: CancellationToken, tx: mpsc::Sender<Bytes>, cx: EventsContext) {
    let mut notes_rx = cx.notes.changes();
    let mut agents_rx = cx.agents.changes();
    let mut sent: HashMap<String, DeliveryState> = HashMap::new();
    let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + cx.heartbeat, cx.heartbeat);
    let ok = send(&tx, Bytes::from_static(b": connected\n\n")) && rescan(&id, &cx.notes, &mut sent, &tx, true);
    if ok {
        loop {
            tokio::select! {
                () = stop.cancelled() => break,
                () = tx.closed() => break,
                changed = agents_rx.changed() => {
                    if changed.is_err() || !cx.agents.is_enabled(&id) {
                        break;
                    }
                }
                changed = notes_rx.changed() => {
                    if changed.is_err() || !rescan(&id, &cx.notes, &mut sent, &tx, false) {
                        break;
                    }
                }
                _ = tick.tick() => {
                    if !send(&tx, Bytes::from_static(b": ping\n\n")) {
                        break;
                    }
                }
            }
        }
    }
    cx.subscriptions.end(&id, n);
}

/// その ID 宛てで見えるタブを数え直し、前に送った状態と違うものを送る。初回は未読だけ送り、ほかは送ったことにする (届くのは最大 1 回)。
/// 送れなければ (受け手が去った・詰まった) false
fn rescan(id: &str, notes: &Notes, sent: &mut HashMap<String, DeliveryState>, tx: &mpsc::Sender<Bytes>, first: bool) -> bool {
    let now: Vec<(String, String, DeliveryState, bool, Option<Outcome>)> = notes
        .store()
        .list_for_agent(system_now_ms(), id)
        .into_iter()
        .filter_map(|n| n.addressed.filter(|a| a.to == id).map(|a| (n.id, a.from, a.state, a.approved, a.outcome)))
        .collect();
    let mut seen = HashMap::with_capacity(now.len());
    for (tab_id, from, state, approved, outcome) in now {
        let changed = sent.get(&tab_id) != Some(&state);
        if changed && (!first || state == DeliveryState::Deliverable) {
            let e = Event { tab_id: &tab_id, to: id, from: &from, state, approved, outcome };
            let line = format!("event: addressed\ndata: {}\n\n", serde_json::to_string(&e).unwrap_or_default());
            if !send(tx, Bytes::from(line)) {
                return false;
            }
        }
        seen.insert(tab_id, state);
    }
    *sent = seen;
    true
}

/// 受け手に 1 塊を渡す。受け手が去っているか、ためられる数をあふれたら false (詰まった接続は切る — D16)
fn send(tx: &mpsc::Sender<Bytes>, b: Bytes) -> bool {
    tx.try_send(b).is_ok()
}

/// Host を rmcp と同じ比べ方で確かめる (名前は小文字・角括弧を外す、許す側にポートがあるときだけポートも比べる)
fn host_allowed<B>(req: &Request<B>, allowed: &[String]) -> bool {
    let raw = req.headers().get(hyper::header::HOST).and_then(|v| v.to_str().ok()).map(str::to_owned).or_else(|| req.uri().authority().map(|a| a.to_string()));
    let Some(host) = raw.as_deref().and_then(authority) else {
        return false;
    };
    allowed.iter().filter_map(|a| authority(a)).any(|(name, port)| name == host.0 && port.is_none_or(|p| host.1 == Some(p)))
}

fn authority(s: &str) -> Option<(String, Option<u16>)> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let norm = |h: &str| h.trim_matches('[').trim_matches(']').to_ascii_lowercase();
    match hyper::http::uri::Authority::try_from(s) {
        Ok(a) => Some((norm(a.host()), a.port_u16())),
        Err(_) => Some((norm(s), None)),
    }
}

/// 流し続ける本文。購読のタスクが送った塊をそのまま書く。受け手が去ると hyper がこれを捨て、タスクは tx.closed() で気づく
struct Stream {
    rx: mpsc::Receiver<Bytes>,
}

impl HttpBody for Stream {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.rx.poll_recv(cx).map(|b| b.map(|b| Ok(Frame::data(b))))
    }
}
