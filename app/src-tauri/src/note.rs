//! 揮発メモ 1 枚の名詞。形の正本は data_contract.yaml の Note・Language・RetentionPolicy。

use serde::{Deserialize, Serialize};

/// ファイルの形の版 (data_contract Note.v)
pub const NOTE_FILE_VERSION: u32 = 1;

/// 保持期間の選択肢 (RetentionPolicy.choices_ms)。前身と同じ 1h / 6h / 12h / 24h / 3d / 7d
pub const DURATION_CHOICES_MS: [i64; 6] = [3_600_000, 21_600_000, 43_200_000, 86_400_000, 259_200_000, 604_800_000];
pub const DEFAULT_DURATION_MS: i64 = 86_400_000;
/// MCP から書ける本文の上限 (data_contract McpTools.content_limit_bytes — spec 03 D1)
pub const CONTENT_LIMIT_BYTES: usize = 1_048_576;
/// フォームの限り (data_contract McpTools.form_limits — spec 04 D5)
pub const FORM_SCHEMA_LIMIT_BYTES: usize = 262_144;
pub const FORM_ANSWER_LIMIT_BYTES: usize = 1_048_576;
pub const FORM_TITLE_MAX_CHARS: usize = 100;
/// 宛先付きタブが読まれるまでの期限 (data_contract Addressed.expiry — spec 07 D8)。送り手の選んだ期限に関わらない
pub const ADDRESSED_UNREAD_LIMIT_MS: i64 = 604_800_000;
/// 利用者本人の名前 (spec 07 D11・D13)。画面から作った宛先付きタブの from、利用者宛ての to。AI の鍵の from にはならない。ID には作れない
pub const USER: &str = "user";
/// 保持期間の最長。読めなかったファイルを脇に置いておく長さにも使う
pub const MAX_DURATION_MS: i64 = 604_800_000;

/// 中身の無いメモの題。作った時の表示の言語で付ける (spec 06 D4)。画面はどちらも今の言語で出す
pub const UNTITLED_JA: &str = "無題のメモ";
pub const UNTITLED_EN: &str = "Untitled";

/// 今の表示の言語の無題の題
pub fn untitled() -> &'static str {
    match crate::i18n::current() {
        crate::i18n::UiLanguage::Ja => UNTITLED_JA,
        crate::i18n::UiLanguage::En => UNTITLED_EN,
    }
}

/// どちらかの言語の無題の題か
pub fn is_untitled(title: &str) -> bool {
    title == UNTITLED_JA || title == UNTITLED_EN
}
const TITLE_MAX_CHARS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Markdown,
    Javascript,
    Typescript,
    Python,
    Rust,
    Html,
    Css,
    Json,
    Sql,
    Plaintext,
    // spec 05 D1 (data_contract v23)。`///` にすると schemars が MCP の引数の説明に載せる
    Lean,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    pub v: u32,
    pub id: String,
    pub title: String,
    pub content: String,
    pub language: Language,
    pub created_at_ms: i64,
    pub duration_ms: i64,
    pub order: u32,
    /// タブを固定している (spec 01 D36)。固定したタブは order の頭にまとまる。無いファイル (v32 より前) は false として読む
    #[serde(default)]
    pub pinned: bool,
    /// AI に読ませない (spec 03 D10)。MCP の道具から見えない・アーカイブにしまえない。無いファイル (v33 より前) は false として読む
    #[serde(default)]
    pub hidden_from_ai: bool,
    /// 期限が無い (spec 01 D38 の 2 回目)。固定したタブで RetentionSettings.pinned_no_expiry がオンのときだけ true (NoteStore が保つ)。
    /// 無いファイル (v36 より前) は false として読む
    #[serde(default)]
    pub no_expiry: bool,
    /// 保持期間を数え直した起点 (期限なしを外した時刻)。無ければ作成時刻から数える (spec 01 D2)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counted_from_ms: Option<i64>,
    /// フォームのタブのときだけ (spec 04 D4)。無いファイル (spec 04 より前) は None として読む
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form: Option<FormState>,
    /// 宛先付きタブのときだけ (spec 07)。無いファイル (v38 より前) は None として読む
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub addressed: Option<Addressed>,
}

/// data_contract Addressed (spec 07)。本文と言語は作った時から変えない (D4)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Addressed {
    /// 宛先の ID か user
    pub to: String,
    /// 作った ID か user。鍵から決める (D7)
    pub from: String,
    pub state: DeliveryState,
    pub state_changed_at_ms: i64,
    /// 宛先が初めて読んだ時刻 (D5・D8)。期限はここから
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_at_ms: Option<i64>,
    /// 返信の元のタブの id (D12)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<String>,
    /// 人が確かめて届けたか (D17)。確認の窓で送った・利用者が画面から送ったなら true。pugillares が付け、送り手は付けられない。
    /// 欄の無い古いファイルは false (安全な側)
    #[serde(default)]
    pub approved: bool,
    /// 返信の結果の状態 (D24)。返信 (in_reply_to のあるタブ) だけが持つ。返信した AI の申告で、pugillares は中身を確かめない
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
    /// 元のタブに写す、いちばん新しい返信の outcome (D24)。返信を作るたびに書き換える (最新の返信が省けば消す)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_outcome: Option<Outcome>,
}

// data_contract Addressed.outcome (spec 07 D24)。値は後で足せる。`///` にすると schemars が MCP の引数の説明に載せる
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Done,
    Blocked,
}

/// data_contract DeliveryState (spec 07 D5)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryState {
    PendingApproval,
    Deliverable,
    Rejected,
    Read,
    Replied,
}

impl DeliveryState {
    /// 宛先から見える (届けてよい・既読・返信あり)
    pub fn delivered(self) -> bool {
        matches!(self, DeliveryState::Deliverable | DeliveryState::Read | DeliveryState::Replied)
    }
}

/// data_contract FormState (spec 04)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FormState {
    pub title: String,
    pub schema: serde_json::Value,
    pub status: FormStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FormStatus {
    Pending,
    Submitted,
    Cancelled,
}

impl Note {
    /// 期限。期限なし (no_expiry) なら None。起点は数え直した時刻があればそれ、無ければ作成時刻
    pub fn expires_at_ms(&self) -> Option<i64> {
        if self.no_expiry {
            return None;
        }
        // 宛先付きタブは読まれるまで作ってから 7 日。読まれたら counted_from_ms (読んだ時刻) から (spec 07 D8)
        if self.addressed.as_ref().is_some_and(|a| a.read_at_ms.is_none()) {
            return Some(self.created_at_ms.saturating_add(ADDRESSED_UNREAD_LIMIT_MS));
        }
        Some(self.counted_from_ms.unwrap_or(self.created_at_ms).saturating_add(self.duration_ms))
    }

    pub fn is_expired(&self, now_ms: i64) -> bool {
        self.expires_at_ms().is_some_and(|t| t <= now_ms)
    }

    /// ID の鍵から見えるか (spec 07 D14 — data_contract McpTools.scope)。名前の無い鍵と同じく全部だが、
    /// 自分宛ての承認待ち・却下は見えない (D5 — 確認の窓を迂回させない)。AI に読ませない印はどれも見えない
    pub fn visible_to_agent(&self, agent: &str) -> bool {
        if self.hidden_from_ai {
            return false;
        }
        match &self.addressed {
            Some(a) if a.to == agent => a.state.delivered(),
            _ => true,
        }
    }
}

/// ID の形 (data_contract AgentId.id — spec 07 D7)。小文字の英数字とハイフン、1〜32 字、頭は英字。正規化しない
pub fn is_valid_agent_id(id: &str) -> bool {
    let b = id.as_bytes();
    (1..=32).contains(&b.len()) && b[0].is_ascii_lowercase() && b.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

pub fn is_valid_duration(ms: i64) -> bool {
    DURATION_CHOICES_MS.contains(&ms)
}

/// id は UUID v4 の小文字・ハイフンあり。ファイル名に使うので、それ以外の形は受け付けない
/// (画面や MCP から来た id でフォルダの外を指させない)
pub fn is_valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, &c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
        })
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// 前身と同じ作り方: 1 行目から先頭の `#` `-` `*` と空白を除き、前後の空白を落として 20 字。空なら無題 (表示の言語で「無題のメモ」か「Untitled」)。
/// 前身は UTF-16 の単位で 20 だったが、ここは文字 (Unicode のスカラー値) で 20 にする。
pub fn title_from_content(content: &str) -> String {
    let first = content.split('\n').next().unwrap_or("");
    let stripped = first.trim_start_matches(|c: char| c == '#' || c == '-' || c == '*' || c.is_whitespace());
    let trimmed = stripped.trim();
    if trimmed.is_empty() {
        return untitled().to_string();
    }
    trimmed.chars().take(TITLE_MAX_CHARS).collect()
}

/// タブに出すタイトル (メモと同じく 20 字まで)。空なら無題
pub fn short_title(title: &str) -> String {
    let t = title.trim();
    if t.is_empty() {
        return untitled().to_string();
    }
    t.chars().take(TITLE_MAX_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_strips_markdown_marks_and_takes_20_chars() {
        assert_eq!(title_from_content("# 見出し\n本文"), "見出し");
        assert_eq!(title_from_content("- * 箇条"), "箇条");
        assert_eq!(title_from_content("  ## \t タブ混じり  "), "タブ混じり");
        assert_eq!(title_from_content("あいうえおかきくけこさしすせそたちつてとなにぬねの"), "あいうえおかきくけこさしすせそたちつてと");
    }

    #[test]
    fn title_handles_crlf_and_empty() {
        assert_eq!(title_from_content("一行目\r\n二行目"), "一行目");
        assert_eq!(title_from_content(""), UNTITLED_JA);
        assert_eq!(title_from_content("###\n本文"), UNTITLED_JA);
        assert_eq!(title_from_content("\n二行目だけ"), UNTITLED_JA);
    }

    #[test]
    fn title_keeps_inner_marks() {
        // 先頭だけを落とす。途中の # や - は残す (前身の正規表現 ^[#\-\*\s]+ と同じ)
        assert_eq!(title_from_content("C# と F-sharp"), "C# と F-sharp");
    }

    #[test]
    fn id_validation_rejects_paths() {
        assert!(is_valid_id(&new_id()));
        assert!(is_valid_id("0f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6"));
        assert!(!is_valid_id("0F8E2C1A-1B2C-4D3E-8F90-A1B2C3D4E5F6"));
        assert!(!is_valid_id("../../etc/passwd"));
        assert!(!is_valid_id("..\\..\\a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c"));
        assert!(!is_valid_id(""));
    }

    #[test]
    fn expiry_is_created_plus_duration() {
        let n = Note {
            v: 1,
            id: new_id(),
            title: UNTITLED_JA.into(),
            content: String::new(),
            language: Language::Markdown,
            created_at_ms: 1_000,
            duration_ms: 3_600_000,
            order: 0,
            pinned: false,
            hidden_from_ai: false,
            no_expiry: false,
            counted_from_ms: None,
            form: None,
            addressed: None,
        };
        assert_eq!(n.expires_at_ms(), Some(3_601_000));
        assert!(!n.is_expired(3_600_999));
        assert!(n.is_expired(3_601_000));
    }

    #[test]
    fn agent_ids_are_lowercase_ascii_and_start_with_a_letter() {
        for ok in ["muse", "claude-code", "a", "d0ts", &"a".repeat(32)] {
            assert!(is_valid_agent_id(ok), "{ok}");
        }
        for bad in ["", "Muse", "1muse", "-muse", "mu se", "mu_se", "ミューズ", &"a".repeat(33)] {
            assert!(!is_valid_agent_id(bad), "{bad}");
        }
    }

    #[test]
    fn delivery_state_serializes_as_contract_values() {
        assert_eq!(serde_json::to_string(&DeliveryState::PendingApproval).unwrap(), "\"pending_approval\"");
        assert!(DeliveryState::Replied.delivered() && !DeliveryState::Rejected.delivered() && !DeliveryState::PendingApproval.delivered());
    }

    #[test]
    fn language_serializes_as_contract_values() {
        let s = serde_json::to_string(&Language::Typescript).unwrap();
        assert_eq!(s, "\"typescript\"");
        let l: Language = serde_json::from_str("\"plaintext\"").unwrap();
        assert_eq!(l, Language::Plaintext);
        let l: Language = serde_json::from_str("\"lean\"").unwrap();
        assert_eq!(l, Language::Lean, "spec 05 D1");
    }

    #[test]
    fn 無題は作った時の表示の言語で付け_どちらの言語の無題も無題と分かる() {
        use crate::i18n::{UiLanguage, tests::with_language};
        assert_eq!(with_language(UiLanguage::En, || title_from_content("")), UNTITLED_EN);
        assert_eq!(with_language(UiLanguage::En, || short_title("  ")), UNTITLED_EN);
        assert_eq!(title_from_content(""), UNTITLED_JA);
        assert!(is_untitled(UNTITLED_EN) && is_untitled(UNTITLED_JA));
        assert!(!is_untitled("買い物") && !is_untitled("untitled"));
    }
}
