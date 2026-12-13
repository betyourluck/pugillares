//! 道具 11 (data_contract McpTools — spec 03 D1・D8・D9・spec 04 D5・spec 05 D7)。読むこと・探すこと・新しいタブ (メモ・フォーム) に書くこと・
//! メモ 1 枚の中の置き換え (画面のエディタを通す — 取り消しで戻る)・実行の頼み (利用者が確認の窓で承認したときだけ動く)。閉じない。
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

use super::{ReplaceRequest, RunRequested, Screen};
use crate::archive;
use crate::error::{CommandError, ErrorCode};
use regex::RegexBuilder;
use crate::note::{self, FormState, FormStatus, Language};
use crate::notes::Notes;
use crate::store::{self, system_now_ms};

/// AI への使い方 (serverInfo の instructions)
const INSTRUCTIONS: &str = "pugillares (時間が来ると消える書き捨てのエディタ) のメモを読み、新しいメモを作ります。\
メモはタブ 1 枚で、作成から保持期間 (1h / 6h / 12h / 24h / 3d / 7d) が過ぎると消えます。\
list_notes でタブの一覧、read_note で本文を読みます。利用者が打っている途中の文字 (300 ms 以内) はまだ届いていないことがあります。\
create_note は末尾に新しいタブを足します。そのタブに切り替わるか、印付きで増えるだけかは利用者の設定によります。\
grep_notes でメモとアーカイブを正規表現で探せます。replace_in_note はメモ 1 枚の中を正規表現で置き換えます (利用者は Ctrl+Z で戻せます)。メモを閉じる道具はありません。\
アーカイブ (利用者がタブからしまったファイル) は list_archives と read_archive で読むだけです。戻すのは利用者が画面で行います。\
利用者に決まった形の入力 (定型の項目・アンケート) を頼むときは ask_form に JSON Schema を渡します。フォームのタブが増え、\
利用者が書いて「完了」を押すと、get_form_result が答えの JSON を返します (呼ぶと既定で 50 秒まで完了を待ってから返ります。\
まだなら status が pending なので、もう一度呼びます)。フォームを出したことは利用者に伝えてください (設定によってはタブが切り替わりません)。\
Python・Lean のメモは run_note で実行を頼めます。利用者の画面に確認の窓が出て、利用者が「実行」を押したときだけ動きます \
(窓に出た本文そのものが動きます)。出力と終了コードが返ります。まだなら pending (承認待ち) か running なので get_run_result で続きを待ちます。";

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
struct RunNoteArgs {
    /// 実行するメモの id (Python・Lean のメモだけ)
    id: String,
    /// 終わるまで最長何秒待つか (0〜240。省くと 50)。承認待ち・実行中のまま過ぎたら pending・running が返る
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct RunResultArgs {
    /// run_note の request_id
    request_id: String,
    /// まだ終わっていないとき、最長何秒待つか (0〜240。省くと 50)
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ArchiveQuery {
    /// タイトルの部分一致で絞る (大文字小文字を問わない)。省くと全部
    #[serde(default)]
    query: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum GrepScope {
    /// 期限内のメモ
    Notes,
    /// アーカイブのファイル
    Archives,
    #[default]
    All,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GrepArgs {
    /// 正規表現 (Rust の regex の書き方。後ろ読み・後方参照は使えない)。1 行ずつ当てる
    pattern: String,
    /// 大文字小文字を区別しない。省くと false
    #[serde(default)]
    ignore_case: Option<bool>,
    /// 当たらない行を返す (grep -v)。省くと false
    #[serde(default)]
    invert: Option<bool>,
    /// 探す所。notes (メモ) / archives (アーカイブ) / all (省いたとき)
    #[serde(default)]
    scope: Option<GrepScope>,
    /// メモをこの id だけに絞る (list_notes の id)
    #[serde(default)]
    ids: Option<Vec<String>>,
    /// アーカイブをこの name だけに絞る (list_archives の name)
    #[serde(default)]
    names: Option<Vec<String>>,
    /// 返す行の上限 (1〜2000。省くと 200)。超えたら truncated が true
    #[serde(default)]
    max_results: Option<usize>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ReplaceArgs {
    /// list_notes の id
    id: String,
    /// 正規表現 (JavaScript の書き方)
    pattern: String,
    /// 置き換える文字 (JavaScript の書き方: $1・$<名前>・$& が使える)
    replacement: String,
    /// g (全部 — 省いたとき)・i (大小を区別しない)・m (^ $ を行ごと) の組。g が無ければ最初の 1 つだけ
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
    screen: Screen,
    tool_router: ToolRouter<Self>,
}

impl PugiTools {
    pub fn new(notes: Arc<Notes>, screen: Screen) -> Self {
        Self { notes, screen, tool_router: Self::tool_router() }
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
        description = "新しいメモを末尾のタブとして作る。タブへ切り替わるかは利用者の設定による。既存のメモの中の置き換えは replace_in_note で。\
                       保持期間 duration (既定 24h) が過ぎると消える。作ったメモの id・タイトル・期限 expires_at_ms を返す。",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false)
    )]
    async fn create_note(&self, Parameters(args): Parameters<CreateArgs>) -> Result<CallToolResult, ErrorData> {
        let duration_ms = args.duration.map_or(note::DEFAULT_DURATION_MS, DurationArg::ms);
        let made = self.notes.store().create_with_content(system_now_ms(), args.language.unwrap_or_default(), duration_ms, args.content);
        match made {
            Ok(n) => {
                self.notes.wake.notify_one();
                (self.screen.on_added)(&n);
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
                (self.screen.on_added)(&n);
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

    #[tool(
        description = "メモ (期限内のタブ) とアーカイブを正規表現で行ごとに探す (grep)。当たった行の source (note / archive)・id か name・\
                       タイトル title・行番号 line (1 から)・行 text (500 字まで) を返す。scope・ids・names で探す所を絞れる。\
                       ignore_case で大小を区別しない、invert で当たらない行。max_results (既定 200) を超えたら truncated が true。",
        annotations(read_only_hint = true)
    )]
    async fn grep_notes(&self, Parameters(args): Parameters<GrepArgs>) -> Result<CallToolResult, ErrorData> {
        let re = match RegexBuilder::new(&args.pattern).case_insensitive(args.ignore_case.unwrap_or(false)).size_limit(1 << 20).build() {
            Ok(r) => r,
            Err(e) => return failure(&CommandError::invalid(format!("正規表現が読めません: {e}"))),
        };
        let invert = args.invert.unwrap_or(false);
        let limit = args.max_results.unwrap_or(GREP_DEFAULT_RESULTS).clamp(1, GREP_MAX_RESULTS);
        let scope = args.scope.unwrap_or_default();
        let mut hits = Vec::new();
        let mut truncated = false;
        if scope != GrepScope::Archives {
            let notes = self.notes.store().list(system_now_ms());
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
                    Err(e) => return failure(&CommandError::io("アーカイブの一覧を読めません", &e)),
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
        description = "メモ 1 枚の中を正規表現で置き換える (sed s///)。書き方は JavaScript の正規表現と置き換え ($1・$<名前>・$&)。\
                       flags は g (全部 — 既定)・i・m の組。利用者の画面のエディタを通して入るので、打っている途中の文字にも当たり、\
                       利用者は Ctrl+Z 1 回で戻せる。置き換えた数 replaced を返す (0 なら書き換えない)。フォームのタブは書き換えられない。",
        annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false)
    )]
    async fn replace_in_note(&self, Parameters(args): Parameters<ReplaceArgs>) -> Result<CallToolResult, ErrorData> {
        let flags = args.flags.unwrap_or_else(|| "g".to_owned());
        if !valid_flags(&flags) {
            return failure(&CommandError::invalid(format!("flags は g・i・m の組です ({flags})")));
        }
        if args.pattern.is_empty() {
            return failure(&CommandError::invalid("pattern が空です"));
        }
        let note = match self.notes.store().get(system_now_ms(), &args.id) {
            Ok(n) => n,
            Err(e) => return failure(&e),
        };
        if note.form.is_some() {
            return failure(&CommandError::invalid("フォームのタブは書き換えられません"));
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
                return failure(&CommandError::new(ErrorCode::Unavailable, "画面が答えません (pugillares の窓が開いていないかもしれません)"));
            }
        };
        if let Some(e) = answer.get("error") {
            let code = e.get("code").and_then(|c| c.as_str()).unwrap_or("invalid_argument");
            let message = e.get("message").and_then(|m| m.as_str()).unwrap_or("置き換えられません");
            return Ok(CallToolResult::error(vec![ContentBlock::text(format!("{code}: {message}"))]));
        }
        let replaced = answer.get("replaced").and_then(serde_json::Value::as_u64).unwrap_or(0);
        ok_json(&serde_json::json!({ "id": args.id, "replaced": replaced }))
    }

    #[tool(
        description = "Python・Lean のメモを実行するよう利用者に頼む (spec 05 D7)。利用者の画面に確認の窓 (本文の全部) が出て、\
                       利用者が「実行」を押したときだけ、窓に出た本文が動く。出力は利用者の画面の右にも出る。\
                       返すのは request_id と status: pending (承認待ち) / running / done (stdout・stderr・exit_code・duration_ms・killed・\
                       truncated・error) / denied (利用者が断った) / gone (タブが閉じられた)。Lean の誤りと警告は stderr に '行:桁: error: …' の形。\
                       wait_seconds (既定 50・最長 240) まで終わるのを待つ。pending・running が返ったら get_run_result(request_id) で続きを待つ。",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = true)
    )]
    async fn run_note(&self, Parameters(args): Parameters<RunNoteArgs>) -> Result<CallToolResult, ErrorData> {
        let note = match self.notes.store().get(system_now_ms(), &args.id) {
            Ok(n) => n,
            Err(e) => return failure(&e),
        };
        if note.form.is_some() || !matches!(note.language, Language::Python | Language::Lean) {
            return failure(&CommandError::invalid("実行できるのは Python・Lean のメモだけです"));
        }
        let request_id = self.screen.runs.open(&note.id);
        (self.screen.on_run_request)(&RunRequested { request_id: request_id.clone(), id: note.id });
        self.wait_run(&request_id, args.wait_seconds).await
    }

    #[tool(
        description = "run_note で頼んだ実行の状態を読む。pending (承認待ち)・running の間は wait_seconds (既定 50・最長 240) まで待ち、\
                       終わればすぐ返る。running のときも途中までの stdout・stderr を返す。知らない request_id は gone。",
        annotations(read_only_hint = true)
    )]
    async fn get_run_result(&self, Parameters(args): Parameters<RunResultArgs>) -> Result<CallToolResult, ErrorData> {
        self.wait_run(&args.request_id, args.wait_seconds).await
    }
}

impl PugiTools {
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
