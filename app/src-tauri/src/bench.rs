//! 起動時間の知らせ (data_contract BenchHook — spec 01 D9)。
//!
//! 環境変数 PUGI_BENCH_OUT があるときだけ、画面が入力できるようになった時点で 1 行の JSON を追記する。無いときは何もしない。
//! 行の形は bench/p0-startup の ready.jsonl と同じ (variant は "app")。メモリは測らない (計測の台本の側で測る)。

use std::io::Write;
use std::sync::OnceLock;

static MAIN_UNIX_MS: OnceLock<i64> = OnceLock::new();

pub fn mark_main() {
    let _ = MAIN_UNIX_MS.set(crate::store::system_now_ms());
}

#[tauri::command]
pub fn bench_ready(app: tauri::AppHandle) {
    let Ok(out) = std::env::var("PUGI_BENCH_OUT") else { return };
    let line = serde_json::json!({
        "variant": "app",
        "run": std::env::var("PUGI_BENCH_RUN").unwrap_or_default(),
        "pid": std::process::id(),
        "main_unix_ms": MAIN_UNIX_MS.get().copied(),
        "ready_unix_ms": crate::store::system_now_ms(),
    });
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
