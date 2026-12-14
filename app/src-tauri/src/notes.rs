//! メモの置き場を画面のコマンドと MCP の道具で分け合う (spec 03 D2 — どちらも同じプロセスの同じ NoteStore を見る)。

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::Notify;

use crate::error::{CommandError, ErrorCode};
use crate::i18n::tr;
use crate::store::NoteStore;

pub struct Notes {
    store: Mutex<NoteStore>,
    /// 期限が変わったら見張りを起こす (いちばん近い期限まで眠り直させる)
    pub wake: Arc<Notify>,
    /// アーカイブのフォルダ (spec 02 D1)。ドキュメントのフォルダが分からない環境では None
    archive_dir: Option<PathBuf>,
}

impl Notes {
    pub fn new(store: NoteStore, archive_dir: Option<PathBuf>) -> Self {
        Self { store: Mutex::new(store), wake: Arc::new(Notify::new()), archive_dir }
    }

    pub fn store(&self) -> MutexGuard<'_, NoteStore> {
        // 毒されたロックでも中身 (メモの一覧) は書きかけにならない作りなので、そのまま使う
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn archive_dir(&self) -> Result<PathBuf, CommandError> {
        self.archive_dir
            .clone()
            .ok_or_else(|| CommandError::new(ErrorCode::Io, tr("アーカイブのフォルダ (ドキュメント) が見つかりません", "the archive folder (Documents) was not found")))
    }
}
