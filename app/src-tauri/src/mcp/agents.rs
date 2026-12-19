//! 宛先の ID と鍵 (data_contract AgentId — spec 07 D7・D9・D10)。
//!
//! `{app_data_dir}/mcp_agents.json` に ID の一覧・送る前に確かめるか (消した ID は一覧から外すだけ — spec 07 D7、v46)、`{app_data_dir}/mcp_agent_tokens/<id>` に鍵。
//! 読めない・形が違うときは ID の鍵を全部断り (名前の無い鍵は通す)、上書きしない (McpSettings と同じ — Fuseforks #70)。
//! 鍵はログ・エラー・イベント・画面に出さない (agent_connect_line でコピーするだけ)。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tokio::sync::watch;

use serde::{Deserialize, Serialize};

use super::Caller;
use super::token::Token;
use crate::error::{CommandError, ErrorCode};
use crate::i18n::{Text, tr};
use crate::note::{self, USER};
use crate::store::write_atomic;

const FILE: &str = "mcp_agents.json";
const TOKEN_DIR: &str = "mcp_agent_tokens";
/// 名前の無い鍵 (今までの利用者の鍵 — data_contract McpServer.token)
const UNNAMED_FILE: &str = "mcp_token";
const DESCRIPTION_MAX_CHARS: usize = 200;

/// data_contract AgentId の 1 つ
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentEntry {
    pub id: String,
    pub description: String,
    pub created_at_ms: i64,
    /// ID ごとの ON・OFF (spec 07 D14)。OFF の鍵は口に一切つながらない。v47 までのファイルには無い (ON)
    #[serde(default = "on")]
    pub enabled: bool,
    /// v47 の範囲のチェック。読んで捨てる (書かない — spec 07 D14 でやめた)
    #[serde(default, rename = "full_access", skip_serializing)]
    legacy_full_access: Option<bool>,
}

fn on() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentsFile {
    #[serde(default)]
    agents: Vec<AgentEntry>,
    /// v46 より前の墓標。読んで捨てる (書かない) — 消した ID はまた作れる (spec 07 D7)
    #[serde(default, rename = "retired", skip_serializing)]
    _legacy_retired: Vec<String>,
    /// 送る前に確かめる (spec 07 D9 — 既定オン)
    #[serde(default = "yes")]
    confirm_before_delivery: bool,
}

fn yes() -> bool {
    true
}

impl Default for AgentsFile {
    fn default() -> Self {
        Self { agents: Vec::new(), _legacy_retired: Vec::new(), confirm_before_delivery: true }
    }
}

/// 設定画面へ返す一覧 (data_contract commands.list_agents)。鍵は載せない
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentList {
    pub agents: Vec<AgentEntry>,
    pub confirm_before_delivery: bool,
    /// 名前の無い鍵がまだあるか (spec 07 D13)
    pub unnamed_key: bool,
}

struct Inner {
    /// 読めなかったときは利用者に見せる文
    file: Result<AgentsFile, Text>,
    tokens: Vec<(String, Token)>,
    /// 名前の無い鍵 (mcp_token)。作らない — あれば ID に移すか止めるまで使える (spec 07 D13)
    unnamed: Option<Token>,
}

pub struct Agents {
    dir: PathBuf,
    inner: Mutex<Inner>,
    /// ID の ON・OFF と消すことの版 (通知の口が購読を切る合図 — spec 07 D16)
    version: watch::Sender<u64>,
}

impl Agents {
    /// `dir` (app_data_dir) から読む。ファイルが無ければ ID は無い (書かない)
    pub fn load(dir: PathBuf) -> Agents {
        let file = read_file(&dir.join(FILE));
        let tokens = match &file {
            Ok(f) => f.agents.iter().filter_map(|a| Token::load_or_create(&token_path(&dir, &a.id)).ok().map(|t| (a.id.clone(), t))).collect(),
            Err(_) => Vec::new(),
        };
        let unnamed = Token::load_existing(&dir.join(UNNAMED_FILE));
        Agents { dir, inner: Mutex::new(Inner { file, tokens, unnamed }), version: watch::Sender::new(0) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `Authorization` の値が誰の鍵か (data_contract McpServer.caller)。どの鍵とも時間を変えずに比べる。要求ごとに呼ぶので、ON・OFF は次の要求から効く。
    /// OFF の ID の鍵は、知らない鍵と同じ None (口が 401 を返す — spec 07 D14)
    pub fn authenticate(&self, authorization: &[u8]) -> Option<Caller> {
        let inner = self.lock();
        let mut found = None;
        if let Some(t) = &inner.unnamed
            && t.matches_authorization(authorization)
        {
            found = Some(Caller::Unnamed);
        }
        let enabled = |id: &str| inner.file.as_ref().is_ok_and(|f| f.agents.iter().any(|a| a.id == id && a.enabled));
        let mut off = false;
        for (id, token) in &inner.tokens {
            if token.matches_authorization(authorization) && found.is_none() {
                if enabled(id) {
                    found = Some(Caller::Agent { id: id.clone() });
                } else {
                    off = true;
                }
            }
        }
        if off { None } else { found }
    }

    fn file(&self) -> Result<AgentsFile, CommandError> {
        self.lock().file.clone().map_err(|m| CommandError::new(ErrorCode::Io, m))
    }

    pub fn list(&self) -> Result<AgentList, CommandError> {
        let mut f = self.file()?;
        f.agents.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(AgentList { agents: f.agents, confirm_before_delivery: f.confirm_before_delivery, unnamed_key: self.lock().unnamed.is_some() })
    }

    /// 今ある ID か (消した ID は無い)
    pub fn exists(&self, id: &str) -> Result<bool, CommandError> {
        Ok(self.file()?.agents.iter().any(|a| a.id == id))
    }

    pub fn confirm_before_delivery(&self) -> Result<bool, CommandError> {
        Ok(self.file()?.confirm_before_delivery)
    }

    /// ID を作り、鍵を発行する (spec 07 D7)。鍵を書いてから一覧に書く
    pub fn create(&self, now_ms: i64, id: &str, description: &str) -> Result<AgentEntry, CommandError> {
        self.add(now_ms, id, description, None)
    }

    /// 名前の無い鍵を ID に移す (spec 07 D13)。鍵の値はそのまま (つないだままの AI は登録し直さずにその ID になる)。ON で移す。
    /// 「この鍵を使っている AI は 1 つだけか」は画面が利用者に聞いてから呼ぶ
    pub fn adopt_unnamed(&self, now_ms: i64, id: &str, description: &str) -> Result<AgentEntry, CommandError> {
        let Some(token) = self.lock().unnamed.clone() else {
            return Err(CommandError::invalid(tr("名前の無い鍵はありません", "there is no unnamed key")));
        };
        let entry = self.add(now_ms, id, description, Some(token))?;
        self.stop_unnamed()?;
        Ok(entry)
    }

    /// 名前の無い鍵を止める (spec 07 D13)。ファイルを消し、次の要求から断る。無ければ何もしない
    pub fn stop_unnamed(&self) -> Result<(), CommandError> {
        let mut inner = self.lock();
        match std::fs::remove_file(self.dir.join(UNNAMED_FILE)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(CommandError::io(tr("名前の無い鍵を消せません", "couldn't delete the unnamed key"), &e)),
        }
        inner.unnamed = None;
        Ok(())
    }

    /// ID の ON・OFF (spec 07 D14)。OFF の鍵は次の要求から口に入れない。宛先としては残る
    pub fn set_enabled(&self, id: &str, on: bool) -> Result<AgentEntry, CommandError> {
        let mut inner = self.lock();
        let mut f = inner.file.clone().map_err(|m| CommandError::new(ErrorCode::Io, m))?;
        let Some(a) = f.agents.iter_mut().find(|a| a.id == id) else {
            return Err(CommandError::not_found(id));
        };
        a.enabled = on;
        let entry = a.clone();
        write_file(&self.dir, &f)?;
        inner.file = Ok(f);
        drop(inner);
        self.bump();
        Ok(entry)
    }

    fn add(&self, now_ms: i64, id: &str, description: &str, token: Option<Token>) -> Result<AgentEntry, CommandError> {
        if !note::is_valid_agent_id(id) {
            return Err(CommandError::invalid(tr(
                format!("ID は小文字の英数字とハイフンで、英字から始まる 1〜32 字にしてください ({id})"),
                format!("an ID must be 1 to 32 lowercase letters, digits or hyphens, starting with a letter ({id})"),
            )));
        }
        let description = description.trim();
        if description.is_empty() || description.chars().count() > DESCRIPTION_MAX_CHARS {
            return Err(CommandError::invalid(tr(
                format!("説明は 1〜{DESCRIPTION_MAX_CHARS} 字にしてください"),
                format!("the description must be 1 to {DESCRIPTION_MAX_CHARS} characters"),
            )));
        }
        let mut inner = self.lock();
        let mut f = inner.file.clone().map_err(|m| CommandError::new(ErrorCode::Io, m))?;
        if id == USER || f.agents.iter().any(|a| a.id == id) {
            return Err(CommandError::invalid(tr(
                format!("ID {id} は使えません (予約か、もうあります)"),
                format!("the ID {id} can't be used (reserved or already exists)"),
            )));
        }
        let token = match token {
            Some(t) => {
                t.write(&token_path(&self.dir, id))?;
                t
            }
            None => Token::reset(&token_path(&self.dir, id))?,
        };
        let entry = AgentEntry { id: id.to_owned(), description: description.to_owned(), created_at_ms: now_ms, enabled: true, legacy_full_access: None };
        f.agents.push(entry.clone());
        write_file(&self.dir, &f)?;
        inner.file = Ok(f);
        inner.tokens.push((id.to_owned(), token));
        Ok(entry)
    }

    /// ID を消す (spec 07 D7)。鍵を効かなくし、一覧から外す (同じ名前はまた作れる)。宛先付きタブの片付けは呼ぶ側 (NoteStore::remove_addressed_involving)
    pub fn retire(&self, id: &str) -> Result<(), CommandError> {
        let mut inner = self.lock();
        let mut f = inner.file.clone().map_err(|m| CommandError::new(ErrorCode::Io, m))?;
        let Some(at) = f.agents.iter().position(|a| a.id == id) else {
            return Err(CommandError::invalid(tr(format!("ID {id} はありません"), format!("there is no ID {id}"))));
        };
        f.agents.remove(at);
        write_file(&self.dir, &f)?;
        inner.file = Ok(f);
        inner.tokens.retain(|(t, _)| t != id);
        // 一覧から外れたので、鍵のファイルが残っても使われない
        let _ = std::fs::remove_file(token_path(&self.dir, id));
        drop(inner);
        self.bump();
        Ok(())
    }

    fn bump(&self) {
        self.version.send_modify(|v| *v = v.wrapping_add(1));
    }

    /// ID の ON・OFF と消すことの版を見張る (通知の口 — spec 07 D16)
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.version.subscribe()
    }

    /// 今ある ID で ON か (通知の口が購読を続けてよいか)
    pub fn is_enabled(&self, id: &str) -> bool {
        self.lock().file.as_ref().is_ok_and(|f| f.agents.iter().any(|a| a.id == id && a.enabled))
    }

    /// 送る前に確かめるか (spec 07 D9)。オフにしても承認待ちのタブはそのまま (呼ぶ側も何もしない)
    pub fn set_confirm_before_delivery(&self, on: bool) -> Result<(), CommandError> {
        let mut inner = self.lock();
        let mut f = inner.file.clone().map_err(|m| CommandError::new(ErrorCode::Io, m))?;
        f.confirm_before_delivery = on;
        write_file(&self.dir, &f)?;
        inner.file = Ok(f);
        Ok(())
    }

    /// その ID の鍵で登録する 1 行。登録の名前はどれも pugillares (1 つの AI は 1 本の鍵で登録する — spec 07 D13)
    pub fn connect_line(&self, id: &str, port: u16) -> Result<String, CommandError> {
        let inner = self.lock();
        let (_, token) = inner
            .tokens
            .iter()
            .find(|(t, _)| t == id)
            .ok_or_else(|| CommandError::invalid(tr(format!("ID {id} はありません"), format!("there is no ID {id}"))))?;
        Ok(token.connect_line(port))
    }

    /// テストの口に名前の無い鍵を置く (今までの利用者の鍵の代わり)
    #[cfg(test)]
    pub fn install_unnamed_for_test(&self) -> Token {
        let t = Token::generate().expect("乱数");
        t.write(&self.dir.join(UNNAMED_FILE)).expect("書ける");
        self.lock().unnamed = Some(t.clone());
        t
    }

    #[cfg(test)]
    pub fn token_of(&self, id: &str) -> Token {
        self.lock().tokens.iter().find(|(t, _)| t == id).map(|(_, t)| t.clone()).expect("ID の鍵がある")
    }
}

fn token_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(TOKEN_DIR).join(id)
}

fn read_file(path: &Path) -> Result<AgentsFile, Text> {
    let malformed = || {
        tr(
            format!("宛先の ID の設定 ({}) の形が違うので、ID の鍵を断っています。直すか消してください", path.display()),
            format!("the agent ID settings ({}) are malformed, so agent keys are refused. Fix or delete the file", path.display()),
        )
    };
    match std::fs::read(path) {
        Ok(bytes) => {
            let f: AgentsFile = serde_json::from_slice(&bytes).map_err(|_| malformed())?;
            let ok = f.agents.iter().all(|a| note::is_valid_agent_id(&a.id) && a.id != USER);
            if ok { Ok(f) } else { Err(malformed()) }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AgentsFile::default()),
        Err(e) => Err(tr(
            format!("宛先の ID の設定 ({}) を読めないので、ID の鍵を断っています: {e}", path.display()),
            format!("couldn't read the agent ID settings ({}), so agent keys are refused: {e}", path.display()),
        )),
    }
}

fn write_file(dir: &Path, f: &AgentsFile) -> Result<(), CommandError> {
    std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("宛先の ID のフォルダを作れません", "couldn't create the agent ID folder"), &e))?;
    let bytes = serde_json::to_vec_pretty(f).expect("ID の一覧は JSON にできる");
    write_atomic(&dir.join(FILE), &bytes).map_err(|e| CommandError::io(tr("宛先の ID の設定を書けません", "couldn't write the agent ID settings"), &e))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000_000;

    fn bearer(t: &Token) -> Vec<u8> {
        format!("Bearer {}", t.expose()).into_bytes()
    }

    /// 鍵で決まる呼び手の名前 (名前の無い鍵は "(名前なし)")
    fn who(a: &Agents, t: &Token) -> Option<String> {
        a.authenticate(&bearer(t)).map(|c| match c {
            Caller::Unnamed => "(名前なし)".to_owned(),
            Caller::Agent { id } => id,
        })
    }

    fn unnamed_key(dir: &Path) -> Token {
        let t = Token::generate().unwrap();
        std::fs::write(dir.join(UNNAMED_FILE), t.expose()).unwrap();
        t
    }

    #[test]
    fn idのオンオフは書いて残り_オフの鍵は口に入れない() {
        let tmp = tempfile::tempdir().unwrap();
        let a = Agents::load(tmp.path().to_path_buf());
        assert!(a.create(T0, "cc", "Claude Code").unwrap().enabled, "作ったときは ON (spec 07 D14)");
        let cc = a.token_of("cc");
        assert_eq!(a.authenticate(&bearer(&cc)), Some(Caller::Agent { id: "cc".into() }));
        assert!(!a.set_enabled("cc", false).unwrap().enabled);
        assert_eq!(a.authenticate(&bearer(&cc)), None, "OFF の鍵は次の要求から断る");
        assert!(a.exists("cc").unwrap(), "宛先としては残る");
        assert!(!Agents::load(tmp.path().to_path_buf()).list().unwrap().agents[0].enabled, "書いて残る");
        assert_eq!(who(&Agents::load(tmp.path().to_path_buf()), &cc), None, "読み直しても OFF");
        assert!(a.set_enabled("cc", true).unwrap().enabled);
        assert_eq!(who(&a, &cc).as_deref(), Some("cc"));
        assert_eq!(a.set_enabled("nobody", true).unwrap_err().code, ErrorCode::NotFound);
        // v46 までのファイル (enabled 無し) は ON、v47 の full_access は読んで捨てる
        std::fs::write(
            tmp.path().join(FILE),
            r#"{"agents":[{"id":"old","description":"x","created_at_ms":0},{"id":"v47","description":"y","created_at_ms":0,"full_access":false}],"confirm_before_delivery":true}"#,
        )
        .unwrap();
        let b = Agents::load(tmp.path().to_path_buf());
        assert!(b.list().unwrap().agents.iter().all(|x| x.enabled));
        b.set_enabled("old", true).unwrap();
        assert!(!std::fs::read_to_string(tmp.path().join(FILE)).unwrap().contains("full_access"), "書き直すと消える");
    }

    #[test]
    fn 名前の無い鍵は作らず_一つのaiならidに移し_止められる() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let a = Agents::load(dir.to_path_buf());
        assert!(!a.list().unwrap().unnamed_key);
        assert!(!dir.join(UNNAMED_FILE).exists(), "名前の無い鍵は作らない (spec 07 D13)");
        assert_eq!(a.adopt_unnamed(T0, "cc", "x").unwrap_err().code, ErrorCode::InvalidArgument, "無ければ移せない");

        let old = unnamed_key(dir);
        let a = Agents::load(dir.to_path_buf());
        assert!(a.list().unwrap().unnamed_key);
        assert_eq!(a.authenticate(&bearer(&old)), Some(Caller::Unnamed));
        a.create(T0, "cc", "今ある").unwrap();
        assert_eq!(a.adopt_unnamed(T0, "cc", "x").unwrap_err().code, ErrorCode::InvalidArgument, "今ある名前には移せない");
        assert_eq!(a.adopt_unnamed(T0, "user", "x").unwrap_err().code, ErrorCode::InvalidArgument, "予約");
        assert_eq!(a.adopt_unnamed(T0, "Neo", "x").unwrap_err().code, ErrorCode::InvalidArgument, "形");
        let e = a.adopt_unnamed(T0, "neo", "この機械の Claude Code").unwrap();
        assert!(e.enabled);
        assert_eq!(a.authenticate(&bearer(&old)), Some(Caller::Agent { id: "neo".into() }), "同じ鍵のまま名前が付く (登録し直さない)");
        assert!(!dir.join(UNNAMED_FILE).exists() && !a.list().unwrap().unnamed_key);
        let again = Agents::load(dir.to_path_buf());
        assert_eq!(who(&again, &old).as_deref(), Some("neo"));
        assert!(!dir.join(UNNAMED_FILE).exists(), "読み直しても作らない");

        let other = unnamed_key(dir);
        let c = Agents::load(dir.to_path_buf());
        c.stop_unnamed().unwrap();
        assert_eq!(c.authenticate(&bearer(&other)), None, "止めたら次から断る");
        assert!(!dir.join(UNNAMED_FILE).exists() && !c.list().unwrap().unnamed_key);
        c.stop_unnamed().unwrap();
    }

    #[test]
    fn 作ったidは鍵で見分けられ_消すと鍵が効かず_同じidは新しい鍵で作り直せる() {
        let tmp = tempfile::tempdir().unwrap();
        let a = Agents::load(tmp.path().to_path_buf());
        assert!(a.list().unwrap().confirm_before_delivery, "確認の既定はオン (spec 07 D9)");
        assert!(!tmp.path().join(FILE).exists(), "読むだけでは書かない");
        let muse = a.create(T0, "muse", "  ミュゼ — 設計の相談役  ").unwrap();
        assert_eq!(muse.description, "ミュゼ — 設計の相談役");
        a.create(T0, "cc", "Claude Code").unwrap();
        let (tm, tc) = (a.token_of("muse"), a.token_of("cc"));
        assert_ne!(tm, tc);
        assert_eq!(who(&a, &tm).as_deref(), Some("muse"));
        assert_eq!(who(&a, &tc).as_deref(), Some("cc"));
        assert_eq!(a.authenticate(b"Bearer nope"), None);

        // 読み直しても同じ鍵
        let again = Agents::load(tmp.path().to_path_buf());
        assert_eq!(who(&again, &tm).as_deref(), Some("muse"));
        assert_eq!(again.list().unwrap().agents.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["cc", "muse"]);

        a.retire("muse").unwrap();
        assert_eq!(a.authenticate(&bearer(&tm)), None);
        assert!(!token_path(tmp.path(), "muse").exists(), "鍵のファイルも消す");
        assert!(!a.exists("muse").unwrap() && a.exists("cc").unwrap());
        for id in ["cc", "user"] {
            assert_eq!(a.create(T0, id, "x").unwrap_err().code, ErrorCode::InvalidArgument, "{id}: ある・予約");
        }
        // 消した名前はまた作れる。鍵は出し直す (D7 — v46)
        a.create(T0, "muse", "二代目").unwrap();
        let tm2 = a.token_of("muse");
        assert_ne!(tm2, tm);
        assert_eq!(a.authenticate(&bearer(&tm)), None, "前の鍵は効かない");
        assert_eq!(who(&a, &tm2).as_deref(), Some("muse"));
        // v46 より前のファイルの retired は読んで捨てる (ID の鍵を全部断る壊れたファイル扱いにしない)
        std::fs::write(tmp.path().join("mcp_agents.json"), r#"{"agents":[],"retired":["old"],"confirm_before_delivery":true}"#).unwrap();
        let legacy = Agents::load(tmp.path().to_path_buf());
        assert!(legacy.list().is_ok());
        legacy.create(T0, "old", "x").unwrap();
        assert!(!std::fs::read_to_string(tmp.path().join("mcp_agents.json")).unwrap().contains("retired"), "書くときは retired を持たない");
        for id in ["Muse", "1a", ""] {
            assert_eq!(a.create(T0, id, "x").unwrap_err().code, ErrorCode::InvalidArgument, "{id}: 形が違う");
        }
        assert_eq!(a.create(T0, "dots", " ").unwrap_err().code, ErrorCode::InvalidArgument, "説明が空");
        assert_eq!(a.retire("nobody").unwrap_err().code, ErrorCode::InvalidArgument);
    }

    #[test]
    fn 確かめる設定は書いて残る() {
        let tmp = tempfile::tempdir().unwrap();
        let a = Agents::load(tmp.path().to_path_buf());
        a.set_confirm_before_delivery(false).unwrap();
        assert!(!Agents::load(tmp.path().to_path_buf()).confirm_before_delivery().unwrap());
    }

    #[test]
    fn 形の違うファイルではidの鍵を全部断り_上書きしない() {
        let tmp = tempfile::tempdir().unwrap();
        let a = Agents::load(tmp.path().to_path_buf());
        a.create(T0, "cc", "Claude Code").unwrap();
        let tc = a.token_of("cc");
        let broken = r#"{ "agents": [{ "id": "cc", "description": "x", "created_at_ms": 0 }], "extra": 1 }"#;
        std::fs::write(tmp.path().join(FILE), broken).unwrap();
        let b = Agents::load(tmp.path().to_path_buf());
        assert_eq!(b.authenticate(&bearer(&tc)), None);
        assert_eq!(b.list().unwrap_err().code, ErrorCode::Io);
        assert_eq!(b.create(T0, "dots", "x").unwrap_err().code, ErrorCode::Io);
        assert_eq!(b.set_confirm_before_delivery(false).unwrap_err().code, ErrorCode::Io);
        assert_eq!(std::fs::read_to_string(tmp.path().join(FILE)).unwrap(), broken, "手で直す値を消さない");
    }

    #[test]
    fn 登録の1行は名前がpugillaresでidの鍵が入る() {
        let tmp = tempfile::tempdir().unwrap();
        let a = Agents::load(tmp.path().to_path_buf());
        a.create(T0, "muse", "x").unwrap();
        let line = a.connect_line("muse", 39643).unwrap();
        assert!(line.contains(" pugillares http://127.0.0.1:39643/mcp "), "登録の名前はどれも pugillares (spec 07 D13): {line}");
        assert!(line.contains(a.token_of("muse").expose()));
        assert!(a.connect_line("nobody", 39643).is_err());
    }
}
