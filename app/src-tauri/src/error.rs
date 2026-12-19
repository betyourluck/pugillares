//! コマンドの失敗 (data_contract CommandError)

use serde::Serialize;

use crate::i18n::{tr, Text};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    NotFound,
    Expired,
    InvalidArgument,
    Io,
    /// 画面が答えない (窓が無い・応答が無い — spec 03 D9)
    Unavailable,
    /// この鍵では使えない道具 (宛先の ID の鍵 — spec 07 D6)
    PermissionDenied,
    /// 送り手の ID が直近 1 時間に宛先付きタブを上限まで作った (spec 07 D20)
    RateLimited,
}

impl ErrorCode {
    /// ワイヤ上の名前 (serde の snake_case と同じ)。MCP の道具の失敗の文の頭に使う (data_contract McpTools.errors)
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::NotFound => "not_found",
            ErrorCode::Expired => "expired",
            ErrorCode::InvalidArgument => "invalid_argument",
            ErrorCode::Io => "io",
            ErrorCode::Unavailable => "unavailable",
            ErrorCode::PermissionDenied => "permission_denied",
            ErrorCode::RateLimited => "rate_limited",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandError {
    pub code: ErrorCode,
    /// 利用者に見せてよい文。日本語と英語の両方を持ち、画面へは今の表示の言語の方を送る。MCP は英語の方 (spec 06 D4・D5)
    pub message: Text,
}

impl CommandError {
    pub fn new(code: ErrorCode, message: Text) -> Self {
        Self { code, message }
    }

    pub fn not_found(id: &str) -> Self {
        Self::new(ErrorCode::NotFound, tr(format!("メモが見つかりません ({id})"), format!("note not found ({id})")))
    }

    pub fn expired() -> Self {
        Self::new(ErrorCode::Expired, tr("このメモは保持期間を過ぎました", "this note has expired"))
    }

    pub fn invalid(message: Text) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    /// 入出力の失敗。原因 (OS のエラー) を文に含める — 落ちたものの正体を失わないため。原因は訳さない
    pub fn io(what: Text, e: &std::io::Error) -> Self {
        Self::new(ErrorCode::Io, what.suffix(&format!(": {e}")))
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message.en)
    }
}

impl std::error::Error for CommandError {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::{UiLanguage, tests::with_language};
    use serde_json::json;

    #[test]
    fn 画面へは今の表示の言語の文を送り_os_の理由は訳さない() {
        let e = CommandError::io(tr("メモを保存できません", "couldn't save the note"), &std::io::Error::other("disk full"));
        let ja = with_language(UiLanguage::Ja, || serde_json::to_value(&e).unwrap());
        assert_eq!(ja, json!({ "code": "io", "message": "メモを保存できません: disk full" }));
        let en = with_language(UiLanguage::En, || serde_json::to_value(&e).unwrap());
        assert_eq!(en, json!({ "code": "io", "message": "couldn't save the note: disk full" }));
        assert_eq!(e.message.en, "couldn't save the note: disk full", "MCP は言語に関係なく英語の方 (spec 06 D5)");
    }
}
