//! メモの置き場を画面のコマンドと MCP の道具で分け合う (spec 03 D2 — どちらも同じプロセスの同じ NoteStore を見る)。

use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::{Notify, watch};

use crate::error::{CommandError, ErrorCode};
use crate::i18n::tr;
use crate::store::NoteStore;

pub struct Notes {
    store: Mutex<NoteStore>,
    /// 期限が変わったら見張りを起こす (いちばん近い期限まで眠り直させる)
    pub wake: Arc<Notify>,
    /// アーカイブのフォルダ (spec 02 D1)。ドキュメントのフォルダが分からない環境では None
    archive_dir: Option<PathBuf>,
    /// 書き換えの版。書き換えたロックを放すたびに 1 進む (通知の口が数え直す合図 — spec 07 D16)
    version: watch::Sender<u64>,
}

/// 置き場のロック。書き換えた (DerefMut を通った) ときだけ、放した後に版を進める。読むだけなら進めない
pub struct StoreGuard<'a> {
    guard: Option<MutexGuard<'a, NoteStore>>,
    wrote: bool,
    version: &'a watch::Sender<u64>,
}

impl Deref for StoreGuard<'_> {
    type Target = NoteStore;
    fn deref(&self) -> &NoteStore {
        self.guard.as_ref().expect("放す前だけ使う")
    }
}

impl DerefMut for StoreGuard<'_> {
    fn deref_mut(&mut self) -> &mut NoteStore {
        self.wrote = true;
        self.guard.as_mut().expect("放す前だけ使う")
    }
}

impl Drop for StoreGuard<'_> {
    fn drop(&mut self) {
        // 先にロックを放してから知らせる (起きた購読がすぐ読めるように)
        drop(self.guard.take());
        if self.wrote {
            self.version.send_modify(|v| *v = v.wrapping_add(1));
        }
    }
}

impl Notes {
    pub fn new(store: NoteStore, archive_dir: Option<PathBuf>) -> Self {
        Self { store: Mutex::new(store), wake: Arc::new(Notify::new()), archive_dir, version: watch::Sender::new(0) }
    }

    pub fn store(&self) -> StoreGuard<'_> {
        // 毒されたロックでも中身 (メモの一覧) は書きかけにならない作りなので、そのまま使う
        let guard = self.store.lock().unwrap_or_else(|e| e.into_inner());
        StoreGuard { guard: Some(guard), wrote: false, version: &self.version }
    }

    /// 書き換えの版を見張る (通知の口 — spec 07 D16)
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.version.subscribe()
    }

    pub fn archive_dir(&self) -> Result<PathBuf, CommandError> {
        self.archive_dir
            .clone()
            .ok_or_else(|| CommandError::new(ErrorCode::Io, tr("アーカイブのフォルダ (ドキュメント) が見つかりません", "the archive folder (Documents) was not found")))
    }
}
