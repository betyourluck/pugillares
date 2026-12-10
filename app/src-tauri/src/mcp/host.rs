//! 待ち受けを設定 (data_contract McpSettings — `{app_data_dir}/mcp.json`) と鍵 (`mcp_token`) に合わせて開け閉めする (spec 03 D3・D4)。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::server::McpServer;
use super::token::Token;
use super::{DEFAULT_PORT, McpStatus, OnAdded, OnStatus};
use crate::error::CommandError;
use crate::notes::Notes;
use crate::store::write_atomic;

const SETTINGS_FILE: &str = "mcp.json";
const TOKEN_FILE: &str = "mcp_token";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct McpSettings {
    enabled: bool,
    port: u16,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self { enabled: true, port: DEFAULT_PORT }
    }
}

/// 設定を読む。無ければ既定 (書かない)。読めない・形が違えば中身を載せない文で断る (Fuseforks #70 — 上書きしない)
fn load_settings(path: &Path) -> Result<McpSettings, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| format!("MCP の設定 ({}) の形が違うので待ち受けません。直すか消してください", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(McpSettings::default()),
        Err(e) => Err(format!("MCP の設定 ({}) を読めないので待ち受けません: {e}", path.display())),
    }
}

pub struct McpHost {
    dir: PathBuf,
    notes: Arc<Notes>,
    on_added: OnAdded,
    on_status: OnStatus,
    server: Option<McpServer>,
    status: McpStatus,
}

impl McpHost {
    /// `dir` は設定と鍵を置くフォルダ (app_data_dir)。まだ待ち受けない ([`McpHost::apply`] で開く)
    pub fn new(dir: PathBuf, notes: Arc<Notes>, on_added: OnAdded, on_status: OnStatus) -> Self {
        Self { dir, notes, on_added, on_status, server: None, status: McpStatus::Off }
    }

    pub fn status(&self) -> McpStatus {
        self.status.clone()
    }

    fn settings_path(&self) -> PathBuf {
        self.dir.join(SETTINGS_FILE)
    }

    fn token_path(&self) -> PathBuf {
        self.dir.join(TOKEN_FILE)
    }

    /// 今の待ち受けを閉じ (ポートが空くまで待つ)、設定のとおりに開き直す
    pub async fn apply(&mut self) -> McpStatus {
        if let Some(s) = self.server.take() {
            s.shutdown().await;
        }
        let status = match load_settings(&self.settings_path()) {
            Err(message) => McpStatus::Failed { port: DEFAULT_PORT, message },
            Ok(s) if !s.enabled => McpStatus::Off,
            Ok(s) => match Token::load_or_create(&self.token_path()) {
                Err(e) => McpStatus::Failed { port: s.port, message: e.message },
                Ok(token) => match McpServer::start(s.port, token, self.notes.clone(), self.on_added.clone()).await {
                    Ok(server) => {
                        let port = server.port();
                        self.server = Some(server);
                        McpStatus::Listening { port }
                    }
                    Err(message) => McpStatus::Failed { port: s.port, message },
                },
            },
        };
        self.status = status.clone();
        (self.on_status)(&status);
        status
    }

    /// 設定を変えて書き、開き直す。設定が読めなければ書かない (手で直した値を消さない)
    async fn change(&mut self, f: impl FnOnce(&mut McpSettings)) -> Result<McpStatus, CommandError> {
        let path = self.settings_path();
        let mut s = load_settings(&path).map_err(|m| CommandError::new(crate::error::ErrorCode::Io, m))?;
        f(&mut s);
        std::fs::create_dir_all(&self.dir).map_err(|e| CommandError::io("MCP の設定のフォルダを作れません", &e))?;
        let bytes = serde_json::to_vec_pretty(&s).expect("設定は JSON にできる");
        write_atomic(&path, &bytes).map_err(|e| CommandError::io("MCP の設定を書けません", &e))?;
        Ok(self.apply().await)
    }

    pub async fn set_enabled(&mut self, enabled: bool) -> Result<McpStatus, CommandError> {
        self.change(|s| s.enabled = enabled).await
    }

    pub async fn set_port(&mut self, port: u16) -> Result<McpStatus, CommandError> {
        if port < 1024 {
            return Err(CommandError::invalid("ポートは 1024〜65535 で選んでください"));
        }
        self.change(|s| s.port = port).await
    }

    /// 鍵を作り直して開き直す。前の鍵の要求は次から 401
    pub async fn regenerate_token(&mut self) -> Result<McpStatus, CommandError> {
        Token::reset(&self.token_path())?;
        Ok(self.apply().await)
    }

    /// Claude Code に登録する 1 行 (鍵が入る)。設定のポートで作る (待ち受けに失敗していても、ポートを直せばそのまま使える)
    pub fn connect_line(&self) -> Result<String, CommandError> {
        let s = load_settings(&self.settings_path()).map_err(|m| CommandError::new(crate::error::ErrorCode::Io, m))?;
        Ok(Token::load_or_create(&self.token_path())?.connect_line(s.port))
    }
}
