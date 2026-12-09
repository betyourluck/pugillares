// Tauri との境界。画面のコードは @tauri-apps/api を直接呼ばず、ここを通す。
// テストはこのモジュールを差し替える (Lorelei #14: @tauri-apps/api を直接 vi.mock すると途中で本物に入れ替わった)
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Language, Note } from './types';

export const api = {
  listNotes: () => invoke<Note[]>('list_notes'),
  createNote: (language?: Language, durationMs?: number) => invoke<Note>('create_note', { language, durationMs }),
  updateNoteContent: (id: string, content: string) =>
    invoke<{ id: string; title: string }>('update_note_content', { id, content }),
  setNoteDuration: (id: string, durationMs: number) => invoke<Note>('set_note_duration', { id, durationMs }),
  setNoteLanguage: (id: string, language: Language) => invoke<Note>('set_note_language', { id, language }),
  deleteNote: (id: string) => invoke<void>('delete_note', { id }),
  restoreNote: (note: Note) => invoke<Note>('restore_note', { note }),
  reorderNotes: (ids: string[]) => invoke<void>('reorder_notes', { ids }),
  deleteAllNotes: () => invoke<void>('delete_all_notes'),
  benchReady: () => invoke<void>('bench_ready'),
  /** 窓を出す。窓を隠したまま起動する形 (visible: false) のとき、画面ができてから呼ぶ。出ていれば何もしない */
  showWindow: () => getCurrentWindow().show(),
  onNotesExpired: (cb: (ids: string[]) => void): Promise<UnlistenFn> =>
    listen<{ ids: string[] }>('notes_expired', (e) => cb(e.payload.ids)),
  /** 閉じる前に呼ぶ。preventDefault しないので、終わったら窓は閉じる (capabilities の window:allow-destroy が要る) */
  onCloseRequested: (cb: () => Promise<void>): Promise<UnlistenFn> => getCurrentWindow().onCloseRequested(cb),
};

export type Api = typeof api;
