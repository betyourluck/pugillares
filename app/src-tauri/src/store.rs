//! メモの置き場 (data_contract NoteStore — spec 01 D13)。
//!
//! `{dir}/<id>.json` に 1 メモ 1 ファイル。書き込みは同じフォルダの一時ファイルに書いてから rename で置き換える。
//! 時刻は引数 `now_ms` で受け取り、壁時計を自分では読まない (テストが壁時計に頼らないため)。
//! プロセスは 1 つだけ動く前提 (single-instance) なので、起動時に全部読んでメモリに持ち、書くたびにファイルへ写す。

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::archive::{self, ArchiveResult};
use crate::error::{CommandError, ErrorCode};
use crate::i18n::tr;
use crate::note::{self, Addressed, DeliveryState, FormState, FormStatus, Language, NOTE_FILE_VERSION, Note, Outcome, USER};

const BROKEN_SUFFIX: &str = ".json.broken";

#[derive(Debug, Default, PartialEq, Eq)]
pub struct OpenReport {
    /// 読めずに `<id>.json.broken` へ脇に置いたファイル
    pub broken: Vec<PathBuf>,
    /// 前回の書き込みの途中で残った一時ファイルを消した数
    pub removed_tmp: usize,
}

/// 宛先付きタブを作るときの宛先 (spec 07)。to・from が実在の ID かは呼ぶ側 (Agents) が確かめる
#[derive(Debug, Clone)]
pub struct NewAddressed {
    pub to: String,
    pub from: String,
    pub state: DeliveryState,
    /// 返信の元のタブ (D12)。元が from 宛てで、to が元の送り手でなければ断る
    pub in_reply_to: Option<String>,
    /// 返信の結果の状態 (D24)。返信した AI の申告。in_reply_to が無ければ断る
    pub outcome: Option<Outcome>,
}

/// 往復の上限 (spec 07 D20)。送り手の ID ごとに、直近 1 時間に作れる宛先付きタブの数
pub const ADDRESSED_PER_HOUR: usize = 30;
const ADDRESSED_RATE_WINDOW_MS: i64 = 3_600_000;

pub struct NoteStore {
    dir: PathBuf,
    notes: HashMap<String, Note>,
    /// 固定したタブを期限なしにする (data_contract RetentionSettings — spec 01 D38)。ファイル (retention.json) は呼ぶ側が持つ
    pinned_no_expiry: bool,
}

impl NoteStore {
    /// フォルダを (無ければ作って) 読む。期限切れはここでは消さない — 呼ぶ側が続けて `sweep` する。
    pub fn open(dir: impl Into<PathBuf>) -> Result<(Self, OpenReport), CommandError> {
        let dir = dir.into();
        std::fs::create_dir_all(&dir).map_err(|e| CommandError::io(tr("メモのフォルダを作れません", "couldn't create the notes folder"), &e))?;
        let mut notes = HashMap::new();
        let mut report = OpenReport::default();
        let entries = std::fs::read_dir(&dir).map_err(|e| CommandError::io(tr("メモのフォルダを読めません", "couldn't read the notes folder"), &e))?;
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else { continue };
            if name.starts_with('.') && name.contains(".tmp.") {
                if std::fs::remove_file(&path).is_ok() {
                    report.removed_tmp += 1;
                }
                continue;
            }
            let Some(stem) = name.strip_suffix(".json") else { continue };
            if !note::is_valid_id(stem) {
                continue; // 知らないファイルには触らない
            }
            match read_note(&path) {
                Ok(n) if n.id == stem && n.v == NOTE_FILE_VERSION => {
                    notes.insert(n.id.clone(), n);
                }
                // 新しい版のアプリが書いたファイルは、壊れていると見なさずに残す (古い版で開いても消さない)
                Ok(n) if n.v > NOTE_FILE_VERSION => {}
                _ => {
                    let to = dir.join(format!("{stem}{BROKEN_SUFFIX}"));
                    if std::fs::rename(&path, &to).is_ok() {
                        report.broken.push(to);
                    }
                }
            }
        }
        Ok((Self { dir, notes, pinned_no_expiry: false }, report))
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// 期限内のメモを order 順に
    pub fn list(&self, now_ms: i64) -> Vec<Note> {
        let mut v: Vec<Note> = self.notes.values().filter(|n| !n.is_expired(now_ms)).cloned().collect();
        v.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.created_at_ms.cmp(&b.created_at_ms)));
        v
    }

    /// いちばん近い期限 (期限切れが残っていればそれも含む)。期限なしのメモは数えない
    pub fn next_expiry_ms(&self) -> Option<i64> {
        self.notes.values().filter_map(Note::expires_at_ms).min()
    }

    /// 起動時に retention.json の値を入れる。メモは書き換えない (揃えるのは設定を変えたときだけ — set_pinned_no_expiry)
    pub fn use_pinned_no_expiry(&mut self, on: bool) {
        self.pinned_no_expiry = on;
    }

    /// 設定を変えて、固定中のタブを揃える (spec 01 D38)。オンなら固定中は全部期限なし、
    /// オフなら期限なしだったタブは今から数え直す (作成時刻から数えると、古い固定のタブがまとめて消える — 利用者が選んだ)。
    /// 返すのは期限内の全部
    pub fn set_pinned_no_expiry(&mut self, now_ms: i64, on: bool) -> Result<Vec<Note>, CommandError> {
        self.pinned_no_expiry = on;
        for n in self.list(now_ms) {
            let mut m = n.clone();
            settle_expiry(&mut m, on, now_ms);
            if m != n {
                self.put(m)?;
            }
        }
        Ok(self.list(now_ms))
    }

    /// 期限切れを消して、その id を返す。脇に置いた壊れたファイルも、最長の保持期間を過ぎたら消す。
    /// ファイルを消せなかったメモはメモリに残し、次の sweep でもう一度消す (list には出ない)。
    pub fn sweep(&mut self, now_ms: i64) -> Vec<String> {
        let expired: Vec<String> =
            self.notes.values().filter(|n| n.is_expired(now_ms)).map(|n| n.id.clone()).collect();
        let mut done = Vec::new();
        for id in expired {
            match remove_if_exists(&self.note_path(&id)) {
                Ok(()) => {
                    self.notes.remove(&id);
                    done.push(id);
                }
                Err(_) => done.push(id),
            }
        }
        self.sweep_broken(now_ms);
        done.sort();
        done
    }

    pub fn create(&mut self, now_ms: i64, language: Option<Language>, duration_ms: Option<i64>) -> Result<Note, CommandError> {
        self.append(now_ms, language.unwrap_or_default(), duration_ms.unwrap_or(note::DEFAULT_DURATION_MS), String::new())
    }

    /// 本文の入ったメモを末尾に足す (spec 03 D1 — MCP の create_note)。本文が空白だけ・大きすぎるなら断る
    pub fn create_with_content(&mut self, now_ms: i64, language: Language, duration_ms: i64, content: String) -> Result<Note, CommandError> {
        if content.trim().is_empty() {
            return Err(CommandError::invalid(tr("本文が空のメモは作りません", "won't create a note with empty content")));
        }
        if content.len() > note::CONTENT_LIMIT_BYTES {
            return Err(CommandError::invalid(tr(
                format!("本文が {} MB を超えています", note::CONTENT_LIMIT_BYTES / 1024 / 1024),
                format!("the content exceeds {} MB", note::CONTENT_LIMIT_BYTES / 1024 / 1024),
            )));
        }
        self.append(now_ms, language, duration_ms, content)
    }

    /// フォームのタブを末尾に足す (spec 04 D1・D4 — MCP の ask_form)。本文は Schema を整形した JSON、言語は json
    pub fn create_form(&mut self, now_ms: i64, title: &str, schema: serde_json::Value, duration_ms: i64) -> Result<Note, CommandError> {
        check_duration(duration_ms)?;
        let title = title.trim();
        if title.is_empty() || title.chars().count() > note::FORM_TITLE_MAX_CHARS {
            return Err(CommandError::invalid(tr(
                format!("題は 1〜{} 字にしてください", note::FORM_TITLE_MAX_CHARS),
                format!("the title must be 1 to {} characters", note::FORM_TITLE_MAX_CHARS),
            )));
        }
        if schema.get("type").and_then(|t| t.as_str()) != Some("object") {
            return Err(CommandError::invalid(tr(
                "schema は一番上が type: \"object\" の JSON Schema にしてください",
                "schema must be a JSON Schema whose top level is type: \"object\"",
            )));
        }
        let content = serde_json::to_string_pretty(&schema).expect("JSON の値は文字にできる");
        if content.len() > note::FORM_SCHEMA_LIMIT_BYTES {
            return Err(CommandError::invalid(tr(
                format!("schema が {} KB を超えています", note::FORM_SCHEMA_LIMIT_BYTES / 1024),
                format!("schema exceeds {} KB", note::FORM_SCHEMA_LIMIT_BYTES / 1024),
            )));
        }
        let mut n = self.append(now_ms, Language::Json, duration_ms, content)?;
        n.title = note::short_title(title);
        n.form = Some(FormState { title: title.to_string(), schema, status: FormStatus::Pending, answer: None, answered_at_ms: None });
        self.put(n.clone())?;
        Ok(n)
    }

    /// 完了 (spec 04 D1 の 3)。pending のフォームだけ。Schema どおりかは画面が確かめた (D3)。ここは形と大きさだけ
    pub fn submit_form(&mut self, now_ms: i64, id: &str, answer: serde_json::Value) -> Result<Note, CommandError> {
        if !answer.is_object() {
            return Err(CommandError::invalid(tr("答えは JSON のオブジェクトにしてください", "the answer must be a JSON object")));
        }
        let size = serde_json::to_vec(&answer).map(|v| v.len()).unwrap_or(usize::MAX);
        if size > note::FORM_ANSWER_LIMIT_BYTES {
            return Err(CommandError::invalid(tr(
                format!("答えが {} MB を超えています", note::FORM_ANSWER_LIMIT_BYTES / 1024 / 1024),
                format!("the answer exceeds {} MB", note::FORM_ANSWER_LIMIT_BYTES / 1024 / 1024),
            )));
        }
        self.answer_form(now_ms, id, FormStatus::Submitted, Some(answer))
    }

    /// やめる (spec 04 D1 の 3)。pending のフォームだけ
    pub fn cancel_form(&mut self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        self.answer_form(now_ms, id, FormStatus::Cancelled, None)
    }

    fn answer_form(&mut self, now_ms: i64, id: &str, status: FormStatus, answer: Option<serde_json::Value>) -> Result<Note, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        let form = n.form.as_mut().ok_or_else(|| CommandError::invalid(tr("フォームのタブではありません", "not a form tab")))?;
        if form.status != FormStatus::Pending {
            return Err(CommandError::invalid(tr("このフォームはもう送ってあります", "this form has already been sent")));
        }
        form.status = status;
        form.answer = answer;
        form.answered_at_ms = Some(now_ms);
        self.put(n.clone())?;
        Ok(n)
    }

    /// AI が待つフォームの今 (spec 04 D5 — get_form_result)。閉じた・期限切れ・無い id は None (gone)。フォームでなければ断る
    pub fn form_of(&self, now_ms: i64, id: &str) -> Result<Option<FormState>, CommandError> {
        check_id(id)?;
        match self.notes.get(id) {
            Some(n) if !n.is_expired(now_ms) => match &n.form {
                Some(f) => Ok(Some(f.clone())),
                None => Err(CommandError::invalid(tr(
                    "フォームのタブではありません (ask_form の form_id を渡してください)",
                    "not a form tab (pass the form_id from ask_form)",
                ))),
            },
            _ => Ok(None),
        }
    }

    /// 期限内のメモを 1 枚 (spec 03 D1 — MCP の read_note)
    pub fn get(&self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        self.live(now_ms, id).cloned()
    }

    /// 本文を置き換える。タイトルは本文から作り直す。返すのは置き換えた後のメモ
    pub fn update_content(&mut self, now_ms: i64, id: &str, content: String) -> Result<Note, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        if n.form.is_some() {
            return Err(CommandError::invalid(tr("フォームのタブの本文は変えられません", "the content of a form tab can't be changed")));
        }
        check_not_addressed(&n)?;
        n.title = note::title_from_content(&content);
        n.content = content;
        self.put(n.clone())?;
        Ok(n)
    }

    /// メモをアーカイブにしまう (spec 02 D8)。本文をフォルダ `dir` にファイルとして書き、書けたらメモを消す (タブから消える)。
    /// 名前の作成日時は `tz` の時刻 (D4)。本文が空白だけなら断る
    pub fn archive<Tz: chrono::TimeZone>(&mut self, now_ms: i64, id: &str, dir: &Path, tz: &Tz) -> Result<ArchiveResult, CommandError>
    where
        Tz::Offset: std::fmt::Display,
    {
        let mut n = self.live(now_ms, id)?.clone();
        // AI に読ませないメモ (spec 03 D10): ファイルは印を持てず、MCP の read_archive・grep_notes から読めてしまう
        if n.hidden_from_ai {
            return Err(CommandError::invalid(tr("AI に読ませないタブはしまえません", "tabs hidden from AI can't be archived")));
        }
        // 固定したメモ (spec 01 D38): 固定を外してからしまう
        if n.pinned {
            return Err(CommandError::invalid(tr("固定を外してからしまえます", "unpin the tab before archiving it")));
        }
        (n.language, n.content) = file_body(&n)?;
        if n.content.trim().is_empty() {
            return Err(CommandError::invalid(tr("空のメモはアーカイブしません", "empty notes aren't archived")));
        }
        std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("アーカイブのフォルダを作れません", "couldn't create the archive folder"), &e))?;
        let base = archive::base_name(n.created_at_ms, tz, &n.title);
        let path = archive::free_path(dir, &base, archive::extension(n.language))
            .map_err(|e| CommandError::io(tr("アーカイブの名前を決められません", "couldn't choose a name for the archive"), &e))?;
        archive::write_durable(&path, n.content.as_bytes()).map_err(|e| CommandError::io(tr("アーカイブを書けません", "couldn't write the archive"), &e))?;
        // ファイルは書けた。メモを消せなくても本文は失われない (両方に残るだけ) ので、エラーはそのまま返す
        self.delete(id)?;
        Ok(ArchiveResult {
            name: path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(),
            path: path.to_string_lossy().into_owned(),
        })
    }

    /// 書き出す写し (spec 01 D38 の 3 回目 — data_contract Export)。題・言語・本文を返し、メモは変えない。
    /// 固定・AI に読ませないタブも書き出せる (利用者の手で書くので)。空・回答待ちのフォームは断る
    pub fn export_body(&self, now_ms: i64, id: &str) -> Result<(String, Language, String), CommandError> {
        let n = self.live(now_ms, id)?;
        let (language, content) = file_body(n)?;
        if content.trim().is_empty() {
            return Err(CommandError::invalid(tr("空のメモは書き出しません", "empty notes aren't exported")));
        }
        Ok((n.title.clone(), language, content))
    }

    /// 落としたファイルの写しを末尾の新しいタブにする (spec 01 D38 の 3 回目 — data_contract DroppedFile)。
    /// `name` は言語を決めるためだけに使う (11 種のどれでもなければ plaintext)。5 MB を超えれば断る
    pub fn open_dropped(&mut self, now_ms: i64, name: &str, content: String, duration_ms: i64) -> Result<Note, CommandError> {
        if content.len() as u64 > archive::RESTORE_LIMIT_BYTES {
            let mb = archive::RESTORE_LIMIT_BYTES / 1024 / 1024;
            return Err(CommandError::invalid(tr(format!("{mb} MB を超えるファイルは開きません"), format!("files over {mb} MB aren't opened"))));
        }
        let language = archive::language_of(Path::new(name)).unwrap_or(Language::Plaintext);
        self.append(now_ms, language, duration_ms, content)
    }

    /// アーカイブの `name` を期限付きのメモに戻す (spec 02 D9・D10)。作成時刻は今、保持期間は `duration_ms`、言語は拡張子から。
    /// メモを書けてからファイルを消す。ファイルを消せなければ、作ったメモも消して元に戻す
    pub fn restore_archive(&mut self, now_ms: i64, dir: &Path, name: &str, duration_ms: i64) -> Result<Note, CommandError> {
        check_duration(duration_ms)?;
        let (path, language, content) = read_archive(dir, name)?;
        let n = self.append(now_ms, language, duration_ms, content)?;
        if let Err(e) = std::fs::remove_file(&path) {
            let _ = self.delete(&n.id);
            return Err(CommandError::io(tr("アーカイブのファイルを消せないので、戻すのを止めました", "couldn't delete the archive file, so it wasn't restored"), &e));
        }
        Ok(n)
    }

    /// 保持期間を変える。起点は作成時刻のまま (spec 01 D2)。新しい期限がもう過ぎていれば、次の sweep で消える
    pub fn set_duration(&mut self, now_ms: i64, id: &str, duration_ms: i64) -> Result<Note, CommandError> {
        check_duration(duration_ms)?;
        let mut n = self.live(now_ms, id)?.clone();
        n.duration_ms = duration_ms;
        self.put(n.clone())?;
        Ok(n)
    }

    pub fn set_language(&mut self, now_ms: i64, id: &str, language: Language) -> Result<Note, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        if n.form.is_some() {
            return Err(CommandError::invalid(tr("フォームのタブの言語は変えられません", "the language of a form tab can't be changed")));
        }
        check_not_addressed(&n)?;
        n.language = language;
        self.put(n.clone())?;
        Ok(n)
    }

    pub fn delete(&mut self, id: &str) -> Result<(), CommandError> {
        check_id(id)?;
        if !self.notes.contains_key(id) {
            return Err(CommandError::not_found(id));
        }
        remove_if_exists(&self.note_path(id)).map_err(|e| CommandError::io(tr("メモを消せません", "couldn't delete the note"), &e))?;
        self.notes.remove(id);
        Ok(())
    }

    /// 直前に閉じたメモを戻す (spec 01 棚卸し #6)。作成時刻は元のまま。並びは元の位置 (はみ出せば末尾) に差し込む。
    /// 期限なしは今の設定に合わせる (spec 01 D38)
    pub fn restore(&mut self, now_ms: i64, mut n: Note) -> Result<Note, CommandError> {
        check_id(&n.id)?;
        check_duration(n.duration_ms)?;
        if self.notes.contains_key(&n.id) {
            return Err(CommandError::invalid(tr("同じ id のメモが既にあります", "a note with the same id already exists")));
        }
        settle_expiry(&mut n, self.pinned_no_expiry, now_ms);
        if n.is_expired(now_ms) {
            return Err(CommandError::expired());
        }
        n.v = NOTE_FILE_VERSION;
        n.title = match &n.form {
            Some(f) => note::short_title(&f.title),
            None => note::title_from_content(&n.content),
        };
        let listed = self.list(now_ms);
        let pinned_count = listed.iter().filter(|x| x.pinned).count();
        let mut ids: Vec<String> = listed.into_iter().map(|x| x.id).collect();
        // 固定したタブは固定の列の中、ふつうのタブは列の外 (spec 01 D36)
        let at = if n.pinned {
            (n.order as usize).min(pinned_count)
        } else {
            (n.order as usize).clamp(pinned_count, ids.len())
        };
        ids.insert(at, n.id.clone());
        n.order = at as u32;
        self.put(n.clone())?;
        self.apply_order(&ids)?;
        Ok(self.notes[&n.id].clone())
    }

    /// 並びを置き換える。ids は期限内のメモ全部をちょうど 1 回ずつ含む必要がある
    pub fn reorder(&mut self, now_ms: i64, ids: &[String]) -> Result<(), CommandError> {
        let mut current: Vec<String> = self.list(now_ms).into_iter().map(|n| n.id).collect();
        let mut given = ids.to_vec();
        current.sort();
        given.sort();
        if current != given {
            return Err(CommandError::invalid(tr("並べ替えの一覧が今のメモと合いません", "the order doesn't match the current notes")));
        }
        // 固定したタブはいつも左にまとまる (spec 01 D36)
        let pinned: Vec<bool> = ids.iter().map(|id| self.notes.get(id).is_some_and(|n| n.pinned)).collect();
        if pinned.windows(2).any(|w| !w[0] && w[1]) {
            return Err(CommandError::invalid(tr(
                "固定したタブは左にまとめてください",
                "pinned tabs must stay together on the left",
            )));
        }
        self.apply_order(ids)
    }

    /// タブを固定する・外す (spec 01 D36)。固定すると固定の列の末尾、外すと列のすぐ右へ移す。保持期間は変えない。
    /// 固定で期限なし (spec 01 D38) がオンなら、固定すると期限なし、外すと外した時刻から数え直す。
    /// 返すのは並べ直した後の期限内の全部
    pub fn set_pinned(&mut self, now_ms: i64, id: &str, pinned: bool) -> Result<Vec<Note>, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        let mut others: Vec<Note> = self.list(now_ms).into_iter().filter(|x| x.id != id).collect();
        let at = others.iter().filter(|x| x.pinned).count();
        n.pinned = pinned;
        settle_expiry(&mut n, self.pinned_no_expiry, now_ms);
        others.insert(at, n.clone());
        self.put(n)?;
        let ids: Vec<String> = others.into_iter().map(|x| x.id).collect();
        self.apply_order(&ids)?;
        Ok(self.list(now_ms))
    }

    /// AI に読ませない印を付ける・外す (spec 03 D10)。並び・保持期間は変えない。フォームのタブには付けない
    pub fn set_hidden_from_ai(&mut self, now_ms: i64, id: &str, hidden: bool) -> Result<Note, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        if n.form.is_some() {
            return Err(CommandError::invalid(tr("フォームのタブには付けられません", "form tabs can't be hidden from AI")));
        }
        n.hidden_from_ai = hidden;
        self.put(n.clone())?;
        Ok(n)
    }

    /// AI (MCP の道具) から見える期限内のメモを order 順に (spec 03 D10)
    pub fn list_for_ai(&self, now_ms: i64) -> Vec<Note> {
        self.list(now_ms).into_iter().filter(|n| !n.hidden_from_ai).collect()
    }

    /// AI (MCP の道具) から見えるメモを 1 枚 (spec 03 D10)。印の付いたメモは無い id と同じ答え (期限切れでも同じ — 隠したことを見分けさせない)
    pub fn get_for_ai(&self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        check_id(id)?;
        if self.notes.get(id).is_some_and(|n| n.hidden_from_ai) {
            return Err(CommandError::not_found(id));
        }
        self.get(now_ms, id)
    }

    // --- 宛先付きタブ (spec 07) ---

    /// 往復の上限 (D20)。送り手の ID が直近 1 時間に作った宛先付きタブ (今あるタブ — 返信・承認待ち・断られたものも) が上限に達していれば、
    /// あと何 ms で 1 枚送れるか。利用者 (画面から送る写し) は数えない
    pub fn addressed_retry_after_ms(&self, now_ms: i64, from: &str) -> Option<i64> {
        if from == USER {
            return None;
        }
        let since = now_ms - ADDRESSED_RATE_WINDOW_MS;
        let mut made: Vec<i64> = self
            .list(now_ms)
            .into_iter()
            .filter(|n| n.addressed.as_ref().is_some_and(|a| a.from == from) && n.created_at_ms > since)
            .map(|n| n.created_at_ms)
            .collect();
        if made.len() < ADDRESSED_PER_HOUR {
            return None;
        }
        made.sort_unstable();
        // この 1 枚が窓を出れば、上限を 1 つ下回る
        Some(made[made.len() - ADDRESSED_PER_HOUR] + ADDRESSED_RATE_WINDOW_MS - now_ms)
    }

    /// 宛先付きタブを末尾に足す (MCP の create_note に to が付いたとき)。本文の検査は create_with_content と同じ。
    /// 返信 (in_reply_to) なら、作れてから元のタブを 返信あり にする (D12)
    pub fn create_addressed(&mut self, now_ms: i64, language: Language, duration_ms: i64, content: String, a: NewAddressed) -> Result<Note, CommandError> {
        if let Some(wait) = self.addressed_retry_after_ms(now_ms, &a.from) {
            let min = (wait + 59_999) / 60_000;
            let (from, n) = (&a.from, ADDRESSED_PER_HOUR);
            return Err(CommandError::new(ErrorCode::RateLimited, tr(
                format!("{from} は直近 1 時間に宛先付きタブを {n} 枚作りました (上限)。あと {min} 分で送れます"),
                format!("{from} created {n} addressed tabs in the last hour (the limit); try again in {min} min"),
            )));
        }
        if a.to == a.from {
            return Err(CommandError::invalid(tr("自分宛てには送れません", "can't send a note to yourself")));
        }
        if a.outcome.is_some() && a.in_reply_to.is_none() {
            return Err(CommandError::invalid(tr("結果の状態 (outcome) は返信 (in_reply_to) にだけ付けられます", "outcome is only for replies (in_reply_to)")));
        }
        if let Some(orig) = &a.in_reply_to {
            let back_to = self.reply_target(now_ms, orig, &a.from)?;
            if back_to != a.to {
                return Err(CommandError::invalid(tr(
                    format!("返信の宛先は元のタブの送り手 ({back_to}) です"),
                    format!("a reply must be addressed to the original sender ({back_to})"),
                )));
            }
        }
        let mut n = self.create_with_content(now_ms, language, duration_ms, content)?;
        // 承認の印 (D17): 利用者が画面から送った写しは人が書いたので付く。AI が作ったものは確認の窓で送られたときに付く (decide)
        let approved = a.from == USER;
        n.addressed = Some(Addressed {
            to: a.to,
            from: a.from,
            state: a.state,
            state_changed_at_ms: now_ms,
            read_at_ms: None,
            in_reply_to: a.in_reply_to.clone(),
            approved,
            outcome: a.outcome,
            reply_outcome: None,
        });
        self.put(n.clone())?;
        if let Some(orig) = &a.in_reply_to {
            let outcome = a.outcome;
            self.change_addressed(now_ms, orig, |a, now| {
                // いちばん新しい返信の結果の状態を写す (D24 — 省いた返信なら消す)
                a.reply_outcome = outcome;
                if a.state != DeliveryState::Replied {
                    if a.read_at_ms.is_none() {
                        a.read_at_ms = Some(now);
                    }
                    a.state = DeliveryState::Replied;
                    a.state_changed_at_ms = now;
                }
                Ok(())
            })?;
        }
        Ok(n)
    }

    /// ID の鍵から見える期限内のメモを order 順に (spec 07 D14)
    pub fn list_for_agent(&self, now_ms: i64, agent: &str) -> Vec<Note> {
        self.list(now_ms).into_iter().filter(|n| n.visible_to_agent(agent)).collect()
    }

    /// ID の鍵から見えるメモを 1 枚。見えないものは無い id と同じ答え
    pub fn get_for_agent(&self, now_ms: i64, agent: &str, id: &str) -> Result<Note, CommandError> {
        check_id(id)?;
        if !self.notes.get(id).is_some_and(|n| n.visible_to_agent(agent)) {
            return Err(CommandError::not_found(id));
        }
        self.get(now_ms, id)
    }

    /// 読んだ印 (D5・D8)。reader が宛先で、届けてよい のときだけ 既読 にして読んだ時刻から数える。ほかは何も変えずに返す
    pub fn mark_read_by(&mut self, now_ms: i64, id: &str, reader: &str) -> Result<Note, CommandError> {
        let n = self.live(now_ms, id)?;
        if !n.addressed.as_ref().is_some_and(|a| a.to == reader && a.state == DeliveryState::Deliverable) {
            return Ok(n.clone());
        }
        self.change_addressed(now_ms, id, |a, now| {
            a.state = DeliveryState::Read;
            a.read_at_ms = Some(now);
            a.state_changed_at_ms = now;
            Ok(())
        })
    }

    /// 利用者宛てのタブを利用者が開いた (D11 の 3 — mark_addressed_read)
    pub fn mark_user_read(&mut self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        if self.live(now_ms, id)?.addressed.as_ref().is_none_or(|a| a.to != USER) {
            return Err(CommandError::invalid(tr("利用者宛てのタブではありません", "not a tab addressed to the user")));
        }
        self.mark_read_by(now_ms, id, USER)
    }

    /// 確認の窓の「送る」(D3)。承認待ちのときだけ
    pub fn approve_addressed(&mut self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        self.decide(now_ms, id, DeliveryState::Deliverable)
    }

    /// 確認の窓の「断る」(D9)。承認待ちのときだけ。タブは残る
    pub fn reject_addressed(&mut self, now_ms: i64, id: &str) -> Result<Note, CommandError> {
        self.decide(now_ms, id, DeliveryState::Rejected)
    }

    /// 消した ID が宛先か送り手のタブを、状態を問わず消し、その id を返す (D7 — 同じ名前を作り直した鍵から読めないように)
    pub fn remove_addressed_involving(&mut self, agent: &str) -> Vec<String> {
        let ids: Vec<String> = self
            .notes
            .values()
            .filter(|n| n.addressed.as_ref().is_some_and(|a| a.to == agent || a.from == agent))
            .map(|n| n.id.clone())
            .collect();
        ids.into_iter().filter(|id| self.delete(id).is_ok()).collect()
    }

    /// タブの写しを宛先付きにして末尾に足す (D11 の 1 — 画面の「宛先を付けて送る…」)。人が選んだので確認なしで 届けてよい。
    /// to が実在の ID かは呼ぶ側が確かめる
    pub fn send_copy(&mut self, now_ms: i64, id: &str, to: &str) -> Result<Note, CommandError> {
        let n = self.live(now_ms, id)?.clone();
        if n.form.is_some() {
            return Err(CommandError::invalid(tr("フォームのタブは送れません", "form tabs can't be sent")));
        }
        // 写しは宛先の AI が読めるので、AI に読ませない印と食い違う (D11)。送るなら印を外してから
        if n.hidden_from_ai {
            return Err(CommandError::invalid(tr("AI に読ませないタブは送れません (印を外してから)", "tabs hidden from AI can't be sent")));
        }
        let a = NewAddressed { to: to.to_owned(), from: USER.to_owned(), state: DeliveryState::Deliverable, in_reply_to: None, outcome: None };
        self.create_addressed(now_ms, n.language, n.duration_ms, n.content, a)
    }

    /// 宛先付きタブの編集できる写しを末尾に作る (spec 07 D25)。本文・言語・AI に読ませない印を写し、宛先・固定・期限なしは写さない。
    /// 元のタブは変えない (既読にもしない)。状態は問わない。宛先付きでないメモは invalid_argument
    pub fn copy_note(&mut self, now_ms: i64, id: &str, duration_ms: i64) -> Result<Note, CommandError> {
        let n = self.live(now_ms, id)?.clone();
        if n.addressed.is_none() {
            return Err(CommandError::invalid(tr("写しを開けるのは宛先付きタブだけです", "only addressed tabs can be copied")));
        }
        // 印は 1 回の書き込みで付ける (書いた後に付けると、その間 AI に読める写しがファイルに残る)
        self.append_with(now_ms, n.language, duration_ms, n.content, n.hidden_from_ai)
    }

    /// 返信の元のタブを確かめ、返信の宛先 (元の送り手) を返す (D12)。元が replier 宛てで replier から見えなければ無い id と同じ
    fn reply_target(&self, now_ms: i64, orig: &str, replier: &str) -> Result<String, CommandError> {
        let n = if replier == USER { self.get_for_ai(now_ms, orig)? } else { self.get_for_agent(now_ms, replier, orig)? };
        match n.addressed {
            Some(a) if a.to == replier && a.state.delivered() => Ok(a.from),
            _ => Err(CommandError::not_found(orig)),
        }
    }

    fn decide(&mut self, now_ms: i64, id: &str, to: DeliveryState) -> Result<Note, CommandError> {
        self.change_addressed(now_ms, id, |a, now| {
            if a.state != DeliveryState::PendingApproval {
                return Err(CommandError::invalid(tr("承認待ちのタブではありません", "this tab isn't waiting for approval")));
            }
            a.state = to;
            a.state_changed_at_ms = now;
            // 確認の窓で利用者が送った = 人が確かめた (D17)。断ったら付けない
            a.approved = to == DeliveryState::Deliverable;
            Ok(())
        })
    }

    /// 宛先付きタブの状態を変えて書く。読んだ時刻が付いたら期限はそこから (D8)
    fn change_addressed(&mut self, now_ms: i64, id: &str, f: impl FnOnce(&mut Addressed, i64) -> Result<(), CommandError>) -> Result<Note, CommandError> {
        let mut n = self.live(now_ms, id)?.clone();
        let a = n.addressed.as_mut().ok_or_else(|| CommandError::invalid(tr("宛先付きのタブではありません", "not an addressed tab")))?;
        f(a, now_ms)?;
        if let Some(read) = a.read_at_ms {
            n.counted_from_ms = Some(n.counted_from_ms.map_or(read, |c| c.max(read)));
        }
        self.put(n.clone())?;
        Ok(n)
    }

    // --- 内側 ---

    /// 末尾に新しいメモを足す (create と restore_archive)
    fn append(&mut self, now_ms: i64, language: Language, duration_ms: i64, content: String) -> Result<Note, CommandError> {
        self.append_with(now_ms, language, duration_ms, content, false)
    }

    /// append に AI に読ませない印を付けて (copy_note — spec 07 D25)
    fn append_with(&mut self, now_ms: i64, language: Language, duration_ms: i64, content: String, hidden_from_ai: bool) -> Result<Note, CommandError> {
        check_duration(duration_ms)?;
        let order = self.notes.values().map(|n| n.order + 1).max().unwrap_or(0);
        let n = Note {
            v: NOTE_FILE_VERSION,
            id: note::new_id(),
            title: note::title_from_content(&content),
            content,
            language,
            created_at_ms: now_ms,
            duration_ms,
            order,
            pinned: false,
            hidden_from_ai,
            no_expiry: false,
            counted_from_ms: None,
            form: None,
            addressed: None,
        };
        self.put(n.clone())?;
        Ok(n)
    }

    fn note_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    fn live(&self, now_ms: i64, id: &str) -> Result<&Note, CommandError> {
        check_id(id)?;
        let n = self.notes.get(id).ok_or_else(|| CommandError::not_found(id))?;
        if n.is_expired(now_ms) {
            return Err(CommandError::expired());
        }
        Ok(n)
    }

    /// ファイルに書いてからメモリを置き換える (書けなかったらメモリも変えない)
    fn put(&mut self, n: Note) -> Result<(), CommandError> {
        let bytes = serde_json::to_vec_pretty(&n)
            .map_err(|e| CommandError::new(crate::error::ErrorCode::Io, tr(format!("メモを書き出せません: {e}"), format!("couldn't serialize the note: {e}"))))?;
        write_atomic(&self.note_path(&n.id), &bytes).map_err(|e| CommandError::io(tr("メモを保存できません", "couldn't save the note"), &e))?;
        self.notes.insert(n.id.clone(), n);
        Ok(())
    }

    /// order を ids の並びに揃える。変わったものだけ書く
    fn apply_order(&mut self, ids: &[String]) -> Result<(), CommandError> {
        for (i, id) in ids.iter().enumerate() {
            let Some(n) = self.notes.get(id) else { continue };
            if n.order != i as u32 {
                let mut m = n.clone();
                m.order = i as u32;
                self.put(m)?;
            }
        }
        Ok(())
    }

    fn broken_files(&self) -> Vec<PathBuf> {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return Vec::new() };
        entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(BROKEN_SUFFIX)))
            .collect()
    }

    fn sweep_broken(&self, now_ms: i64) {
        for path in self.broken_files() {
            let modified_ms = std::fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            if let Some(m) = modified_ms
                && now_ms.saturating_sub(m) >= note::MAX_DURATION_MS
            {
                let _ = remove_if_exists(&path);
            }
        }
    }
}

/// 期限なしを設定と固定に揃える (spec 01 D38)。期限なしは「固定していて設定がオン」のときだけ。
/// 期限なしから外れたら、その時刻から数え直す
fn settle_expiry(n: &mut Note, pinned_no_expiry: bool, now_ms: i64) {
    let want = n.pinned && pinned_no_expiry;
    if n.no_expiry && !want {
        n.counted_from_ms = Some(now_ms);
    }
    n.no_expiry = want;
}

/// 宛先付きタブは作った時から本文・言語を変えない (spec 07 D4)
fn check_not_addressed(n: &Note) -> Result<(), CommandError> {
    if n.addressed.is_some() {
        return Err(CommandError::invalid(tr("宛先付きのタブは書き換えられません", "addressed tabs can't be modified")));
    }
    Ok(())
}

fn check_id(id: &str) -> Result<(), CommandError> {
    if note::is_valid_id(id) { Ok(()) } else { Err(CommandError::invalid(tr("メモの id の形が違います", "invalid note id"))) }
}

fn check_duration(ms: i64) -> Result<(), CommandError> {
    if note::is_valid_duration(ms) { Ok(()) } else { Err(CommandError::invalid(tr(format!("保持期間 {ms} ms は選べません"), format!("a keep time of {ms} ms isn't allowed")))) }
}

fn read_note(path: &Path) -> Result<Note, ()> {
    let text = std::fs::read_to_string(path).map_err(|_| ())?;
    serde_json::from_str(&text).map_err(|_| ())
}

fn remove_if_exists(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// 同じフォルダの一時ファイルへ書いてから rename する。途中で落ちても前の版か新しい版のどちらかが残る。
/// fsync はしない (書き捨てのメモなので、電源断で直前の数百 ms を失うのは受け入れる — spec 01 P1 設計)
/// アーカイブの `name` を読む (戻す・MCP の read_archive — spec 02 D10・spec 03 D1)。フォルダの直下の知っている拡張子だけ、
/// UTF-8 で 5 MB まで。ファイルには触らない
/// ファイルにする本文 (アーカイブと書き出し)。フォームのタブ (spec 04 D6) は、完了なら答え、やめたなら Schema を JSON で。
/// 待っているものは断る
fn file_body(n: &Note) -> Result<(Language, String), CommandError> {
    let Some(f) = &n.form else { return Ok((n.language, n.content.clone())) };
    let body = match f.status {
        FormStatus::Pending => return Err(CommandError::invalid(tr("完了するか、やめるを押してからしまえます", "press Done or Cancel before archiving it"))),
        FormStatus::Submitted => f.answer.clone().unwrap_or_default(),
        FormStatus::Cancelled => f.schema.clone(),
    };
    Ok((Language::Json, serde_json::to_string_pretty(&body).expect("JSON の値は文字にできる")))
}

pub fn read_archive(dir: &Path, name: &str) -> Result<(PathBuf, Language, String), CommandError> {
    let (path, language) =
        archive::entry_path(dir, name).ok_or_else(|| CommandError::invalid(tr(format!("アーカイブとして読めないファイル名です: {name}"), format!("not a readable archive file name: {name}"))))?;
    let content = archive::read_for_restore(&path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => CommandError::new(crate::error::ErrorCode::NotFound, tr(format!("アーカイブが見つかりません ({name})"), format!("archive not found ({name})"))),
        ErrorKind::InvalidData => match e.get_ref().and_then(|r| r.downcast_ref::<archive::RestoreRefusal>()) {
            Some(r) => CommandError::invalid(r.text()),
            None => CommandError::invalid(tr(e.to_string(), e.to_string())),
        },
        _ => CommandError::io(tr("アーカイブを読めません", "couldn't read the archive"), &e),
    })?;
    Ok((path, language, content))
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().ok_or_else(|| std::io::Error::new(ErrorKind::InvalidInput, "保存先のフォルダがありません"))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("note");
    let tmp = dir.join(format!(".{name}.tmp.{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// 壁時計 (Unix 時刻 ms)。テストでは使わない
pub fn system_now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis() as i64
}

#[cfg(test)]
#[path = "store_addressed_tests.rs"]
mod addressed_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;
    use crate::note::{DEFAULT_DURATION_MS, MAX_DURATION_MS};

    const HOUR: i64 = 3_600_000;
    const T0: i64 = 1_800_000_000_000; // 固定の時刻。壁時計は読まない

    fn fresh() -> (tempfile::TempDir, NoteStore) {
        let tmp = tempfile::tempdir().unwrap();
        let (store, report) = NoteStore::open(tmp.path().join("notes")).unwrap();
        assert_eq!(report, OpenReport::default());
        (tmp, store)
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[test]
    fn create_writes_one_file_and_survives_reopen() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, None).unwrap();
        assert_eq!(n.duration_ms, DEFAULT_DURATION_MS);
        assert_eq!(n.language, Language::Markdown);
        assert_eq!(n.content, "");
        assert_eq!(files(s.dir()), vec![format!("{}.json", n.id)]);

        let saved = s.update_content(T0 + 1, &n.id, "# 買い物\n牛乳".into()).unwrap();
        assert_eq!(saved.title, "買い物");

        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        let listed = again.list(T0 + 2);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].content, "# 買い物\n牛乳");
        assert_eq!(listed[0].title, "買い物");
        assert_eq!(listed[0].created_at_ms, T0);
    }

    #[test]
    fn editing_does_not_extend_expiry() {
        // spec 01 D2: 起点は作成時刻。編集し続けても延びない
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, Some(HOUR)).unwrap();
        s.update_content(T0 + HOUR - 1, &n.id, "まだ書ける".into()).unwrap();
        assert_eq!(s.next_expiry_ms(), Some(T0 + HOUR));
        let err = s.update_content(T0 + HOUR, &n.id, "もう遅い".into()).unwrap_err();
        assert_eq!(err.code, ErrorCode::Expired);
    }

    #[test]
    fn sweep_removes_every_expired_note_not_just_one() {
        // 前身の穴: 開いているタブしか見ていなかった。ここでは全メモを見る
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let b = s.create(T0, None, Some(HOUR)).unwrap();
        let keep = s.create(T0, None, Some(6 * HOUR)).unwrap();
        assert!(s.sweep(T0 + HOUR - 1).is_empty());

        let mut gone = s.sweep(T0 + HOUR);
        gone.sort();
        let mut want = vec![a.id.clone(), b.id.clone()];
        want.sort();
        assert_eq!(gone, want);
        assert_eq!(files(s.dir()), vec![format!("{}.json", keep.id)]);
        assert_eq!(s.list(T0 + HOUR).len(), 1);
        assert_eq!(s.next_expiry_ms(), Some(T0 + 6 * HOUR));
    }

    #[test]
    fn list_hides_expired_even_before_sweep() {
        let (_tmp, mut s) = fresh();
        s.create(T0, None, Some(HOUR)).unwrap();
        assert_eq!(s.list(T0 + HOUR).len(), 0);
    }

    #[test]
    fn changing_duration_recomputes_from_creation() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, Some(6 * HOUR)).unwrap();
        let m = s.set_duration(T0 + 2 * HOUR, &n.id, HOUR).unwrap();
        assert_eq!(m.created_at_ms, T0);
        assert_eq!(m.expires_at_ms(), Some(T0 + HOUR)); // もう過ぎている → 次の sweep で消える
        assert_eq!(s.sweep(T0 + 2 * HOUR), vec![n.id]);
    }

    #[test]
    fn rejects_durations_outside_the_choices_and_bad_ids() {
        let (_tmp, mut s) = fresh();
        assert_eq!(s.create(T0, None, Some(5)).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(s.update_content(T0, "../x", String::new()).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(
            s.update_content(T0, "0f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6", String::new()).unwrap_err().code,
            ErrorCode::NotFound
        );
        assert!(files(s.dir()).is_empty());
    }

    #[test]
    fn reorder_requires_exact_set_and_rewrites_order() {
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        let b = s.create(T0, None, None).unwrap();
        let c = s.create(T0, None, None).unwrap();
        assert_eq!(s.reorder(T0, &[a.id.clone(), b.id.clone()]).unwrap_err().code, ErrorCode::InvalidArgument);
        s.reorder(T0, &[c.id.clone(), a.id.clone(), b.id.clone()]).unwrap();
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        let ids: Vec<String> = again.list(T0).into_iter().map(|n| n.id).collect();
        assert_eq!(ids, vec![c.id, a.id, b.id]);
    }

    fn ids_of(s: &NoteStore, now: i64) -> Vec<String> {
        s.list(now).into_iter().map(|n| n.id).collect()
    }

    #[test]
    fn pinning_moves_to_the_end_of_the_pinned_run_and_keeps_the_duration() {
        // spec 01 D36: 固定は左端の列の末尾へ、外すと列のすぐ右へ。保持期間は変えない (案 B)
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let b = s.create(T0, None, None).unwrap();
        let c = s.create(T0, None, None).unwrap();
        assert!(!a.pinned);

        let listed = s.set_pinned(T0, &c.id, true).unwrap();
        assert_eq!(listed.iter().map(|n| n.id.clone()).collect::<Vec<_>>(), vec![c.id.clone(), a.id.clone(), b.id.clone()]);
        assert!(listed[0].pinned);
        s.set_pinned(T0, &b.id, true).unwrap();
        assert_eq!(ids_of(&s, T0), vec![c.id.clone(), b.id.clone(), a.id.clone()]);
        let pinned_a = s.set_pinned(T0, &a.id, true).unwrap();
        assert_eq!(pinned_a[2].duration_ms, HOUR, "保持期間は変えない");

        // 外すと固定の列のすぐ右 (ふつうのタブの先頭)
        s.set_pinned(T0, &c.id, false).unwrap();
        assert_eq!(ids_of(&s, T0), vec![b.id.clone(), a.id.clone(), c.id.clone()]);

        // 閉じて開き直しても固定のまま (ファイルに残る)
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        let back = again.list(T0);
        assert_eq!(back.iter().map(|n| n.pinned).collect::<Vec<_>>(), vec![true, true, false]);

        // 固定していても期限が来れば消える
        assert_eq!(s.sweep(T0 + HOUR), vec![a.id.clone()]);
        assert_eq!(s.set_pinned(T0 + HOUR, &a.id, false).unwrap_err().code, ErrorCode::NotFound);
    }

    #[test]
    fn reorder_refuses_a_pinned_tab_after_an_unpinned_one() {
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        let b = s.create(T0, None, None).unwrap();
        s.set_pinned(T0, &b.id, true).unwrap();
        assert_eq!(s.reorder(T0, &[a.id.clone(), b.id.clone()]).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(ids_of(&s, T0), vec![b.id.clone(), a.id.clone()]);
    }

    #[test]
    fn restore_keeps_pinned_tabs_inside_the_pinned_run() {
        let (_tmp, mut s) = fresh();
        let p = s.create(T0, None, None).unwrap();
        let q = s.create(T0, None, None).unwrap();
        let a = s.create(T0, None, None).unwrap();
        s.set_pinned(T0, &p.id, true).unwrap();
        s.set_pinned(T0, &q.id, true).unwrap();
        // 固定のタブが列の外の位置を持っていても、列の端に戻す
        let mut closed_q = s.list(T0).into_iter().find(|n| n.id == q.id).unwrap();
        s.delete(&q.id).unwrap();
        closed_q.order = 5;
        s.restore(T0, closed_q).unwrap();
        assert_eq!(ids_of(&s, T0), vec![p.id.clone(), q.id.clone(), a.id.clone()]);
        // ふつうのタブが列の中の位置を持っていても、列の外に戻す
        let mut closed_a = s.list(T0).into_iter().find(|n| n.id == a.id).unwrap();
        s.delete(&a.id).unwrap();
        closed_a.order = 0;
        s.restore(T0, closed_a).unwrap();
        assert_eq!(ids_of(&s, T0), vec![p.id, q.id, a.id]);
    }

    #[test]
    fn old_files_without_pinned_read_as_unpinned() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, None).unwrap();
        let path = s.dir().join(format!("{}.json", n.id));
        let mut v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        v.as_object_mut().unwrap().remove("pinned");
        std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        assert!(!again.list(T0)[0].pinned);
    }

    #[test]
    fn hiding_from_ai_keeps_order_and_duration_and_hides_from_the_ai_views() {
        // spec 03 D10: 印は位置も保持期間も変えない。AI の見え方 (list_for_ai・get_for_ai) からは無いのと同じ
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let b = s.create(T0, None, None).unwrap();
        assert!(!a.hidden_from_ai);
        let hidden = s.set_hidden_from_ai(T0, &a.id, true).unwrap();
        assert!(hidden.hidden_from_ai);
        assert_eq!(hidden.duration_ms, HOUR, "保持期間は変えない");
        assert_eq!(ids_of(&s, T0), vec![a.id.clone(), b.id.clone()], "並びは変えない (画面には出る)");

        assert_eq!(s.list_for_ai(T0).into_iter().map(|n| n.id).collect::<Vec<_>>(), vec![b.id.clone()]);
        let missing = "00000000-0000-4000-8000-000000000000";
        let e = s.get_for_ai(T0, &a.id).unwrap_err();
        let e_missing = s.get_for_ai(T0, missing).unwrap_err();
        assert_eq!(e.code, ErrorCode::NotFound);
        assert_eq!(e.message.ja.replace(&a.id, missing), e_missing.message.ja, "無い id と同じ文");
        assert_eq!(e.message.en.replace(&a.id, missing), e_missing.message.en, "無い id と同じ文");
        assert_eq!(s.get_for_ai(T0, &b.id).unwrap().id, b.id);

        // ファイルに残る
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        assert!(again.list(T0)[0].hidden_from_ai);

        // 外すと AI から見える
        s.set_hidden_from_ai(T0, &a.id, false).unwrap();
        assert_eq!(s.list_for_ai(T0).len(), 2);
        assert_eq!(s.get_for_ai(T0, &a.id).unwrap().id, a.id);
    }

    #[test]
    fn forms_cannot_be_hidden_from_ai() {
        // spec 03 D10: フォームは AI が答えを受け取るためのもの
        let (_tmp, mut s) = fresh();
        let f = s.create_form(T0, "申請", serde_json::json!({ "type": "object" }), HOUR).unwrap();
        assert_eq!(s.set_hidden_from_ai(T0, &f.id, true).unwrap_err().code, ErrorCode::InvalidArgument);
        assert!(!s.get(T0, &f.id).unwrap().hidden_from_ai);
    }

    #[test]
    fn pinned_notes_are_not_archived_until_unpinned() {
        // spec 01 D38: 固定したタブはしまわない。外せばしまえる
        let (tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        s.update_content(T0, &a.id, "残しておくメモ".into()).unwrap();
        s.set_pinned(T0, &a.id, true).unwrap();
        let dir = archive_dir(&tmp);
        let e = s.archive(T0, &a.id, &dir, &chrono::Utc).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        assert!(!dir.exists() || std::fs::read_dir(&dir).unwrap().next().is_none(), "ファイルを書かない");
        assert!(s.get(T0, &a.id).unwrap().pinned, "メモは固定のまま残る");

        s.set_pinned(T0, &a.id, false).unwrap();
        s.archive(T0, &a.id, &dir, &chrono::Utc).unwrap();
        assert_eq!(s.get(T0, &a.id).unwrap_err().code, ErrorCode::NotFound);
    }

    #[test]
    fn with_pinned_no_expiry_a_pinned_tab_outlives_its_keep_time_and_unpinning_restarts_the_clock() {
        // spec 01 D38 の 2 回目: 固定で期限なし。外すと外した時刻から数え直す (利用者が選んだ)
        let (_tmp, mut s) = fresh();
        s.use_pinned_no_expiry(true);
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let b = s.create(T0, None, Some(HOUR)).unwrap();
        let listed = s.set_pinned(T0, &a.id, true).unwrap();
        let pa = listed.iter().find(|n| n.id == a.id).unwrap();
        assert!(pa.no_expiry);
        assert_eq!(pa.expires_at_ms(), None);
        assert_eq!(s.next_expiry_ms(), Some(T0 + HOUR), "期限なしは見張りの的にしない");

        // 保持期間を何回過ぎても消えない (b はふつうに消える)
        let later = T0 + 30 * 24 * HOUR;
        assert_eq!(s.sweep(later), vec![b.id.clone()]);
        assert_eq!(ids_of(&s, later), vec![a.id.clone()]);
        // ファイルに残る
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        assert!(again.list(later)[0].no_expiry);

        // 外すと外した時刻から数え直す。作成時刻は変えない (アーカイブの名前の日時)
        let back = s.set_pinned(later, &a.id, false).unwrap();
        assert!(!back[0].no_expiry);
        assert_eq!(back[0].counted_from_ms, Some(later));
        assert_eq!(back[0].created_at_ms, T0);
        assert_eq!(back[0].expires_at_ms(), Some(later + HOUR));
        assert!(s.sweep(later + HOUR - 1).is_empty());
        assert_eq!(s.sweep(later + HOUR), vec![a.id]);
    }

    #[test]
    fn without_the_setting_pinning_keeps_the_keep_time() {
        // D36 の形 (設定オフ): 固定しても期限は変わらない
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let listed = s.set_pinned(T0, &a.id, true).unwrap();
        assert!(!listed[0].no_expiry);
        assert_eq!(listed[0].expires_at_ms(), Some(T0 + HOUR));
        let back = s.set_pinned(T0 + 1, &a.id, false).unwrap();
        assert_eq!(back[0].counted_from_ms, None, "期限なしでなければ数え直さない");
    }

    #[test]
    fn switching_the_setting_on_and_off_applies_to_pinned_tabs_and_off_restarts_from_now() {
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        let b = s.create(T0, None, Some(HOUR)).unwrap();
        s.set_pinned(T0, &a.id, true).unwrap();
        // オンにすると固定中のタブは期限なし。固定していないタブは変わらない
        let on = s.set_pinned_no_expiry(T0 + 10, true).unwrap();
        assert!(on.iter().find(|n| n.id == a.id).unwrap().no_expiry);
        assert!(!on.iter().find(|n| n.id == b.id).unwrap().no_expiry);
        // 後から固定したタブも期限なし
        let later = T0 + HOUR / 2;
        assert!(s.set_pinned(later, &b.id, true).unwrap().iter().all(|n| n.no_expiry));
        // オフにすると、その時刻から数え直す (作成時刻から数えるとまとめて消える — 利用者が選んだ)
        let off_at = T0 + 5 * HOUR;
        let off = s.set_pinned_no_expiry(off_at, false).unwrap();
        assert_eq!(off.len(), 2);
        for n in &off {
            assert!(!n.no_expiry && n.pinned);
            assert_eq!(n.expires_at_ms(), Some(off_at + HOUR));
        }
        // オフの後に固定しても期限なしにならない
        let c = s.create(off_at, None, Some(HOUR)).unwrap();
        assert!(!s.set_pinned(off_at, &c.id, true).unwrap().iter().any(|n| n.no_expiry));
    }

    #[test]
    fn restore_follows_the_current_setting() {
        // Ctrl+Shift+T: 戻したタブは今の設定に合わせる
        let (_tmp, mut s) = fresh();
        s.use_pinned_no_expiry(true);
        let a = s.create(T0, None, Some(HOUR)).unwrap();
        s.set_pinned(T0, &a.id, true).unwrap();
        let closed = s.get(T0, &a.id).unwrap();
        s.delete(&a.id).unwrap();
        // 期限なしで閉じ、設定がオンのまま戻す (作成から保持期間を過ぎていても戻せる)
        let late = T0 + 3 * HOUR;
        assert!(s.restore(late, closed.clone()).unwrap().no_expiry);
        s.delete(&a.id).unwrap();
        // 設定をオフにした後に戻すと、戻した時刻から数える
        s.use_pinned_no_expiry(false);
        let back = s.restore(late, closed.clone()).unwrap();
        assert!(!back.no_expiry);
        assert_eq!(back.expires_at_ms(), Some(late + HOUR));
        s.delete(&a.id).unwrap();
        // 固定していないタブが期限なしを名乗っても期限なしにしない
        s.use_pinned_no_expiry(true);
        let forged = Note { pinned: false, ..closed };
        let back = s.restore(late, forged).unwrap();
        assert!(!back.no_expiry);
    }

    #[test]
    fn old_files_without_no_expiry_read_as_counting_from_creation() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, Some(HOUR)).unwrap();
        let path = s.dir().join(format!("{}.json", n.id));
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(v.get("counted_from_ms").is_none(), "無ければ書かない");
        let mut v = v;
        v.as_object_mut().unwrap().remove("no_expiry");
        std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        let m = &again.list(T0)[0];
        assert!(!m.no_expiry);
        assert_eq!(m.expires_at_ms(), Some(T0 + HOUR));
    }

    #[test]
    fn hidden_notes_are_not_archived_and_restore_keeps_the_mark() {
        // spec 03 D10: アーカイブは印を持てないのでしまわない。開き直し (Ctrl+Shift+T) では印も戻る
        let (tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        s.update_content(T0, &a.id, "API_KEY=sk-123".into()).unwrap();
        s.set_hidden_from_ai(T0, &a.id, true).unwrap();
        let dir = archive_dir(&tmp);
        let e = s.archive(T0, &a.id, &dir, &chrono::Utc).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidArgument);
        assert!(!dir.exists() || std::fs::read_dir(&dir).unwrap().next().is_none(), "ファイルを書かない");
        assert_eq!(s.get(T0, &a.id).unwrap().content, "API_KEY=sk-123", "メモは残る");

        let closed = s.get(T0, &a.id).unwrap();
        s.delete(&a.id).unwrap();
        assert!(s.restore(T0, closed).unwrap().hidden_from_ai);
        assert!(s.list_for_ai(T0).is_empty());
    }

    #[test]
    fn old_files_without_hidden_from_ai_read_as_visible() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, None).unwrap();
        let path = s.dir().join(format!("{}.json", n.id));
        let mut v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        v.as_object_mut().unwrap().remove("hidden_from_ai");
        std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        assert!(!again.list(T0)[0].hidden_from_ai);
        assert_eq!(again.list_for_ai(T0).len(), 1);
    }

    #[test]
    fn restore_puts_note_back_at_its_place_with_original_creation_time() {
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        let b = s.create(T0, None, None).unwrap();
        let c = s.create(T0, None, None).unwrap();
        s.update_content(T0, &b.id, "戻したい".into()).unwrap();
        let closed = s.list(T0).into_iter().find(|n| n.id == b.id).unwrap();
        s.delete(&b.id).unwrap();

        let back = s.restore(T0 + 10, closed.clone()).unwrap();
        assert_eq!(back.created_at_ms, T0);
        assert_eq!(back.content, "戻したい");
        let ids: Vec<String> = s.list(T0 + 10).into_iter().map(|n| n.id).collect();
        assert_eq!(ids, vec![a.id, b.id.clone(), c.id]);

        // 2 回は戻せない
        assert_eq!(s.restore(T0 + 10, closed.clone()).unwrap_err().code, ErrorCode::InvalidArgument);
        // 期限を過ぎていたら戻さない
        s.delete(&b.id).unwrap();
        assert_eq!(s.restore(T0 + DEFAULT_DURATION_MS, closed).unwrap_err().code, ErrorCode::Expired);
    }

    #[test]
    fn restore_recomputes_title_instead_of_trusting_caller() {
        let (_tmp, mut s) = fresh();
        let n = s.create(T0, None, None).unwrap();
        s.delete(&n.id).unwrap();
        let mut forged = n.clone();
        forged.content = "本当の 1 行目".into();
        forged.title = "嘘のタイトル".into();
        assert_eq!(s.restore(T0, forged).unwrap().title, "本当の 1 行目");
    }

    #[test]
    fn broken_file_is_set_aside_not_deleted_and_cleaned_after_max_retention() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("notes");
        std::fs::create_dir_all(&dir).unwrap();
        let id = "0f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6";
        std::fs::write(dir.join(format!("{id}.json")), b"{ not json").unwrap();
        std::fs::write(dir.join(".abc.json.tmp.123"), b"half").unwrap();
        std::fs::write(dir.join("readme.txt"), b"not ours").unwrap();

        let (mut s, report) = NoteStore::open(dir.clone()).unwrap();
        assert_eq!(report.broken, vec![dir.join(format!("{id}{BROKEN_SUFFIX}"))]);
        assert_eq!(report.removed_tmp, 1);
        assert_eq!(files(&dir), vec![format!("{id}{BROKEN_SUFFIX}"), "readme.txt".to_string()]);

        // 脇に置いたファイルは最長の保持期間までは残す (更新時刻はいまの壁時計なので、それを起点に測る)
        let now = system_now_ms();
        s.sweep(now + MAX_DURATION_MS - HOUR);
        assert_eq!(files(&dir).len(), 2);
        s.sweep(now + MAX_DURATION_MS + HOUR);
        assert_eq!(files(&dir), vec!["readme.txt".to_string()]);
    }

    #[test]
    fn newer_file_version_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("notes");
        std::fs::create_dir_all(&dir).unwrap();
        let id = "0f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6";
        let future = format!(
            r#"{{"v":2,"id":"{id}","title":"t","content":"c","language":"markdown","created_at_ms":{T0},"duration_ms":3600000,"order":0}}"#
        );
        std::fs::write(dir.join(format!("{id}.json")), future).unwrap();
        let (s, report) = NoteStore::open(dir.clone()).unwrap();
        assert!(report.broken.is_empty());
        assert!(s.list(T0).is_empty());
        assert_eq!(files(&dir), vec![format!("{id}.json")]);
    }

    #[test]
    fn write_atomic_replaces_existing_file_and_leaves_no_tmp() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("a.json");
        write_atomic(&p, b"one").unwrap();
        write_atomic(&p, b"two").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"two");
        assert_eq!(files(tmp.path()), vec!["a.json".to_string()]);
    }

    // --- アーカイブ (spec 02 D8〜D13) ---

    fn jst() -> chrono::FixedOffset {
        chrono::FixedOffset::east_opt(9 * 3600).unwrap()
    }

    #[test]
    fn export_body_copies_the_note_and_leaves_the_tab_alone() {
        // spec 01 D38 の 3 回目 (data_contract Export): 写しを書くだけ。固定・AI に読ませないタブも書き出せる
        let (_tmp, mut s) = fresh();
        let n = s.create_with_content(T0, Language::Python, HOUR, "print('hi')\n".into()).unwrap();
        s.set_pinned(T0, &n.id, true).unwrap();
        s.set_hidden_from_ai(T0, &n.id, true).unwrap();
        let (title, lang, body) = s.export_body(T0, &n.id).unwrap();
        assert_eq!((title.as_str(), lang, body.as_str()), ("print('hi')", Language::Python, "print('hi')\n"));
        let after = s.get(T0, &n.id).unwrap();
        assert!(after.pinned && after.hidden_from_ai);
        assert_eq!(after.content, "print('hi')\n");
    }

    #[test]
    fn export_body_refuses_empty_notes_and_pending_forms_and_writes_form_answers_as_json() {
        let (_tmp, mut s) = fresh();
        let empty = s.create(T0, None, None).unwrap();
        assert_eq!(s.export_body(T0, &empty.id).unwrap_err().code, ErrorCode::InvalidArgument);
        let schema = serde_json::json!({ "type": "object", "properties": { "a": { "type": "string" } } });
        let f = s.create_form(T0, "アンケート", schema, HOUR).unwrap();
        assert_eq!(s.export_body(T0, &f.id).unwrap_err().code, ErrorCode::InvalidArgument);
        s.submit_form(T0, &f.id, serde_json::json!({ "a": "x" })).unwrap();
        let (title, lang, body) = s.export_body(T0, &f.id).unwrap();
        assert_eq!((title.as_str(), lang), ("アンケート", Language::Json));
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "a": "x" }));
        assert_eq!(s.export_body(T0, &note::new_id()).unwrap_err().code, ErrorCode::NotFound);
    }

    #[test]
    fn dropped_files_become_new_tabs_with_the_language_of_their_extension() {
        // spec 01 D38 の 3 回目 (data_contract DroppedFile)
        let (_tmp, mut s) = fresh();
        let a = s.create(T0, None, None).unwrap();
        let py = s.open_dropped(T0, "calc.PY", "x = 1\n".into(), 6 * HOUR).unwrap();
        assert_eq!((py.language, py.duration_ms, py.title.as_str(), py.order), (Language::Python, 6 * HOUR, "x = 1", a.order + 1));
        let log = s.open_dropped(T0, "server.log", "started\n".into(), HOUR).unwrap();
        assert_eq!(log.language, Language::Plaintext);
        assert_eq!(s.open_dropped(T0, "noext", "a".into(), HOUR).unwrap().language, Language::Plaintext);
        let huge = "a".repeat(archive::RESTORE_LIMIT_BYTES as usize + 1);
        assert_eq!(s.open_dropped(T0, "big.txt", huge, HOUR).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(s.open_dropped(T0, "a.md", "a".into(), 0).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(s.list(T0).len(), 4);
    }

    fn archive_dir(tmp: &tempfile::TempDir) -> PathBuf {
        tmp.path().join("Documents").join(archive::ARCHIVE_DIR_NAME)
    }

    #[test]
    fn archive_moves_note_to_a_file_and_restore_moves_it_back() {
        let (tmp, mut s) = fresh();
        let dir = archive_dir(&tmp);
        let keep = s.create(T0, None, None).unwrap();
        let n = s.create(T0, Some(Language::Python), Some(3_600_000)).unwrap();
        s.update_content(T0 + 1, &n.id, "# 買い物\nprint(1)".into()).unwrap();

        // しまう: ファイルができ、メモは消える (D8)
        let r = s.archive(T0 + 2, &n.id, &dir, &jst()).unwrap();
        assert_eq!(PathBuf::from(&r.path), dir.join(&r.name), "フォルダは無ければ作り、その直下に書く");
        assert!(r.name.ends_with("_買い物.py"), "{}", r.name);
        assert_eq!(std::fs::read_to_string(dir.join(&r.name)).unwrap(), "# 買い物\nprint(1)");
        assert_eq!(s.list(T0 + 3).iter().map(|x| x.id.clone()).collect::<Vec<_>>(), vec![keep.id.clone()]);
        assert_eq!(files(s.dir()), vec![format!("{}.json", keep.id)]);

        // 一覧に出る
        let listed = archive::list(&dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, "買い物");

        // 戻す: 今を起点に、渡した保持期間で、末尾に。言語は拡張子から。ファイルは消える (D9・D10)
        let later = T0 + 10 * 3_600_000;
        let back = s.restore_archive(later, &dir, &r.name, DEFAULT_DURATION_MS).unwrap();
        assert_eq!(back.content, "# 買い物\nprint(1)");
        assert_eq!(back.title, "買い物");
        assert_eq!(back.language, Language::Python);
        assert_eq!(back.created_at_ms, later);
        assert_eq!(back.duration_ms, DEFAULT_DURATION_MS);
        assert_ne!(back.id, n.id);
        assert_eq!(s.list(later).last().unwrap().id, back.id);
        assert!(!dir.join(&r.name).exists());
        assert!(archive::list(&dir).unwrap().is_empty());
        // メモとして残っている (開き直しても)
        let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
        assert_eq!(again.list(later).len(), 2);
    }

    #[test]
    fn same_title_gets_numbered_and_archives_survive_expiry_and_delete() {
        let (tmp, mut s) = fresh();
        let dir = archive_dir(&tmp);
        let mut names = Vec::new();
        for _ in 0..3 {
            let n = s.create(T0, None, None).unwrap();
            s.update_content(T0, &n.id, "同じ題".into()).unwrap();
            names.push(s.archive(T0, &n.id, &dir, &jst()).unwrap().name);
        }
        names.sort();
        let base = names[2].trim_end_matches(".md").to_string();
        assert_eq!(names, vec![format!("{base} (2).md"), format!("{base} (3).md"), format!("{base}.md")]);
        let other = s.create(T0, None, Some(3_600_000)).unwrap();
        let kept = s.create(T0, None, None).unwrap();
        s.sweep(other.expires_at_ms().unwrap());
        s.delete(&kept.id).unwrap();
        assert_eq!(files(&dir).len(), 3, "期限切れ・閉じるはアーカイブに触らない");
    }

    #[test]
    fn empty_or_expired_note_is_not_archived() {
        let (tmp, mut s) = fresh();
        let dir = archive_dir(&tmp);
        let empty = s.create(T0, None, None).unwrap();
        s.update_content(T0, &empty.id, " \n\t".into()).unwrap();
        assert_eq!(s.archive(T0, &empty.id, &dir, &jst()).unwrap_err().code, ErrorCode::InvalidArgument);
        let short = s.create(T0, None, Some(3_600_000)).unwrap();
        s.update_content(T0, &short.id, "本文".into()).unwrap();
        assert_eq!(s.archive(T0 + 3_600_000, &short.id, &dir, &jst()).unwrap_err().code, ErrorCode::Expired);
        assert!(!dir.exists(), "断ったときはフォルダも作らない");
        assert_eq!(s.list(T0).len(), 2);
    }

    #[test]
    fn restore_refuses_names_outside_and_bad_files_without_changing_anything() {
        let (tmp, mut s) = fresh();
        let dir = archive_dir(&tmp);
        std::fs::create_dir_all(&dir).unwrap();
        let outside = tmp.path().join("Documents").join("大事.md");
        std::fs::write(&outside, "消されてはいけない").unwrap();
        std::fs::write(dir.join("sjis.txt"), [0x82u8, 0xA0]).unwrap();
        std::fs::write(dir.join("ok.md"), "本文").unwrap();

        for (name, code) in [
            ("../大事.md", ErrorCode::InvalidArgument),
            ("..\\大事.md", ErrorCode::InvalidArgument),
            ("ok.exe", ErrorCode::InvalidArgument),
            ("sjis.txt", ErrorCode::InvalidArgument),
            ("無い.md", ErrorCode::NotFound),
        ] {
            assert_eq!(s.restore_archive(T0, &dir, name, DEFAULT_DURATION_MS).unwrap_err().code, code, "{name}");
        }
        assert_eq!(
            s.restore_archive(T0, &dir, "ok.md", 123).unwrap_err().code,
            ErrorCode::InvalidArgument,
            "保持期間は選択肢のどれか"
        );
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "消されてはいけない");
        assert!(dir.join("sjis.txt").exists() && dir.join("ok.md").exists());
        assert!(s.list(T0).is_empty(), "メモは作らない");
    }

    // --- フォーム (spec 04 D4・D6) ---

    fn form_schema() -> serde_json::Value {
        serde_json::json!({ "type": "object", "properties": { "name": { "type": "string" } } })
    }

    #[test]
    fn form_answers_survive_reopen_and_are_set_only_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut s, _) = NoteStore::open(tmp.path()).unwrap();
        let f = s.create_form(1_000, "  アンケート  ", form_schema(), 3_600_000).unwrap();
        assert_eq!(f.title, "アンケート");
        let e = s.update_content(1_001, &f.id, "書き換え".into()).unwrap_err();
        assert_eq!(e.code, ErrorCode::InvalidArgument, "本文は変えられない");
        assert!(s.set_language(1_001, &f.id, Language::Markdown).is_err(), "言語も変えられない");
        assert!(s.submit_form(1_002, &f.id, serde_json::json!(["配列"])).is_err(), "答えはオブジェクト");

        let done = s.submit_form(1_003, &f.id, serde_json::json!({ "name": "高橋" })).unwrap();
        assert_eq!(done.form.as_ref().unwrap().answered_at_ms, Some(1_003));
        assert!(s.submit_form(1_004, &f.id, serde_json::json!({})).is_err(), "送ったら変えられない");
        assert!(s.cancel_form(1_004, &f.id).is_err());

        let (s2, _) = NoteStore::open(tmp.path()).unwrap();
        let back = s2.form_of(1_005, &f.id).unwrap().unwrap();
        assert_eq!(back.status, FormStatus::Submitted, "開き直しても答えは残る (AI が後から取れる)");
        assert_eq!(back.answer, Some(serde_json::json!({ "name": "高橋" })));
        assert_eq!(s2.form_of(3_601_000, &f.id).unwrap(), None, "期限が過ぎたら gone");
        let plain = {
            let (mut s3, _) = NoteStore::open(tmp.path()).unwrap();
            s3.create(1_006, None, None).unwrap()
        };
        let (s4, _) = NoteStore::open(tmp.path()).unwrap();
        assert!(s4.form_of(1_007, &plain.id).is_err(), "フォームでないメモの id は断る");
    }

    #[test]
    fn notes_written_before_forms_still_load() {
        let tmp = tempfile::tempdir().unwrap();
        let id = note::new_id();
        let old = format!(
            r#"{{"v":1,"id":"{id}","title":"古い","content":"古い","language":"markdown","created_at_ms":1000,"duration_ms":3600000,"order":0}}"#
        );
        std::fs::write(tmp.path().join(format!("{id}.json")), old).unwrap();
        let (s, report) = NoteStore::open(tmp.path()).unwrap();
        assert!(report.broken.is_empty());
        assert_eq!(s.list(1_001)[0].form, None);
    }

    #[test]
    fn form_tabs_archive_the_answer_or_the_schema_but_not_while_pending() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("archive");
        let (mut s, _) = NoteStore::open(tmp.path().join("notes")).unwrap();
        let utc = chrono::Utc;
        let waiting = s.create_form(1_000, "待ち", form_schema(), 3_600_000).unwrap();
        let e = s.archive(1_001, &waiting.id, &dir, &utc).unwrap_err();
        assert!(e.message.contains("完了するか"), "{}", e.message);
        assert!(s.get(1_001, &waiting.id).is_ok(), "しまわなかったタブは残る");

        s.submit_form(1_002, &waiting.id, serde_json::json!({ "name": "高橋" })).unwrap();
        let r = s.archive(1_003, &waiting.id, &dir, &utc).unwrap();
        assert!(r.name.ends_with("_待ち.json"), "{}", r.name);
        let body: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&r.path).unwrap()).unwrap();
        assert_eq!(body, serde_json::json!({ "name": "高橋" }), "完了は答えをしまう");

        let gave_up = s.create_form(1_004, "やめた", form_schema(), 3_600_000).unwrap();
        s.cancel_form(1_005, &gave_up.id).unwrap();
        let r = s.archive(1_006, &gave_up.id, &dir, &utc).unwrap();
        let body: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&r.path).unwrap()).unwrap();
        assert_eq!(body, form_schema(), "やめたものは Schema をしまう");

        let back = s.restore_archive(1_007, &dir, &r.name, 3_600_000).unwrap();
        assert_eq!(back.form, None, "戻すとふつうの json のメモ");
        assert_eq!(back.language, Language::Json);
    }

    #[test]
    fn restoring_a_closed_form_keeps_the_form_and_its_title() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut s, _) = NoteStore::open(tmp.path()).unwrap();
        let f = s.create_form(1_000, "閉じて戻すフォーム", form_schema(), 3_600_000).unwrap();
        s.delete(&f.id).unwrap();
        let back = s.restore(1_001, f.clone()).unwrap();
        assert_eq!(back.title, "閉じて戻すフォーム", "本文 ({{) からタイトルを作らない");
        assert_eq!(back.form, f.form);
    }
}
