//! 期限についての設定 (data_contract RetentionSettings — spec 01 D38 の 2 回目)。
//!
//! 期限を決めるのは Rust だけ (spec 01 D13) なので、画面の localStorage ではなく `{app_data_dir}/retention.json` に置く。
//! 起動時に読んで NoteStore に入れる (起動では画面から呼ばない)。

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::CommandError;
use crate::i18n::tr;

const SETTINGS_FILE: &str = "retention.json";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionSettings {
    /// 固定したタブを期限なしにする。既定 false
    #[serde(default)]
    pub pinned_no_expiry: bool,
}

/// `{app_data_dir}/retention.json`
pub fn settings_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(SETTINGS_FILE)
}

/// 読む。無ければ既定 (書かない)。形が違えば断る (上書きしない — 実行・MCP の設定と同じ)
pub fn load(path: &Path) -> Result<RetentionSettings, CommandError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| {
            CommandError::invalid(tr(
                format!("期限の設定 ({}) の形が違います。設定画面で選び直すか、ファイルを消してください", path.display()),
                format!("the expiry settings ({}) are malformed. Choose again in Settings or delete the file", path.display()),
            ))
        }),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(RetentionSettings::default()),
        Err(e) => Err(CommandError::io(tr(format!("期限の設定 ({}) を読めません", path.display()), format!("couldn't read the expiry settings ({})", path.display())), &e)),
    }
}

/// 起動時に読む。読めなければ既定 (期限なしにしない) で続ける — メモは書き換えないので、読めなくても消えるものは増えない
pub fn load_or_default(path: &Path) -> RetentionSettings {
    load(path).unwrap_or_else(|e| {
        eprintln!("pugillares: {}", e.message.ja);
        RetentionSettings::default()
    })
}

pub fn save(path: &Path, s: RetentionSettings) -> Result<(), CommandError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| CommandError::io(tr("設定のフォルダを作れません", "couldn't create the settings folder"), &e))?;
    }
    let json = serde_json::to_vec_pretty(&s).expect("RetentionSettings は JSON にできる");
    crate::store::write_atomic(path, &json).map_err(|e| CommandError::io(tr("期限の設定を書けません", "couldn't write the expiry settings"), &e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn missing_file_is_the_default_and_saved_values_come_back() {
        let tmp = tempfile::tempdir().unwrap();
        let path = settings_path(tmp.path());
        assert_eq!(load(&path).unwrap(), RetentionSettings { pinned_no_expiry: false });
        assert!(!path.exists(), "読むだけでは書かない");
        save(&path, RetentionSettings { pinned_no_expiry: true }).unwrap();
        assert_eq!(load(&path).unwrap(), RetentionSettings { pinned_no_expiry: true });
    }

    #[test]
    fn malformed_file_is_refused_but_startup_goes_on_with_the_default() {
        let tmp = tempfile::tempdir().unwrap();
        let path = settings_path(tmp.path());
        std::fs::write(&path, br#"{ "pinned_no_expiry": "yes" }"#).unwrap();
        assert_eq!(load(&path).unwrap_err().code, ErrorCode::InvalidArgument);
        assert_eq!(load_or_default(&path), RetentionSettings::default());
        assert_eq!(std::fs::read(&path).unwrap(), br#"{ "pinned_no_expiry": "yes" }"#, "上書きしない");
    }
}
