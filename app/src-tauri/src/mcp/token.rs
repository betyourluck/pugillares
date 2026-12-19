//! 口の鍵 (data_contract McpServer.token)。`{app_data_dir}/mcp_token` に 32 バイトの乱数を 16 進 (64 字) で置く。
//!
//! 鍵はログ・エラーの文・イベント・McpStatus に載せない。`Debug` も中身を出さない (NIK の token.rs と同じ規律)。

use std::path::Path;

use crate::error::CommandError;
use crate::i18n::tr;
use crate::store::write_atomic;

/// 鍵の字数 (32 バイトの 16 進)
pub const TOKEN_LEN: usize = 64;

#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl std::fmt::Debug for Token {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Token(***)")
    }
}

impl Token {
    pub fn generate() -> Result<Token, CommandError> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| CommandError::new(crate::error::ErrorCode::Io, tr(format!("乱数を得られません: {e}"), format!("couldn't get random bytes: {e}"))))?;
        Ok(Token(bytes.iter().map(|b| format!("{b:02x}")).collect()))
    }

    /// 64 字の 16 進か (手で書いた前後の空白・改行は落としてから見る)
    fn parse(text: &str) -> Option<Token> {
        let text = text.trim();
        (text.len() == TOKEN_LEN && text.bytes().all(|b| b.is_ascii_hexdigit())).then(|| Token(text.to_ascii_lowercase()))
    }

    /// 鍵のファイルを読む。無い・読めない・形が違うなら作り直して書く (前の鍵は効かなくなる)
    pub fn load_or_create(path: &Path) -> Result<Token, CommandError> {
        if let Ok(text) = std::fs::read_to_string(path)
            && let Some(t) = Token::parse(&text)
        {
            return Ok(t);
        }
        Token::reset(path)
    }

    /// 鍵のファイルがあれば読む。無い・読めない・形が違えば None (作らない — 名前の無い鍵 mcp_token、spec 07 D13)
    pub fn load_existing(path: &Path) -> Option<Token> {
        std::fs::read_to_string(path).ok().and_then(|text| Token::parse(&text))
    }

    /// 作り直して書く (ID を作るとき)
    pub fn reset(path: &Path) -> Result<Token, CommandError> {
        let t = Token::generate()?;
        t.write(path)?;
        Ok(t)
    }

    /// この鍵を書く (名前の無い鍵を ID に移すとき — 値はそのまま)
    pub fn write(&self, path: &Path) -> Result<(), CommandError> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("MCP の鍵のフォルダを作れません", "couldn't create the MCP key folder"), &e))?;
        }
        write_atomic(path, self.0.as_bytes()).map_err(|e| CommandError::io(tr("MCP の鍵を書けません", "couldn't write the MCP key"), &e))
    }

    /// `Authorization` の値がこの鍵の `Bearer` か。長さと中身によらない時間で比べる
    pub fn matches_authorization(&self, value: &[u8]) -> bool {
        let expected = format!("Bearer {}", self.0);
        let expected = expected.as_bytes();
        let mut diff = expected.len() ^ value.len();
        for (i, &e) in expected.iter().enumerate() {
            diff |= usize::from(e ^ value.get(i).copied().unwrap_or(0));
        }
        diff == 0
    }

    /// Claude Code に登録する 1 行 (data_contract McpServer.connect_line)。名前はどれも pugillares (spec 07 D13)
    pub fn connect_line(&self, port: u16) -> String {
        format!(
            "claude mcp add --scope user --transport http pugillares http://127.0.0.1:{port}{} --header \"Authorization: Bearer {}\"",
            super::ENDPOINT,
            self.0
        )
    }

    /// テストで鍵の中身が要るときだけ使う
    #[cfg(test)]
    pub fn expose(&self) -> &str {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_64_hex_chars_differ_and_do_not_print() {
        let a = Token::generate().unwrap();
        let b = Token::generate().unwrap();
        assert_eq!(a.expose().len(), TOKEN_LEN);
        assert!(a.expose().bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert_eq!(format!("{a:?}"), "Token(***)");
    }

    #[test]
    fn load_keeps_a_good_token_and_replaces_a_bad_one() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("app").join("mcp_token");
        let made = Token::load_or_create(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), made.expose());
        assert_eq!(Token::load_or_create(&path).unwrap(), made, "あればそのまま");
        std::fs::write(&path, format!("{}\r\n", made.expose())).unwrap();
        assert_eq!(Token::load_or_create(&path).unwrap(), made, "手で書いた改行は落とす");
        std::fs::write(&path, "short").unwrap();
        let replaced = Token::load_or_create(&path).unwrap();
        assert_ne!(replaced, made, "形が違えば作り直す");
        let reset = Token::reset(&path).unwrap();
        assert_ne!(reset, replaced);
        assert_eq!(Token::load_or_create(&path).unwrap(), reset);
    }

    #[test]
    fn authorization_must_be_exactly_this_bearer() {
        let t = Token::generate().unwrap();
        let header = format!("Bearer {}", t.expose());
        assert!(t.matches_authorization(header.as_bytes()));
        assert!(!t.matches_authorization(b""));
        assert!(!t.matches_authorization(t.expose().as_bytes()));
        assert!(!t.matches_authorization(format!("bearer {}", t.expose()).as_bytes()));
        assert!(!t.matches_authorization(format!("{header}x").as_bytes()));
        assert!(!t.matches_authorization(&header.as_bytes()[..header.len() - 1]));
        let other = Token::generate().unwrap();
        assert!(!t.matches_authorization(format!("Bearer {}", other.expose()).as_bytes()));
    }

    #[test]
    fn connect_line_registers_for_every_folder() {
        let t = Token::generate().unwrap();
        assert_eq!(
            t.connect_line(39643),
            format!(
                "claude mcp add --scope user --transport http pugillares http://127.0.0.1:39643/mcp --header \"Authorization: Bearer {}\"",
                t.expose()
            )
        );
    }
}
