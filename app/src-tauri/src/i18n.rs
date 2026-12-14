//! 表示の言語 (spec 06 D4・data_contract UiLanguage)。画面が set_ui_language で知らせる。知らされる前は日本語。
//!
//! 翻訳の部品は入れない (spec 06 D4)。利用者に見せる文は `Text` で日本語と英語の両方を持ち、
//! 画面へ送るときに今の言語の方を載せる。MCP は言語に関係なく英語の方を使う (spec 06 D5)。

#[cfg(not(test))]
use std::sync::atomic::{AtomicU8, Ordering};

use serde::{Deserialize, Serialize, Serializer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UiLanguage {
    Ja,
    En,
}

#[cfg(not(test))]
static CURRENT: AtomicU8 = AtomicU8::new(0);

// テストはスレッドごとに持つ — 並んで走る他のテストの言語を変えない
#[cfg(test)]
thread_local! {
    static CURRENT: std::cell::Cell<u8> = const { std::cell::Cell::new(0) };
}

#[cfg(not(test))]
fn load() -> u8 {
    CURRENT.load(Ordering::Relaxed)
}
#[cfg(not(test))]
fn store(v: u8) {
    CURRENT.store(v, Ordering::Relaxed);
}
#[cfg(test)]
fn load() -> u8 {
    CURRENT.with(|c| c.get())
}
#[cfg(test)]
fn store(v: u8) {
    CURRENT.with(|c| c.set(v));
}

pub fn current() -> UiLanguage {
    if load() == 1 { UiLanguage::En } else { UiLanguage::Ja }
}

pub fn set(lang: UiLanguage) {
    store(if lang == UiLanguage::En { 1 } else { 0 });
}

/// 利用者に見せる文。日本語と英語の両方を持つ
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Text {
    pub ja: String,
    pub en: String,
}

/// 日本語と英語の文を組にする
pub fn tr(ja: impl Into<String>, en: impl Into<String>) -> Text {
    Text { ja: ja.into(), en: en.into() }
}

impl Text {
    /// 今の表示の言語の文
    pub fn current(&self) -> &str {
        match current() {
            UiLanguage::Ja => &self.ja,
            UiLanguage::En => &self.en,
        }
    }

    /// テスト用: どちらかの言語の文に入っているか (入っていないことを確かめるときは、どちらにも入っていない)
    #[cfg(test)]
    pub fn contains(&self, pat: &str) -> bool {
        self.ja.contains(pat) || self.en.contains(pat)
    }

    /// 後ろに同じものを足す (OS が返す理由など、訳さないもの)
    pub fn suffix(self, tail: &str) -> Text {
        Text { ja: format!("{}{tail}", self.ja), en: format!("{}{tail}", self.en) }
    }
}

impl std::fmt::Display for Text {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.current())
    }
}

/// 画面へは今の表示の言語の文 1 つとして送る (data_contract CommandError.message)
impl Serialize for Text {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.current())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// このスレッドの言語を変えて走らせ、日本語に戻す
    pub(crate) fn with_language<R>(lang: UiLanguage, f: impl FnOnce() -> R) -> R {
        set(lang);
        let r = f();
        set(UiLanguage::Ja);
        r
    }

    #[test]
    fn 画面へは今の言語の文を送る() {
        let t = tr("保存できません", "Couldn't save");
        with_language(UiLanguage::Ja, || assert_eq!(serde_json::to_string(&t).unwrap(), "\"保存できません\""));
        with_language(UiLanguage::En, || assert_eq!(serde_json::to_string(&t).unwrap(), "\"Couldn't save\""));
    }

    #[test]
    fn 言語は_ja_か_en_で受け取る() {
        assert_eq!(serde_json::from_str::<UiLanguage>("\"en\"").unwrap(), UiLanguage::En);
        assert!(serde_json::from_str::<UiLanguage>("\"fr\"").is_err());
    }
}
