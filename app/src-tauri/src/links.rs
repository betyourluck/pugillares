//! プレビューのリンクを OS の既定のブラウザで開く (spec 01 D40 — data_contract open_url)
use std::io;

use tauri::Url;

/// 通すのは http・https だけ。読み直した正規の形 (空白と引用符は %20・%22) を返すので、OS のコマンドの引数を足されない。
/// file: やアプリの起動の形 (ms-settings: など) は、AI の書いたメモから手元のものを動かせてしまうので通さない
pub fn checked(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| url.into())
}

/// 既定のブラウザに渡す。explorer は記号の入った URL でフォルダを開くことがあるので使わない。終わり方は見ない (open_in_file_manager と同じ)
pub fn open(url: &str) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    let (program, before) = ("rundll32", Some("url.dll,FileProtocolHandler"));
    #[cfg(target_os = "macos")]
    let (program, before) = ("open", None::<&str>);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let (program, before) = ("xdg-open", None::<&str>);
    std::process::Command::new(program).args(before).arg(url).spawn().map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_and_https_pass_in_normal_form() {
        assert_eq!(checked("https://example.com/a?b=1&c=2#d").as_deref(), Some("https://example.com/a?b=1&c=2#d"));
        assert_eq!(checked("HTTP://Example.com").as_deref(), Some("http://example.com/"));
        assert_eq!(checked("https://example.com/日本").as_deref(), Some("https://example.com/%E6%97%A5%E6%9C%AC"));
    }

    #[test]
    fn other_schemes_and_broken_urls_are_refused() {
        for raw in ["file:///C:/Windows/System32/calc.exe", "ms-settings:", "javascript:alert(1)", "mailto:a@example.com", "C:\\a.exe", "\\\\host\\share", "example.com", "https://", ""] {
            assert_eq!(checked(raw), None, "{raw}");
        }
    }

    #[test]
    fn spaces_and_quotes_never_reach_the_command_line() {
        for raw in ["https://example.com/a\" --flag", "https://example.com/?q=\" x", "https://example.com/#\" x"] {
            let url = checked(raw).unwrap();
            assert!(!url.contains([' ', '"']), "{url}");
        }
    }
}
