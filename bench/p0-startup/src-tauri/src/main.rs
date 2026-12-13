// spec 01 P0: 起動時間の計測用の殻。画面から「入力できる」の知らせ (p0_ready) を受けたら、
// その時刻とメモリを 1 行の JSON で PUGI_P0_OUT のファイルへ追記し、PUGI_P0_EXIT=1 なら自分で終わる。
// 環境変数が無ければ何もしない (手で起動して眺められる)。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::OpenOptions;
use std::io::Write;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static MAIN_UNIX_MS: OnceLock<u128> = OnceLock::new();

fn now_unix_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// 自分のプロセスと子孫 (WebView2 のプロセスを含む) の作業セットの合計とプロセス数。
/// Mac では WebKit のプロセスが子孫にならないので、この数え方では足りない (spec 01 P0)。
fn memory_of_tree() -> (u64, usize) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    // sysinfo 0.40 から System::new は Result を返す。作れなければメモリは 0 (台本は 0 を「測れない」と読む)
    let Ok(mut sys) = System::new() else { return (0, 0) };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_memory());
    let Ok(me) = sysinfo::get_current_pid() else { return (0, 0) };
    let mut tree = vec![me];
    loop {
        let before = tree.len();
        for (pid, p) in sys.processes() {
            // Windows の親 PID は親が終わった後も残り、PID は使い回される。親より前に起動したものは子ではない
            // (これが無いと、無関係な 289 個を子孫と数えて 3 GB と出た — 2026-12-10 の試走)
            let is_child = p.parent().is_some_and(|pp| {
                tree.contains(&pp) && sys.process(pp).is_some_and(|parent| p.start_time() >= parent.start_time())
            });
            if !tree.contains(pid) && is_child {
                tree.push(*pid);
            }
        }
        if tree.len() == before {
            break;
        }
    }
    let bytes = tree.iter().filter_map(|pid| sys.process(*pid)).map(|p| p.memory()).sum();
    (bytes, tree.len())
}

#[tauri::command]
fn p0_ready(app: tauri::AppHandle, variant: String, nav_start: Option<f64>, script: Option<f64>) {
    let ready_unix_ms = now_unix_ms();
    let Ok(out) = std::env::var("PUGI_P0_OUT") else { return };
    let (mem_tree_bytes, proc_count) = memory_of_tree();
    let line = serde_json::json!({
        "variant": variant,
        "run": std::env::var("PUGI_P0_RUN").ok(),
        "pid": std::process::id(),
        "main_unix_ms": MAIN_UNIX_MS.get().copied().unwrap_or(0) as u64,
        "ready_unix_ms": ready_unix_ms as u64,
        // 画面の側の 2 つ (製品の BenchHook.marks の nav_start・script と同じ意味)。古い画面からは来ない
        "nav_start_unix_ms": nav_start.map(|t| t.round() as u64),
        "script_unix_ms": script.map(|t| t.round() as u64),
        "mem_tree_bytes": mem_tree_bytes,
        "proc_count": proc_count,
    });
    // 書けなかったことを黙って捨てない: 台本は行が無いことを失敗として数える。標準エラーにも出す
    match OpenOptions::new().create(true).append(true).open(&out) {
        Ok(mut f) => {
            if let Err(e) = writeln!(f, "{line}") {
                eprintln!("p0: {out} に書けない: {e}");
            }
        }
        Err(e) => eprintln!("p0: {out} を開けない: {e}"),
    }
    if std::env::var("PUGI_P0_EXIT").as_deref() == Ok("1") {
        app.exit(0);
    }
}

fn main() {
    MAIN_UNIX_MS.get_or_init(now_unix_ms);
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![p0_ready])
        .run(tauri::generate_context!())
        .expect("p0: Tauri を起動できない");
}
