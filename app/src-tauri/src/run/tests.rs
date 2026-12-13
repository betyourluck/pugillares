//! 実行の作り (spec 05)。Python は本物を起こす (CI の Windows・Mac のランナーにもある)。Lean は起こし方だけを見る

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::*;

const WAIT: Duration = Duration::from_secs(20);

fn python() -> String {
    if cfg!(windows) { "python".into() } else { "python3".into() }
}

fn settings() -> RunSettings {
    RunSettings { python: python(), lean: "lean".into(), lake: "lake".into(), lean_project: String::new() }
}

#[test]
fn settings_default_when_missing_and_refuse_malformed_without_overwriting() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("run.json");
    let d = load_settings(&path).unwrap();
    assert_eq!(d, RunSettings::default());
    assert_eq!(d.lean, "lean");
    assert_eq!(d.python, if cfg!(windows) { "python" } else { "python3" });
    assert!(!path.exists(), "読むだけでは書かない");

    std::fs::write(&path, "{ 壊れ").unwrap();
    let e = load_settings(&path).unwrap_err();
    assert!(e.message.contains("run.json"), "{e}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ 壊れ", "上書きしない");
}

#[test]
fn save_trims_and_puts_back_defaults_for_empty_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("run.json");
    let saved = save_settings(
        &path,
        RunSettings { python: "  C:/Py/python.exe ".into(), lean: " ".into(), lake: "lake".into(), lean_project: " D:/proj ".into() },
    )
    .unwrap();
    assert_eq!(saved.python, "C:/Py/python.exe");
    assert_eq!(saved.lean, "lean", "空は既定");
    assert_eq!(saved.lean_project, "D:/proj");
    assert_eq!(load_settings(&path).unwrap(), saved);
}

#[test]
fn plans_python_lean_and_lake_project() {
    let file = Path::new("/cache/run/abc.py");
    let p = plan(&settings(), Language::Python, file).unwrap();
    assert_eq!(p.program, python());
    assert_eq!(p.args, ["-X", "utf8", "/cache/run/abc.py"]);
    assert_eq!(p.cwd, Path::new("/cache/run"));
    assert!(p.env.contains(&("PYTHONIOENCODING".into(), "utf-8".into())));
    assert!(p.env.contains(&("PYTHONUNBUFFERED".into(), "1".into())));

    let file = Path::new("/cache/run/abc.lean");
    assert_eq!(p.format, OutputFormat::Plain);
    assert_eq!(p.hide.as_deref(), Some("/cache/run/abc.py"), "道は「このタブ」に置き換える (D9)");

    let p = plan(&settings(), Language::Lean, file).unwrap();
    assert_eq!(p.program, "lean");
    assert_eq!(p.args, ["--json", "/cache/run/abc.lean"], "Lean は --json (D9)");
    assert_eq!(p.cwd, Path::new("/cache/run"));
    assert_eq!(p.format, OutputFormat::LeanJson);

    let with_project = RunSettings { lean_project: "/work/proj".into(), ..settings() };
    let p = plan(&with_project, Language::Lean, file).unwrap();
    assert_eq!(p.program, "lake");
    assert_eq!(p.args, ["env", "lean", "--json", "/cache/run/abc.lean"]);
    assert_eq!(p.format, OutputFormat::LeanJson);
    assert_eq!(p.cwd, Path::new("/work/proj"));

    let e = plan(&settings(), Language::Rust, file).unwrap_err();
    assert!(e.message.contains("Python") && e.message.contains("Lean"), "{e}");
}

#[test]
fn source_is_written_with_the_language_extension() {
    let tmp = tempfile::tempdir().unwrap();
    let f = write_source(&tmp.path().join("run"), "abc", Language::Lean, "#eval 1").unwrap();
    assert_eq!(f, tmp.path().join("run").join("abc.lean"));
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "#eval 1");
    let e = write_source(tmp.path(), "../x", Language::Python, "").unwrap_err();
    assert!(e.message.contains("id"), "道の外に書かない: {e}");
}

#[test]
fn utf8_chunks_are_joined_across_reads_and_crlf_becomes_lf() {
    let mut pending = Vec::new();
    let mut out = Vec::new();
    for b in "あ\r\nい".as_bytes() {
        pending.push(*b);
        out.extend(take_lines(&mut pending, false));
    }
    out.extend(take_lines(&mut pending, true));
    assert_eq!(out, ["あ\n", "い"]);
    let mut bad = vec![0xff, b'a'];
    assert_eq!(take_lines(&mut bad, true), ["\u{fffd}a"]);
}

/// 届いたものを貯める知らせ先
struct Seen {
    output: Arc<Mutex<Vec<(Stream, String)>>>,
    done: mpsc::Receiver<RunResult>,
    sinks: Sinks,
}

fn seen() -> Seen {
    let output = Arc::new(Mutex::new(Vec::new()));
    let (tx, done) = mpsc::channel();
    let out = output.clone();
    let tx = Mutex::new(tx);
    let sinks = Sinks {
        on_output: Arc::new(move |_run: &str, s: Stream, t: &str| out.lock().unwrap().push((s, t.to_owned()))),
        on_finished: Arc::new(move |r: &RunResult| {
            let _ = tx.lock().unwrap().send(r.clone());
        }),
    };
    Seen { output, done, sinks }
}

fn py(dir: &Path, code: &str) -> RunPlan {
    let f = write_source(dir, "note", Language::Python, code).unwrap();
    plan(&settings(), Language::Python, &f).unwrap()
}

fn text(s: &Seen, stream: Stream) -> String {
    s.output.lock().unwrap().iter().filter(|(k, _)| *k == stream).map(|(_, t)| t.as_str()).collect()
}

#[test]
fn runs_python_and_streams_stdout_stderr_and_the_exit_code() {
    let tmp = tempfile::tempdir().unwrap();
    let runner = Runner::default();
    let s = seen();
    let code = "import sys\nprint('日本語')\nprint('おかしい', file=sys.stderr)\nsys.exit(3)\n";
    let run_id = runner.start("note", py(tmp.path(), code), s.sinks.clone()).unwrap();
    let r = s.done.recv_timeout(WAIT).expect("終わる");
    assert_eq!(r.run_id, run_id);
    assert_eq!(r.id, "note");
    assert_eq!(r.exit_code, Some(3));
    assert!(!r.killed && !r.truncated && r.error.is_none(), "{r:?}");
    assert_eq!(text(&s, Stream::Stdout), "日本語\n");
    assert_eq!(text(&s, Stream::Stderr), "おかしい\n");
    assert!(!runner.is_running(), "終われば次を起こせる");
}

#[test]
fn stop_kills_the_run_and_only_one_runs_at_a_time() {
    let tmp = tempfile::tempdir().unwrap();
    let runner = Runner::default();
    let s = seen();
    let code = "import time\nprint('始め', flush=True)\ntime.sleep(60)\nprint('終わり')\n";
    let run_id = runner.start("note", py(tmp.path(), code), s.sinks.clone()).unwrap();
    let t0 = Instant::now();
    while !text(&s, Stream::Stdout).contains("始め") {
        assert!(t0.elapsed() < WAIT, "始めが届く");
        std::thread::sleep(Duration::from_millis(20));
    }
    let other = seen();
    let e = runner.start("note2", py(&tmp.path().join("b"), "print(1)"), other.sinks.clone()).unwrap_err();
    assert!(e.message.contains("実行中"), "{e}");

    runner.stop("違う id");
    assert!(runner.is_running(), "知らない run_id では止めない");
    runner.stop(&run_id);
    let r = s.done.recv_timeout(Duration::from_secs(10)).expect("止まる");
    assert!(r.killed, "{r:?}");
    assert_eq!(r.exit_code, None);
    assert!(t0.elapsed() < Duration::from_secs(30), "眠りを待たない");
    assert!(!text(&s, Stream::Stdout).contains("終わり"));
}

#[test]
fn output_beyond_the_limit_is_dropped_and_reported() {
    let tmp = tempfile::tempdir().unwrap();
    let runner = Runner::default();
    let s = seen();
    runner.start("note", py(tmp.path(), "import sys\nsys.stdout.write('x' * 3_000_000)\n"), s.sinks.clone()).unwrap();
    let r = s.done.recv_timeout(WAIT).expect("終わる");
    assert!(r.truncated, "{r:?}");
    assert_eq!(r.exit_code, Some(0), "捨てても読み続けるので子は詰まらない");
    assert!(text(&s, Stream::Stdout).len() <= OUTPUT_LIMIT_BYTES);
}

#[test]
fn a_missing_program_is_refused_with_a_hint() {
    let runner = Runner::default();
    let s = seen();
    let p = RunPlan {
        program: "pugillares-no-such-program".into(),
        args: vec![],
        cwd: std::env::temp_dir(),
        env: vec![],
        format: OutputFormat::Plain,
        hide: None,
    };
    let e = runner.start("note", p, s.sinks.clone()).unwrap_err();
    assert!(e.message.contains("pugillares-no-such-program") && e.message.contains("設定"), "{e}");
    assert!(!runner.is_running());
}

#[test]
fn version_reads_the_first_line() {
    let v = version_of(&python()).unwrap();
    assert!(v.starts_with("Python 3"), "{v}");
    let e = version_of("pugillares-no-such-program").unwrap_err();
    assert!(e.message.contains("設定"), "{e}");
}

/// spec 05 D9: Lean の --json の 1 通を、流れと見せる文にする
#[test]
fn lean_json_messages_become_plain_output_errors_and_warnings() {
    let info = r#"{"caption":"","data":"\"三\"","fileName":"C:\\x\\a.lean","pos":{"column":0,"line":5},"severity":"information"}"#;
    assert_eq!(lean_message(info), (Stream::Stdout, "\"三\"\n".to_owned()));
    let err = r#"{"data":"Tactic `rfl` failed\n⊢ 1 = 2","fileName":"C:\\x\\a.lean","pos":{"column":22,"line":8},"severity":"error"}"#;
    assert_eq!(lean_message(err), (Stream::Stderr, "8:22: error: Tactic `rfl` failed\n⊢ 1 = 2\n".to_owned()));
    let warn = r#"{"data":"declaration uses `sorry`","pos":{"column":8,"line":4},"severity":"warning"}"#;
    assert_eq!(lean_message(warn), (Stream::Warning, "4:8: warning: declaration uses `sorry`\n".to_owned()));
    assert_eq!(lean_message("uncaught exception: 何か\n"), (Stream::Stdout, "uncaught exception: 何か\n".to_owned()), "JSON でない行はそのまま");
}

#[test]
fn output_is_taken_by_lines_and_long_lines_in_pieces() {
    let mut pending = Vec::new();
    let mut got = Vec::new();
    for piece in ["一行", "目\r\n二", "行目\n三"] {
        pending.extend_from_slice(piece.as_bytes());
        got.extend(take_lines(&mut pending, false));
    }
    assert_eq!(got, ["一行目\n", "二行目\n"]);
    assert_eq!(take_lines(&mut pending, true), ["三"]);
    let mut long = "あ".repeat(3000).into_bytes();
    let parts = take_lines(&mut long, false);
    assert!(!parts.is_empty() && parts.iter().all(|p| p.len() <= LINE_PIECE_BYTES), "改行が無くても 4 KB ずつ出す");
}

#[test]
fn python_tracebacks_say_this_tab_instead_of_the_temporary_path() {
    let tmp = tempfile::tempdir().unwrap();
    let runner = Runner::default();
    let s = seen();
    let plan = py(tmp.path(), "x = 1\nraise ValueError('だめ')\n");
    let path = plan.hide.clone().unwrap();
    runner.start("note", plan, s.sinks.clone()).unwrap();
    let r = s.done.recv_timeout(WAIT).expect("終わる");
    assert_eq!(r.exit_code, Some(1));
    let err = text(&s, Stream::Stderr);
    assert!(err.contains("File \"このタブ\", line 2"), "{err}");
    assert!(!err.contains(&path), "{err}");
}

/// 本物の lean があるときだけ (CI のランナーには無い)
#[test]
fn real_lean_errors_are_red_and_results_plain() {
    if version_of("lean").is_err() {
        eprintln!("lean が無いので飛ばす");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let f = write_source(tmp.path(), "note", Language::Lean, "#eval 1 + 1\nexample : 1 = 2 := by rfl\n#eval \"三\"\n").unwrap();
    let runner = Runner::default();
    let s = seen();
    runner.start("note", plan(&settings(), Language::Lean, &f).unwrap(), s.sinks.clone()).unwrap();
    let r = s.done.recv_timeout(Duration::from_secs(120)).expect("終わる");
    assert_eq!(r.exit_code, Some(1));
    assert_eq!(text(&s, Stream::Stdout), "2\n\"三\"\n");
    let err = text(&s, Stream::Stderr);
    assert!(err.starts_with("2:22: error: ") && err.contains("⊢ 1 = 2"), "{err}");
}
