//! アーカイブ (spec 02)。メモをタブからしまうフォルダ。しまうとメモはファイルになってタブから消え、
//! 一覧から戻すと期限付きのメモになってファイルは消える (D8)。形の正本は data_contract.yaml の Archive・ArchiveEntry。
//!
//! ここはファイルの側 (名前・拡張子・書き込み・一覧・戻す名前の確かめ) だけを持つ。メモとの出し入れは store.rs。

use std::fs;
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::{DateTime, TimeZone};
use serde::Serialize;

use crate::i18n::{Text, tr};
use crate::note::{self, Language};

/// ドキュメントの下に作るフォルダの名前 (spec 02 D1)
pub const ARCHIVE_DIR_NAME: &str = "pugillares";
/// 同じ名前がぶつかったときに付ける番号の上限。ここまで埋まっていたら諦めてエラーにする
const MAX_SUFFIX: u32 = 999;
/// 一覧に出す本文の先頭の長さ (spec 02 D11)
pub const PREVIEW_BYTES: usize = 4096;
/// これより大きいファイルは戻さない (data_contract Archive.restore_limit_bytes)
pub const RESTORE_LIMIT_BYTES: u64 = 5 * 1024 * 1024;

/// 一覧の 1 行 (data_contract ArchiveEntry)
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ArchiveEntry {
    pub name: String,
    pub title: String,
    pub language: Language,
    pub modified_ms: i64,
    pub size_bytes: u64,
    pub preview: String,
}

/// archive_note の返り値 (data_contract ArchiveResult)
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ArchiveResult {
    pub name: String,
    pub path: String,
}

const EXTENSIONS: [(Language, &str); 11] = [
    (Language::Markdown, "md"),
    (Language::Javascript, "js"),
    (Language::Typescript, "ts"),
    (Language::Python, "py"),
    (Language::Rust, "rs"),
    (Language::Html, "html"),
    (Language::Css, "css"),
    (Language::Json, "json"),
    (Language::Sql, "sql"),
    (Language::Plaintext, "txt"),
    (Language::Lean, "lean"),
];

/// 言語からの拡張子 (spec 02 D5)
pub fn extension(language: Language) -> &'static str {
    EXTENSIONS.iter().find(|(l, _)| *l == language).map(|(_, e)| *e).unwrap_or("txt")
}

/// 拡張子からの言語 (spec 02 D9)。11 種のどれでもなければ None (一覧に出さない・戻さない)
pub fn language_of(path: &Path) -> Option<Language> {
    let ext = path.extension()?.to_str()?;
    EXTENSIONS.iter().find(|(_, e)| e.eq_ignore_ascii_case(ext)).map(|(l, _)| *l)
}

/// タイトルをファイル名の一部にする。Windows で使えない文字と制御文字は `_`、末尾の `.` と空白は落とす
pub fn sanitize_title(title: &str) -> String {
    let replaced: String = title
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    let trimmed = replaced.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() { note::untitled().to_string() } else { trimmed.to_string() }
}

/// `{作成日時}_{タイトル}` (拡張子なし — spec 02 D4)。作成日時は `tz` の時刻 (製品では端末の時刻帯)。
/// 日時が先頭に来るので、`CON` などの予約名にはならない
pub fn base_name<Tz: TimeZone>(created_at_ms: i64, tz: &Tz, title: &str) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let created: DateTime<Tz> = DateTime::from_timestamp_millis(created_at_ms).unwrap_or_default().with_timezone(tz);
    format!("{}_{}", created.format("%Y-%m-%d_%H%M"), sanitize_title(title))
}

/// 書き出しの保存の窓に最初に出す名前 `{題}.{拡張子}` (spec 01 D38 の 3 回目 — data_contract Export.name)。
/// アーカイブと違って日時は付けないので、Windows の予約名 (`CON` など) なら `_` を足す
pub fn export_file_name(title: &str, language: Language) -> String {
    let mut stem = sanitize_title(title);
    if is_reserved_on_windows(&stem) {
        stem.push('_');
    }
    format!("{stem}.{}", extension(language))
}

fn is_reserved_on_windows(stem: &str) -> bool {
    let u = stem.to_ascii_uppercase();
    let numbered = u.len() == 4 && (u.starts_with("COM") || u.starts_with("LPT")) && matches!(u.as_bytes()[3], b'1'..=b'9');
    numbered || matches!(u.as_str(), "CON" | "PRN" | "AUX" | "NUL")
}

/// まだ無い名前を選ぶ (`base.ext`、`base (2).ext`、…)
pub fn free_path(dir: &Path, base: &str, ext: &str) -> io::Result<PathBuf> {
    for i in 1..=MAX_SUFFIX {
        let name = if i == 1 { format!("{base}.{ext}") } else { format!("{base} ({i}).{ext}") };
        let p = dir.join(name);
        if !p.exists() {
            return Ok(p);
        }
    }
    Err(io::Error::new(ErrorKind::AlreadyExists, format!("同じ名前のファイルが多すぎます: {base}")))
}

/// 同じフォルダの一時ファイルに書き、fsync してから rename する。残すためのファイルなので、メモ (store::write_atomic) と違って
/// fsync する。失敗したら一時ファイルを消す (途中で切れたファイルを残さない — Lorelei OutputPathPolicy と同じ)
pub fn write_durable(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "書く先のフォルダがありません"))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("archive");
    let tmp = dir.join(format!(".{name}.tmp.{}", uuid::Uuid::new_v4().simple()));
    let written = (|| {
        let mut f = fs::File::create_new(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// 画面から来たファイル名を、フォルダの直下の一覧に出るファイルのパスにする。
/// 区切り文字・`..`・`.` で始まる名前 (一時ファイル)・知らない拡張子は受け付けない (フォルダの外のファイルを読ませない・消させない)
pub fn entry_path(dir: &Path, name: &str) -> Option<(PathBuf, Language)> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\', ':']) || name.chars().any(char::is_control) {
        return None;
    }
    let path = dir.join(name);
    if path.parent() != Some(dir) {
        return None;
    }
    let lang = language_of(&path)?;
    Some((path, lang))
}

/// 一覧の題 (spec 02 D14)。本文の 1 行目から作り、そこに字も数字も無ければ (`{` `[` `---` など) ファイル名から作る
fn entry_title(name: &str, preview: &str) -> String {
    let from_content = note::title_from_content(preview);
    if !note::is_untitled(&from_content) && from_content.chars().any(char::is_alphanumeric) {
        return from_content;
    }
    title_from_name(name)
}

/// `YYYY-MM-DD_HHMM_題 (2).ext` → `題`。日時と番号の無い名前 (手で置いたファイル) は拡張子だけを除く
fn title_from_name(name: &str) -> String {
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let b = stem.as_bytes();
    let dated = b.len() > 16
        && b[..16].iter().enumerate().all(|(i, &c)| match i {
            4 | 7 => c == b'-',
            10 | 15 => c == b'_',
            _ => c.is_ascii_digit(),
        });
    let rest = if dated { &stem[16..] } else { stem };
    let rest = match rest.rfind(" (") {
        Some(i) if rest.ends_with(')') && rest[i + 2..rest.len() - 1].chars().all(|c| c.is_ascii_digit()) && i > 0 => &rest[..i],
        _ => rest,
    };
    note::short_title(rest)
}

/// 一覧 (spec 02 D11)。フォルダの直下の、11 種 (spec 05 D1 で .lean を足した) の拡張子のファイル。新しい順。フォルダが無ければ空
pub fn list(dir: &Path) -> io::Result<Vec<ArchiveEntry>> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
        let Some((path, language)) = entry_path(dir, &name) else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        // 読めないファイルは一覧から外すだけ (戻すときにもう一度読んで、そこでエラーにする)
        let Ok(head) = read_head(&path) else { continue };
        let head = strip_bom(&head);
        // 4 KB で切った所が文字の途中なら、その文字は落とす (置き換え文字を末尾に出さない)
        let cut = match std::str::from_utf8(head) {
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            _ => head.len(),
        };
        let preview = String::from_utf8_lossy(&head[..cut]).into_owned();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as i64);
        out.push(ArchiveEntry {
            title: entry_title(&name, &preview),
            name,
            language,
            modified_ms,
            size_bytes: meta.len(),
            preview,
        });
    }
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

/// 戻せないファイル (InvalidData の中身)。利用者に見せる文は表示の言語で作る (spec 06 D4)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestoreRefusal {
    TooLarge,
    NotUtf8,
}

impl RestoreRefusal {
    pub fn text(self) -> Text {
        let mb = RESTORE_LIMIT_BYTES / 1024 / 1024;
        match self {
            RestoreRefusal::TooLarge => tr(format!("{mb} MB を超えるファイルは戻せません"), format!("files over {mb} MB can't be restored")),
            RestoreRefusal::NotUtf8 => tr("UTF-8 でないファイルは戻せません", "files that aren't UTF-8 can't be restored"),
        }
    }
}

impl std::fmt::Display for RestoreRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text().en)
    }
}

impl std::error::Error for RestoreRefusal {}

/// 戻すために全部読む (spec 02 D10)。UTF-8 でない・大きすぎるファイルは InvalidData (中身は RestoreRefusal)。先頭の BOM は落とす
pub fn read_for_restore(path: &Path) -> io::Result<String> {
    let len = fs::metadata(path)?.len();
    if len > RESTORE_LIMIT_BYTES {
        return Err(io::Error::new(ErrorKind::InvalidData, RestoreRefusal::TooLarge));
    }
    let bytes = fs::read(path)?;
    let text = std::str::from_utf8(strip_bom(&bytes)).map_err(|_| io::Error::new(ErrorKind::InvalidData, RestoreRefusal::NotUtf8))?;
    Ok(text.to_owned())
}

/// フォルダを OS のファイルマネージャで開く。shell のプラグインを足さず、OS のコマンドを起こす (Kataribe と同じ)。
/// explorer は開けても 1 を返すことがあるので、終わり方は見ない
pub fn open_in_file_manager(dir: &Path) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program).arg(dir).spawn().map(|_| ())
}

fn read_head(path: &Path) -> io::Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(PREVIEW_BYTES);
    fs::File::open(path)?.take(PREVIEW_BYTES as u64).read_to_end(&mut buf)?;
    Ok(buf)
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    #[test]
    fn export_names_are_title_dot_extension_and_avoid_reserved_names() {
        // spec 01 D38 の 3 回目 (data_contract Export.name)
        assert_eq!(export_file_name("買い物", Language::Markdown), "買い物.md");
        assert_eq!(export_file_name("a/b: c?.", Language::Python), "a_b_ c_.py");
        assert_eq!(export_file_name("", Language::Sql), format!("{}.sql", note::untitled()));
        assert_eq!(export_file_name("con", Language::Plaintext), "con_.txt");
        assert_eq!(export_file_name("LPT1", Language::Json), "LPT1_.json");
        assert_eq!(export_file_name("console", Language::Plaintext), "console.txt");
    }

    #[test]
    fn every_language_has_an_extension_and_back() {
        for (lang, ext) in EXTENSIONS {
            assert_eq!(extension(lang), ext);
            assert_eq!(language_of(Path::new(&format!("a.{ext}"))), Some(lang));
            assert_eq!(language_of(Path::new(&format!("a.{}", ext.to_uppercase()))), Some(lang));
        }
        assert_eq!(language_of(Path::new("a.exe")), None);
        assert_eq!(language_of(Path::new("md")), None);
    }

    #[test]
    fn sanitize_replaces_characters_windows_rejects() {
        assert_eq!(sanitize_title(r#"a<b>c:d"e/f\g|h?i*j"#), "a_b_c_d_e_f_g_h_i_j");
        assert_eq!(sanitize_title("タブ\tと\u{7}"), "タブ_と_");
        assert_eq!(sanitize_title("終わりに点. . "), "終わりに点");
        assert_eq!(sanitize_title(" .. "), note::UNTITLED_JA);
        assert_eq!(sanitize_title("買い物リスト"), "買い物リスト");
    }

    #[test]
    fn base_name_uses_given_time_zone_and_creation_time() {
        // 2026-12-09T23:15:00Z は日本時間で 12-10 08:15
        let ms = DateTime::parse_from_rfc3339("2026-12-09T23:15:00Z").unwrap().timestamp_millis();
        let jst = FixedOffset::east_opt(9 * 3600).unwrap();
        assert_eq!(base_name(ms, &jst, "買い物リスト"), "2026-12-10_0815_買い物リスト");
        let utc = FixedOffset::east_opt(0).unwrap();
        assert_eq!(base_name(ms, &utc, "a/b"), "2026-12-09_2315_a_b");
    }

    #[test]
    fn free_path_numbers_collisions() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let first = free_path(dir, "x", "md").unwrap();
        assert_eq!(first, dir.join("x.md"));
        fs::write(&first, "").unwrap();
        assert_eq!(free_path(dir, "x", "md").unwrap(), dir.join("x (2).md"));
        assert_eq!(free_path(dir, "x", "py").unwrap(), dir.join("x.py"));
    }

    #[test]
    fn write_durable_replaces_and_leaves_no_tmp_even_on_failure() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("a.md");
        write_durable(&path, "一".as_bytes()).unwrap();
        write_durable(&path, "二".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "二");
        // rename の先がフォルダなら失敗する。一時ファイルは残らない
        let blocked = tmp.path().join("blocked.md");
        fs::create_dir(&blocked).unwrap();
        assert!(write_durable(&blocked, b"x").is_err());
        let names: Vec<String> = fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| !n.contains(".tmp.")), "{names:?}");
    }

    #[test]
    fn entry_path_accepts_only_known_files_directly_inside() {
        let dir = Path::new("/archive");
        assert_eq!(entry_path(dir, "2026-12-10_0815_a.md"), Some((dir.join("2026-12-10_0815_a.md"), Language::Markdown)));
        assert_eq!(entry_path(dir, "メモ.TXT").map(|(_, l)| l), Some(Language::Plaintext));
        assert_eq!(entry_path(dir, "証明.lean").map(|(_, l)| l), Some(Language::Lean), "spec 05 D1");
        assert_eq!(extension(Language::Lean), "lean");
        for bad in ["", "../a.md", "..\\a.md", "sub/a.md", "C:a.md", ".a.md.tmp.x", ".hidden.md", "a.exe", "a", "a\u{0}.md", ".."] {
            assert_eq!(entry_path(dir, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn list_shows_known_files_newest_first_and_skips_the_rest() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert_eq!(list(&dir.join("まだ無い")).unwrap(), vec![]);
        fs::write(dir.join("old.md"), "# 古い\n本文").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(dir.join("new.py"), "\u{feff}print('新しい')").unwrap();
        fs::write(dir.join("image.png"), [0u8, 1, 2]).unwrap();
        fs::write(dir.join(".x.md.tmp.123"), "書きかけ").unwrap();
        fs::create_dir(dir.join("folder.md")).unwrap();
        fs::write(dir.join("big.txt"), "あ".repeat(PREVIEW_BYTES)).unwrap();
        // 更新時刻を揃えて並びを決める (big を一番古く)
        let set = |n: &str, secs: u64| {
            let f = fs::File::options().write(true).open(dir.join(n)).unwrap();
            f.set_modified(UNIX_EPOCH + std::time::Duration::from_secs(secs)).unwrap();
        };
        set("big.txt", 1_000);
        set("old.md", 2_000);
        set("new.py", 3_000);

        let got = list(dir).unwrap();
        let names: Vec<&str> = got.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["new.py", "old.md", "big.txt"]);
        assert_eq!(got[0].language, Language::Python);
        assert_eq!(got[0].preview, "print('新しい')", "BOM は落とす");
        assert_eq!(got[1].title, "古い");
        assert_eq!(got[1].modified_ms, 2_000_000);
        assert_eq!(got[2].preview, "あ".repeat(PREVIEW_BYTES / 3), "先頭だけ読み、途中で切れた文字は落とす");
        assert_eq!(got[2].size_bytes, (PREVIEW_BYTES * 3) as u64);
    }

    #[test]
    fn titles_fall_back_to_the_file_name_when_the_first_line_has_no_words() {
        // spec 02 D14: 完了したフォームの答え (JSON) の題が「{」になった (実機の確認 2026-12-10)
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::write(dir.join("2026-12-10_2015_P2 フォームの確認.json"), "{\n  \"a\": 1\n}").unwrap();
        fs::write(dir.join("2026-12-10_2016_答え (2).json"), "[\n  1\n]").unwrap();
        fs::write(dir.join("手で置いた.md"), "---\ntitle: x\n---").unwrap();
        fs::write(dir.join("2026-12-10_2017_見出し.md"), "# ふつうの見出し").unwrap();
        fs::write(dir.join("空.txt"), "").unwrap();
        let titles: std::collections::HashMap<String, String> = list(dir).unwrap().into_iter().map(|e| (e.name, e.title)).collect();
        assert_eq!(titles["2026-12-10_2015_P2 フォームの確認.json"], "P2 フォームの確認");
        assert_eq!(titles["2026-12-10_2016_答え (2).json"], "答え");
        assert_eq!(titles["手で置いた.md"], "手で置いた");
        assert_eq!(titles["2026-12-10_2017_見出し.md"], "ふつうの見出し", "1 行目に字があれば今までどおり本文から");
        assert_eq!(titles["空.txt"], "空");
    }

    #[test]
    fn read_for_restore_refuses_non_utf8_and_huge_files() {
        let tmp = tempfile::tempdir().unwrap();
        let ok = tmp.path().join("ok.md");
        fs::write(&ok, "\u{feff}本文").unwrap();
        assert_eq!(read_for_restore(&ok).unwrap(), "本文");
        let sjis = tmp.path().join("sjis.txt");
        fs::write(&sjis, [0x82, 0xA0, 0x82, 0xA2]).unwrap(); // Shift_JIS の「あい」
        let e = read_for_restore(&sjis).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::InvalidData);
        assert_eq!(e.get_ref().and_then(|r| r.downcast_ref::<RestoreRefusal>()), Some(&RestoreRefusal::NotUtf8), "文は表示の言語で作れるように種類で返す");
        let huge = tmp.path().join("huge.txt");
        fs::File::create(&huge).unwrap().set_len(RESTORE_LIMIT_BYTES + 1).unwrap();
        assert_eq!(read_for_restore(&huge).unwrap_err().kind(), ErrorKind::InvalidData);
    }
}
