//! MCP の口を 127.0.0.1:0 で開き、本物の MCP のクライアント (rmcp + reqwest) で道具を呼ぶ。守りは素の HTTP で確かめる (NIK の mcp_flow.rs と同じ形)。

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rmcp::ServiceExt;
use rmcp::model::{CallToolRequestParams, CallToolResult};
use rmcp::service::RunningService;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use serde_json::{Value, json};
use tokio::time::timeout;

use super::server::McpServer;
use super::token::Token;
use super::agents::Agents;
use super::{Asks, McpHost, McpStatus, OnStatus, RateLimited, RateNotices, ReplaceRequest, RunRequested, RunRequests, Screen};
use crate::run::{RunResult, Stream};
use crate::note::{DeliveryState, Language, Note};
use crate::notes::Notes;
use crate::store::{NewAddressed, NoteStore, system_now_ms};

const WAIT: Duration = Duration::from_secs(5);
/// 通知の口の心拍 (本番は 15 秒 — spec 07 D16)。テストは短くして見る
const HEARTBEAT_FOR_TEST: Duration = Duration::from_millis(200);

struct Harness {
    _tmp: tempfile::TempDir,
    notes: Arc<Notes>,
    added: Arc<Mutex<Vec<Note>>>,
    archive_dir: std::path::PathBuf,
    /// 画面に届いた置き換えの頼み (spec 03 D9)
    replaces: Arc<Mutex<Vec<ReplaceRequest>>>,
    /// 置き換えの頼みに画面が返す答え。None なら答えない (画面が無い)
    reply: Arc<Mutex<Option<Value>>>,
    asks: Arc<Asks>,
    /// AI が頼んだ実行 (spec 05 D7)。画面の代わりにテストが承認・出力・終わりを入れる
    runs: Arc<RunRequests>,
    run_requested: Arc<Mutex<Vec<RunRequested>>>,
    /// 宛先の ID と鍵 (spec 07 D7)
    agents: Arc<Agents>,
    /// 確認の窓を頼まれた宛先付きタブ (spec 07 D3)
    approvals: Arc<Mutex<Vec<String>>>,
    /// 画面に知らせた宛先の状態の変化 (spec 07 — 札をそろえる)
    changed: Arc<Mutex<Vec<(String, DeliveryState)>>>,
    /// 画面に知らせた往復の上限 (spec 07 D20)
    limited: Arc<Mutex<Vec<RateLimited>>>,
}

fn harness() -> Harness {
    let tmp = tempfile::tempdir().unwrap();
    let (store, _) = NoteStore::open(tmp.path().join("notes")).unwrap();
    let archive_dir = tmp.path().join("archive");
    let notes = Arc::new(Notes::new(store, Some(archive_dir.clone())));
    let agents = Arc::new(Agents::load(tmp_app_dir(&tmp)));
    Harness {
        _tmp: tmp,
        notes,
        added: Arc::new(Mutex::new(Vec::new())),
        archive_dir,
        replaces: Arc::new(Mutex::new(Vec::new())),
        reply: Arc::new(Mutex::new(None)),
        asks: Arc::new(Asks::default()),
        runs: Arc::new(RunRequests::default()),
        run_requested: Arc::new(Mutex::new(Vec::new())),
        agents,
        approvals: Arc::new(Mutex::new(Vec::new())),
        changed: Arc::new(Mutex::new(Vec::new())),
        limited: Arc::new(Mutex::new(Vec::new())),
    }
}

fn tmp_app_dir(tmp: &tempfile::TempDir) -> std::path::PathBuf {
    tmp.path().join("app")
}

impl Harness {
    fn screen(&self) -> Screen {
        let added = self.added.clone();
        let replaces = self.replaces.clone();
        let reply = self.reply.clone();
        let asks = self.asks.clone();
        Screen {
            on_added: Arc::new(move |n: &Note| added.lock().unwrap().push(n.clone())),
            on_replace: Arc::new(move |r: &ReplaceRequest| {
                replaces.lock().unwrap().push(r.clone());
                if let Some(v) = reply.lock().unwrap().clone() {
                    asks.answer(&r.request_id, v);
                }
            }),
            asks: self.asks.clone(),
            answer_timeout: Duration::from_millis(400),
            runs: self.runs.clone(),
            on_run_request: {
                let seen = self.run_requested.clone();
                Arc::new(move |r: &RunRequested| seen.lock().unwrap().push(r.clone()))
            },
            on_approval: {
                let seen = self.approvals.clone();
                Arc::new(move |n: &Note| seen.lock().unwrap().push(n.id.clone()))
            },
            on_changed: {
                let seen = self.changed.clone();
                Arc::new(move |n: &Note| seen.lock().unwrap().push((n.id.clone(), n.addressed.as_ref().unwrap().state)))
            },
            on_rate_limited: {
                let seen = self.limited.clone();
                Arc::new(move |r: &RateLimited| seen.lock().unwrap().push(r.clone()))
            },
            rate_notices: Arc::new(RateNotices::default()),
        }
    }

    /// 口を開く。返す鍵は名前の無い鍵 (今までの利用者の鍵 — spec 07 D13 で移すか止めるまで全部の道具を使える)
    async fn server(&self) -> (McpServer, Token) {
        let token = self.agents.install_unnamed_for_test();
        let server = McpServer::start(0, &[], self.notes.clone(), self.agents.clone(), self.screen(), HEARTBEAT_FOR_TEST)
            .await
            .expect("口が開く");
        (server, token)
    }
}

fn url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

async fn client(port: u16, token: &Token) -> RunningService<rmcp::RoleClient, ()> {
    let transport =
        StreamableHttpClientTransport::from_config(StreamableHttpClientTransportConfig::with_uri(url(port)).auth_header(token.expose()));
    timeout(WAIT, ().serve(transport)).await.expect("時間内につながる").expect("MCP のクライアントがつながる")
}

async fn call(c: &RunningService<rmcp::RoleClient, ()>, name: &'static str, args: Value) -> CallToolResult {
    let Value::Object(map) = args else { panic!("引数はオブジェクト") };
    timeout(WAIT, c.call_tool(CallToolRequestParams::new(name).with_arguments(map)))
        .await
        .expect("時間内に答える")
        .expect("道具の結果が返る (道具の失敗は isError)")
}

fn text(r: &CallToolResult) -> String {
    serde_json::to_value(&r.content[0]).unwrap()["text"].as_str().unwrap().to_owned()
}

fn ok(r: &CallToolResult) -> Value {
    assert_ne!(r.is_error, Some(true), "成功のはず: {}", text(r));
    serde_json::from_str(&text(r)).unwrap()
}

fn err(r: &CallToolResult) -> String {
    assert_eq!(r.is_error, Some(true), "失敗のはず: {}", text(r));
    text(r)
}

const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}"#;

fn post(url: &str) -> reqwest::RequestBuilder {
    reqwest::Client::new().post(url).header("Content-Type", "application/json").header("Accept", "application/json, text/event-stream")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guard_checks_path_token_host_origin_and_size_before_tools() {
    let h = harness();
    let (server, token) = h.server().await;
    let port = server.port();
    let bearer = format!("Bearer {}", token.expose());

    let r = post(&format!("http://127.0.0.1:{port}/other")).body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 404, "/mcp 以外 (鍵より先に見る)");
    let r = post(&url(port)).body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 401, "鍵が無い");
    assert_eq!(r.text().await.unwrap(), "unauthorized", "本文に手がかりを載せない");
    let other = Token::generate().unwrap();
    let r = post(&url(port)).header("Authorization", format!("Bearer {}", other.expose())).body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 401, "鍵が違う");
    let r = post(&url(port)).header("Authorization", &bearer).header("Origin", "http://127.0.0.1").body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 403, "Origin が付いていれば断る (ブラウザから呼ばせない)");
    let r = post(&url(port)).header("Authorization", &bearer).header("Host", format!("evil.example:{port}")).body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 403, "ループバックでない Host (DNS rebinding)");
    let big = format!(r#"{{"jsonrpc":"2.0","id":1,"method":"ping","params":{{"pad":"{}"}}}}"#, "x".repeat(super::server::MAX_BODY + 1));
    let r = post(&url(port)).header("Authorization", &bearer).body(big).send().await.unwrap();
    assert_eq!(r.status(), 413, "本文が大きすぎる");
    let r = post(&url(port)).header("Authorization", &bearer).body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 200, "鍵があり Host が 127.0.0.1 で Origin が無ければ通る");
    let body = r.text().await.unwrap();
    assert!(body.contains(r#""name":"pugillares""#) && body.contains("instructions"), "{body}");
    assert!(!has_japanese(&body), "サーバの案内は英語 (spec 06 D5): {body}");
}

/// 日本語の字 (かな・漢字) が入っているか
fn has_japanese(s: &str) -> bool {
    s.chars().any(|c| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{4e00}'..='\u{9fff}'))
}

/// 台帳の参照 (spec 05 D7・data_contract v23) が AI に見える文に漏れていないか。doc comment は schemars で引数の説明になる
fn has_ledger_ref(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower.contains("spec 0") || lower.contains("data_contract") || lower.contains("failures #")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn twelve_tools_and_only_the_creators_replace_and_run_write() {
    let h = harness();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;
    let tools = c.list_all_tools().await.unwrap();
    let mut names: Vec<&str> = tools.iter().map(|t| t.name.as_ref()).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "ask_form",
            "create_note",
            "get_form_result",
            "get_run_result",
            "grep_notes",
            "list_agents",
            "list_archives",
            "list_notes",
            "read_archive",
            "read_note",
            "replace_in_note",
            "run_note"
        ]
    );
    for t in &tools {
        let read_only = t.annotations.as_ref().and_then(|a| a.read_only_hint);
        let writes = ["create_note", "ask_form", "replace_in_note", "run_note"].contains(&t.name.as_ref());
        assert_eq!(read_only, Some(!writes), "{}", t.name);
    }
    let run = tools.iter().find(|t| t.name == "run_note").unwrap().annotations.clone().unwrap();
    assert_eq!((run.destructive_hint, run.open_world_hint), (Some(false), Some(true)), "外のプロセスを起こす (spec 05 D10)");
    for t in &tools {
        let text = format!("{} {}", t.description.as_deref().unwrap_or(""), serde_json::to_string(&t.input_schema).unwrap());
        assert!(!has_japanese(&text), "道具の説明と引数の説明は英語 (spec 06 D5): {text}");
        assert!(!has_ledger_ref(&text), "台帳の番号は外の AI に意味がない (spec 06 D5): {text}");
    }
    assert!(!has_ledger_ref(super::tools::INSTRUCTIONS), "instructions にも台帳の番号を載せない");
    let create = tools.iter().find(|t| t.name == "create_note").unwrap();
    let schema = serde_json::to_string(&create.input_schema).unwrap();
    assert!(schema.contains(r#""7d""#) && schema.contains("plaintext"), "保持期間と言語の選択肢を Schema に載せる: {schema}");
    assert!(schema.contains(r#""blocked""#), "結果の状態の選択肢も (D24): {schema}");
    assert!(super::tools::INSTRUCTIONS.contains("outcome"), "案内にも返信の結果の状態を");
    // 利用者が手を入れる文は to なしで — 宛先付きタブは to: user でも書き換えられない (spec 07 D25)
    let desc = create.description.as_deref().unwrap_or("");
    let to_doc = create.input_schema.get("properties").and_then(|p| p.get("to")).and_then(|t| t.get("description")).and_then(|d| d.as_str()).unwrap_or("");
    for (place, text) in [("instructions", super::tools::INSTRUCTIONS), ("create_note", desc), ("to", to_doc)] {
        assert!(text.contains("without to"), "{place} に「利用者が手を入れる文は to なしで」: {text}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_note_adds_a_tab_and_leaves_the_users_notes_alone() {
    let h = harness();
    let mine = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    let mine = h.notes.store().update_content(system_now_ms(), &mine.id, "打っている途中".into()).unwrap();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let made = ok(&call(&c, "create_note", json!({ "content": "# 調べた結果\n本文", "duration": "7d" })).await);
    assert_eq!(made["title"], "調べた結果");
    let added = h.added.lock().unwrap().clone();
    assert_eq!(added.len(), 1, "画面へ知らせる (note_added)");
    assert_eq!(added[0].id, made["id"].as_str().unwrap());
    assert_eq!(added[0].language, Language::Markdown, "言語の既定は markdown");
    assert_eq!(added[0].duration_ms, 7 * 86_400_000);
    assert_eq!(made["expires_at_ms"], added[0].created_at_ms + 7 * 86_400_000);

    let list = ok(&call(&c, "list_notes", json!({})).await);
    let ids: Vec<&str> = list["notes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, [mine.id.as_str(), made["id"].as_str().unwrap()], "末尾に足す");
    assert_eq!(list["notes"][0]["chars"], 7, "文字数 (バイトでない)");
    assert!(list["notes"][0].get("content").is_none(), "一覧に本文は載せない");

    let read = ok(&call(&c, "read_note", json!({ "id": mine.id })).await);
    assert_eq!(read["content"], "打っている途中");
    assert_eq!(h.notes.store().get(system_now_ms(), &mine.id).unwrap(), mine, "利用者のメモは変わらない");
    assert_eq!(list["notes"][0]["pinned"], false);

    // 固定 (spec 01 D36) は一覧で見えるだけ
    h.notes.store().set_pinned(system_now_ms(), made["id"].as_str().unwrap(), true).unwrap();
    let list = ok(&call(&c, "list_notes", json!({})).await);
    assert_eq!(list["notes"][0]["id"], made["id"], "固定したタブは頭");
    assert_eq!(list["notes"][0]["pinned"], true);
    assert!(list["notes"][0]["expires_at_ms"].is_i64(), "設定がオフなら固定しても期限はある");

    // 固定で期限なし (spec 01 D38): 期限は null
    h.notes.store().set_pinned_no_expiry(system_now_ms(), true).unwrap();
    let list = ok(&call(&c, "list_notes", json!({})).await);
    assert!(list["notes"][0]["expires_at_ms"].is_null());
    assert!(list["notes"][1]["expires_at_ms"].is_i64(), "固定していないタブは期限がある");
    let read = ok(&call(&c, "read_note", json!({ "id": made["id"] })).await);
    assert!(read["expires_at_ms"].is_null());

    let e = err(&call(&c, "create_note", json!({ "content": "  \n " })).await);
    assert!(e.starts_with("invalid_argument: "), "{e}");
    let e = err(&call(&c, "create_note", json!({ "content": "x".repeat(crate::note::CONTENT_LIMIT_BYTES + 1) })).await);
    assert!(e.starts_with("invalid_argument: "), "{e}");
    let e = err(&call(&c, "create_note", json!({ "content": "x", "duration": "2h" })).await);
    assert!(e.contains("2h") || e.contains("variant"), "選択肢に無い保持期間は断る: {e}");
    assert_eq!(h.added.lock().unwrap().len(), 1, "断ったときは知らせない");
    let e = err(&call(&c, "read_note", json!({ "id": "00000000-0000-4000-8000-000000000000" })).await);
    assert!(e.starts_with("not_found: ") && e.contains("list_notes"), "{e}");
    assert_eq!(
        e,
        "not_found: note not found (00000000-0000-4000-8000-000000000000) (check the current list with list_notes / list_archives)",
        "AI に返す文は表示の言語に関係なく英語 (spec 06 D5)"
    );
}

fn put(dir: &Path, name: &str, body: &str) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join(name), body).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn archives_are_read_only() {
    let h = harness();
    put(&h.archive_dir, "2026-12-01_0900_議事録.md", "議事録\n本文");
    put(&h.archive_dir, "2026-12-02_0900_買い物.txt", "買い物\n牛乳");
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let all = ok(&call(&c, "list_archives", json!({})).await);
    assert_eq!(all["archives"].as_array().unwrap().len(), 2);
    assert!(all["archives"][0].get("preview").is_none(), "本文の頭は載せない");
    let hit = ok(&call(&c, "list_archives", json!({ "query": "議事" })).await);
    assert_eq!(hit["archives"].as_array().unwrap().len(), 1);
    assert_eq!(hit["archives"][0]["name"], "2026-12-01_0900_議事録.md");

    let body = ok(&call(&c, "read_archive", json!({ "name": "2026-12-01_0900_議事録.md" })).await);
    assert_eq!(body["content"], "議事録\n本文");
    assert_eq!(body["language"], "markdown");
    assert!(h.archive_dir.join("2026-12-01_0900_議事録.md").exists(), "読んでもファイルは消えない");
    assert!(h.notes.store().list(system_now_ms()).is_empty(), "メモにもならない");

    for name in ["../notes/x.md", "a/b.md", ".hidden.md", "x.exe"] {
        let e = err(&call(&c, "read_archive", json!({ "name": name })).await);
        assert!(e.starts_with("invalid_argument: "), "{name}: {e}");
    }
    let e = err(&call(&c, "read_archive", json!({ "name": "無い.md" })).await);
    assert!(e.starts_with("not_found: "), "{e}");
}

/// Claude Code が使うプロトコル 2026-07-28 (セッションを作らない) でも道具に届く
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stateless_protocol_reaches_the_tools() {
    let h = harness();
    let (server, token) = h.server().await;
    let meta = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": "test", "version": "0" },
        "io.modelcontextprotocol/clientCapabilities": {}
    });
    let r = post(&url(server.port()))
        .header("Authorization", format!("Bearer {}", token.expose()))
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "tools/call")
        .header("Mcp-Name", "list_notes")
        .body(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "list_notes", "arguments": {}, "_meta": meta } }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let v: Value = r.json().await.unwrap();
    let inner: Value = serde_json::from_str(v["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(inner, json!({ "notes": [] }));
}

// --- McpHost (設定・鍵・開け閉め) ---

fn host(h: &Harness, dir: &Path) -> (McpHost, Arc<Mutex<Vec<McpStatus>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    let on_status: OnStatus = Arc::new(move |st: &McpStatus| s.lock().unwrap().push(st.clone()));
    (McpHost::new(dir.to_path_buf(), h.notes.clone(), h.agents.clone(), h.screen(), on_status), seen)
}

fn settings(dir: &Path, body: &str) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("mcp.json"), body).unwrap();
}

async fn status_of(port: u16, token: &str) -> u16 {
    post(&url(port)).header("Authorization", format!("Bearer {token}")).body(INIT).send().await.map_or(0, |r| r.status().as_u16())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_listens_by_default_without_creating_an_unnamed_key() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    // 既定のポート (39643) はこの機械で本物の pugillares が使っているかもしれないので、0 を設定に書いて試す
    settings(dir.path(), r#"{ "enabled": true, "port": 0 }"#);
    let (mut host, seen) = host(&h, dir.path());
    let McpStatus::Listening { port } = host.apply().await else { panic!("待ち受ける: {:?}", host.status()) };
    assert_eq!(seen.lock().unwrap().last(), Some(&McpStatus::Listening { port }), "状態を知らせる");
    assert!(!dir.path().join("mcp_token").exists(), "名前の無い鍵は作らない (spec 07 D13)");
    let cc = agent(&h, "cc");
    assert_eq!(status_of(port, cc.expose()).await, 200, "ID の鍵で入れる");
    assert_eq!(status_of(port, Token::generate().unwrap().expose()).await, 401);
    let line = host.agent_connect_line("cc").unwrap();
    assert!(line.contains(cc.expose()) && line.contains("--scope user") && line.contains(" pugillares http"), "登録の 1 行に鍵が入る: 名前は pugillares");
    let McpStatus::Listening { port: again } = host.apply().await else { panic!() };
    assert_eq!(status_of(again, cc.expose()).await, 200, "開き直しても鍵は変えない");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_off_closes_even_with_an_open_session() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    // 決まったポートで開く: 開き直しは「閉じて、同じポートで開き直す」ので、閉じ終わるのを待たないと開けない (Lorelei spec 03 P2)
    let fixed = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
    settings(dir.path(), &format!(r#"{{ "enabled": true, "port": {fixed} }}"#));
    let (mut host, _) = host(&h, dir.path());
    let McpStatus::Listening { port } = host.apply().await else { panic!("{:?}", host.status()) };
    assert_eq!(port, fixed);
    let key = agent(&h, "cc");
    // 開いたままの接続 (Claude Code のセッション) があっても閉じられる
    let c = client(port, &key).await;
    assert_eq!(host.apply().await, McpStatus::Listening { port: fixed }, "同じポートで開き直せる");
    drop(c);
    assert_eq!(status_of(fixed, key.expose()).await, 200);

    assert_eq!(host.set_enabled(false).await.unwrap(), McpStatus::Off);
    assert_eq!(status_of(fixed, key.expose()).await, 0, "切ると待ち受けない (つながらない)");
    let written: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("mcp.json")).unwrap()).unwrap();
    assert_eq!(written, json!({ "enabled": false, "port": fixed }), "切ったことを残す");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_port_in_use_is_reported_and_changing_the_port_recovers() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    let busy = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let busy_port = busy.local_addr().unwrap().port();
    settings(dir.path(), &format!(r#"{{ "enabled": true, "port": {busy_port} }}"#));
    let (mut host, _) = host(&h, dir.path());
    let McpStatus::Failed { port, message } = host.apply().await else { panic!("開けない: {:?}", host.status()) };
    assert_eq!(port, busy_port);
    assert!(message.contains(&busy_port.to_string()), "{message}");

    let free = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
    assert_eq!(host.set_port(free).await.unwrap(), McpStatus::Listening { port: free });
    assert!(host.set_port(80).await.is_err(), "1024 未満は断る");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn broken_settings_block_listening_and_are_not_overwritten() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    settings(dir.path(), r#"{ "enabled": true, "port": "secret-ish" }"#);
    let (mut host, _) = host(&h, dir.path());
    let McpStatus::Failed { message, .. } = host.apply().await else { panic!("待ち受けない") };
    assert!(!message.contains("secret-ish"), "中身を文に載せない: {message}");
    assert!(host.set_enabled(false).await.is_err(), "読めない設定には書かない");
    assert!(host.agent_connect_line("cc").is_err());
    assert_eq!(std::fs::read_to_string(dir.path().join("mcp.json")).unwrap(), r#"{ "enabled": true, "port": "secret-ish" }"#);
}

/// spec 03 D6: mcp.json の allowedHosts に書いた名前は Host の検査を通る (tailscale serve は Host を MagicDNS 名のまま、ポート無しで渡す)。
/// 足していない名前は今までどおり 403、127.0.0.1 も今までどおり通る。設定を書き戻しても欄は消えない
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn allowed_hosts_in_settings_pass_the_host_check() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    settings(dir.path(), r#"{ "enabled": true, "port": 0, "allowedHosts": ["box.tail0000.ts.net"] }"#);
    let (mut host, _) = host(&h, dir.path());
    let McpStatus::Listening { port } = host.apply().await else { panic!("待ち受ける: {:?}", host.status()) };
    let key = agent(&h, "muse");
    let token = key.expose();
    let bearer = format!("Bearer {token}");
    let r = post(&url(port)).header("Authorization", &bearer).header("Host", "box.tail0000.ts.net").body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 200, "足した名前は通る");
    let r = post(&url(port)).header("Authorization", &bearer).header("Host", "other.tail0000.ts.net").body(INIT).send().await.unwrap();
    assert_eq!(r.status(), 403, "足していない名前は今までどおり断る");
    assert_eq!(status_of(port, token).await, 200, "127.0.0.1 は今までどおり通る");

    assert!(matches!(host.set_enabled(true).await.unwrap(), McpStatus::Listening { .. }));
    let written: Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("mcp.json")).unwrap()).unwrap();
    assert_eq!(written["allowedHosts"], json!(["box.tail0000.ts.net"]), "書き戻しで消さない");
}

/// spec 03 D6: 名前でない値 (空・空白・ワイルドカード・スキーム・パス) は形が違う扱い。待ち受けず、上書きもしない
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn malformed_allowed_hosts_block_listening_and_are_not_overwritten() {
    let h = harness();
    for bad in [r#""""#, r#""a b.ts.net""#, r#""*.ts.net""#, r#""https://box.ts.net""#, r#""box.ts.net/mcp""#, r#""box.ts.net:http""#] {
        let dir = tempfile::tempdir().unwrap();
        let text = format!(r#"{{ "enabled": true, "port": 0, "allowedHosts": [{bad}] }}"#);
        settings(dir.path(), &text);
        let (mut host, _) = host(&h, dir.path());
        assert!(matches!(host.apply().await, McpStatus::Failed { .. }), "待ち受けない: {bad}");
        assert!(host.set_enabled(false).await.is_err(), "読めない設定には書かない: {bad}");
        assert_eq!(std::fs::read_to_string(dir.path().join("mcp.json")).unwrap(), text);
    }
}

// --- フォーム (spec 04) ---

fn trip_schema() -> Value {
    json!({ "type": "object", "required": ["name"], "properties": { "name": { "type": "string", "title": "名前" } } })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ask_form_adds_a_read_only_form_tab_and_get_form_result_waits_for_the_answer() {
    let h = harness();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let asked = ok(&call(&c, "ask_form", json!({ "title": "出張の申請 (12 月の大阪)", "schema": trip_schema(), "duration": "1h" })).await);
    let id = asked["form_id"].as_str().unwrap().to_owned();
    let added = h.added.lock().unwrap().clone();
    assert_eq!(added.len(), 1, "画面へ知らせる (note_added)");
    let tab = &added[0];
    assert_eq!(tab.title, "出張の申請 (12 月の大阪)", "タブの題は AI の題 (20 字まで)");
    assert_eq!(tab.language, Language::Json);
    assert_eq!(serde_json::from_str::<Value>(&tab.content).unwrap(), trip_schema(), "本文は Schema の JSON");
    assert_eq!(tab.form.as_ref().unwrap().status, crate::note::FormStatus::Pending);
    assert_eq!(asked["expires_at_ms"], tab.expires_at_ms().unwrap());

    let list = ok(&call(&c, "list_notes", json!({})).await);
    assert_eq!(list["notes"][0]["kind"], "form");
    assert_eq!(list["notes"][0]["form_status"], "pending");

    let r = ok(&call(&c, "get_form_result", json!({ "form_id": id, "wait_seconds": 0 })).await);
    assert_eq!(r, json!({ "status": "pending" }), "0 秒なら待たずに返す");

    // 待っている間に利用者が完了を押すと、すぐ返る
    let started = std::time::Instant::now();
    let waiter = {
        let c2 = client(server.port(), &token).await;
        let id = id.clone();
        tokio::spawn(async move { ok(&call(&c2, "get_form_result", json!({ "form_id": id, "wait_seconds": 30 })).await) })
    };
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(!waiter.is_finished(), "完了を押すまでは返らない");
    h.notes.store().submit_form(system_now_ms(), &id, json!({ "name": "高橋" })).unwrap();
    let r = timeout(WAIT, waiter).await.unwrap().unwrap();
    assert_eq!(r, json!({ "status": "submitted", "answer": { "name": "高橋" } }));
    assert!(started.elapsed() < Duration::from_secs(5), "30 秒待たずに返る");

    let r = ok(&call(&c, "get_form_result", json!({ "form_id": id })).await);
    assert_eq!(r["status"], "submitted", "受け取った後も期限までは何度でも取れる");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_form_result_reports_cancelled_gone_and_refuses_bad_ids() {
    let h = harness();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;
    let a = ok(&call(&c, "ask_form", json!({ "title": "A", "schema": trip_schema() })).await)["form_id"].as_str().unwrap().to_owned();
    let b = ok(&call(&c, "ask_form", json!({ "title": "B", "schema": trip_schema() })).await)["form_id"].as_str().unwrap().to_owned();

    h.notes.store().cancel_form(system_now_ms(), &a).unwrap();
    assert_eq!(ok(&call(&c, "get_form_result", json!({ "form_id": a })).await), json!({ "status": "cancelled" }));
    h.notes.store().delete(&b).unwrap();
    assert_eq!(ok(&call(&c, "get_form_result", json!({ "form_id": b })).await), json!({ "status": "gone" }), "閉じたら gone");
    let unknown = "00000000-0000-4000-8000-000000000000";
    assert_eq!(ok(&call(&c, "get_form_result", json!({ "form_id": unknown })).await)["status"], "gone");

    let plain = ok(&call(&c, "create_note", json!({ "content": "メモ" })).await)["id"].as_str().unwrap().to_owned();
    let e = err(&call(&c, "get_form_result", json!({ "form_id": plain })).await);
    assert!(e.starts_with("invalid_argument: "), "フォームでないメモ: {e}");
    let e = err(&call(&c, "get_form_result", json!({ "form_id": "../x" })).await);
    assert!(e.starts_with("invalid_argument: "), "{e}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ask_form_refuses_schemas_it_cannot_show() {
    let h = harness();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;
    for (title, schema) in [
        ("配列", json!({ "type": "array" })),
        ("型なし", json!({ "properties": {} })),
        ("文字", json!("object")),
        ("", trip_schema()),
        (&*"長".repeat(101), trip_schema()),
    ] {
        let e = err(&call(&c, "ask_form", json!({ "title": title, "schema": schema })).await);
        assert!(e.starts_with("invalid_argument: "), "{title}: {e}");
    }
    let huge = json!({ "type": "object", "description": "x".repeat(crate::note::FORM_SCHEMA_LIMIT_BYTES) });
    let e = err(&call(&c, "ask_form", json!({ "title": "大きい", "schema": huge })).await);
    assert!(e.starts_with("invalid_argument: "), "{e}");
    assert!(h.added.lock().unwrap().is_empty(), "断ったときはタブを足さない");
}

/// 2026-12-10 の実機 (spec 04 P2): Claude Code は MCP の道具の呼び出しを約 60 秒で打ち切った (240 秒の待ちは
/// 「The operation timed out.」)。既定の待ちは 60 秒より十分短くする。長く待てる相手は wait_seconds で 240 まで渡せる
#[test]
fn default_form_wait_fits_inside_the_client_timeout() {
    use super::tools::wait_for;
    assert!(wait_for(None) <= Duration::from_secs(50), "既定 {:?}", wait_for(None));
    assert_eq!(wait_for(Some(240)), Duration::from_secs(240));
    assert_eq!(wait_for(Some(10_000)), Duration::from_secs(240));
    assert_eq!(wait_for(Some(0)), Duration::ZERO);
}

/// spec 03 D8: grep_notes はメモとアーカイブを行ごとに探す。読むだけ
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grep_notes_finds_lines_in_notes_and_archives() {
    let h = harness();
    let a = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    let a = h.notes.store().update_content(system_now_ms(), &a.id, "買い物\n牛乳を買う\nパン".into()).unwrap();
    let b = h.notes.store().create(system_now_ms(), Some(Language::Python), None).unwrap();
    h.notes.store().update_content(system_now_ms(), &b.id, "def buy():\n    return 'MILK'".into()).unwrap();
    put(&h.archive_dir, "2026-12-01_0900_議事録.md", "議事録\n牛乳の値段\n");
    put(&h.archive_dir, "2026-12-02_0900_壊れ.txt", "");
    std::fs::write(h.archive_dir.join("2026-12-02_0900_壊れ.txt"), [0xff, 0xfe, 0x00]).unwrap();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let r = ok(&call(&c, "grep_notes", json!({ "pattern": "牛乳" })).await);
    assert_eq!(r["truncated"], false);
    let m = r["matches"].as_array().unwrap();
    assert_eq!(m.len(), 2, "{r}");
    assert_eq!(m[0]["source"], "note");
    assert_eq!(m[0]["id"], a.id.as_str());
    assert_eq!(m[0]["title"], "買い物");
    assert_eq!(m[0]["line"], 2);
    assert_eq!(m[0]["text"], "牛乳を買う");
    assert_eq!(m[1]["source"], "archive");
    assert_eq!(m[1]["name"], "2026-12-01_0900_議事録.md");
    assert_eq!(m[1]["line"], 2);

    let r = ok(&call(&c, "grep_notes", json!({ "pattern": "milk", "ignore_case": true, "scope": "notes" })).await);
    assert_eq!(r["matches"].as_array().unwrap().len(), 1);
    assert_eq!(r["matches"][0]["id"], b.id.as_str());

    let r = ok(&call(&c, "grep_notes", json!({ "pattern": "牛乳", "invert": true, "ids": [a.id], "scope": "notes" })).await);
    let lines: Vec<i64> = r["matches"].as_array().unwrap().iter().map(|m| m["line"].as_i64().unwrap()).collect();
    assert_eq!(lines, [1, 3]);

    let r = ok(&call(&c, "grep_notes", json!({ "pattern": ".", "max_results": 2 })).await);
    assert_eq!(r["matches"].as_array().unwrap().len(), 2);
    assert_eq!(r["truncated"], true);

    let e = err(&call(&c, "grep_notes", json!({ "pattern": "(" })).await);
    assert!(e.starts_with("invalid_argument: "), "{e}");
    assert!(h.added.lock().unwrap().is_empty() && h.replaces.lock().unwrap().is_empty(), "読むだけ");
}

/// spec 03 D9: replace_in_note は画面に頼み、画面の答え (置き換えた数) を返す。Rust は本文を書かない
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replace_in_note_asks_the_screen_and_returns_its_answer() {
    let h = harness();
    let a = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    let a = h.notes.store().update_content(system_now_ms(), &a.id, "a-a-a".into()).unwrap();
    *h.reply.lock().unwrap() = Some(json!({ "replaced": 3 }));
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let r = ok(&call(&c, "replace_in_note", json!({ "id": a.id, "pattern": "a", "replacement": "b" })).await);
    assert_eq!(r, json!({ "id": a.id, "replaced": 3 }));
    let seen = h.replaces.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!((seen[0].id.as_str(), seen[0].pattern.as_str(), seen[0].replacement.as_str(), seen[0].flags.as_str()), (a.id.as_str(), "a", "b", "g"));
    assert_eq!(h.notes.store().get(system_now_ms(), &a.id).unwrap().content, "a-a-a", "Rust は本文を書かない (画面がエディタを通して保存する)");

    // 画面が断った (不正な式など) ときは、その文をそのまま返す
    *h.reply.lock().unwrap() = Some(json!({ "error": { "code": "invalid_argument", "message": "正規表現が読めません" } }));
    let e = err(&call(&c, "replace_in_note", json!({ "id": a.id, "pattern": "(", "replacement": "", "flags": "gi" })).await);
    assert_eq!(e, "invalid_argument: 正規表現が読めません");
    assert_eq!(h.replaces.lock().unwrap()[1].flags, "gi");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replace_in_note_refuses_forms_bad_flags_and_a_missing_screen() {
    let h = harness();
    let form = h.notes.store().create_form(system_now_ms(), "申請", trip_schema(), 3_600_000).unwrap();
    let a = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let e = err(&call(&c, "replace_in_note", json!({ "id": form.id, "pattern": "a", "replacement": "b" })).await);
    assert!(e.starts_with("invalid_argument: "), "フォームのタブは書き換えない: {e}");
    let e = err(&call(&c, "replace_in_note", json!({ "id": a.id, "pattern": "a", "replacement": "b", "flags": "gx" })).await);
    assert!(e.starts_with("invalid_argument: "), "知らない flags: {e}");
    let e = err(&call(&c, "replace_in_note", json!({ "id": "00000000-0000-4000-8000-000000000000", "pattern": "a", "replacement": "b" })).await);
    assert!(e.starts_with("not_found: "), "{e}");
    assert!(h.replaces.lock().unwrap().is_empty(), "断ったときは画面に頼まない");

    // 画面が答えない (窓が無い) ときは待ちすぎずに unavailable
    let e = err(&call(&c, "replace_in_note", json!({ "id": a.id, "pattern": "a", "replacement": "b" })).await);
    assert!(e.starts_with("unavailable: "), "{e}");
    assert!(h.asks.is_empty(), "待ちを残さない");
}

/// spec 03 D10: AI に読ませないタブは、どの道具からも無いのと同じに見える
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn notes_hidden_from_ai_are_invisible_to_every_tool() {
    let h = harness();
    let open = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    h.notes.store().update_content(system_now_ms(), &open.id, "メモ\nsk-は公開してよい話".into()).unwrap();
    let secret = h.notes.store().create(system_now_ms(), Some(Language::Plaintext), None).unwrap();
    h.notes.store().update_content(system_now_ms(), &secret.id, "API_KEY=sk-secret".into()).unwrap();
    let script = python_note(&h, "print('sk-secret')");
    h.notes.store().set_hidden_from_ai(system_now_ms(), &secret.id, true).unwrap();
    h.notes.store().set_hidden_from_ai(system_now_ms(), &script.id, true).unwrap();
    *h.reply.lock().unwrap() = Some(json!({ "replaced": 1 }));
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let list = ok(&call(&c, "list_notes", json!({})).await);
    let ids: Vec<&str> = list["notes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, [open.id.as_str()], "一覧に出さない");

    let missing = "00000000-0000-4000-8000-000000000000";
    let e_missing = err(&call(&c, "read_note", json!({ "id": missing })).await);
    for (tool, id, extra) in [
        ("read_note", &secret.id, json!({})),
        ("replace_in_note", &secret.id, json!({ "pattern": "sk-", "replacement": "" })),
        ("run_note", &script.id, json!({ "wait_seconds": 0 })),
    ] {
        let mut args = extra.as_object().unwrap().clone();
        args.insert("id".into(), json!(id));
        let e = err(&call(&c, tool, Value::Object(args)).await);
        assert_eq!(e.replace(id.as_str(), missing), e_missing, "{tool}: 無い id と同じ答え");
    }
    assert!(h.replaces.lock().unwrap().is_empty(), "置き換えは画面に頼まない");
    assert!(h.run_requested.lock().unwrap().is_empty(), "実行の窓を出さない");

    let r = ok(&call(&c, "grep_notes", json!({ "pattern": "sk-", "scope": "notes" })).await);
    let found: Vec<&str> = r["matches"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(found, [open.id.as_str()], "探さない");
    let r = ok(&call(&c, "grep_notes", json!({ "pattern": ".", "ids": [secret.id, script.id] })).await);
    assert!(r["matches"].as_array().unwrap().is_empty(), "ids に入れても探さない: {r}");

    // 外せば見える
    h.notes.store().set_hidden_from_ai(system_now_ms(), &secret.id, false).unwrap();
    let read = ok(&call(&c, "read_note", json!({ "id": secret.id })).await);
    assert_eq!(read["content"], "API_KEY=sk-secret");
    assert_eq!(ok(&call(&c, "list_notes", json!({})).await)["notes"].as_array().unwrap().len(), 2);
}

fn python_note(h: &Harness, body: &str) -> Note {
    let n = h.notes.store().create(system_now_ms(), Some(Language::Python), None).unwrap();
    h.notes.store().update_content(system_now_ms(), &n.id, body.into()).unwrap()
}

/// 画面の代わり: 頼みが届くのを待って、その request_id を返す
async fn next_request(h: &Harness, n: usize) -> RunRequested {
    for _ in 0..200 {
        if let Some(r) = h.run_requested.lock().unwrap().get(n).cloned() {
            return r;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run_requested が届かない");
}

fn finished(request_id: &str, exit_code: Option<i32>) -> RunResult {
    RunResult { run_id: "run".into(), id: request_id.into(), exit_code, duration_ms: 12, killed: false, truncated: false, error: None }
}

/// spec 05 D7: 承認されたら、出力と終わりを AI に返す。断れば denied
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn run_note_waits_for_approval_and_returns_the_output() {
    let h = harness();
    let n = python_note(&h, "print(2)");
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let runs = h.runs.clone();
    let ui = {
        let h_runs = h.run_requested.clone();
        tokio::spawn(async move {
            let r = loop {
                if let Some(r) = h_runs.lock().unwrap().first().cloned() {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            };
            assert!(runs.started(&r.request_id), "承認 (run_code に request_id)");
            runs.output(&r.request_id, Stream::Stdout, "2\n");
            runs.output(&r.request_id, Stream::Warning, "1:0: warning: w\n");
            runs.finished(&r.request_id, &finished(&r.request_id, Some(0)));
            r
        })
    };
    let done = ok(&call(&c, "run_note", json!({ "id": n.id, "wait_seconds": 5 })).await);
    let r = ui.await.unwrap();
    assert_eq!(r.id, n.id);
    assert_eq!(done["request_id"], r.request_id.as_str());
    assert_eq!(done["status"], "done");
    assert_eq!(done["stdout"], "2\n");
    assert_eq!(done["stderr"], "1:0: warning: w\n", "警告は stderr に (D10)");
    assert_eq!(done["exit_code"], 0);
    assert_eq!(done["duration_ms"], 12);
    assert!(!runs_started_twice(&h, &r.request_id), "終わった頼みは二度と起こせない");

    // 断る
    let runs = h.runs.clone();
    let seen = h.run_requested.clone();
    tokio::spawn(async move {
        loop {
            if let Some(r) = seen.lock().unwrap().get(1).cloned() {
                runs.deny(&r.request_id, false);
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    let denied = ok(&call(&c, "run_note", json!({ "id": n.id, "wait_seconds": 5 })).await);
    assert_eq!(denied["status"], "denied");
    assert!(denied.get("stdout").is_none());
}

fn runs_started_twice(h: &Harness, request_id: &str) -> bool {
    h.runs.started(request_id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn run_note_reports_pending_then_running_and_get_run_result_continues() {
    let h = harness();
    let n = python_note(&h, "print(1)");
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;

    let first = ok(&call(&c, "run_note", json!({ "id": n.id, "wait_seconds": 0 })).await);
    assert_eq!(first["status"], "pending", "承認待ち");
    let rid = first["request_id"].as_str().unwrap().to_owned();
    assert_eq!(next_request(&h, 0).await.request_id, rid);

    assert!(h.runs.started(&rid));
    h.runs.output(&rid, Stream::Stdout, "途中\n");
    let mid = ok(&call(&c, "get_run_result", json!({ "request_id": rid, "wait_seconds": 0 })).await);
    assert_eq!(mid["status"], "running");
    assert_eq!(mid["stdout"], "途中\n", "途中までの出力も返す");

    let runs = h.runs.clone();
    let rid2 = rid.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        runs.finished(&rid2, &RunResult { killed: true, ..finished(&rid2, None) });
    });
    let t0 = std::time::Instant::now();
    let done = ok(&call(&c, "get_run_result", json!({ "request_id": rid, "wait_seconds": 5 })).await);
    assert_eq!(done["status"], "done");
    assert_eq!(done["killed"], true);
    assert!(done["exit_code"].is_null());
    assert!(t0.elapsed() < Duration::from_secs(3), "終われば待たずに返る");

    let gone = ok(&call(&c, "get_run_result", json!({ "request_id": "知らない", "wait_seconds": 0 })).await);
    assert_eq!(gone["status"], "gone");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn run_note_refuses_forms_other_languages_and_unknown_ids() {
    let h = harness();
    let form = h.notes.store().create_form(system_now_ms(), "申請", trip_schema(), 3_600_000).unwrap();
    let md = h.notes.store().create(system_now_ms(), Some(Language::Markdown), None).unwrap();
    let (server, token) = h.server().await;
    let c = client(server.port(), &token).await;
    for id in [form.id.as_str(), md.id.as_str()] {
        let e = err(&call(&c, "run_note", json!({ "id": id })).await);
        assert!(e.starts_with("invalid_argument: ") && e.contains("Python"), "{e}");
    }
    let e = err(&call(&c, "run_note", json!({ "id": "00000000-0000-4000-8000-000000000000" })).await);
    assert!(e.starts_with("not_found: "), "{e}");
    assert!(h.run_requested.lock().unwrap().is_empty(), "断ったときは窓を出さない");
}

#[test]
fn run_requests_cap_output_fail_and_forget_old_ones() {
    let runs = RunRequests::default();
    let a = runs.open("note");
    assert!(runs.started(&a));
    runs.output(&a, Stream::Stdout, &"x".repeat(crate::run::OUTPUT_LIMIT_BYTES + 10));
    let s = serde_json::to_value(runs.status(&a)).unwrap();
    assert_eq!(s["stdout"].as_str().unwrap().len(), crate::run::OUTPUT_LIMIT_BYTES);
    assert_eq!(s["truncated"], true);

    let b = runs.open("note");
    runs.failed(&b, "python が見つかりません");
    let s = serde_json::to_value(runs.status(&b)).unwrap();
    assert_eq!((s["status"].as_str(), s["error"].as_str()), (Some("done"), Some("python が見つかりません")));

    let c = runs.open("note");
    runs.deny(&c, true);
    assert_eq!(serde_json::to_value(runs.status(&c)).unwrap()["status"], "gone", "タブが閉じられていた");
    runs.deny(&a, false);
    assert_eq!(serde_json::to_value(runs.status(&a)).unwrap()["status"], "running", "pending でなければ断れない");

    for _ in 0..40 {
        runs.open("note");
    }
    assert_eq!(serde_json::to_value(runs.status(&b)).unwrap()["status"], "gone", "最近の 32 件だけ覚える");
}

// --- 宛先付きタブ (spec 07 P1) ---

/// ID を作って、その鍵を返す (画面の「作る」と同じ道 — spec 07 D7)
fn agent(h: &Harness, id: &str) -> Token {
    h.agents.create(system_now_ms(), id, &format!("{id} の説明")).unwrap();
    h.agents.token_of(id)
}

fn listed(v: &Value) -> Vec<Value> {
    v["notes"].as_array().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_keys_are_refused_while_off_and_after_the_id_is_retired() {
    let h = harness();
    let muse = agent(&h, "muse");
    let (server, token) = h.server().await;
    let send = |t: &Token| post(&url(server.port())).header("Authorization", format!("Bearer {}", t.expose())).body(INIT).send();
    assert_eq!(send(&muse).await.unwrap().status(), 200, "ID の鍵で入れる");
    h.agents.set_enabled("muse", false).unwrap();
    assert_eq!(send(&muse).await.unwrap().status(), 401, "OFF の ID の鍵は口に一切つながらない (spec 07 D14)");
    h.agents.set_enabled("muse", true).unwrap();
    assert_eq!(send(&muse).await.unwrap().status(), 200, "ON に戻せば再起動なしで入れる");
    h.agents.retire("muse").unwrap();
    assert_eq!(send(&muse).await.unwrap().status(), 401, "消した ID の鍵は次から断る");
    assert_eq!(send(&token).await.unwrap().status(), 200, "利用者の鍵はそのまま");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_key_has_the_users_tools_and_its_address_errors_say_how_to_fix_them() {
    let h = harness();
    let mine = h.notes.store().create_with_content(system_now_ms(), Language::Plaintext, 3_600_000, "利用者のメモ".into()).unwrap();
    put(&h.archive_dir, "2026-12-01_0900_議事録.md", "議事録");
    let muse = agent(&h, "muse");
    agent(&h, "cc");
    let (server, _) = h.server().await;
    let c = client(server.port(), &muse).await;

    // どの ID の鍵も道具を全部使う (spec 07 D14 — 範囲のチェックをやめた)
    assert_eq!(listed(&ok(&call(&c, "list_notes", json!({})).await))[0]["id"], mine.id.as_str(), "利用者のタブも見える");
    assert_eq!(ok(&call(&c, "read_note", json!({ "id": mine.id })).await)["content"], "利用者のメモ");
    assert_eq!(ok(&call(&c, "list_archives", json!({})).await)["archives"].as_array().unwrap().len(), 1);
    assert_eq!(ok(&call(&c, "read_archive", json!({ "name": "2026-12-01_0900_議事録.md" })).await)["content"], "議事録");
    assert!(!ok(&call(&c, "grep_notes", json!({ "pattern": "議事録", "scope": "archives" })).await)["matches"].as_array().unwrap().is_empty());
    assert!(ok(&call(&c, "create_note", json!({ "content": "宛先なし" })).await).get("state").is_none(), "宛先なしのタブも作れる");
    for (args, code) in [
        (json!({ "content": "x", "to": "nobody" }), "not_found: "),
        (json!({ "content": "x", "to": "muse" }), "invalid_argument: "),
        (json!({ "content": "x", "to": "Muse" }), "invalid_argument: "),
    ] {
        let e = err(&call(&c, "create_note", args.clone()).await);
        assert!(e.starts_with(code), "{args}: {e}");
        assert!(!e.contains("list_notes / list_archives"), "宛先の誤りにタブの一覧の案内は付けない: {e}");
    }
    assert_eq!(h.added.lock().unwrap().len(), 1, "宛先の誤りではタブを作らない");

    let agents = ok(&call(&c, "list_agents", json!({})).await);
    assert_eq!(
        agents,
        json!({ "agents": [{ "id": "cc", "description": "cc の説明" }, { "id": "muse", "description": "muse の説明" }] }),
        "ID と description だけ (spec 07 D10)"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_addressed_tab_waits_for_approval_then_reaches_only_its_addressee_and_comes_back_as_a_reply() {
    let h = harness();
    let muse_key = agent(&h, "muse");
    let cc_key = agent(&h, "cc");
    let dots_key = agent(&h, "dots");
    *h.reply.lock().unwrap() = Some(json!({ "replaced": 1 }));
    let (server, user_key) = h.server().await;
    let port = server.port();
    let (muse, cc, dots, user) = (client(port, &muse_key).await, client(port, &cc_key).await, client(port, &dots_key).await, client(port, &user_key).await);

    let made = ok(&call(&muse, "create_note", json!({ "content": "# 指令\nテストを流して", "to": "cc", "duration": "1h" })).await);
    let id = made["id"].as_str().unwrap().to_owned();
    assert_eq!(made["state"], "pending_approval", "確認の既定はオン (spec 07 D9)");
    assert_eq!(*h.approvals.lock().unwrap(), vec![id.clone()], "確認の窓を頼む (D3)");
    let added = h.added.lock().unwrap().clone();
    let a = added[0].addressed.clone().expect("宛先付き");
    assert_eq!((a.from.as_str(), a.to.as_str()), ("muse", "cc"), "from は鍵から (D7)");

    assert!(listed(&ok(&call(&cc, "list_notes", json!({})).await)).is_empty(), "承認待ちは宛先から見えない");
    assert!(err(&call(&cc, "read_note", json!({ "id": id })).await).starts_with("not_found: "));
    let seen = listed(&ok(&call(&muse, "list_notes", json!({})).await));
    assert_eq!(seen[0]["addressed"], json!({ "to": "cc", "from": "muse", "state": "pending_approval", "approved": false }), "送り手は状態を読める");
    assert_eq!(listed(&ok(&call(&user, "list_notes", json!({})).await))[0]["addressed"]["state"], "pending_approval", "利用者の鍵は全部");
    let e = err(&call(&user, "replace_in_note", json!({ "id": id, "pattern": "テスト", "replacement": "本番" })).await);
    assert!(e.starts_with("invalid_argument: "), "本文は凍結 (D4): {e}");
    assert!(h.replaces.lock().unwrap().is_empty(), "画面に頼まない");

    h.notes.store().approve_addressed(system_now_ms(), &id).unwrap();
    let inbox = listed(&ok(&call(&cc, "list_notes", json!({})).await));
    assert_eq!((inbox.len(), inbox[0]["addressed"]["state"].as_str()), (1, Some("deliverable")));
    assert_eq!(inbox[0]["addressed"]["approved"], true, "確認の窓で送ったので承認の印 (D17)");
    // ほかの ID からも見える (spec 07 D14) が、宛先でない ID が読んでも既読にはならない (D5)
    assert_eq!(listed(&ok(&call(&dots, "list_notes", json!({})).await)).len(), 1);
    assert_eq!(ok(&call(&dots, "read_note", json!({ "id": id })).await)["addressed"]["state"], "deliverable");
    let read = ok(&call(&cc, "read_note", json!({ "id": id })).await);
    assert_eq!(read["content"], "# 指令\nテストを流して");
    assert_eq!(read["addressed"]["state"], "read", "宛先が読んだら既読 (D5)");
    assert_eq!(read["addressed"]["approved"], true, "read_note にも");
    assert_eq!(ok(&call(&muse, "read_note", json!({ "id": id })).await)["addressed"]["state"], "read");
    ok(&call(&cc, "read_note", json!({ "id": id })).await);
    assert_eq!(*h.changed.lock().unwrap(), vec![(id.clone(), DeliveryState::Read)], "既読になった 1 回だけ画面に知らせる (読み直しや送り手の読みでは知らせない)");
    let hit = ok(&call(&cc, "grep_notes", json!({ "pattern": "テスト" })).await);
    assert_eq!(hit["matches"][0]["id"], id.as_str(), "自分宛てのタブは探せる");

    let e = err(&call(&cc, "create_note", json!({ "content": "x", "to": "dots", "in_reply_to": id })).await);
    assert!(e.starts_with("invalid_argument: "), "返信の宛先は元の送り手 (D12): {e}");
    let reply = ok(&call(&cc, "create_note", json!({ "content": "# 結果\n緑", "to": "muse", "in_reply_to": id })).await);
    assert_eq!(reply["state"], "pending_approval");
    let back = ok(&call(&muse, "read_note", json!({ "id": id })).await);
    assert_eq!(back["addressed"]["state"], "replied");
    assert!(err(&call(&muse, "read_note", json!({ "id": reply["id"] })).await).starts_with("not_found: "), "返信も承認されるまで宛先から見えない");
    let r = ok(&call(&cc, "read_note", json!({ "id": reply["id"] })).await);
    assert_eq!(r["addressed"], json!({ "to": "muse", "from": "cc", "state": "pending_approval", "in_reply_to": id, "approved": false }), "送り手として見える");

    // 返信の結果の状態 (D24): 返信だけが持ち、元のタブには最新の返信の値が写る
    let e = err(&call(&cc, "create_note", json!({ "content": "x", "to": "muse", "outcome": "done" })).await);
    assert!(e.starts_with("invalid_argument: "), "返信でないタブには付けられない: {e}");
    let stuck = ok(&call(&cc, "create_note", json!({ "content": "テストの所で止まった\n詳しく", "to": "muse", "in_reply_to": id, "outcome": "blocked" })).await);
    let s = ok(&call(&cc, "read_note", json!({ "id": stuck["id"] })).await);
    assert_eq!(s["addressed"]["outcome"], "blocked");
    let back = ok(&call(&muse, "read_note", json!({ "id": id })).await);
    assert_eq!(back["addressed"]["reply_outcome"], "blocked", "送り手は本文を読まずに止まったと分かる");
    let listed = ok(&call(&muse, "list_notes", json!({})).await);
    let orig = listed["notes"].as_array().unwrap().iter().find(|n| n["id"] == id.as_str()).unwrap();
    assert_eq!(orig["addressed"]["reply_outcome"], "blocked", "list_notes にも");
    assert!(r["addressed"].get("outcome").is_none(), "省いた返信には出さない");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_unnamed_key_cannot_address_and_an_id_sends_as_itself_but_never_sees_its_own_pending_tabs() {
    let h = harness();
    let cc_key = agent(&h, "cc");
    let muse_key = agent(&h, "muse");
    let (server, unnamed_key) = h.server().await;
    let (cc, muse, unnamed) = (client(server.port(), &cc_key).await, client(server.port(), &muse_key).await, client(server.port(), &unnamed_key).await);
    let mine = h.notes.store().create_with_content(system_now_ms(), Language::Plaintext, 3_600_000, "利用者のメモ".into()).unwrap();
    put(&h.archive_dir, "2026-12-01_0900_議事録.md", "議事録");

    // 名前の無い鍵は from が決まらないので宛先を付けられない (spec 07 D13 — D11 の 2 をやめた)。宛先なしは今までどおり
    for args in [json!({ "content": "x", "to": "muse" }), json!({ "content": "x", "to": "user" })] {
        let e = err(&call(&unnamed, "create_note", args.clone()).await);
        assert!(e.starts_with("invalid_argument: "), "{args}: {e}");
    }
    assert!(ok(&call(&unnamed, "create_note", json!({ "content": "宛先なし" })).await).get("state").is_none());

    let ids: Vec<Value> = listed(&ok(&call(&cc, "list_notes", json!({})).await)).iter().map(|n| n["id"].clone()).collect();
    assert!(ids.contains(&json!(mine.id)), "利用者のタブも見える");

    // 送り手は cc。確認の窓を通る
    let sent = ok(&call(&cc, "create_note", json!({ "content": "頼みごと", "to": "muse" })).await);
    assert_eq!(sent["state"], "pending_approval");
    assert_eq!(h.notes.store().get(system_now_ms(), sent["id"].as_str().unwrap()).unwrap().addressed.unwrap().from, "cc");
    // 自分宛ての承認待ちは見えない (D5 — 確認の窓を迂回させない)。一覧・読む・探す・置き換え・実行のどれからも
    let to_cc = ok(&call(&muse, "create_note", json!({ "content": "cc へ", "to": "cc" })).await);
    let to_cc_id = to_cc["id"].as_str().unwrap();
    assert!(!listed(&ok(&call(&cc, "list_notes", json!({})).await)).iter().any(|n| n["id"] == to_cc_id));
    assert!(err(&call(&cc, "read_note", json!({ "id": to_cc_id })).await).starts_with("not_found: "));
    let found = ok(&call(&cc, "grep_notes", json!({ "pattern": "cc へ" })).await);
    assert!(!found["matches"].as_array().unwrap().iter().any(|m| m["id"] == to_cc_id), "探しても出ない");
    for (tool, args) in [
        ("replace_in_note", json!({ "id": to_cc_id, "pattern": "cc", "replacement": "x" })),
        ("run_note", json!({ "id": to_cc_id, "wait_seconds": 0 })),
    ] {
        let e = err(&call(&cc, tool, args).await);
        assert!(e.starts_with("not_found: "), "{tool}: {e}");
    }
    assert!(h.replaces.lock().unwrap().is_empty() && h.run_requested.lock().unwrap().is_empty());
    h.notes.store().approve_addressed(system_now_ms(), to_cc_id).unwrap();
    assert_eq!(ok(&call(&cc, "read_note", json!({ "id": to_cc_id })).await)["addressed"]["state"], "read", "届いたら読めて既読");
    let to_user = ok(&call(&cc, "create_note", json!({ "content": "利用者へ", "to": "user" })).await);
    assert_eq!(to_user["state"], "deliverable", "利用者宛ては窓を出さない (D11 の 3)");
    let to_user_id = to_user["id"].as_str().unwrap();
    assert_eq!(ok(&call(&cc, "read_note", json!({ "id": to_user_id })).await)["addressed"]["approved"], false, "窓を通っていない (D17)");
    let e = err(&call(&unnamed, "create_note", json!({ "content": "返事", "to": "cc", "in_reply_to": to_user["id"] })).await);
    assert!(e.starts_with("invalid_argument: "), "名前の無い鍵は返信もできない: {e}");
    let r = ok(&call(&cc, "create_note", json!({ "content": "返事", "to": "muse", "in_reply_to": to_cc_id })).await);
    assert_eq!(r["state"], "pending_approval");
}

// --- 通知の口 /events (spec 07 P2 — D15・D16) ---

fn events_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/events")
}

fn get_events(port: u16) -> reqwest::RequestBuilder {
    reqwest::Client::new().get(events_url(port)).header("Accept", "text/event-stream")
}

/// SSE を 1 本読む。コメント行 (: で始まる) は数えて捨て、event: addressed のブロックだけを返す
struct Sse {
    resp: reqwest::Response,
    buf: String,
    comments: Vec<String>,
}

impl Sse {
    async fn open(port: u16, token: &Token) -> Sse {
        let resp = get_events(port).header("Authorization", format!("Bearer {}", token.expose())).send().await.unwrap();
        assert_eq!(resp.status(), 200, "購読できる");
        assert_eq!(resp.headers()["content-type"], "text/event-stream");
        Sse { resp, buf: String::new(), comments: Vec::new() }
    }

    /// 次のブロック (空行まで)。切れたら None
    async fn block(&mut self) -> Option<String> {
        loop {
            if let Some(i) = self.buf.find("\n\n") {
                let b = self.buf[..i].to_owned();
                self.buf.drain(..i + 2);
                return Some(b);
            }
            match timeout(WAIT, self.resp.chunk()).await.expect("時間内に何か届くか切れる") {
                Ok(Some(c)) => self.buf.push_str(std::str::from_utf8(&c).unwrap()),
                _ => return None,
            }
        }
    }

    /// 次のイベント。心拍などのコメントは飛ばす
    async fn event(&mut self) -> Value {
        loop {
            let b = self.block().await.expect("切れずにイベントが届く");
            if b.starts_with(':') {
                self.comments.push(b);
                continue;
            }
            let mut lines = b.lines();
            assert_eq!(lines.next(), Some("event: addressed"), "{b}");
            let data = lines.next().and_then(|l| l.strip_prefix("data: ")).unwrap_or_else(|| panic!("data 行: {b}"));
            assert_eq!(lines.next(), None, "1 イベント 1 行: {b}");
            return serde_json::from_str(data).unwrap();
        }
    }

    /// しばらくイベントが来ない (心拍は来てよい)
    async fn quiet(&mut self, for_: Duration) {
        let until = tokio::time::Instant::now() + for_;
        while tokio::time::Instant::now() < until {
            let left = until - tokio::time::Instant::now();
            let Ok(Some(b)) = timeout(left, self.block()).await else { return };
            assert!(b.starts_with(':'), "イベントは来ないはず: {b}");
            self.comments.push(b);
        }
    }

    /// 切れるまで読む (切れなければ落とす)
    async fn closed(&mut self) {
        while let Some(b) = self.block().await {
            assert!(b.starts_with(':'), "切れる前にイベントは来ないはず: {b}");
        }
    }
}

fn addressed(h: &Harness, from: &str, to: &str, state: DeliveryState, content: &str) -> Note {
    h.notes
        .store()
        .create_addressed(system_now_ms(), Language::Markdown, 3_600_000, content.into(), NewAddressed {
            to: to.into(),
            from: from.into(),
            state,
            in_reply_to: None, outcome: None,
        })
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn events_checks_path_key_host_origin_and_method_like_the_mcp_endpoint() {
    let h = harness();
    let cc = agent(&h, "cc");
    let (server, unnamed) = h.server().await;
    let port = server.port();
    let bearer = |t: &Token| format!("Bearer {}", t.expose());
    let status = |r: reqwest::RequestBuilder| async move { r.send().await.unwrap().status().as_u16() };

    assert_eq!(status(get_events(port)).await, 401, "鍵なし");
    assert_eq!(status(get_events(port).header("Authorization", bearer(&Token::generate().unwrap()))).await, 401, "知らない鍵");
    assert_eq!(status(get_events(port).header("Authorization", bearer(&unnamed))).await, 403, "名前の無い鍵では購読しない (D13)");
    assert_eq!(status(get_events(port).header("Authorization", bearer(&cc)).header("Host", "evil.example")).await, 403, "Host");
    assert_eq!(status(get_events(port).header("Authorization", bearer(&cc)).header("Origin", "https://evil.example")).await, 403, "Origin");
    let post_events = reqwest::Client::new().post(events_url(port)).header("Authorization", bearer(&cc));
    assert_eq!(status(post_events).await, 405, "GET だけ");
    h.agents.set_enabled("cc", false).unwrap();
    assert_eq!(status(get_events(port).header("Authorization", bearer(&cc))).await, 401, "OFF の ID (D14)");
    h.agents.set_enabled("cc", true).unwrap();

    let mut sse = Sse::open(port, &cc).await;
    assert!(sse.resp.headers()["cache-control"].to_str().unwrap().contains("no-cache"));
    assert_eq!(sse.resp.headers()["x-accel-buffering"], "no", "中継にためさせない");
    assert_eq!(sse.block().await.as_deref(), Some(": connected"), "つないだらすぐ 1 行 (中継が流し始める)");
    sse.quiet(Duration::from_millis(500)).await;
    assert!(sse.comments.iter().any(|c| c == ": ping"), "心拍のコメント行: {:?}", sse.comments);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn events_allows_the_extra_hosts_of_the_settings() {
    let h = harness();
    let cc = agent(&h, "cc");
    let server = McpServer::start(0, &["pc.tail1234.ts.net".into()], h.notes.clone(), h.agents.clone(), h.screen(), HEARTBEAT_FOR_TEST)
        .await
        .unwrap();
    let r = get_events(server.port()).header("Authorization", format!("Bearer {}", cc.expose())).header("Host", "pc.tail1234.ts.net").send().await.unwrap();
    assert_eq!(r.status(), 200, "tailscale serve の名前 (spec 03 D6)");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn events_sends_unread_tabs_then_every_state_change_of_tabs_to_that_id_only() {
    let h = harness();
    let cc_key = agent(&h, "cc");
    let muse_key = agent(&h, "muse");
    agent(&h, "dots");
    let unread = addressed(&h, "muse", "cc", DeliveryState::Deliverable, "# 未読の題\n本文");
    let read = addressed(&h, "muse", "cc", DeliveryState::Deliverable, "既読");
    h.notes.store().mark_read_by(system_now_ms(), &read.id, "cc").unwrap();
    addressed(&h, "muse", "cc", DeliveryState::PendingApproval, "承認待ちは見えない");
    let (server, _) = h.server().await;
    let port = server.port();
    let mut sse = Sse::open(port, &cc_key).await;

    // つないだらまず未読だけ (届くのは最大 1 回 — 既読は送らない)
    assert_eq!(sse.event().await, json!({ "tab_id": unread.id, "to": "cc", "from": "muse", "state": "deliverable", "approved": false }), "題も本文も入れない (D15)。誰も見ていない (D17)");
    sse.quiet(Duration::from_millis(300)).await;

    // 承認されたら届く
    let muse = client(port, &muse_key).await;
    let made = ok(&call(&muse, "create_note", json!({ "content": "# 指令\nテスト", "to": "cc" })).await);
    let id = made["id"].as_str().unwrap().to_owned();
    sse.quiet(Duration::from_millis(300)).await;
    h.notes.store().approve_addressed(system_now_ms(), &id).unwrap();
    assert_eq!(sse.event().await, json!({ "tab_id": id, "to": "cc", "from": "muse", "state": "deliverable", "approved": true }), "確認の窓で送った (D17)");

    // ほかの ID 宛て・AI に読ませないタブは流さない
    addressed(&h, "muse", "dots", DeliveryState::Deliverable, "dots へ");
    let hidden = addressed(&h, "muse", "cc", DeliveryState::PendingApproval, "隠す");
    h.notes.store().set_hidden_from_ai(system_now_ms(), &hidden.id, true).unwrap();
    h.notes.store().approve_addressed(system_now_ms(), &hidden.id).unwrap();
    sse.quiet(Duration::from_millis(300)).await;

    // 宛先が読めば read、返せば replied
    let cc = client(port, &cc_key).await;
    ok(&call(&cc, "read_note", json!({ "id": id })).await);
    assert_eq!(sse.event().await["state"], "read");
    ok(&call(&cc, "create_note", json!({ "content": "結果", "to": "muse", "in_reply_to": id })).await);
    assert_eq!(sse.event().await, json!({ "tab_id": id, "to": "cc", "from": "muse", "state": "replied", "approved": true }));
    sse.quiet(Duration::from_millis(300)).await;

    // 返信の結果の状態も載せる (D24) — 受け手は本文を読まずに止まったと分かる
    let ask = addressed(&h, "cc", "muse", DeliveryState::Deliverable, "頼み");
    let back = ok(&call(&muse, "create_note", json!({ "content": "止まった", "to": "cc", "in_reply_to": ask.id, "outcome": "blocked" })).await);
    let back_id = back["id"].as_str().unwrap().to_owned();
    sse.quiet(Duration::from_millis(300)).await;
    h.notes.store().approve_addressed(system_now_ms(), &back_id).unwrap();
    assert_eq!(sse.event().await, json!({ "tab_id": back_id, "to": "cc", "from": "muse", "state": "deliverable", "approved": true, "outcome": "blocked" }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn events_closes_when_the_id_is_switched_off_replaced_or_retired_and_resyncs_on_reconnect() {
    let h = harness();
    let cc = agent(&h, "cc");
    let (server, _) = h.server().await;
    let port = server.port();

    let mut first = Sse::open(port, &cc).await;
    assert_eq!(first.block().await.as_deref(), Some(": connected"));
    let mut second = Sse::open(port, &cc).await;
    first.closed().await;
    assert_eq!(second.block().await.as_deref(), Some(": connected"), "同じ ID は 1 本 — 後からつないだ方を残す");

    h.agents.set_enabled("cc", false).unwrap();
    second.closed().await;

    // 切れている間に届いた分は、つなぎ直せば届く
    let while_off = addressed(&h, "muse", "cc", DeliveryState::Deliverable, "留守中");
    h.agents.set_enabled("cc", true).unwrap();
    let mut again = Sse::open(port, &cc).await;
    assert_eq!(again.event().await["tab_id"], while_off.id.as_str());

    h.notes.store().remove_addressed_involving("cc");
    h.agents.retire("cc").unwrap();
    again.closed().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_mcp_off_closes_the_event_streams() {
    let h = harness();
    let dir = tempfile::tempdir().unwrap();
    settings(dir.path(), r#"{"enabled":true,"port":0}"#);
    let (mut host, _) = host(&h, dir.path());
    let McpStatus::Listening { port } = host.apply().await else { panic!("待ち受ける: {:?}", host.status()) };
    let cc = agent(&h, "cc");
    let mut sse = Sse::open(port, &cc).await;
    assert_eq!(sse.block().await.as_deref(), Some(": connected"));
    settings(dir.path(), r#"{"enabled":false,"port":0}"#);
    host.apply().await;
    sse.closed().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_id_that_made_30_addressed_tabs_in_the_last_hour_is_refused_and_the_screen_hears_it_once() {
    let h = harness();
    let cc_key = agent(&h, "cc");
    agent(&h, "muse");
    let now = system_now_ms();
    let mut ids = Vec::new();
    for _ in 0..crate::store::ADDRESSED_PER_HOUR {
        let a = NewAddressed { to: "muse".into(), from: "cc".into(), state: DeliveryState::Deliverable, in_reply_to: None, outcome: None };
        ids.push(h.notes.store().create_addressed(now, Language::Markdown, 3_600_000, "# 指令\nx".into(), a).unwrap().id);
    }
    let (server, _) = h.server().await;
    let cc = client(server.port(), &cc_key).await;

    let e = err(&call(&cc, "create_note", json!({ "content": "# 31 枚目", "to": "muse" })).await);
    assert!(e.starts_with("rate_limited: "), "spec 07 D20: {e}");
    let e = err(&call(&cc, "create_note", json!({ "content": "# 32 枚目", "to": "muse" })).await);
    assert!(e.starts_with("rate_limited: "));
    ok(&call(&cc, "create_note", json!({ "content": "宛先の無いメモは数えない" })).await);
    {
        let limited = h.limited.lock().unwrap();
        assert_eq!(limited.len(), 1, "同じ ID には 1 回だけ知らせる");
        assert_eq!(limited[0].from, "cc");
        assert!(limited[0].retry_after_ms > 0 && limited[0].retry_after_ms <= 3_600_000);
    }
    assert!(h.approvals.lock().unwrap().is_empty(), "断ったタブは確認の窓に出さない");

    h.notes.store().delete(&ids[0]).unwrap();
    ok(&call(&cc, "create_note", json!({ "content": "# 閉じた分だけ送れる", "to": "muse" })).await);
    let e = err(&call(&cc, "create_note", json!({ "content": "# また上限", "to": "muse" })).await);
    assert!(e.starts_with("rate_limited: "));
    assert_eq!(h.limited.lock().unwrap().len(), 2, "送れた後にまた上限に当たったら、もう一度知らせる");
}
