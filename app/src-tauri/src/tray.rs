//! トレイ常駐とサインインで起動 (spec 01 D25)。
//!
//! - 窓は画面の側が隠す (✕・Alt+F4 で、閉じたときの動きが tray のとき)。ここはトレイの絵とメニュー、窓を出すこと、終えることを持つ
//! - トレイのメニューは「開く・新しいメモ・終了」。終了は画面に書きかけを保存させてから quit_app で終える (3 秒で返事が無ければ終える)
//! - サインインで起動するときは OS に --autostart を付けて登録し、その起動は窓を出さずトレイで待つ

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

use crate::error::{CommandError, ErrorCode};
use crate::i18n::{UiLanguage, tr};

/// OS の自動起動に登録する起動に付ける引数。これで起動したときは窓を出さない
pub const AUTOSTART_ARG: &str = "--autostart";

pub const EVENT_TRAY_NEW_NOTE: &str = "tray_new_note";
pub const EVENT_QUIT_REQUESTED: &str = "quit_requested";

/// 「終了」で画面に保存させてから、これだけ待っても quit_app が来なければ終える
const QUIT_FALLBACK: Duration = Duration::from_secs(3);

/// トレイの絵は、画面ができてからこれだけ後に作る。窓を出す道筋を待たせない (spec 01 D9。先に作ると起動が約 50 ms 遅れた)
const TRAY_DELAY: Duration = Duration::from_millis(500);

/// この起動は窓を出さずにトレイで待つか (サインインで起動したとき)
pub struct Launch {
    pub hidden: bool,
    tray_built: AtomicBool,
}

impl Launch {
    pub fn new(hidden: bool) -> Self {
        Self { hidden, tray_built: AtomicBool::new(false) }
    }
}

/// トレイの絵を作る (1 回だけ)。待ってから主のスレッドで作る。画面ができたとき (window_ready) と、画面が来ないときの保険から呼ぶ
pub fn build_tray_later(app: &AppHandle, delay: Duration) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        if app.state::<Launch>().tray_built.swap(true, Ordering::SeqCst) {
            return;
        }
        let h = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = build_tray(&h) {
                eprintln!("pugillares: トレイの絵を作れません: {e}");
            }
        });
    });
}

pub fn launched_by_autostart<I: IntoIterator<Item = String>>(args: I) -> bool {
    args.into_iter().any(|a| a == AUTOSTART_ARG)
}

/// 窓を出して前に持ってくる
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// トレイのメニューの文言 (開く・新しいメモ・終了)。表示の言語で (spec 06 D4)
fn menu_labels(lang: UiLanguage) -> [&'static str; 3] {
    match lang {
        UiLanguage::Ja => ["開く", "新しいメモ", "終了"],
        UiLanguage::En => ["Open", "New note", "Quit"],
    }
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let [open, new_note, quit] = menu_labels(crate::i18n::current());
    let open = MenuItem::with_id(app, "open", open, true, None::<&str>)?;
    let new_note = MenuItem::with_id(app, "new_note", new_note, true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
    Menu::with_items(app, &[&open, &new_note, &sep, &quit])
}

/// 表示の言語が変わったら、トレイのメニューを今の言語で作り直す。まだトレイが無ければ何もしない (作るときに今の言語で作る)
pub fn relabel(app: &AppHandle) {
    let h = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = h.tray_by_id("main") {
            match tray_menu(&h) {
                Ok(menu) => {
                    let _ = tray.set_menu(Some(menu));
                }
                Err(e) => eprintln!("pugillares: トレイのメニューを作り直せません: {e}"),
            }
        }
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app)?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("pugillares")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "new_note" => {
                show_main(app);
                let _ = app.emit(EVENT_TRAY_NEW_NOTE, ());
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// 画面に書きかけを保存させてから終える。画面が応えなければ (固まった・まだ読み込み中) 少し待って終える
fn request_quit(app: &AppHandle) {
    if app.emit(EVENT_QUIT_REQUESTED, ()).is_err() {
        app.exit(0);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(QUIT_FALLBACK).await;
        app.exit(0);
    });
}

/// 画面ができた。窓を出す。ただしサインインで起動したときは出さない (トレイで待つ)
#[tauri::command]
pub fn window_ready(app: AppHandle, launch: State<'_, Launch>) {
    // 入口と show() の後の時刻 (data_contract BenchHook.marks v27 — Mac で画面から呼んで返るまでが遅い内訳を分ける)
    crate::bench::mark("window_ready_in");
    build_tray_later(&app, TRAY_DELAY);
    if !launch.hidden
        && let Some(w) = app.get_webview_window("main")
    {
        let _ = w.show();
    }
    crate::bench::mark("window_ready_shown");
}

/// AI が足したタブへ切り替えるとき、窓も前に出す (spec 03 D7)。トレイの「開く」と同じ
#[tauri::command]
pub fn raise_window(app: AppHandle) {
    show_main(&app);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn autostart_status(app: AppHandle) -> Result<bool, CommandError> {
    app.autolaunch().is_enabled().map_err(|e| CommandError::new(ErrorCode::Io, tr(format!("自動起動の状態を読めません: {e}"), format!("couldn't read the autostart setting: {e}"))))
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, CommandError> {
    let al = app.autolaunch();
    let r = if enabled { al.enable() } else { al.disable() };
    r.map_err(|e| CommandError::new(
            ErrorCode::Io,
            tr(
                format!("自動起動を{}: {e}", if enabled { "登録できません" } else { "外せません" }),
                format!("couldn't {} autostart: {e}", if enabled { "register" } else { "remove" }),
            ),
        ))?;
    al.is_enabled().map_err(|e| CommandError::new(ErrorCode::Io, tr(format!("自動起動の状態を読めません: {e}"), format!("couldn't read the autostart setting: {e}"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn トレイのメニューは表示の言語で() {
        assert_eq!(menu_labels(UiLanguage::Ja), ["開く", "新しいメモ", "終了"]);
        assert_eq!(menu_labels(UiLanguage::En), ["Open", "New note", "Quit"]);
    }

    #[test]
    fn autostart_launch_is_detected_from_the_argument() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(launched_by_autostart(args(&["pugillares.exe", "--autostart"])));
        assert!(!launched_by_autostart(args(&["pugillares.exe"])));
        assert!(!launched_by_autostart(args(&["pugillares.exe", "--autostart=1"])));
    }
}
