//! 道具 7 つ (data_contract McpTools — spec 03 D1・spec 04 D5)。読むことと、新しいタブ (メモ・フォーム) に書くことだけ。利用者のタブは書き換えない・閉じない。
//!
//! - 道具の失敗は `isError` の結果に `"<code>: <message>"` を載せる (JSON-RPC のエラーにしない — AI が読んで次を決める)。
//! - rmcp は要求ごとに値を作り直すことがある (プロトコル 2026-07-28)。置き場と知らせ先は外の `Arc` で受け取る。

use std::sync::Arc;
use std::time::Duration;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities};
use rmcp::{ErrorData, ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::OnAdded;
use crate::archive;
use crate::error::{CommandError, ErrorCode};
use crate::note::{self, FormState, FormStatus, Language};
use crate::notes::Notes;
use crate::store::{self, system_now_ms};

/// AI への使い方 (serverInfo の instructions)
const INSTRUCTIONS: &str = "pugillares (時間が来ると消える書き捨てのエディタ) のメモを読み、新しいメモを作ります。\
メモはタブ 1 枚で、作成から保持期間 (1h / 6h / 12h / 24h / 3d / 7d) が過ぎると消えます。\
list_notes でタブの一覧、read_note で本文を読みます。利用者が打っている途中の文字 (300 ms 以内) はまだ届いていないことがあります。\
create_note は末尾に新しいタブを足します。そのタブに切り替わるか、印付きで増えるだけかは利用者の設定によります。既存のメモを書き換える・閉じる道具はありません。\
アーカイブ (利用者がタブからしまったファイル) は list_archives と read_archive で読むだけです。戻すのは利用者が画面で行います。\
利用者に決まった形の入力 (定型の項目・アンケート) を頼むときは ask_form に JSON Schema を渡します。フォームのタブが増え、\
利用者が書いて「完了」を押すと、get_form_result が答えの JSON を返します (呼ぶと既定で 50 秒まで完了を待ってから返ります。\
まだなら status が pending なので、もう一度呼びます)。フォームを出したことは利用者に伝えてください (設定によってはタブが切り替わりません)。";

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
    /// list_notes の id
    id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CreateArgs {
    /// 本文 (1 MB まで。空白だけは断られる)。タイトルは本文の最初の行から作られる
    content: String,
    /// 言語 (シンタックスハイライトとアーカイブの拡張子)。省くと markdown
    #[serde(default)]
    language: Option<Language>,
    /// 保持期間。省くと 24h
    #[serde(default)]
    duration: Option<DurationArg>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct AskFormArgs {
    /// フォームの題 (タブに出る。1〜100 字)
    title: String,
    /// JSON Schema (一番上は type: "object")。title・description・required・enum・format・入れ子・配列・oneOf・$ref を欄に描く
    schema: serde_json::Value,
    /// 保持期間。省くと 24h。過ぎるとフォームのタブは消え、答えも取れなくなる
    #[serde(default)]
    duration: Option<DurationArg>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct FormResultArgs {
    /// ask_form の form_id
    form_id: String,
    /// まだ完了していないとき、最長何秒待つか (0〜240。省くと 50。Claude Code は約 60 秒で呼び出しを打ち切るので、長くするのはそれより長く待てる相手のときだけ)。待っている間に完了・やめるが押されたらすぐ返る
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ArchiveQuery {
    /// タイトルの部分一致で絞る (大文字小文字を問わない)。省くと全部
    #[serde(default)]
    query: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct NameArgs {
    /// list_archives の name (ファイル名)
    name: String,
}

#[derive(Serialize)]
struct NoteItem {
    id: String,
    title: String,
    language: Language,
    created_at_ms: i64,
    expires_at_ms: i64,
    chars: usize,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    form_status: Option<FormStatus>,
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
    expires_at_ms: i64,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    form: Option<FormState>,
}

#[derive(Serialize)]
struct Created {
    id: String,
    title: String,
    expires_at_ms: i64,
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
    let hint = match e.code {
        ErrorCode::NotFound | ErrorCode::Expired => " (list_notes / list_archives で今の一覧を見てください)",
        _ => "",
    };
    Ok(CallToolResult::error(vec![ContentBlock::text(format!("{}: {}{hint}", e.code.as_str(), e.message))]))
}

#[derive(Clone)]
pub struct PugiTools {
    notes: Arc<Notes>,
    on_added: OnAdded,
    tool_router: ToolRouter<Self>,
}

impl PugiTools {
    pub fn new(notes: Arc<Notes>, on_added: OnAdded) -> Self {
        Self { notes, on_added, tool_router: Self::tool_router() }
    }
}

#[tool_router]
impl PugiTools {
    #[tool(
        description = "期限内のメモ (タブ) の一覧をタブの順に読む。id・タイトル title・言語 language・作成時刻 created_at_ms・期限 expires_at_ms (どちらも UNIX ミリ秒)・\
                       文字数 chars を返す。本文は read_note で読む。",
        annotations(read_only_hint = true)
    )]
    async fn list_notes(&self) -> Result<CallToolResult, ErrorData> {
        let notes: Vec<NoteItem> = self
            .notes
            .store()
            .list(system_now_ms())
            .into_iter()
            .map(|n| NoteItem {
                expires_at_ms: n.expires_at_ms(),
                chars: n.content.chars().count(),
                kind: if n.form.is_some() { "form" } else { "note" },
                form_status: n.form.as_ref().map(|f| f.status),
                id: n.id,
                title: n.title,
                language: n.language,
                created_at_ms: n.created_at_ms,
            })
            .collect();
        ok_json(&serde_json::json!({ "notes": notes }))
    }

    #[tool(description = "メモ 1 枚の本文を読む。id は list_notes のもの。期限が過ぎて消えたメモは読めない。", annotations(read_only_hint = true))]
    async fn read_note(&self, Parameters(args): Parameters<IdArgs>) -> Result<CallToolResult, ErrorData> {
        let got = self.notes.store().get(system_now_ms(), &args.id);
        match got {
            Ok(n) => ok_json(&NoteBody {
                expires_at_ms: n.expires_at_ms(),
                id: n.id,
                title: n.title,
                language: n.language,
                created_at_ms: n.created_at_ms,
                content: n.content,
                form: n.form,
            }),
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "新しいメモを末尾のタブとして作る。利用者が開いているタブは切り替わらない。既存のメモは書き換えられない。\
                       保持期間 duration (既定 24h) が過ぎると消える。作ったメモの id・タイトル・期限 expires_at_ms を返す。",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false)
    )]
    async fn create_note(&self, Parameters(args): Parameters<CreateArgs>) -> Result<CallToolResult, ErrorData> {
        let duration_ms = args.duration.map_or(note::DEFAULT_DURATION_MS, DurationArg::ms);
        let made = self.notes.store().create_with_content(system_now_ms(), args.language.unwrap_or_default(), duration_ms, args.content);
        match made {
            Ok(n) => {
                self.notes.wake.notify_one();
                (self.on_added)(&n);
                ok_json(&Created { expires_at_ms: n.expires_at_ms(), id: n.id, title: n.title })
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "利用者に入力フォームを出す。JSON Schema (一番上は type: object) から欄を作ったフォームのタブが末尾に増える \
                       (利用者が開いているタブは切り替わらない)。利用者が書いて「完了」を押した答えは get_form_result(form_id) で受け取る。\
                       form_id と期限 expires_at_ms を返す。",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false)
    )]
    async fn ask_form(&self, Parameters(args): Parameters<AskFormArgs>) -> Result<CallToolResult, ErrorData> {
        let duration_ms = args.duration.map_or(note::DEFAULT_DURATION_MS, DurationArg::ms);
        let made = self.notes.store().create_form(system_now_ms(), &args.title, args.schema, duration_ms);
        match made {
            Ok(n) => {
                self.notes.wake.notify_one();
                (self.on_added)(&n);
                ok_json(&serde_json::json!({ "form_id": n.id, "expires_at_ms": n.expires_at_ms() }))
            }
            Err(e) => failure(&e),
        }
    }

    #[tool(
        description = "ask_form で出したフォームの答えを受け取る。status は pending (まだ) / submitted (完了 — answer に答えの JSON) / \
                       cancelled (利用者がやめた) / gone (閉じた・期限が過ぎた)。pending の間は wait_seconds (既定 50・最長 240) まで待ち、\
                       その間に完了・やめるが押されればすぐ返る。pending が返ったら、もう一度呼ぶ。",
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
        description = "アーカイブ (利用者がタブからしまったファイル) の一覧を新しい順に読む。name・タイトル title・言語 language・更新時刻 modified_ms・\
                       大きさ size_bytes を返す。query でタイトルを部分一致で絞れる。本文は read_archive で読む。",
        annotations(read_only_hint = true)
    )]
    async fn list_archives(&self, Parameters(args): Parameters<ArchiveQuery>) -> Result<CallToolResult, ErrorData> {
        let dir = match self.notes.archive_dir() {
            Ok(d) => d,
            Err(e) => return failure(&e),
        };
        let entries = match archive::list(&dir) {
            Ok(v) => v,
            Err(e) => return failure(&CommandError::io("アーカイブの一覧を読めません", &e)),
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
        description = "アーカイブ 1 つの本文を読む。name は list_archives のもの。ファイルは消えない (戻すのは利用者が画面で行う)。",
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
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for PugiTools {
    fn get_info(&self) -> rmcp::model::ServerConfig {
        rmcp::model::ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("pugillares", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }
}
