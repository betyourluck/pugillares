//! 起動時間の知らせ (data_contract BenchHook — spec 01 D9)。
//!
//! 環境変数 PUGI_BENCH_OUT があるときだけ、画面が入力できるようになった時点で 1 行の JSON を追記する。無いときは何もしない。
//! 行の形は bench/p0-startup の ready.jsonl と同じ (variant は "app")。メモリは測らない (計測の台本の側で測る)。

use std::collections::BTreeMap;
use std::io::Write;
use std::sync::{Mutex, OnceLock};

static MAIN_UNIX_MS: OnceLock<i64> = OnceLock::new();
/// Rust の側の起動の各段 (data_contract BenchHook.marks — setup_start・window_built・setup_end)
static RUST_MARKS: Mutex<Vec<(&'static str, i64)>> = Mutex::new(Vec::new());

pub fn mark_main() {
    let _ = MAIN_UNIX_MS.set(crate::store::system_now_ms());
}

/// 起動の 1 段の時刻を覚える。計測しないときも呼ばれるが、時刻を 1 つ取るだけ。
/// 覚えるのは最初の 1 回だけ (list_notes のように起動の後も呼ばれるコマンドの段があるので、増えも上書きもしない — data_contract v27)
pub fn mark(name: &'static str) {
    if let Ok(mut m) = RUST_MARKS.lock() {
        push_first(&mut m, name, crate::store::system_now_ms());
    }
}

fn push_first(m: &mut Vec<(&'static str, i64)>, name: &'static str, t: i64) {
    if !m.iter().any(|(n, _)| *n == name) {
        m.push((name, t));
    }
}

/// 知らせの 1 行 (data_contract BenchHook.line)。画面の時刻は performance の小数なので整数に丸める
fn ready_line(
    run: &str,
    main_unix_ms: Option<i64>,
    ready_unix_ms: i64,
    rust: &[(&'static str, i64)],
    page: &BTreeMap<String, f64>,
) -> serde_json::Value {
    let mut marks = serde_json::Map::new();
    for (k, v) in rust {
        marks.insert((*k).to_owned(), (*v).into());
    }
    for (k, v) in page {
        marks.insert(k.clone(), (v.round() as i64).into());
    }
    serde_json::json!({
        "variant": "app",
        "run": run,
        "pid": std::process::id(),
        "main_unix_ms": main_unix_ms,
        "ready_unix_ms": ready_unix_ms,
        "marks": marks,
    })
}

#[tauri::command]
pub fn bench_ready(app: tauri::AppHandle, marks: Option<BTreeMap<String, f64>>) {
    let ready_unix_ms = crate::store::system_now_ms();
    let Ok(out) = std::env::var("PUGI_BENCH_OUT") else { return };
    let rust = RUST_MARKS.lock().map(|m| m.clone()).unwrap_or_default();
    let line = ready_line(
        &std::env::var("PUGI_BENCH_RUN").unwrap_or_default(),
        MAIN_UNIX_MS.get().copied(),
        ready_unix_ms,
        &rust,
        &marks.unwrap_or_default(),
    );
    match std::fs::OpenOptions::new().create(true).append(true).open(&out) {
        Ok(mut f) => {
            let _ = writeln!(f, "{line}");
        }
        Err(e) => eprintln!("pugillares: PUGI_BENCH_OUT に書けません: {e}"),
    }
    if std::env::var("PUGI_BENCH_EXIT").as_deref() == Ok("1") {
        app.exit(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stage_keeps_only_its_first_time() {
        // list_notes は起動の後も呼ばれる。起動の段は最初の 1 回で、後の呼び出しで上書きも増えもしない (data_contract v27)
        let mut m = Vec::new();
        push_first(&mut m, "list_notes_in", 100);
        push_first(&mut m, "list_notes_out", 101);
        push_first(&mut m, "list_notes_in", 500);
        assert_eq!(m, vec![("list_notes_in", 100), ("list_notes_out", 101)]);
    }

    #[test]
    fn ready_line_carries_rust_and_page_marks_as_whole_unix_ms() {
        // 起動の各段 (data_contract BenchHook.marks)。画面の時刻は performance の小数なので整数に丸める
        let page = BTreeMap::from([("nav_start".to_owned(), 1_000.4), ("script".to_owned(), 1_200.6)]);
        let rust = vec![("setup_start", 900), ("window_built", 950)];
        let line = ready_line("app-3", Some(800), 1_500, &rust, &page);
        assert_eq!(line["variant"], "app");
        assert_eq!(line["run"], "app-3");
        assert_eq!(line["main_unix_ms"], 800);
        assert_eq!(line["ready_unix_ms"], 1_500);
        assert_eq!(
            line["marks"],
            serde_json::json!({ "setup_start": 900, "window_built": 950, "nav_start": 1000, "script": 1201 })
        );
    }
}
