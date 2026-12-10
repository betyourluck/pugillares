import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import type { ArchiveEntry, Note } from './lib/types';

// Tauri との境界だけを差し替える (Lorelei #14)
const note: Note = {
  v: 1,
  id: '0f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6',
  title: '見出し',
  content: '# 見出し\n\n本文',
  language: 'markdown',
  created_at_ms: Date.now(),
  duration_ms: 3_600_000,
  order: 0,
};
const other: Note = { ...note, id: '1f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '別のメモ', content: '別のメモ', order: 1, duration_ms: 259_200_000 };
const ARCHIVE_NAME = '2026-12-10_0815_見出し.md';
const calls: string[] = [];

function restored(name: string, durationMs: number): Note {
  return { ...note, id: '2f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: `戻した ${name}`, content: '戻した本文', duration_ms: durationMs, order: 9 };
}

const entries: ArchiveEntry[] = [
  { name: 'b.md', title: '買い物', language: 'markdown', modified_ms: 2_000, size_bytes: 10, preview: '# 買い物\n牛乳' },
  { name: 'a.py', title: 'スクリプト', language: 'python', modified_ms: 1_000, size_bytes: 10, preview: '# スクリプト\nprint(1)' },
];

const { api } = vi.hoisted(() => ({
  api: {
    listNotes: vi.fn(),
    createNote: vi.fn(),
    updateNoteContent: vi.fn(),
    setNoteDuration: vi.fn(),
    setNoteLanguage: vi.fn(),
    deleteNote: vi.fn(),
    restoreNote: vi.fn(),
    reorderNotes: vi.fn(),
    deleteAllNotes: vi.fn(),
    archiveNote: vi.fn(),
    listArchives: vi.fn(),
    restoreArchive: vi.fn(),
    openArchiveFolder: vi.fn(),
    benchReady: vi.fn(async () => {}),
    showWindow: vi.fn(async () => {}),
    onNotesExpired: vi.fn(async () => () => {}),
    onCloseRequested: vi.fn(async () => () => {}),
  },
}));
vi.mock('./lib/tauri', () => ({ api }));

const { App } = await import('./App');
const { DEFAULT_PREFS } = await import('./lib/prefs');

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  vi.clearAllMocks();
  api.listNotes.mockResolvedValue([note, other]);
  api.updateNoteContent.mockImplementation(async (id: string, content: string) => {
    calls.push(`save:${content}`);
    return { id, title: '見出し' };
  });
  api.archiveNote.mockImplementation(async (id: string) => {
    calls.push(`archive:${id}`);
    return { name: ARCHIVE_NAME, path: `C:\\Users\\u\\Documents\\pugillares\\${ARCHIVE_NAME}` };
  });
  api.listArchives.mockResolvedValue(entries);
  api.restoreArchive.mockImplementation(async (name: string, durationMs: number) => {
    calls.push(`restore:${name}:${durationMs}`);
    return restored(name, durationMs);
  });
});

// vitest の globals を使っていないので、testing-library は自分では片付けない。前の画面が残ると window のキーを 2 つの画面が受ける
// (failures #4)
afterEach(cleanup);

function start() {
  return render(
    <StrictMode>
      <App initialPrefs={{ ...DEFAULT_PREFS, ruler: false }} />
    </StrictMode>,
  );
}

/** 打鍵の代わりに、エディタへ直接書き込む (保存は 300 ms 後の予定になる) */
function typeInto(container: HTMLElement, text: string) {
  const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
}

describe('App', () => {
  it('プレビューを開くと、開いているメモの Markdown を描く', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'プレビュー' }));
    await waitFor(() => expect(container.querySelector('.preview h1')?.textContent).toBe('見出し'), { timeout: 5000 });
  });

  it('Ctrl+S は書きかけを保存してからアーカイブし、タブを外す。Ctrl+Shift+T で元の保持期間で戻る (spec 02 D8・D13)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    typeInto(container, '\n追記');

    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    await waitFor(() => expect(calls).toEqual(['save:# 見出し\n\n本文\n追記', `archive:${note.id}`]));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /見出し/ })).toBeNull());
    expect(screen.getByRole('tab', { name: /別のメモ/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(`アーカイブしました: ${ARCHIVE_NAME}（Ctrl+Shift+T で戻す）`)).toBeTruthy();

    fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
    // 取り消しなので、アーカイブしたメモの保持期間 (1 時間) で戻す。開いているタブ (3 日) ではない
    await waitFor(() => expect(calls.at(-1)).toBe(`restore:${ARCHIVE_NAME}:3600000`));
    expect((await screen.findByRole('tab', { name: new RegExp(`戻した ${ARCHIVE_NAME}`) })).getAttribute('aria-selected')).toBe('true');
  });

  it('Ctrl+O の一覧で絞り込み、Enter で戻す。保持期間は開いているタブの長さ (spec 02 D9・D11・D12)', async () => {
    start();
    const second = await screen.findByRole('tab', { name: /別のメモ/ });
    fireEvent.click(second);

    fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
    const filter = await screen.findByRole('textbox', { name: '絞り込み' });
    expect(await screen.findByText('買い物')).toBeTruthy();
    expect(screen.getByText('スクリプト')).toBeTruthy();

    fireEvent.change(filter, { target: { value: 'PRINT' } });
    expect(screen.queryByText('買い物')).toBeNull();
    fireEvent.keyDown(filter, { key: 'Enter' });

    await waitFor(() => expect(calls).toEqual(['restore:a.py:259200000']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await screen.findByRole('tab', { name: /戻した a\.py/ })).getAttribute('aria-selected')).toBe('true');
  });

  it('一覧の窓を開いている間は Ctrl+S が裏のタブをアーカイブしない。Esc で閉じる', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.keyDown(window, { key: 'o', ctrlKey: true });
    const filter = await screen.findByRole('textbox', { name: '絞り込み' });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    fireEvent.keyDown(filter, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.archiveNote).not.toHaveBeenCalled();
  });

  it('戻せなかったら一覧の窓にエラーを出し、タブは増えない', async () => {
    api.restoreArchive.mockRejectedValue({ code: 'invalid_argument', message: 'UTF-8 でないファイルは戻せません' });
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'アーカイブ一覧' }));
    fireEvent.click(await screen.findByText('買い物'));
    expect(await screen.findByText('UTF-8 でないファイルは戻せません')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });
});
