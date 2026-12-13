//! コマンドの失敗 (data_contract CommandError)

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    NotFound,
    Expired,
    InvalidArgument,
    Io,
    /// 画面が答えない (窓が無い・応答が無い — spec 03 D9)
    Unavailable,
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
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandError {
    pub code: ErrorCode,
    /// 利用者に見せてよい文
    pub message: String,
}

impl CommandError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    pub fn not_found(id: &str) -> Self {
        Self::new(ErrorCode::NotFound, format!("メモが見つかりません ({id})"))
    }

    pub fn expired() -> Self {
        Self::new(ErrorCode::Expired, "このメモは保持期間を過ぎました")
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    /// 入出力の失敗。原因 (OS のエラー) を文に含める — 落ちたものの正体を失わないため
    pub fn io(what: &str, e: &std::io::Error) -> Self {
        Self::new(ErrorCode::Io, format!("{what}: {e}"))
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for CommandError {}
