//! コードの実行 (spec 05 D2〜D5・D8)。Python・Lean の本文を一時ファイルに書き、設定の道で起こして出力を流す。
//!
//! Tauri に依存しない: 殻 (lib.rs) は出力と終わりの知らせ先を渡すだけ。同時に動くのは 1 つ。

use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::error::{CommandError, ErrorCode};
use crate::i18n::tr;
use crate::note::Language;

/// data_contract RunSettings
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunSettings {
    pub python: String,
    pub lean: String,
    pub lake: String,
    #[serde(default)]
    pub lean_project: String,
}

/// 起こすもの (道・引数・作業フォルダ・足す環境変数)
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunPlan {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub format: OutputFormat,
    /// 出力の中でこの文字 (一時ファイルの道) を「このタブ」に置き換える (D9)
    pub hide: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputFormat {
    Plain,
    LeanJson,
}

/// 改行の無い長い行は、これだけずつ出す (D9)
pub const LINE_PIECE_BYTES: usize = 4096;
/// 一時ファイルの道の代わりに見せる文字 (D9)
/// 出力の中の一時ファイルの道の代わりに出す語 (表示の言語 — spec 06 D4)
fn this_tab() -> &'static str {
    match crate::i18n::current() {
        crate::i18n::UiLanguage::Ja => "このタブ",
        crate::i18n::UiLanguage::En => "this tab",
    }
}

/// Lean の --json の 1 行 (data_contract では読まない — lean の出力の形)
#[derive(Deserialize)]
struct LeanMessage {
    severity: String,
    data: String,
    pos: Option<LeanPos>,
}

#[derive(Deserialize)]
struct LeanPos {
    line: u64,
    column: u64,
}

/// Lean の --json の 1 行を、流れと見せる文にする (D9)。information は stdout、error は stderr、warning は warning。
/// 誤りと警告は '行:桁: error: 本文'。JSON でない行はそのまま stdout
pub fn lean_message(line: &str) -> (Stream, String) {
    let Ok(m) = serde_json::from_str::<LeanMessage>(line.trim_end_matches(['\n', '\r'])) else {
        return (Stream::Stdout, line.to_owned());
    };
    let nl = if m.data.ends_with('\n') { "" } else { "\n" };
    let (stream, label) = match m.severity.as_str() {
        "error" => (Stream::Stderr, "error"),
        "warning" => (Stream::Warning, "warning"),
        _ => return (Stream::Stdout, format!("{}{nl}", m.data)),
    };
    let at = m.pos.map(|p| format!("{}:{}: ", p.line, p.column)).unwrap_or_default();
    (stream, format!("{at}{label}: {}{nl}", m.data))
}

/// 貯めたバイトから、改行で終わる行を取り出す (\r\n は \n に)。改行の無いまま長くなったら 4 KB ずつ (文字の途中では切らない)。
/// end なら残りも全部
pub fn take_lines(pending: &mut Vec<u8>, end: bool) -> Vec<String> {
    let mut out = Vec::new();
    loop {
        if let Some(i) = pending.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = pending.drain(..=i).collect();
            out.push(String::from_utf8_lossy(&line).replace("\r\n", "\n"));
        } else if pending.len() > LINE_PIECE_BYTES {
            let cut = match utf8_cut(&pending[..LINE_PIECE_BYTES]) {
                0 => LINE_PIECE_BYTES,
                n => n,
            };
            let piece: Vec<u8> = pending.drain(..cut).collect();
            out.push(String::from_utf8_lossy(&piece).into_owned());
        } else {
            break;
        }
    }
    if end && !pending.is_empty() {
        let rest: Vec<u8> = std::mem::take(pending);
        out.push(String::from_utf8_lossy(&rest).replace("\r\n", "\n"));
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    Stdout,
    Stderr,
    Warning,
}

/// data_contract RunResult
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunResult {
    pub run_id: String,
    pub id: String,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
    pub killed: bool,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 出力の上限 (spec 05 D3)。stdout と stderr を合わせて
pub const OUTPUT_LIMIT_BYTES: usize = 1_048_576;
const SETTINGS_FILE: &str = "run.json";
/// Windows で黒い窓を出さない (CREATE_NO_WINDOW)
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

impl Default for RunSettings {
    fn default() -> Self {
        Self {
            python: if cfg!(windows) { "python" } else { "python3" }.to_owned(),
            lean: "lean".to_owned(),
            lake: "lake".to_owned(),
            lean_project: String::new(),
        }
    }
}

/// `{app_data_dir}/run.json`
pub fn settings_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(SETTINGS_FILE)
}

/// 設定を読む。無ければ既定 (書かない)。形が違えば断る (上書きしない — MCP の設定と同じ)
pub fn load_settings(path: &Path) -> Result<RunSettings, CommandError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<PartialSettings>(&bytes).map(PartialSettings::fill).map_err(|_| {
            CommandError::invalid(tr(
                format!("実行の設定 ({}) の形が違います。設定画面で書き直すか、ファイルを消してください", path.display()),
                format!("the run settings ({}) are malformed. Rewrite them in Settings or delete the file", path.display()),
            ))
        }),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(RunSettings::default()),
        Err(e) => Err(CommandError::io(tr(format!("実行の設定 ({}) を読めません", path.display()), format!("couldn't read the run settings ({})", path.display())), &e)),
    }
}

/// 欄の抜けた run.json も読む (抜けた欄は既定)
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PartialSettings {
    python: Option<String>,
    lean: Option<String>,
    lake: Option<String>,
    lean_project: Option<String>,
}

impl PartialSettings {
    fn fill(self) -> RunSettings {
        normalize(RunSettings {
            python: self.python.unwrap_or_default(),
            lean: self.lean.unwrap_or_default(),
            lake: self.lake.unwrap_or_default(),
            lean_project: self.lean_project.unwrap_or_default(),
        })
    }
}

/// 前後の空白を落とし、空の道は既定に戻す
fn normalize(s: RunSettings) -> RunSettings {
    let d = RunSettings::default();
    let or = |v: String, d: String| if v.trim().is_empty() { d } else { v.trim().to_owned() };
    RunSettings { python: or(s.python, d.python), lean: or(s.lean, d.lean), lake: or(s.lake, d.lake), lean_project: s.lean_project.trim().to_owned() }
}

pub fn save_settings(path: &Path, s: RunSettings) -> Result<RunSettings, CommandError> {
    let s = normalize(s);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("設定のフォルダを作れません", "couldn't create the settings folder"), &e))?;
    }
    let json = serde_json::to_vec_pretty(&s).expect("RunSettings は JSON にできる");
    crate::store::write_atomic(path, &json).map_err(|e| CommandError::io(tr("実行の設定を書けません", "couldn't write the run settings"), &e))?;
    Ok(s)
}

/// 起こし方 (spec 05 D4)
pub fn plan(s: &RunSettings, language: Language, file: &Path) -> Result<RunPlan, CommandError> {
    let file_arg = file.to_string_lossy().into_owned();
    let here = file.parent().map(Path::to_path_buf).unwrap_or_default();
    match language {
        Language::Python => Ok(RunPlan {
            program: s.python.clone(),
            cwd: here,
            env: vec![("PYTHONIOENCODING".into(), "utf-8".into()), ("PYTHONUNBUFFERED".into(), "1".into())],
            format: OutputFormat::Plain,
            hide: Some(file_arg.clone()),
            args: vec!["-X".into(), "utf8".into(), file_arg],
        }),
        // Lean は誤りも結果も標準出力に書き、文字だけでは誤りの終わりが分からないので --json で読む (D9)
        Language::Lean if s.lean_project.is_empty() => Ok(RunPlan {
            program: s.lean.clone(),
            hide: Some(file_arg.clone()),
            args: vec!["--json".into(), file_arg],
            cwd: here,
            env: vec![],
            format: OutputFormat::LeanJson,
        }),
        Language::Lean => Ok(RunPlan {
            program: s.lake.clone(),
            hide: Some(file_arg.clone()),
            args: vec!["env".into(), "lean".into(), "--json".into(), file_arg],
            cwd: PathBuf::from(&s.lean_project),
            env: vec![],
            format: OutputFormat::LeanJson,
        }),
        _ => Err(CommandError::invalid(tr("実行できるのは Python と Lean のタブだけです", "only Python and Lean tabs can be run"))),
    }
}

/// 本文を `{dir}/{id}.py|.lean` に書く。id は UUID の文字だけ (道の外に書かない)
pub fn write_source(dir: &Path, id: &str, language: Language, content: &str) -> Result<PathBuf, CommandError> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(CommandError::invalid(tr(format!("メモの id の形が違います ({id})"), format!("invalid note id ({id})"))));
    }
    std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("実行用のフォルダを作れません", "couldn't create the folder for running"), &e))?;
    let path = dir.join(format!("{id}.{}", crate::archive::extension(language)));
    std::fs::write(&path, content).map_err(|e| CommandError::io(tr("実行用のファイルを書けません", "couldn't write the file to run"), &e))?;
    Ok(path)
}

/// 末尾で割れている文字の始まり (割れていなければ長さ)
fn utf8_cut(b: &[u8]) -> usize {
    let n = b.len();
    for back in 1..=n.min(3) {
        let c = b[n - back];
        if c & 0xC0 == 0x80 {
            continue;
        }
        let need = match c {
            0xF0.. => 4,
            0xE0.. => 3,
            0xC0.. => 2,
            _ => 1,
        };
        return if need > back { n - back } else { n };
    }
    n
}

pub type OnOutput = Arc<dyn Fn(&str, Stream, &str) + Send + Sync>;
pub type OnFinished = Arc<dyn Fn(&RunResult) + Send + Sync>;

/// 出力と終わりの知らせ先
#[derive(Clone)]
pub struct Sinks {
    pub on_output: OnOutput,
    pub on_finished: OnFinished,
}

struct Current {
    run_id: String,
    pid: u32,
    killed: Arc<AtomicBool>,
}

/// 動いている実行 (同時に 1 つ — spec 05 D2)
#[derive(Default)]
pub struct Runner {
    current: Arc<Mutex<Option<Current>>>,
}

impl Runner {
    #[cfg(test)]
    pub fn is_running(&self) -> bool {
        self.current.lock().unwrap().is_some()
    }

    /// 起こして run_id を返す。出力と終わりは sinks へ (別のスレッドから)
    pub fn start(&self, id: &str, plan: RunPlan, sinks: Sinks) -> Result<String, CommandError> {
        let mut current = self.current.lock().unwrap();
        if current.is_some() {
            return Err(CommandError::invalid(tr("ほかのタブで実行中です。■ で止めてから実行してください", "another tab is running. Stop it with ■ first")));
        }
        if !plan.cwd.is_dir() {
            return Err(CommandError::invalid(tr(
                format!("作業フォルダがありません: {}。設定画面の「実行」を確かめてください", plan.cwd.display()),
                format!("the working folder doesn't exist: {}. Check Run in Settings", plan.cwd.display()),
            )));
        }
        let mut cmd = Command::new(&plan.program);
        cmd.args(&plan.args)
            .current_dir(&plan.cwd)
            .envs(plan.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // 止めるときに子 (lake → lean) ごと止める
        }
        let started = Instant::now();
        let mut child = cmd.spawn().map_err(|e| spawn_error(&plan.program, &e))?;
        let run_id = uuid::Uuid::new_v4().to_string();
        let killed = Arc::new(AtomicBool::new(false));
        *current = Some(Current { run_id: run_id.clone(), pid: child.id(), killed: killed.clone() });
        drop(current);

        let budget = Arc::new(Mutex::new(Budget::default()));
        let readers = [
            (child.stdout.take().map(|r| Box::new(r) as Box<dyn Read + Send>), Stream::Stdout),
            (child.stderr.take().map(|r| Box::new(r) as Box<dyn Read + Send>), Stream::Stderr),
        ]
        .into_iter()
        .filter_map(|(r, stream)| r.map(|r| (r, stream)))
        .map(|(r, stream)| {
            let (run_id, sinks, budget) = (run_id.clone(), sinks.clone(), budget.clone());
            // Lean の --json は標準出力だけ
            let format = if stream == Stream::Stdout { plan.format } else { OutputFormat::Plain };
            let hide = plan.hide.clone();
            std::thread::spawn(move || pump(r, stream, format, hide.as_deref(), &run_id, &sinks, &budget))
        })
        .collect::<Vec<_>>();

        let slot = self.current.clone();
        let (run_id2, id) = (run_id.clone(), id.to_owned());
        std::thread::spawn(move || {
            let status = child.wait();
            for r in readers {
                let _ = r.join();
            }
            let killed = killed.load(Ordering::SeqCst);
            let result = RunResult {
                run_id: run_id2.clone(),
                id,
                exit_code: if killed { None } else { status.as_ref().ok().and_then(|s| s.code()) },
                duration_ms: started.elapsed().as_millis() as u64,
                killed,
                truncated: budget.lock().unwrap().truncated,
                error: status.err().map(|e| tr(format!("終わりを待てません: {e}"), format!("couldn't wait for it to finish: {e}")).current().to_owned()),
            };
            {
                let mut cur = slot.lock().unwrap();
                if cur.as_ref().is_some_and(|c| c.run_id == run_id2) {
                    *cur = None;
                }
            }
            (sinks.on_finished)(&result);
        });
        Ok(run_id)
    }

    /// 止める (子のプロセスごと)。知らない run_id・終わったものは何もしない
    pub fn stop(&self, run_id: &str) {
        let pid = {
            let cur = self.current.lock().unwrap();
            match cur.as_ref() {
                Some(c) if c.run_id == run_id => {
                    c.killed.store(true, Ordering::SeqCst);
                    c.pid
                }
                _ => return,
            }
        };
        kill_tree(pid);
    }
}

/// `{program} --version` の出力の 1 行目 (設定画面の「確かめる」)
pub fn version_of(program: &str) -> Result<String, CommandError> {
    let mut cmd = Command::new(program);
    cmd.arg("--version").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| spawn_error(program, &e))?;
    let text = if out.stdout.is_empty() { &out.stderr } else { &out.stdout };
    let line = String::from_utf8_lossy(text).lines().next().unwrap_or("").trim().to_owned();
    if out.status.success() && !line.is_empty() {
        Ok(line)
    } else {
        Err(CommandError::new(ErrorCode::Io, tr(format!("{program} --version が失敗しました: {line}"), format!("{program} --version failed: {line}"))))
    }
}

fn spawn_error(program: &str, e: &std::io::Error) -> CommandError {
    if e.kind() == ErrorKind::NotFound {
        CommandError::new(
            ErrorCode::Io,
            tr(
                format!("{program} が見つかりません。設定画面の「実行」で道を書いてください"),
                format!("{program} was not found. Set its path under Run in Settings"),
            ),
        )
    } else {
        CommandError::io(tr(format!("{program} を起こせません"), format!("couldn't start {program}")), e)
    }
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(unix)]
fn kill_tree(pid: u32) {
    let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// 出した量 (stdout と stderr を合わせて)
#[derive(Default)]
struct Budget {
    used: usize,
    truncated: bool,
}

/// 読んだものを行ごとに文字にして出す (Lean は 1 通ずつ流れを決め、一時ファイルの道は「このタブ」に)。
/// 上限を超えた分は捨てる (読むのは続ける — 子が書けずに詰まらないため)
fn pump(
    mut r: Box<dyn Read + Send>,
    stream: Stream,
    format: OutputFormat,
    hide: Option<&str>,
    run_id: &str,
    sinks: &Sinks,
    budget: &Mutex<Budget>,
) {
    let mut buf = [0u8; 8192];
    let mut pending = Vec::new();
    loop {
        let n = r.read(&mut buf).unwrap_or(0);
        let end = n == 0;
        pending.extend_from_slice(&buf[..n]);
        for line in take_lines(&mut pending, end) {
            let (to, text) = match format {
                OutputFormat::LeanJson => lean_message(&line),
                OutputFormat::Plain => (stream, line),
            };
            let text = match hide {
                Some(h) if !h.is_empty() => text.replace(h, this_tab()),
                _ => text,
            };
            emit(&text, to, run_id, sinks, budget);
        }
        if end {
            return;
        }
    }
}

/// 上限まで出す
fn emit(text: &str, stream: Stream, run_id: &str, sinks: &Sinks, budget: &Mutex<Budget>) {
    if text.is_empty() {
        return;
    }
    let mut b = budget.lock().unwrap();
    let room = OUTPUT_LIMIT_BYTES - b.used;
    let fit = if text.len() <= room {
        text
    } else {
        b.truncated = true;
        let mut cut = room;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        &text[..cut]
    };
    b.used += fit.len();
    drop(b);
    if !fit.is_empty() {
        (sinks.on_output)(run_id, stream, fit);
    }
}

#[cfg(test)]
mod tests;
