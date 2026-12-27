//! pugillares — 時間が来ると消える書き捨てのエディタ (spec 01)。
//!
//! メモは Rust 側の NoteStore に置き、期限切れを決めるのは Rust だけ (spec 01 D13)。画面はコマンドを呼ぶだけ。

mod archive;
mod bench;
mod error;
mod i18n;
mod links;
mod mcp;
mod note;
mod notes;
mod retention;
mod run;
mod store;
mod tray;

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_window_state::StateFlags;
use tokio::sync::Notify;

use crate::archive::{ArchiveEntry, ArchiveResult};
use crate::error::CommandError;
use crate::i18n::{UiLanguage, tr};
use crate::mcp::{ANSWER_TIMEOUT, AgentEntry, AgentList, Agents, Asks, McpHost, McpStatus, ReplaceRequest, RunRequested, RunRequests, Screen};
use crate::note::{Language, Note, USER};
use crate::notes::Notes;
use crate::store::{NoteStore, system_now_ms};

/// 見張りが眠る長さの上限。スリープからの復帰や時計の変更でずれても、この長さ以内に追いつく
const WATCH_MAX_SLEEP: Duration = Duration::from_secs(60);
/// 消せなかったメモが残っているときに、もう一度消しにいくまでの間
const WATCH_RETRY: Duration = Duration::from_secs(1);
/// 窓を隠したまま起動したとき、画面が出せと言わなくてもこの長さで必ず出す (Lorelei の SHOW_WINDOW_FALLBACK と同じ保険)
const SHOW_WINDOW_FALLBACK: Duration = Duration::from_secs(3);
/// 期限ちょうどに起きると壁時計の丸めで「まだ」と判定しうるので、少しだけ遅らせて起きる
const WATCH_MARGIN_MS: i64 = 5;

pub const EVENT_NOTES_EXPIRED: &str = "notes_expired";
/// MCP の create_note がメモを足した (spec 03 D1)
pub const EVENT_NOTE_ADDED: &str = "note_added";
/// MCP の待ち受けの状態が変わった (spec 03 D4)
pub const EVENT_MCP_STATUS: &str = "mcp_status";
/// MCP の replace_in_note が置き換えを頼んだ (spec 03 D9)
pub const EVENT_REPLACE_REQUESTED: &str = "replace_requested";
/// 実行の出力・終わり (spec 05 D3)
pub const EVENT_RUN_OUTPUT: &str = "run_output";
pub const EVENT_RUN_FINISHED: &str = "run_finished";
/// MCP の run_note (spec 05 D7)。画面は確認の窓を出す
pub const EVENT_RUN_REQUESTED: &str = "run_requested";
/// 宛先付きタブが承認待ちで作られた (spec 07 D3)。画面は確認の窓を出す
pub const EVENT_ADDRESSED_APPROVAL_REQUESTED: &str = "addressed_approval_requested";
/// data_contract events.addressed_changed (spec 07 — 既読を画面の札に)
pub const EVENT_ADDRESSED_CHANGED: &str = "addressed_changed";
/// data_contract events.addressed_rate_limited (spec 07 D20 — 往復の上限で断った)
pub const EVENT_ADDRESSED_RATE_LIMITED: &str = "addressed_rate_limited";

struct AppState {
    /// 画面のコマンドと MCP の道具が分け合う置き場 (spec 03 D2)
    notes: Arc<Notes>,
    mcp: tokio::sync::Mutex<McpHost>,
    /// MCP の道具が画面の答えを待っているもの (spec 03 D9)
    asks: Arc<Asks>,
    /// コードの実行 (spec 05)。同時に 1 つ
    runner: run::Runner,
    /// AI が頼んだ実行 (spec 05 D7)。MCP の道具と分け合う
    runs: Arc<RunRequests>,
    /// 宛先の ID と鍵 (spec 07 D7)。MCP の口と分け合う
    agents: Arc<Agents>,
}

#[derive(Clone, Serialize)]
struct ApprovalRequested {
    id: String,
}

#[derive(Clone, Serialize)]
struct RunOutput<'a> {
    run_id: &'a str,
    stream: run::Stream,
    text: &'a str,
}

#[derive(Serialize)]
struct RunStarted {
    run_id: String,
}

#[derive(Serialize)]
struct RuntimeVersion {
    version: String,
}

#[derive(Clone, Serialize)]
struct NoteAdded {
    note: Note,
}

#[derive(Clone, Serialize)]
struct NotesExpired {
    ids: Vec<String>,
}

#[derive(Serialize)]
struct ContentSaved {
    id: String,
    title: String,
}

// --- コマンド (data_contract commands) ---

#[tauri::command]
fn list_notes(state: State<'_, AppState>) -> Vec<Note> {
    // 入口と出口の時刻 (data_contract BenchHook.marks v27 — Mac で画面から呼んで返るまでが遅い内訳を分ける)
    bench::mark("list_notes_in");
    let notes = state.notes.store().list(system_now_ms());
    bench::mark("list_notes_out");
    notes
}

#[tauri::command]
fn create_note(state: State<'_, AppState>, language: Option<Language>, duration_ms: Option<i64>) -> Result<Note, CommandError> {
    let n = state.notes.store().create(system_now_ms(), language, duration_ms)?;
    state.notes.wake.notify_one();
    Ok(n)
}

#[tauri::command]
fn update_note_content(state: State<'_, AppState>, id: String, content: String) -> Result<ContentSaved, CommandError> {
    let n = state.notes.store().update_content(system_now_ms(), &id, content)?;
    Ok(ContentSaved { id, title: n.title })
}

#[tauri::command]
fn set_note_duration(state: State<'_, AppState>, id: String, duration_ms: i64) -> Result<Note, CommandError> {
    let n = state.notes.store().set_duration(system_now_ms(), &id, duration_ms)?;
    state.notes.wake.notify_one();
    Ok(n)
}

#[tauri::command]
fn set_note_language(state: State<'_, AppState>, id: String, language: Language) -> Result<Note, CommandError> {
    state.notes.store().set_language(system_now_ms(), &id, language)
}

#[tauri::command]
fn delete_note(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    state.notes.store().delete(&id)
}

#[tauri::command]
fn restore_note(state: State<'_, AppState>, note: Note) -> Result<Note, CommandError> {
    let n = state.notes.store().restore(system_now_ms(), note)?;
    state.notes.wake.notify_one();
    Ok(n)
}

#[tauri::command]
fn reorder_notes(state: State<'_, AppState>, ids: Vec<String>) -> Result<(), CommandError> {
    state.notes.store().reorder(system_now_ms(), &ids)
}

/// タブを固定する・外す (spec 01 D36)。並べ直した後の全部を返す
#[tauri::command]
fn set_note_pinned(state: State<'_, AppState>, id: String, pinned: bool) -> Result<Vec<Note>, CommandError> {
    let listed = state.notes.store().set_pinned(system_now_ms(), &id, pinned)?;
    // 期限なし (spec 01 D38) が付いた・外れたら、見張りの眠る長さが変わる
    state.notes.wake.notify_one();
    Ok(listed)
}

// --- 宛先付きタブ (spec 07) ---

/// 設定画面の MCP の所: ID の一覧と、送る前に確かめるか (D7・D9)。鍵は返さない
#[tauri::command]
fn list_agents(state: State<'_, AppState>) -> Result<AgentList, CommandError> {
    state.agents.list()
}

#[tauri::command]
fn create_agent(state: State<'_, AppState>, id: String, description: String) -> Result<AgentEntry, CommandError> {
    state.agents.create(system_now_ms(), &id, &description)
}

/// ID の ON・OFF (spec 07 D14)。タイトルバーのアイコンのダイアログが呼ぶ。次の要求から効く
#[tauri::command]
fn set_agent_enabled(state: State<'_, AppState>, id: String, enabled: bool) -> Result<AgentEntry, CommandError> {
    state.agents.set_enabled(&id, enabled)
}

/// 名前の無い鍵を ID に移す (D13)。画面が「この鍵を使っている AI は 1 つだけか」を聞いてから呼ぶ
#[tauri::command]
fn adopt_unnamed_key(state: State<'_, AppState>, id: String, description: String) -> Result<AgentEntry, CommandError> {
    state.agents.adopt_unnamed(system_now_ms(), &id, &description)
}

/// 名前の無い鍵を止める (D13)。次の要求から 401
#[tauri::command]
fn stop_unnamed_key(state: State<'_, AppState>) -> Result<(), CommandError> {
    state.agents.stop_unnamed()
}

/// ID を消す (D7)。その ID 宛てでまだ読まれていないタブはその場で消える。期限内の全部を返す
#[tauri::command]
fn retire_agent(state: State<'_, AppState>, id: String) -> Result<Vec<Note>, CommandError> {
    state.agents.retire(&id)?;
    let mut store = state.notes.store();
    store.remove_addressed_involving(&id);
    state.notes.wake.notify_one();
    Ok(store.list(system_now_ms()))
}

#[tauri::command]
async fn agent_connect_line(state: State<'_, AppState>, id: String) -> Result<String, CommandError> {
    state.mcp.lock().await.agent_connect_line(&id)
}

/// オフにしても承認待ちのタブはそのまま (D9)
#[tauri::command]
fn set_confirm_before_delivery(state: State<'_, AppState>, enabled: bool) -> Result<(), CommandError> {
    state.agents.set_confirm_before_delivery(enabled)
}

/// タブのメニューの「宛先を付けて送る…」(D11 の 1)。写しを宛先付きにして末尾に足す
#[tauri::command]
fn send_note_to_agent(state: State<'_, AppState>, id: String, to: String) -> Result<Note, CommandError> {
    if to == USER || !note::is_valid_agent_id(&to) || !state.agents.exists(&to)? {
        return Err(CommandError::invalid(tr(format!("宛先 {to} はありません"), format!("there is no recipient {to}"))));
    }
    let n = state.notes.store().send_copy(system_now_ms(), &id, &to)?;
    state.notes.wake.notify_one();
    Ok(n)
}

/// タブのメニューの「編集できる写しを開く」(spec 07 D25)。宛先付きタブの写しを宛先なしで末尾に足す
#[tauri::command]
fn copy_note(state: State<'_, AppState>, id: String, duration_ms: i64) -> Result<Note, CommandError> {
    let n = state.notes.store().copy_note(system_now_ms(), &id, duration_ms)?;
    state.notes.wake.notify_one();
    Ok(n)
}

/// 利用者宛てのタブを開いた (D11 の 3)
#[tauri::command]
fn mark_addressed_read(state: State<'_, AppState>, id: String) -> Result<Note, CommandError> {
    let n = state.notes.store().mark_user_read(system_now_ms(), &id)?;
    state.notes.wake.notify_one();
    Ok(n)
}

/// 確認の窓の「送る」(D3)
#[tauri::command]
fn approve_addressed_note(state: State<'_, AppState>, id: String) -> Result<Note, CommandError> {
    state.notes.store().approve_addressed(system_now_ms(), &id)
}

/// 確認の窓の「断る」(D9)。タブは残る
#[tauri::command]
fn reject_addressed_note(state: State<'_, AppState>, id: String) -> Result<Note, CommandError> {
    state.notes.store().reject_addressed(system_now_ms(), &id)
}

/// 期限についての設定 (spec 01 D38)。設定画面が開いたときに読む
#[tauri::command]
fn retention_settings(app: tauri::AppHandle) -> Result<retention::RetentionSettings, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    retention::load(&retention::settings_path(&data))
}

/// 固定で期限なし (spec 01 D38)。retention.json に書けてから、固定中のタブを揃える。期限内の全部を返す
#[tauri::command]
fn set_pinned_no_expiry(app: tauri::AppHandle, state: State<'_, AppState>, enabled: bool) -> Result<Vec<Note>, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    retention::save(&retention::settings_path(&data), retention::RetentionSettings { pinned_no_expiry: enabled })?;
    let listed = state.notes.store().set_pinned_no_expiry(system_now_ms(), enabled)?;
    state.notes.wake.notify_one();
    Ok(listed)
}

/// AI に読ませない印を付ける・外す (spec 03 D10)
#[tauri::command]
fn set_note_hidden_from_ai(state: State<'_, AppState>, id: String, hidden: bool) -> Result<Note, CommandError> {
    state.notes.store().set_hidden_from_ai(system_now_ms(), &id, hidden)
}

#[tauri::command]
fn archive_note(state: State<'_, AppState>, id: String) -> Result<ArchiveResult, CommandError> {
    let dir = state.notes.archive_dir()?;
    let r = state.notes.store().archive(system_now_ms(), &id, &dir, &chrono::Local)?;
    state.notes.wake.notify_one();
    Ok(r)
}

/// 書き出し (spec 01 D38 の 3 回目 — data_contract Export)。保存の窓は Rust が開き、パスは画面に渡さない (名前だけ返す)。
/// 窓を待つ間メインスレッドを止めないよう async のコマンドにする (同期のコマンドはメインスレッドで動き、blocking の窓が固まる)
#[tauri::command]
async fn export_note(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Option<String>, CommandError> {
    let (title, language, content) = state.notes.store().export_body(system_now_ms(), &id)?;
    let ext = archive::extension(language);
    let mut dialog = app.dialog().file().set_file_name(archive::export_file_name(&title, language)).add_filter(ext, &[ext]);
    // Mac の保存の窓は種類で拡張子を決めるので、「すべてのファイル」は Windows だけ
    if cfg!(windows) {
        dialog = dialog.add_filter(tr("すべてのファイル", "All files").current(), &["*"]);
    }
    if let Some(w) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&w);
    }
    let Some(picked) = dialog.blocking_save_file() else { return Ok(None) };
    let path = picked.into_path().map_err(|e| CommandError::invalid(tr(format!("書き出す先が分かりません: {e}"), format!("couldn't tell where to export: {e}"))))?;
    archive::write_durable(&path, content.as_bytes()).map_err(|e| CommandError::io(tr("書き出せません", "couldn't export the note"), &e))?;
    Ok(Some(path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()))
}

/// 落としたファイルの写しを新しいタブにする (spec 01 D38 の 3 回目 — data_contract DroppedFile)。読むのは画面 (パスは来ない)
#[tauri::command]
fn open_dropped_file(state: State<'_, AppState>, name: String, content: String, duration_ms: i64) -> Result<Note, CommandError> {
    let n = state.notes.store().open_dropped(system_now_ms(), &name, content, duration_ms)?;
    state.notes.wake.notify_one();
    Ok(n)
}

#[tauri::command]
fn list_archives(state: State<'_, AppState>) -> Result<Vec<ArchiveEntry>, CommandError> {
    let dir = state.notes.archive_dir()?;
    archive::list(&dir).map_err(|e| CommandError::io(tr("アーカイブの一覧を読めません", "couldn't list the archives"), &e))
}

#[tauri::command]
fn restore_archive(state: State<'_, AppState>, name: String, duration_ms: i64) -> Result<Note, CommandError> {
    let dir = state.notes.archive_dir()?;
    let n = state.notes.store().restore_archive(system_now_ms(), &dir, &name, duration_ms)?;
    state.notes.wake.notify_one();
    Ok(n)
}

#[tauri::command]
fn open_archive_folder(state: State<'_, AppState>) -> Result<String, CommandError> {
    let dir = state.notes.archive_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| CommandError::io(tr("アーカイブのフォルダを作れません", "couldn't create the archive folder"), &e))?;
    archive::open_in_file_manager(&dir).map_err(|e| CommandError::io(tr("フォルダを開けません", "couldn't open the folder"), &e))?;
    Ok(dir.to_string_lossy().into_owned())
}

/// プレビューで押したリンクを既定のブラウザで開く (spec 01 D40)
#[tauri::command]
fn open_url(url: String) -> Result<(), CommandError> {
    let url = links::checked(&url)
        .ok_or_else(|| CommandError::invalid(tr("開けるのは http・https のリンクだけです", "only http and https links can be opened")))?;
    links::open(&url).map_err(|e| CommandError::io(tr("ブラウザを起こせません", "couldn't start the browser"), &e))
}

#[tauri::command]
fn submit_form(state: State<'_, AppState>, id: String, answer: serde_json::Value) -> Result<Note, CommandError> {
    state.notes.store().submit_form(system_now_ms(), &id, answer)
}

#[tauri::command]
fn cancel_form(state: State<'_, AppState>, id: String) -> Result<Note, CommandError> {
    state.notes.store().cancel_form(system_now_ms(), &id)
}

/// 本文を一時ファイルに書いて起こす (spec 05 D2・D4)。道は run.json にだけある (画面からは渡さない)
#[tauri::command]
///
/// request_id は AI の頼み (MCP の run_note) を承認して起こすとき (spec 05 D7)。出力と終わりをその頼みにも貯める
fn run_code(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    language: Language,
    content: String,
    request_id: Option<String>,
) -> Result<RunStarted, CommandError> {
    if let Some(rid) = &request_id
        && !state.runs.started(rid)
    {
        return Err(CommandError::invalid(tr("この頼みはもう承認できません (断った・終わった・AI の側で忘れた)", "this request can no longer be approved (declined, finished, or forgotten by the AI)")));
    }
    let started = start_run(&app, &state, &id, language, &content, request_id.clone());
    if let (Err(e), Some(rid)) = (&started, &request_id) {
        state.runs.failed(rid, e.message.current());
    }
    started
}

fn start_run(
    app: &tauri::AppHandle,
    state: &AppState,
    id: &str,
    language: Language,
    content: &str,
    request_id: Option<String>,
) -> Result<RunStarted, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    let cache = app.path().app_cache_dir().map_err(|e| CommandError::invalid(tr(format!("一時のフォルダが引けません: {e}"), format!("couldn't find the temporary folder: {e}"))))?;
    let settings = run::load_settings(&run::settings_path(&data))?;
    // 先に言語を確かめる (Python・Lean でなければファイルも書かない)
    run::plan(&settings, language, std::path::Path::new(""))?;
    let file = run::write_source(&cache.join("run"), id, language, content)?;
    let plan = run::plan(&settings, language, &file)?;
    let (out_to, done_to) = (app.clone(), app.clone());
    let (out_req, done_req) = (request_id.clone(), request_id);
    let (out_runs, done_runs) = (state.runs.clone(), state.runs.clone());
    let sinks = run::Sinks {
        on_output: Arc::new(move |run_id: &str, stream: run::Stream, text: &str| {
            if let Some(rid) = &out_req {
                out_runs.output(rid, stream, text);
            }
            let _ = out_to.emit(EVENT_RUN_OUTPUT, RunOutput { run_id, stream, text });
        }),
        on_finished: Arc::new(move |r: &run::RunResult| {
            if let Some(rid) = &done_req {
                done_runs.finished(rid, r);
            }
            let _ = done_to.emit(EVENT_RUN_FINISHED, r.clone());
        }),
    };
    state.runner.start(id, plan, sinks).map(|run_id| RunStarted { run_id })
}

/// 確認の窓で断った・閉じた (spec 05 D7)。gone はタブが閉じられていた
#[tauri::command]
fn deny_run_request(state: State<'_, AppState>, request_id: String, gone: Option<bool>) {
    state.runs.deny(&request_id, gone.unwrap_or(false));
}

#[tauri::command]
fn stop_run(state: State<'_, AppState>, run_id: String) {
    state.runner.stop(&run_id);
}

#[tauri::command]
fn run_settings(app: tauri::AppHandle) -> Result<run::RunSettings, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    run::load_settings(&run::settings_path(&data))
}

#[tauri::command]
fn set_run_settings(app: tauri::AppHandle, settings: run::RunSettings) -> Result<run::RunSettings, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    run::save_settings(&run::settings_path(&data), settings)
}

/// 設定画面の「確かめる」(spec 05 D5)。'{道} --version' の 1 行目
#[tauri::command]
async fn check_runtime(app: tauri::AppHandle, kind: String) -> Result<RuntimeVersion, CommandError> {
    let data = app.path().app_data_dir().map_err(|e| CommandError::invalid(tr(format!("設定のフォルダが引けません: {e}"), format!("couldn't find the settings folder: {e}"))))?;
    let s = run::load_settings(&run::settings_path(&data))?;
    let program = match kind.as_str() {
        "python" => s.python,
        "lean" => s.lean,
        "lake" => s.lake,
        _ => return Err(CommandError::invalid(tr(format!("知らない種類です ({kind})"), format!("unknown kind ({kind})")))),
    };
    let task = tauri::async_runtime::spawn_blocking(move || run::version_of(&program));
    match tokio::time::timeout(Duration::from_secs(30), task).await {
        Ok(Ok(r)) => r.map(|version| RuntimeVersion { version }),
        _ => Err(CommandError::invalid(tr("30 秒待っても答えがありません", "no answer after waiting 30 seconds"))),
    }
}

/// replace_requested への画面の答え (spec 03 D9)。知らない request_id (待ちすぎて捨てた) は黙って捨てる
#[tauri::command]
fn answer_replace(state: State<'_, AppState>, request_id: String, result: serde_json::Value) {
    state.asks.answer(&request_id, result);
}

/// 表示の言語 (spec 06 D4)。画面は起動時 (window_ready の前) と切り替えたときに呼ぶ
#[tauri::command]
fn set_ui_language(app: AppHandle, lang: UiLanguage) {
    i18n::set(lang);
    tray::relabel(&app);
}

#[tauri::command]
async fn mcp_status(state: State<'_, AppState>) -> Result<McpStatus, CommandError> {
    Ok(state.mcp.lock().await.status())
}

#[tauri::command]
async fn set_mcp_enabled(state: State<'_, AppState>, enabled: bool) -> Result<McpStatus, CommandError> {
    state.mcp.lock().await.set_enabled(enabled).await
}

#[tauri::command]
async fn set_mcp_port(state: State<'_, AppState>, port: u16) -> Result<McpStatus, CommandError> {
    state.mcp.lock().await.set_port(port).await
}


// --- 期限切れの見張り ---

/// 次に起きるまでの長さ。いちばん近い期限まで (少し遅らせて)、ただし長くても WATCH_MAX_SLEEP。
/// 期限がもう過ぎている (消せずに残っている) なら WATCH_RETRY 後にもう一度
fn watch_sleep(next_expiry_ms: Option<i64>, now_ms: i64) -> Duration {
    match next_expiry_ms {
        None => WATCH_MAX_SLEEP,
        Some(t) if t <= now_ms => WATCH_RETRY,
        Some(t) => {
            let ms = (t - now_ms + WATCH_MARGIN_MS) as u64;
            Duration::from_millis(ms).min(WATCH_MAX_SLEEP)
        }
    }
}

async fn watch_expiry(app: tauri::AppHandle, wake: Arc<Notify>) {
    loop {
        let (gone, next) = {
            let state = app.state::<AppState>();
            let mut store = state.notes.store();
            let gone = store.sweep(system_now_ms());
            (gone, store.next_expiry_ms())
        };
        // 送れなくても握りつぶさない: 画面に届かなくても次の list_notes で消えているが、届かなかったことは残す
        if !gone.is_empty()
            && let Err(e) = app.emit(EVENT_NOTES_EXPIRED, NotesExpired { ids: gone })
        {
            eprintln!("pugillares: notes_expired を送れません: {e}");
        }
        let d = watch_sleep(next, system_now_ms());
        tokio::select! {
            _ = tokio::time::sleep(d) => {}
            _ = wake.notified() => {}
        }
    }
}

// --- 組み立て ---

/// generate_context! はここ 1 か所でだけ展開する (Lorelei #35: 複数回の展開は macOS でだけビルドが落ちる)
fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

/// 窓について覚えて次の起動で戻すもの。
/// - VISIBLE を含めると、保存時に見えていた窓を復元の時点で出してしまい、「画面ができてから出す」が効かない (2026-12-10 計測で確かめた)
/// - DECORATIONS を含めると、OS の枠の有無まで前回の値で上書きし、tauri.conf.json の `decorations: false` が効かない
///   (spec 01 D19。枠ありの版で閉じた窓が、枠なしの版でも枠ありで戻った — failures #10)
fn window_state_flags() -> StateFlags {
    StateFlags::all() - StateFlags::VISIBLE - StateFlags::DECORATIONS
}

/// 主窓を作る。tauri.conf.json の main は create: false で、ここで作る。
/// サインインで起動したときは隠したまま作る (spec 01 D25)。設定から作ると見える窓が先に出て、隠すまで約 0.5 秒見えていた (2026-12-12 計測)。
/// 計測用の設定 (bench/app-startup/conf/hidden.json) が窓を作る形で上書きしたときは、もうあるので作らない
fn create_main_window(app: &tauri::AppHandle, hidden: bool) -> tauri::Result<()> {
    if app.get_webview_window("main").is_some() {
        return Ok(());
    }
    let Some(conf) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else {
        return Ok(());
    };
    let visible = conf.visible && !hidden;
    tauri::WebviewWindowBuilder::from_config(app, &conf)?.visible(visible).build()?;
    Ok(())
}

pub fn run() {
    bench::mark_main();
    tauri::Builder::default()
        // 1 つだけ動かす。2 つ目は既存の窓を前に出して終わる。最初に登録する (spec 01 D12)
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(window_state_flags()).build())
        // サインインで起動 (spec 01 D25)。登録する起動には --autostart を付け、その起動は窓を出さずトレイで待つ
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().args([tray::AUTOSTART_ARG]).build())
        .manage(tray::Launch::new(tray::launched_by_autostart(std::env::args())))
        .setup(|app| {
            bench::mark("setup_start");
            create_main_window(app.handle(), app.state::<tray::Launch>().hidden)?;
            bench::mark("window_built");
            // トレイの絵は画面ができてから作る (window_ready)。画面が来なくても、窓を出す保険と同じ頃には作る
            tray::build_tray_later(app.handle(), SHOW_WINDOW_FALLBACK);
            let dir = app.path().app_data_dir()?.join("notes");
            let (mut store, report) = NoteStore::open(dir)?;
            // 固定で期限なし (spec 01 D38)。sweep より先に入れる (メモの no_expiry は既にファイルにあるので、ここではメモを書き換えない)
            store.use_pinned_no_expiry(retention::load_or_default(&retention::settings_path(&app.path().app_data_dir()?)).pinned_no_expiry);
            for p in &report.broken {
                eprintln!("pugillares: 読めないメモを脇に置きました: {}", p.display());
            }
            // 起動時: 期限切れを消してから画面に渡す
            store.sweep(system_now_ms());
            // ドキュメントのフォルダの場所を引くだけ (作るのはアーカイブの時 — spec 02 D1)
            let archive_dir = app.path().document_dir().ok().map(|d| d.join(archive::ARCHIVE_DIR_NAME));
            let notes = Arc::new(Notes::new(store, archive_dir));
            let added_to = app.handle().clone();
            let replace_to = app.handle().clone();
            let run_to = app.handle().clone();
            let runs = Arc::new(RunRequests::default());
            let status_to = app.handle().clone();
            let asks = Arc::new(Asks::default());
            let approval_to = app.handle().clone();
            let changed_to = app.handle().clone();
            let limited_to = app.handle().clone();
            let agents = Arc::new(Agents::load(app.path().app_data_dir()?));
            let screen = Screen {
                on_added: Arc::new(move |n: &Note| {
                    if let Err(e) = added_to.emit(EVENT_NOTE_ADDED, NoteAdded { note: n.clone() }) {
                        eprintln!("pugillares: note_added を送れません: {e}");
                    }
                }),
                on_replace: Arc::new(move |r: &ReplaceRequest| {
                    // 送れなければ答えが来ないので、道具は待ちの後に unavailable を返す
                    if let Err(e) = replace_to.emit(EVENT_REPLACE_REQUESTED, r.clone()) {
                        eprintln!("pugillares: replace_requested を送れません: {e}");
                    }
                }),
                asks: asks.clone(),
                answer_timeout: ANSWER_TIMEOUT,
                runs: runs.clone(),
                on_run_request: Arc::new(move |r: &RunRequested| {
                    if let Err(e) = run_to.emit(EVENT_RUN_REQUESTED, r.clone()) {
                        eprintln!("pugillares: run_requested を送れません: {e}");
                    }
                    // 確認の窓を見てもらうため、窓を前に出す (タブは切り替えない — spec 05 D7・D10)
                    tray::show_main(&run_to);
                }),
                on_approval: Arc::new(move |n: &Note| {
                    if let Err(e) = approval_to.emit(EVENT_ADDRESSED_APPROVAL_REQUESTED, ApprovalRequested { id: n.id.clone() }) {
                        eprintln!("pugillares: addressed_approval_requested を送れません: {e}");
                    }
                    // 確認の窓だけは前に出す (spec 07 D1 の例外 — D3)
                    tray::show_main(&approval_to);
                }),
                on_changed: Arc::new(move |n: &Note| {
                    if let Err(e) = changed_to.emit(EVENT_ADDRESSED_CHANGED, n.clone()) {
                        eprintln!("pugillares: addressed_changed を送れません: {e}");
                    }
                }),
                on_rate_limited: Arc::new(move |r: &mcp::RateLimited| {
                    if let Err(e) = limited_to.emit(EVENT_ADDRESSED_RATE_LIMITED, r.clone()) {
                        eprintln!("pugillares: addressed_rate_limited を送れません: {e}");
                    }
                }),
                rate_notices: Arc::new(mcp::RateNotices::default()),
            };
            let host = McpHost::new(
                app.path().app_data_dir()?,
                notes.clone(),
                agents.clone(),
                screen,
                Arc::new(move |st: &McpStatus| {
                    let _ = status_to.emit(EVENT_MCP_STATUS, st.clone());
                }),
            );
            app.manage(AppState { notes: notes.clone(), mcp: tokio::sync::Mutex::new(host), asks, runner: run::Runner::default(), runs, agents });
            tauri::async_runtime::spawn(watch_expiry(app.handle().clone(), notes.wake.clone()));
            // MCP の待ち受けは窓を出す道筋を待たせない (spec 03 D5)。開けなくても起動は続ける (D3)
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                handle.state::<AppState>().mcp.lock().await.apply().await;
            });
            let hidden = app.state::<tray::Launch>().hidden;
            if let (Some(w), false) = (app.get_webview_window("main"), hidden) {
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(SHOW_WINDOW_FALLBACK).await;
                    if !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                    }
                });
            }
            bench::mark("setup_end");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_notes,
            create_note,
            update_note_content,
            set_note_duration,
            set_note_language,
            delete_note,
            restore_note,
            reorder_notes,
            set_note_pinned,
            set_note_hidden_from_ai,
            retention_settings,
            set_pinned_no_expiry,
            archive_note,
            export_note,
            open_dropped_file,
            copy_note,
            list_archives,
            restore_archive,
            open_archive_folder,
            open_url,
            submit_form,
            cancel_form,
            mcp_status,
            answer_replace,
            run_code,
            stop_run,
            deny_run_request,
            run_settings,
            set_run_settings,
            check_runtime,
            set_mcp_enabled,
            set_mcp_port,
            list_agents,
            create_agent,
            set_agent_enabled,
            adopt_unnamed_key,
            stop_unnamed_key,
            retire_agent,
            agent_connect_line,
            set_confirm_before_delivery,
            send_note_to_agent,
            mark_addressed_read,
            approve_addressed_note,
            reject_addressed_note,
            set_ui_language,
            tray::window_ready,
            tray::quit_app,
            tray::raise_window,
            tray::autostart_status,
            tray::set_autostart,
            bench::bench_ready,
        ])
        .run(context())
        .expect("pugillares を起動できません");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_state_does_not_restore_os_decorations_or_visibility() {
        // 枠の有無は tauri.conf.json が決める (spec 01 D19)。覚えると、前に枠ありで閉じた窓が枠ありで戻る (failures #10)
        let flags = window_state_flags();
        assert!(!flags.contains(StateFlags::DECORATIONS));
        assert!(!flags.contains(StateFlags::VISIBLE));
        assert!(flags.contains(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED));
    }

    #[test]
    fn every_platform_config_leaves_main_window_to_create_main_window() {
        // OS ごとの設定 (tauri.macos.conf.json など) は windows の配列を丸ごと置き換える。そこで create: false が抜けると、
        // 設定から見える窓が先にでき、サインインで起動したときに隠したまま作る形 (spec 01 D25) が効かない
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut checked = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            if !(name.starts_with("tauri.") && name.ends_with(".conf.json")) {
                continue;
            }
            let conf: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(&name)).unwrap()).unwrap();
            let Some(windows) = conf.pointer("/app/windows").and_then(|w| w.as_array()) else { continue };
            let main = windows.iter().find(|w| w["label"] == "main").unwrap_or_else(|| panic!("{name}: main の窓が無い"));
            assert_eq!(main["create"], serde_json::json!(false), "{name}: main は create: false (create_main_window が作る)");
            checked.push(name);
        }
        assert!(checked.contains(&"tauri.conf.json".to_owned()) && checked.contains(&"tauri.macos.conf.json".to_owned()), "{checked:?}");
    }

    #[test]
    fn watcher_sleeps_until_nearest_expiry_but_not_longer_than_cap() {
        assert_eq!(watch_sleep(None, 0), WATCH_MAX_SLEEP);
        assert_eq!(watch_sleep(Some(10_000), 0), Duration::from_millis(10_005));
        assert_eq!(watch_sleep(Some(3_600_000), 0), WATCH_MAX_SLEEP);
        assert_eq!(watch_sleep(Some(5), 5), WATCH_RETRY);
        assert_eq!(watch_sleep(Some(0), 5), WATCH_RETRY);
    }
}
