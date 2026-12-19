//! 口 (data_contract McpServer)。`127.0.0.1:<port>` で待ち受け、`/mcp` の要求を守りに通してから rmcp に渡す。
//!
//! 守りの順はパス (404) → 鍵 (401) → Host (403) → Origin (403) → 本文の大きさ (413)。パスと鍵はここで見て、残りは rmcp の
//! `StreamableHttpServerConfig` (allowed_hosts の既定 + 設定の allowedHosts・enforce_origin_validation・max_request_body_bytes) が見る
//! (NIK の server.rs と同じ作り。allowedHosts は spec 03 D6)。
//!
//! `/events` (通知の口 — spec 07 D16) は rmcp を通らないので、同じ守りを events.rs が見る。

use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt as _, Full};
use hyper::body::Incoming;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tower_service::Service as _;

use super::agents::Agents;
use super::events::{self, EVENTS_PATH, EventsContext, Subscriptions};
use super::tools::PugiTools;
use super::{ENDPOINT, Screen};
use crate::i18n::{Text, tr};
use crate::notes::Notes;

/// 本文の上限。道具の本文 (1 MB) を JSON の文字に逃がしても収まる大きさ
pub const MAX_BODY: usize = 4 * 1024 * 1024;
/// 止めるとき、受付のタスクが終わるのを待つ長さの上限
const SHUTDOWN_WAIT: Duration = Duration::from_secs(3);

pub(super) type Body = BoxBody<Bytes, Infallible>;
type Rmcp = StreamableHttpService<PugiTools, LocalSessionManager>;

pub struct McpServer {
    port: u16,
    cancel: CancellationToken,
    accept: Option<JoinHandle<()>>,
}

impl McpServer {
    /// 口を開く。開けなければ利用者に見せる文を返す (鍵は載せない)。0 を頼むと OS が選ぶ (テスト)。
    /// `extra_hosts` は Host の検査に足す名前 (spec 03 D6)。bind は変えない — 127.0.0.1 だけ。
    /// `heartbeat` は通知の口の心拍の間隔 (本番は [`events::HEARTBEAT`])
    pub async fn start(
        port: u16,
        extra_hosts: &[String],
        notes: Arc<Notes>,
        agents: Arc<Agents>,
        screen: Screen,
        heartbeat: Duration,
    ) -> Result<McpServer, Text> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.map_err(|e| bind_error(port, &e))?;
        let port = listener.local_addr().map_err(|e| bind_error(port, &e))?.port();
        let cancel = CancellationToken::new();
        let base = StreamableHttpServerConfig::default();
        let hosts: Vec<String> = base.allowed_hosts.iter().chain(extra_hosts).cloned().collect();
        let events = EventsContext {
            notes: notes.clone(),
            agents: agents.clone(),
            hosts: Arc::new(hosts.clone()),
            heartbeat,
            subscriptions: Arc::new(Subscriptions::default()),
            cancel: cancel.clone(),
        };
        let config = base
            .with_allowed_hosts(hosts)
            .with_json_response(true)
            .enforce_origin_validation()
            .with_max_request_body_bytes(MAX_BODY)
            .with_cancellation_token(cancel.child_token());
        let service = StreamableHttpService::new(
            {
                let agents = agents.clone();
                move || Ok(PugiTools::new(notes.clone(), agents.clone(), screen.clone()))
            },
            LocalSessionManager::default().into(),
            config,
        );
        let accept = tokio::spawn(accept_loop(listener, service, agents, events, cancel.clone()));
        Ok(McpServer { port, cancel, accept: Some(accept) })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// 合図を出し、受付のタスクが終わってポートが空くのを待つ (待ち受け直す前に呼ぶ — Lorelei spec 03 P2 で踏んだ)
    pub async fn shutdown(mut self) {
        self.cancel.cancel();
        if let Some(accept) = self.accept.take() {
            let _ = tokio::time::timeout(SHUTDOWN_WAIT, accept).await;
        }
    }
}

impl Drop for McpServer {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

/// 開けないときの文 (data_contract McpServer.port)。別のポートを自分で選ばない
fn bind_error(port: u16, e: &std::io::Error) -> Text {
    match e.kind() {
        std::io::ErrorKind::AddrInUse => {
            tr(format!("ポート {port} は使われています。ポートを変えてください"), format!("port {port} is in use. Choose another port"))
        }
        // Windows が予約している範囲 (netsh の除外範囲) は WSAEACCES
        std::io::ErrorKind::PermissionDenied => tr(
            format!("ポート {port} は Windows が予約していて使えません。ポートを変えてください"),
            format!("port {port} is reserved by Windows. Choose another port"),
        ),
        _ => tr(format!("127.0.0.1:{port} で待ち受けられません: {e}"), format!("can't listen on 127.0.0.1:{port}: {e}")),
    }
}

async fn accept_loop(listener: TcpListener, service: Rmcp, agents: Arc<Agents>, events: EventsContext, cancel: CancellationToken) {
    loop {
        let stream = tokio::select! {
            () = cancel.cancelled() => break,
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => stream,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                }
            },
        };
        let service = service.clone();
        let agents = agents.clone();
        let events = events.clone();
        let cancel = cancel.clone();
        tokio::spawn(async move {
            let handler = hyper::service::service_fn(move |req| handle(req, service.clone(), agents.clone(), events.clone()));
            let connection = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), handler);
            tokio::select! {
                () = cancel.cancelled() => {}
                _ = connection => {}
            }
        });
    }
}

/// パスと鍵を見てから rmcp に渡す。鍵は見出しにだけあり、どこにも残さない。
/// 鍵で呼び手 (利用者か、どの ID か — spec 07 D7) を決めて要求に付ける。rmcp は要求の見出しを道具まで渡す
async fn handle(mut req: Request<Incoming>, mut service: Rmcp, agents: Arc<Agents>, events: EventsContext) -> Result<Response<Body>, Infallible> {
    let path = req.uri().path();
    if path != ENDPOINT && path != EVENTS_PATH {
        return Ok(plain(StatusCode::NOT_FOUND, "not found"));
    }
    let caller = req.headers().get(hyper::header::AUTHORIZATION).and_then(|v| agents.authenticate(v.as_bytes()));
    if path == EVENTS_PATH {
        return Ok(events::handle(&req, caller, &events));
    }
    match caller {
        Some(c) => {
            req.extensions_mut().insert(c);
            service.call(req).await
        }
        None => Ok(plain(StatusCode::UNAUTHORIZED, "unauthorized")),
    }
}

pub(super) fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut r = Response::new(Full::new(Bytes::from_static(text.as_bytes())).boxed());
    *r.status_mut() = status;
    r
}
