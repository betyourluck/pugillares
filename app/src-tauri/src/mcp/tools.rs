//! 道具 12 (data_contract McpTools — spec 03 D1・D8・D9・spec 04 D5・spec 05 D7)。読むこと・探すこと・新しいタブ (メモ・フォーム) に書くこと・
//! メモ 1 枚の中の置き換え (画面のエディタを通す — 取り消しで戻る)・実行の頼み (利用者が確認の窓で承認したときだけ動く)。閉じない。
//!
//! - 道具の失敗は `isError` の結果に `"<code>: <message>"` を載せる (JSON-RPC のエラーにしない — AI が読んで次を決める)。
//! - rmcp は要求ごとに値を作り直すことがある (プロトコル 2026-07-28)。置き場と知らせ先は外の `Arc` で受け取る。

use std::sync::Arc;
use std::time::Duration;

use hyper::http::request::Parts;
use rmcp::handler::server::common::Extension;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities};
use rmcp::{ErrorData, ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::agents::Agents;
use super::{Caller, RateLimited, ReplaceRequest, RunRequested, Screen};
use crate::archive;
use crate::error::{CommandError, ErrorCode};
use crate::i18n::tr;
use regex::RegexBuilder;
use crate::note::{self, Addressed, DeliveryState, FormState, FormStatus, Language, Note, Outcome, USER};
use crate::notes::Notes;
use crate::store::{self, NewAddressed, system_now_ms};

/// AI への使い方 (serverInfo の instructions)。AI に渡る文は英語 (spec 06 D5)
pub(crate) const INSTRUCTIONS: &str ="pugillares (a scratch editor whose notes vanish when their time is up): read notes and create new ones. \
Each note is one tab and disappears once its keep time (1h / 6h / 12h / 24h / 3d / 7d) has passed since \
it was created. list_notes lists the tabs; read_note reads a note's content. Text the user typed in the \
last 300 ms may not have arrived yet. create_note adds a new tab at the end; whether the app switches to \
it or just marks it depends on the user's settings. grep_notes searches notes and archives with a regular \
expression. replace_in_note replaces text inside one note with a regular expression (the user can undo it \
with Ctrl+Z). There is no tool to close notes. Archives (files the user saved from tabs) can only be \
read, with list_archives and read_archive; restoring them is up to the user in the app. To ask the user \
for structured input (fixed fields, a survey), pass a JSON Schema to ask_form. A form tab is added, and \
when the user fills it in and presses Done, get_form_result returns the answer as JSON (by default it \
waits up to 50 seconds for Done; if status is still pending, call it again). Tell the user you showed a \
form (depending on their settings the tab may not switch). run_note asks to run a Python or Lean note. A \
confirmation dialog appears in the user's app, and it runs only if the user presses Run (exactly the \
content shown in the dialog runs). The output and exit code come back; if it is still pending (waiting \
for approval) or running, wait for the rest with get_run_result. Addressed tabs carry notes between AIs: create_note with to (an ID \
from list_agents) addresses a tab to another AI. Depending on the user's settings the user approves it \
before it is delivered; the addressee finds it with list_notes and reads it with read_note. To answer, call \
create_note with to set to the original sender and in_reply_to set to the tab's id, and set outcome to done or \
blocked (if blocked, say where and why it stopped on the first line). Addressed tabs can't be \
modified, even those addressed to user. For text the user will edit or work on (a draft, a summary), call create_note \
without to; use to user only when you want to know the user has read it (a notice, a report). Tabs addressed to you \
appear only after the user approves them.";

/// get_form_result が待つ長さの上限 (data_contract McpTools.form_limits.wait_seconds_max)
const WAIT_MAX_SECONDS: u64 = 240;
/// 既定の待ち。Claude Code は道具の呼び出しを約 60 秒で打ち切った (spec 04 P2・failures #9)。それより十分短く
const WAIT_DEFAULT_SECONDS: u64 = 50;
/// get_form_result が待つ長さ。省いたら既定、上限を超えたら上限
pub(crate) fn wait_for(wait_seconds: Option<u64>) -> Duration {
    Duration::from_secs(wait_seconds.unwrap_or(WAIT_DEFAULT_SECONDS).min(WAIT_MAX_SECONDS))
}

/// 待っている間に状態を見る間隔
const WAIT_POLL: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
enum DurationArg {
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "6h")]
    H6,
    #[serde(rename = "12h")]
    H12,
    #[serde(rename = "24h")]
    H24,
    #[serde(rename = "3d")]
    D3,
    #[serde(rename = "7d")]
    D7,
}

impl DurationArg {
    fn ms(self) -> i64 {
        const H: i64 = 3_600_000;
        match self {
            DurationArg::H1 => H,
            DurationArg::H6 => 6 * H,
            DurationArg::H12 => 12 * H,
            DurationArg::H24 => 24 * H,
            DurationArg::D3 => 72 * H,
            DurationArg::D7 => 168 * H,
        }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
struct IdArgs {
    /// id from list_notes
    id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CreateArgs {
    /// Content (up to 1 MB; whitespace only is refused). The title is made from the first line
    content: String,
    /// Language (for syntax highlighting and the archive file extension). Defaults to markdown
    #[serde(default)]
    language: Option<Language>,
    /// Keep time. Defaults to 24h. For an addressed tab it counts from when the addressee first reads it (unread tabs disappear after 7 days)
    #[serde(default)]
    duration: Option<DurationArg>,
    /// Address the tab to this ID (from list_agents), or to user. Addressed tabs are read-only, so create text the user
    /// will edit without to; use user only when you want to know the user has read it
    #[serde(default)]
    to: Option<String>,
    /// Reply to this addressed tab (its id). to must be the original sender
    #[serde(default)]
    in_reply_to: Option<String>,
    /// Only with in_reply_to: how the request ended, done or blocked. If blocked, say where and why it stopped on the
    /// first line. It's your own report; pugillares doesn't check it
    #[serde(default)]
    outcome: Option<Outcome>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct AskFormArgs {
    /// Form title (shown on the tab; 1–100 characters)
    title: String,
    /// JSON Schema (top level type: "object"). title, description, required, enum, format, nesting, arrays, oneOf and $ref become fields
    schema: serde_json::Value,
    /// Keep time. Defaults to 24h. After it passes the form tab disappears and the answer can't be retrieved
    #[serde(default)]
    duration: Option<DurationArg>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct FormResultArgs {
    /// form_id from ask_form
    form_id: String,
    /// If not done yet, how many seconds to wait at most (0–240, default 50; Claude Code cuts tool calls off after about 60 seconds, so only raise it for clients that wait longer). Returns as soon as the user presses Done or Cancel
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct RunNoteArgs {
    /// id of the note to run (Python and Lean notes only)
    id: String,
    /// How many seconds to wait at most for it to finish (0–240, default 50). If it is still waiting for approval or running, pending or running comes back
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct RunResultArgs {
    /// request_id from run_note
    request_id: String,
    /// If not finished yet, how many seconds to wait at most (0–240, default 50)
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ArchiveQuery {
    /// Filter by a substring of the title (case-insensitive). Omit for all
    #[serde(default)]
    query: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum GrepScope {
    /// Unexpired notes
    Notes,
    /// Archive files
    Archives,
    #[default]
    All,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GrepArgs {
    /// Regular expression (Rust regex syntax; no lookaround or backreferences). Matched line by line
    pattern: String,
    /// Ignore case. Defaults to false
    #[serde(default)]
    ignore_case: Option<bool>,
    /// Return lines that do not match (grep -v). Defaults to false
    #[serde(default)]
    invert: Option<bool>,
    /// Where to search: notes / archives / all (default)
    #[serde(default)]
    scope: Option<GrepScope>,
    /// Only these notes (ids from list_notes)
    #[serde(default)]
    ids: Option<Vec<String>>,
    /// Only these archives (names from list_archives)
    #[serde(default)]
    names: Option<Vec<String>>,
    /// Maximum lines to return (1–2000, default 200). truncated is true when exceeded
    #[serde(default)]
    max_results: Option<usize>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ReplaceArgs {
    /// id from list_notes
    id: String,
    /// Regular expression (JavaScript syntax)
    pattern: String,
    /// Replacement (JavaScript syntax: $1, $<name> and $& work)
    replacement: String,
    /// A combination of g (all — default), i (ignore case) and m (^ and $ per line). Without g only the first match is replaced
    #[serde(default)]
    flags: Option<String>,
}

#[derive(Serialize)]
struct GrepHit {
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    title: String,
    line: usize,
    text: String,
}

const GREP_DEFAULT_RESULTS: usize = 200;
const GREP_MAX_RESULTS: usize = 2000;
/// 1 行の長さの上限 (字)。長い行 (圧縮した JSON など) で返事が膨らまないように
const GREP_LINE_CHARS: usize = 500;

/// 本文を行ごとに見て当たった行を足す。上限を超えたら true (打ち切り)
fn grep_into(hits: &mut Vec<GrepHit>, limit: usize, re: &regex::Regex, invert: bool, content: &str, hit: impl Fn(usize, String) -> GrepHit) -> bool {
    for (i, line) in content.lines().enumerate() {
        if re.is_match(line) == invert {
            continue;
        }
        if hits.len() >= limit {
            return true;
        }
        hits.push(hit(i + 1, line.chars().take(GREP_LINE_CHARS).collect()));
    }
    false
}

/// replace_in_note の flags。g・i・m だけ、重ねない
fn valid_flags(flags: &str) -> bool {
    flags.chars().all(|c| "gim".contains(c)) && flags.chars().collect::<std::collections::HashSet<_>>().len() == flags.chars().count()
}

#[derive(Debug, Deserialize, JsonSchema)]
struct NameArgs {
    /// name from list_archives (the file name)
    name: String,
}

#[derive(Serialize)]
struct NoteItem {
    id: String,
    title: String,
    language: Language,
    created_at_ms: i64,
    /// 期限なし (spec 01 D38 — 利用者が固定で期限なしにした) なら null
    expires_at_ms: Option<i64>,
    /// 利用者がタブを固定している (spec 01 D36)。AI は固定できない — 見るだけ
    pinned: bool,
    chars: usize,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    form_status: Option<FormStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    addressed: Option<AddressedView>,
}

/// 宛先付きタブの見え方 (data_contract McpTools.list_notes の addressed)。時刻は出さない
#[derive(Serialize)]
struct AddressedView {
    to: String,
    from: String,
    state: DeliveryState,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_reply_to: Option<String>,
    /// 人が確かめて届けたか (spec 07 D17)。pugillares が付け、送り手は付けられない
    approved: bool,
    /// 返信の結果の状態 (spec 07 D24)。返信した AI の申告
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<Outcome>,
    /// 元のタブに写した、いちばん新しい返信の outcome (D24)
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_outcome: Option<Outcome>,
}

fn addressed_view(a: Option<Addressed>) -> Option<AddressedView> {
    a.map(|a| AddressedView {
        to: a.to,
        from: a.from,
        state: a.state,
        in_reply_to: a.in_reply_to,
        approved: a.approved,
        outcome: a.outcome,
        reply_outcome: a.reply_outcome,
    })
}

/// 要求に付いた呼び手 (口が付ける — server.rs)。無ければ断る (閉じる側に倒す。口を通らない要求は無いはず)
fn caller_of(parts: &Parts) -> Result<Caller, CommandError> {
    parts
        .extensions
        .get::<Caller>()
        .cloned()
        .ok_or_else(|| CommandError::new(ErrorCode::PermissionDenied, tr("鍵を確かめていない要求です", "this request's key wasn't checked")))
}

/// 呼び手を取り出す。無ければその場で失敗を返す
macro_rules! caller {
    ($parts:expr) => {
        match caller_of(&$parts) {
            Ok(c) => c,
            Err(e) => return failure(&e),
        }
    };
}

#[derive(Serialize)]
struct FormResult {
    /// pending | submitted | cancelled | gone
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    answer: Option<serde_json::Value>,
}

fn form_result(form: Option<FormState>) -> FormResult {
    match form {
        None => FormResult { status: "gone", answer: None },
        Some(f) => match f.status {
            FormStatus::Pending => FormResult { status: "pending", answer: None },
            FormStatus::Submitted => FormResult { status: "submitted", answer: f.answer },
            FormStatus::Cancelled => FormResult { status: "cancelled", answer: None },
        },
    }
}

#[derive(Serialize)]
struct NoteBody {
    id: String,
    title: String,
    language: Language,
    created_at_ms: i64,
    /// 期限なしなら null (spec 01 D38)
    expires_at_ms: Option<i64>,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    form: Option<FormState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    addressed: Option<AddressedView>,
}

#[derive(Serialize)]
struct Created {
    id: String,
    title: String,
    /// 作ったばかりのメモは固定していないので、いつも期限がある
    expires_at_ms: Option<i64>,
    /// 宛先付きのとき (spec 07 D5)
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<DeliveryState>,
}

#[derive(Serialize)]
struct ArchiveItem {
    name: String,
    title: String,
    language: Language,
    modified_ms: i64,
    size_bytes: u64,
}

#[derive(Serialize)]
struct ArchiveBody {
    name: String,
    title: String,
    language: Language,
    content: String,
}

fn ok_json(value: &impl Serialize) -> Result<CallToolResult, ErrorData> {
    let text = serde_json::to_string(value).expect("道具の結果は JSON にできる");
    Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
}

fn failure(e: &CommandError) -> Result<CallToolResult, ErrorData> {
    // 宛先が無いときの文は list_agents を案内しているので、タブの一覧の案内は足さない
    let hint = match e.code {
        ErrorCode::NotFound | ErrorCode::Expired if !e.message.en.contains("list_agents") => " (check the current list with list_notes / list_archives)",
        _ => "",
    };
    Ok(CallToolResult::error(vec![ContentBlock::text(format!("{}: {}{hint}", e.code.as_str(), e.message.en))]))
}

#[derive(Clone)]
pub struct PugiTools {
    notes: Arc<Notes>,
    agents: Arc<Agents>,
    screen: Screen,
    tool_router: ToolRouter<Self>,
}

impl PugiTools {
    pub fn new(notes: Arc<Notes>, agents: Arc<Agents>, screen: Screen) -> Self {
        Self { notes, agents, screen, tool_router: Self::tool_router() }
    }

    /// 呼び手から見える期限内のメモ (AI に読ませない印の無いもの全部。ID の鍵は自分宛ての承認待ち・却下を除く — spec 07 D14)
    fn visible_notes(&self, caller: &Caller) -> Vec<Note> {
        let store = self.notes.store();
        match caller {
            Caller::Unnamed => store.list_for_ai(system_now_ms()),
            Caller::Agent { id } => store.list_for_agent(system_now_ms(), id),
        }
    }

    /// 呼び手から見えるメモを 1 枚 (置き換え・実行の頼み)。ID の鍵は自分宛ての承認待ちに届かない (spec 07 D5・D14)
    fn visible_note(&self, caller: &Caller, id: &str) -> Result<Note, CommandError> {
        let store = self.notes.store();
        match caller {
            Caller::Unnamed => store.get_for_ai(system_now_ms(), id),
            Caller::Agent { id: me } => store.get_for_agent(system_now_ms(), me, id),
        }
    }
}

#[tool_router]
impl PugiTools {
    #[tool(
        description = "List the notes (tabs) that haven't expired, in tab order. Returns id, title, language, created_at_ms, \
                       expires_at_ms (both UNIX ms; expires_at_ms is null when the user keeps a pinned tab with no expiry), \
                       pinned (the user pinned the tab; pinned tabs come first) and chars. Addressed tabs also have addressed \
                       (to, from, state: pending_approval / deliverable / rejected / read / replied, in_reply_to, approved, and \
                       outcome on a reply or reply_outcome on the tab it answered: done / blocked). Read the \
                       content with read_note.",
        annotations(read_only_hint = true)
    )]
    async fn list_notes(&self, Extension(parts): Extension<Parts>) -> Result<CallToolResult, ErrorData> {
        let notes: Vec<NoteItem> = self
            .visible_notes(&caller!(parts))
            .into_iter()
            .map(|n| NoteItem {
                expires_at_ms: n.expires_at_ms(),
                pinned: n.pinned,
                chars: n.content.chars().count(),
                kind: if n.form.is_some() { "form" } else { "note" },
                form_status: n.form.as_ref().map(|f| f.status),
                addressed: addressed_view(n.addressed),
                id: n.id,
                title: n.title,
                language: n.language,
                created_at_ms: n.created_at_ms,
            })
            .collect();
        ok_json(&serde_json::json!({ "notes": notes }))
    }

    #[tool(
        description = "Read the content of one note. id comes from list_notes. Expired notes are gone and can't be read. \
                       When the addressee reads an addressed tab for the first time, its state becomes read.",
        annotations(read_only_hint = true)
    )]
    async fn read_note(&self, Extension(parts): Extension<Parts>, Parameters(args): Parameters<IdArgs>) -> Result<CallToolResult, ErrorData> {
        let caller = caller!(parts);
        let now = system_now_ms();
        let got = {
            let mut store = self.notes.store();
            match &caller {
                Caller::Unnamed => store.get_for_ai(now, &args.id).map(|n| (n, false)),
                // 宛先が読んだら既読 (spec 07 D5)。見えるかを確かめてから。状態が変わったときだけ画面に知らせる
                Caller::Agent { id } => store.get_for_agent(now, id, &args.id).and_then(|before| {
                    let was = before.addressed.as_ref().map(|a| a.state);
                    store.mark_read_by(now, &args.id, id).map(|n| {
                        let changed = n.addressed.as_ref().map(|a| a.state) != was;
                        (n, changed)
                    })
                }),
            }
        };
        if let Ok((n, true)) = &got {
            self.notes.wake.notify_one();
            (self.screen.on_changed)(n);
        }
        match got.map(|(n, _)| n) {
            Ok(n) => ok_json(&NoteBody {
                expires_at_ms: n.expires_at_ms(),
                id: n.id,
                title: n.title,
                language: n.language,
                created_at_ms: n.created_at_ms,
                content: n.content,
                form: n.form,
                addressed: addressed_view(n.addressed),
            }),
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "Create a new note as the last tab. Whether the app switches to it depends on the user's settings. To \
                       replace text inside an existing note, use replace_in_note. The note disappears after duration (default \
                       24h). With to, the tab is addressed to another AI (an ID from list_agents) or to user: it may wait for \
                       the user's approval (state pending_approval) before the addressee can see it, and its content can't be \
                       changed afterwards, even when addressed to user. For text the user will edit (a draft, a summary), call it without \
                       to. To reply to an addressed tab, set to to its sender, in_reply_to to its id and outcome to done or blocked. \
                       Returns the new note's id, title, expires_at_ms and, for addressed tabs, state.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false)
    )]
    async fn create_note(&self, Extension(parts): Extension<Parts>, Parameters(args): Parameters<CreateArgs>) -> Result<CallToolResult, ErrorData> {
        let caller = caller!(parts);
        let duration_ms = args.duration.map_or(note::DEFAULT_DURATION_MS, DurationArg::ms);
        let language = args.language.unwrap_or_default();
        let addressed = args.to.is_some();
        let made = match (args.to, caller.id()) {
            (None, _) if args.in_reply_to.is_some() => {
                Err(CommandError::invalid(tr("返信 (in_reply_to) には宛先 (to) が要ります", "in_reply_to needs to")))
            }
            (None, _) => self.notes.store().create_with_content(system_now_ms(), language, duration_ms, args.content),
            // 名前の無い鍵は from が決まらない (spec 07 D13)
            (Some(_), None) => Err(CommandError::invalid(tr(
                "名前の無い鍵では宛先付きタブを作れません。利用者に設定画面の MCP でこの鍵を ID に移してもらってください",
                "this key has no ID, so it can't create addressed tabs; ask the user to turn it into an ID in Settings → MCP",
            ))),
            (Some(to), Some(from)) => self.addressed_state(&to).and_then(|state| {
                let a = NewAddressed { to, from: from.to_owned(), state, in_reply_to: args.in_reply_to, outcome: args.outcome };
                self.notes.store().create_addressed(system_now_ms(), language, duration_ms, args.content, a)
            }),
        };
        // 往復の上限 (spec 07 D20): 断ったら画面に 1 回知らせ、送れたら控えを外す
        if let (true, Some(from)) = (addressed, caller.id()) {
            match &made {
                Ok(_) => self.screen.rate_notices.sent(from),
                Err(e) if e.code == ErrorCode::RateLimited => {
                    let wait = self.notes.store().addressed_retry_after_ms(system_now_ms(), from);
                    if let Some(retry_after_ms) = wait
                        && self.screen.rate_notices.refused(from)
                    {
                        (self.screen.on_rate_limited)(&RateLimited { from: from.to_owned(), retry_after_ms });
                    }
                }
                Err(_) => {}
            }
        }
        match made {
            Ok(n) => {
                self.notes.wake.notify_one();
                (self.screen.on_added)(&n);
                let state = n.addressed.as_ref().map(|a| a.state);
                if state == Some(DeliveryState::PendingApproval) {
                    (self.screen.on_approval)(&n);
                }
                ok_json(&Created { expires_at_ms: n.expires_at_ms(), id: n.id, title: n.title, state })
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "List the IDs you can address tabs to (create_note's to), with the description the user wrote for each. \
                       user (the person using this app) can also be addressed.",
        annotations(read_only_hint = true)
    )]
    async fn list_agents(&self) -> Result<CallToolResult, ErrorData> {
        match self.agents.list() {
            Ok(l) => {
                let agents: Vec<serde_json::Value> =
                    l.agents.into_iter().map(|a| serde_json::json!({ "id": a.id, "description": a.description })).collect();
                ok_json(&serde_json::json!({ "agents": agents }))
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "Show the user an input form. A form tab with fields built from the JSON Schema (top level type: object) \
                       is added at the end (the tab the user has open doesn't change). When the user fills it in and presses \
                       Done, get the answer with get_form_result(form_id). Returns form_id and expires_at_ms.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false)
    )]
    async fn ask_form(&self, Parameters(args): Parameters<AskFormArgs>) -> Result<CallToolResult, ErrorData> {
        let duration_ms = args.duration.map_or(note::DEFAULT_DURATION_MS, DurationArg::ms);
        let made = self.notes.store().create_form(system_now_ms(), &args.title, args.schema, duration_ms);
        match made {
            Ok(n) => {
                self.notes.wake.notify_one();
                (self.screen.on_added)(&n);
                ok_json(&serde_json::json!({ "form_id": n.id, "expires_at_ms": n.expires_at_ms() }))
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "Get the answer to a form shown with ask_form. status is pending (not yet) / submitted (done — answer \
                       holds the JSON) / cancelled (the user declined) / gone (closed or expired). While pending it waits up to \
                       wait_seconds (default 50, max 240) and returns as soon as the user presses Done or Cancel. If pending \
                       comes back, call it again.",
        annotations(read_only_hint = true)
    )]
    async fn get_form_result(&self, Parameters(args): Parameters<FormResultArgs>) -> Result<CallToolResult, ErrorData> {
        let wait = wait_for(args.wait_seconds);
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let form = match self.notes.store().form_of(system_now_ms(), &args.form_id) {
                Ok(f) => f,
                Err(e) => return failure(&e),
            };
            let pending = matches!(&form, Some(f) if f.status == FormStatus::Pending);
            let now = tokio::time::Instant::now();
            if !pending || now >= deadline {
                return ok_json(&form_result(form));
            }
            tokio::time::sleep(WAIT_POLL.min(deadline - now)).await;
        }
    }

    #[tool(
        description = "List the archives (files the user saved from tabs), newest first. Returns name, title, language, \
                       modified_ms and size_bytes. query filters by a substring of the title. Read the content with \
                       read_archive.",
        annotations(read_only_hint = true)
    )]
    async fn list_archives(&self, Parameters(args): Parameters<ArchiveQuery>) -> Result<CallToolResult, ErrorData> {
        let dir = match self.notes.archive_dir() {
            Ok(d) => d,
            Err(e) => return failure(&e),
        };
        let entries = match archive::list(&dir) {
            Ok(v) => v,
            Err(e) => return failure(&CommandError::io(tr("アーカイブの一覧を読めません", "couldn't list the archives"), &e)),
        };
        let query = args.query.map(|q| q.to_lowercase()).filter(|q| !q.trim().is_empty());
        let archives: Vec<ArchiveItem> = entries
            .into_iter()
            .filter(|a| query.as_ref().is_none_or(|q| a.title.to_lowercase().contains(q.as_str())))
            .map(|a| ArchiveItem { name: a.name, title: a.title, language: a.language, modified_ms: a.modified_ms, size_bytes: a.size_bytes })
            .collect();
        ok_json(&serde_json::json!({ "archives": archives }))
    }

    #[tool(
        description = "Read the content of one archive. name comes from list_archives. The file isn't removed (only the user \
                       restores archives, from the app).",
        annotations(read_only_hint = true)
    )]
    async fn read_archive(&self, Parameters(args): Parameters<NameArgs>) -> Result<CallToolResult, ErrorData> {
        let dir = match self.notes.archive_dir() {
            Ok(d) => d,
            Err(e) => return failure(&e),
        };
        match store::read_archive(&dir, &args.name) {
            Ok((_, language, content)) => {
                ok_json(&ArchiveBody { title: note::title_from_content(&content), name: args.name, language, content })
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "Search notes (unexpired tabs) and archives line by line with a regular expression (grep). Returns each \
                       matching line's source (note / archive), id or name, title, line (1-based) and text (up to 500 chars). \
                       scope, ids and names narrow where to search. ignore_case ignores case; invert returns non-matching lines. \
                       truncated is true when more than max_results (default 200) lines match.",
        annotations(read_only_hint = true)
    )]
    async fn grep_notes(&self, Extension(parts): Extension<Parts>, Parameters(args): Parameters<GrepArgs>) -> Result<CallToolResult, ErrorData> {
        let caller = caller!(parts);
        let scope = args.scope.unwrap_or_default();
        let re = match RegexBuilder::new(&args.pattern).case_insensitive(args.ignore_case.unwrap_or(false)).size_limit(1 << 20).build() {
            Ok(r) => r,
            Err(e) => return failure(&CommandError::invalid(tr(format!("正規表現が読めません: {e}"), format!("invalid regular expression: {e}")))),
        };
        let invert = args.invert.unwrap_or(false);
        let limit = args.max_results.unwrap_or(GREP_DEFAULT_RESULTS).clamp(1, GREP_MAX_RESULTS);
        let mut hits = Vec::new();
        let mut truncated = false;
        if scope != GrepScope::Archives {
            let notes = self.visible_notes(&caller);
            for n in notes.iter().filter(|n| args.ids.as_ref().is_none_or(|ids| ids.contains(&n.id))) {
                truncated = grep_into(&mut hits, limit, &re, invert, &n.content, |line, text| GrepHit {
                    source: "note",
                    id: Some(n.id.clone()),
                    name: None,
                    title: n.title.clone(),
                    line,
                    text,
                });
                if truncated {
                    break;
                }
            }
        }
        if scope != GrepScope::Notes && !truncated {
            // アーカイブの場所が引けない (ドキュメントのフォルダが無い) ときは、メモだけ探した結果を返す
            if let Ok(dir) = self.notes.archive_dir() {
                let entries = match archive::list(&dir) {
                    Ok(v) => v,
                    Err(e) => return failure(&CommandError::io(tr("アーカイブの一覧を読めません", "couldn't list the archives"), &e)),
                };
                for a in entries.iter().filter(|a| args.names.as_ref().is_none_or(|names| names.contains(&a.name))) {
                    // 読めない・UTF-8 でない・大きすぎるファイルは飛ばす (read_archive と同じ検査)
                    let Ok((_, _, content)) = store::read_archive(&dir, &a.name) else { continue };
                    truncated = grep_into(&mut hits, limit, &re, invert, &content, |line, text| GrepHit {
                        source: "archive",
                        id: None,
                        name: Some(a.name.clone()),
                        title: a.title.clone(),
                        line,
                        text,
                    });
                    if truncated {
                        break;
                    }
                }
            }
        }
        ok_json(&serde_json::json!({ "matches": hits, "truncated": truncated }))
    }

    #[tool(
        description = "Replace text inside one note with a regular expression (sed s///), using JavaScript regex and replacement \
                       syntax ($1, $<name>, $&). flags is a combination of g (all — default), i and m. The change goes through \
                       the editor in the user's app, so it also applies to text being typed, and the user can undo it with one \
                       Ctrl+Z. Returns replaced, the number of replacements (0 means nothing changed). Form tabs can't be \
                       modified.",
        annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false)
    )]
    async fn replace_in_note(&self, Extension(parts): Extension<Parts>, Parameters(args): Parameters<ReplaceArgs>) -> Result<CallToolResult, ErrorData> {
        let flags = args.flags.unwrap_or_else(|| "g".to_owned());
        if !valid_flags(&flags) {
            return failure(&CommandError::invalid(tr(format!("flags は g・i・m の組です ({flags})"), format!("flags must be a combination of g, i, and m ({flags})"))));
        }
        if args.pattern.is_empty() {
            return failure(&CommandError::invalid(tr("pattern が空です", "pattern is empty")));
        }
        let note = match self.visible_note(&caller!(parts), &args.id) {
            Ok(n) => n,
            Err(e) => return failure(&e),
        };
        if note.form.is_some() {
            return failure(&CommandError::invalid(tr("フォームのタブは書き換えられません", "form tabs cannot be modified")));
        }
        // 確かめた本文と宛先が読む本文を同じにする (spec 07 D4)。どの鍵でも
        if note.addressed.is_some() {
            return failure(&CommandError::invalid(tr("宛先付きのタブは書き換えられません", "addressed tabs cannot be modified")));
        }
        let (request_id, rx) = self.screen.asks.open();
        (self.screen.on_replace)(&ReplaceRequest {
            request_id: request_id.clone(),
            id: args.id.clone(),
            pattern: args.pattern,
            replacement: args.replacement,
            flags,
        });
        let answer = match tokio::time::timeout(self.screen.answer_timeout, rx).await {
            Ok(Ok(v)) => v,
            _ => {
                self.screen.asks.forget(&request_id);
                return failure(&CommandError::new(
                    ErrorCode::Unavailable,
                    tr("画面が答えません (pugillares の窓が開いていないかもしれません)", "the app did not answer (its window may not be open)"),
                ));
            }
        };
        if let Some(e) = answer.get("error") {
            let code = e.get("code").and_then(|c| c.as_str()).unwrap_or("invalid_argument");
            let message = e.get("message").and_then(|m| m.as_str()).unwrap_or("could not replace");
            return Ok(CallToolResult::error(vec![ContentBlock::text(format!("{code}: {message}"))]));
        }
        let replaced = answer.get("replaced").and_then(serde_json::Value::as_u64).unwrap_or(0);
        ok_json(&serde_json::json!({ "id": args.id, "replaced": replaced }))
    }

    #[tool(
        description = "Ask the user to run a Python or Lean note. A confirmation dialog showing the whole content \
                       appears in the user's app, and the content shown there runs only if the user presses Run. The output also \
                       appears on the right side of the user's app. Returns request_id and status: pending (waiting for \
                       approval) / running / done (stdout, stderr, exit_code, duration_ms, killed, truncated, error) / denied \
                       (the user declined) / gone (the tab was closed). Lean errors and warnings appear in stderr as 'line:col: \
                       error: …'. Waits up to wait_seconds (default 50, max 240) for it to finish. If pending or running comes \
                       back, wait for the rest with get_run_result(request_id).",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = true)
    )]
    async fn run_note(&self, Extension(parts): Extension<Parts>, Parameters(args): Parameters<RunNoteArgs>) -> Result<CallToolResult, ErrorData> {
        let note = match self.visible_note(&caller!(parts), &args.id) {
            Ok(n) => n,
            Err(e) => return failure(&e),
        };
        if note.form.is_some() || !matches!(note.language, Language::Python | Language::Lean) {
            return failure(&CommandError::invalid(tr("実行できるのは Python・Lean のメモだけです", "only Python and Lean notes can be run")));
        }
        let request_id = self.screen.runs.open(&note.id);
        (self.screen.on_run_request)(&RunRequested { request_id: request_id.clone(), id: note.id });
        self.wait_run(&request_id, args.wait_seconds).await
    }

    #[tool(
        description = "Read the state of a run requested with run_note. While pending (waiting for approval) or running it waits \
                       up to wait_seconds (default 50, max 240) and returns as soon as it finishes. While running it also \
                       returns the stdout and stderr so far. An unknown request_id is gone.",
        annotations(read_only_hint = true)
    )]
    async fn get_run_result(&self, Parameters(args): Parameters<RunResultArgs>) -> Result<CallToolResult, ErrorData> {
        self.wait_run(&args.request_id, args.wait_seconds).await
    }
}

impl PugiTools {
    /// 宛先付きタブを作るときの状態 (spec 07 D3・D9・D11)。宛先が利用者なら確認なし、ほかは設定に従う。
    /// 宛先は今ある ID か user (形が違えば invalid_argument、無い・消した ID は not_found)
    fn addressed_state(&self, to: &str) -> Result<DeliveryState, CommandError> {
        if to == USER {
            return Ok(DeliveryState::Deliverable);
        }
        if !note::is_valid_agent_id(to) {
            return Err(CommandError::invalid(tr(format!("宛先の形が違います ({to})"), format!("invalid recipient ({to}); see list_agents"))));
        }
        if !self.agents.exists(to)? {
            return Err(CommandError::new(
                ErrorCode::NotFound,
                tr(format!("宛先 {to} はありません"), format!("no such recipient ({to}); see list_agents")),
            ));
        }
        Ok(if self.agents.confirm_before_delivery()? { DeliveryState::PendingApproval } else { DeliveryState::Deliverable })
    }

    /// 頼みが終わるか wait_seconds が過ぎるまで待って、状態を返す
    async fn wait_run(&self, request_id: &str, wait_seconds: Option<u64>) -> Result<CallToolResult, ErrorData> {
        let deadline = tokio::time::Instant::now() + wait_for(wait_seconds);
        loop {
            let now = tokio::time::Instant::now();
            if !self.screen.runs.waiting(request_id) || now >= deadline {
                return ok_json(&self.screen.runs.status(request_id));
            }
            tokio::time::sleep(WAIT_POLL.min(deadline - now)).await;
        }
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for PugiTools {
    fn get_info(&self) -> rmcp::model::ServerConfig {
        rmcp::model::ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("pugillares", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}
