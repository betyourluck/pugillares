import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import type { ArchiveEntry, McpStatus, Note, ReplaceRequest, RunOutput, RunRequested, RunResult } from './lib/types';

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
  pinned: false,
  hidden_from_ai: false,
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
    setNotePinned: vi.fn(),
    setNoteHiddenFromAi: vi.fn(),
    retentionSettings: vi.fn(async () => ({ pinned_no_expiry: false })),
    setPinnedNoExpiry: vi.fn(),
    archiveNote: vi.fn(),
    exportNote: vi.fn(),
    openDroppedFile: vi.fn(),
    listArchives: vi.fn(),
    restoreArchive: vi.fn(),
    openArchiveFolder: vi.fn(),
    openUrl: vi.fn(async () => null),
    benchReady: vi.fn(async (_marks: Record<string, number>) => {}),
    windowReady: vi.fn(async () => {}),
    hideWindow: vi.fn(async () => {}),
    quitApp: vi.fn(async () => {}),
    raiseWindow: vi.fn(async () => {}),
    autostartStatus: vi.fn(async () => false),
    setUiLanguage: vi.fn(async () => null),
    setAutostart: vi.fn(async (on: boolean) => on),
    onTrayNewNote: vi.fn(),
    onQuitRequested: vi.fn(),
    onNotesExpired: vi.fn(async () => () => {}),
    onCloseRequested: vi.fn(),
    mcpStatus: vi.fn(),
    setMcpEnabled: vi.fn(),
    setMcpPort: vi.fn(),
    onNoteAdded: vi.fn(),
    onReplaceRequested: vi.fn(),
    answerReplace: vi.fn(async () => {}),
    runCode: vi.fn(),
    stopRun: vi.fn(async () => {}),
    runSettings: vi.fn(),
    setRunSettings: vi.fn(),
    checkRuntime: vi.fn(),
    onRunOutput: vi.fn(),
    onRunRequested: vi.fn(),
    denyRunRequest: vi.fn(async () => {}),
    onRunFinished: vi.fn(),
    onMcpStatus: vi.fn(async () => () => {}),
    submitForm: vi.fn(),
    cancelForm: vi.fn(),
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(async () => () => {}),
    listAgents: vi.fn(),
    createAgent: vi.fn(),
    setAgentEnabled: vi.fn(),
    adoptUnnamedKey: vi.fn(),
    stopUnnamedKey: vi.fn(),
    retireAgent: vi.fn(),
    agentConnectLine: vi.fn(),
    setConfirmBeforeDelivery: vi.fn(async () => null),
    approveAddressedNote: vi.fn(),
    rejectAddressedNote: vi.fn(),
    sendNoteToAgent: vi.fn(),
    copyNote: vi.fn(),
    markAddressedRead: vi.fn(),
    onAddressedChanged: vi.fn(),
    onAddressedRateLimited: vi.fn(),
  },
}));

/** Rust が出す note_added の代わり。画面が登録した受け手を持っておき、テストから呼ぶ */
let noteAdded: ((n: Note) => void) | null = null;
/** Rust が出す replace_requested の代わり (spec 03 D9) */
let replaceRequested: ((r: ReplaceRequest) => void) | null = null;
/** Rust が出す run_output・run_finished の代わり (spec 05 D3) */
let runOutput: ((o: RunOutput) => void) | null = null;
let runFinished: ((r: RunResult) => void) | null = null;
let runRequested: ((r: RunRequested) => void) | null = null;
/** Rust が出す addressed_changed の代わり (spec 07 — 既読を札に) */
let addressedChanged: ((n: Note) => void) | null = null;
let rateLimited: ((r: { from: string; retry_after_ms: number }) => void) | null = null;
const py: Note = { ...note, id: '5f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: 'print(1)', content: 'print(1)', language: 'python', order: 2 };
const SETTINGS = { python: 'python', lean: 'lean', lake: 'lake', lean_project: '' };
/** 窓の ✕・トレイのメニューの代わり。画面が登録した受け手を持っておく (spec 01 D25) */
let closeRequested: ((e: { preventDefault(): void }) => Promise<void>) | null = null;
let trayNewNote: (() => void) | null = null;
let quitRequested: (() => void) | null = null;
const LANGS_TO_DROP = ['JavaScript', 'TypeScript', 'Rust', 'HTML', 'CSS', 'JSON', 'Plain Text', 'Lean', 'Markdown'];
const LISTENING: McpStatus = { state: 'listening', port: 39643 };
vi.mock('./lib/tauri', () => ({ api }));

const { App } = await import('./App');
const { DEFAULT_PREFS } = await import('./lib/prefs');
type Prefs = import('./lib/prefs').Prefs;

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
  noteAdded = null;
  api.onNoteAdded.mockImplementation(async (cb: (n: Note) => void) => {
    noteAdded = cb;
    return () => {
      if (noteAdded === cb) noteAdded = null;
    };
  });
  replaceRequested = null;
  api.onReplaceRequested.mockImplementation(async (cb: (r: ReplaceRequest) => void) => {
    replaceRequested = cb;
    return () => {
      if (replaceRequested === cb) replaceRequested = null;
    };
  });
  runOutput = null;
  runFinished = null;
  api.onRunOutput.mockImplementation(async (cb: (o: RunOutput) => void) => {
    runOutput = cb;
    return () => {};
  });
  api.onRunFinished.mockImplementation(async (cb: (r: RunResult) => void) => {
    runFinished = cb;
    return () => {};
  });
  runRequested = null;
  api.onRunRequested.mockImplementation(async (cb: (r: RunRequested) => void) => {
    runRequested = cb;
    return () => {
      if (runRequested === cb) runRequested = null;
    };
  });
  api.runCode.mockResolvedValue({ run_id: 'run-1' });
  api.runSettings.mockResolvedValue(SETTINGS);
  api.setRunSettings.mockImplementation(async (s: typeof SETTINGS) => s);
  api.mcpStatus.mockResolvedValue(LISTENING);
  rateLimited = null;
  api.onAddressedRateLimited.mockImplementation(async (cb: typeof rateLimited) => {
    rateLimited = cb;
    return () => {
      if (rateLimited === cb) rateLimited = null;
    };
  });
  addressedChanged = null;
  api.onAddressedChanged.mockImplementation(async (cb: (n: Note) => void) => {
    addressedChanged = cb;
    return () => {
      if (addressedChanged === cb) addressedChanged = null;
    };
  });
  api.listAgents.mockResolvedValue({ agents: [], confirm_before_delivery: true, unnamed_key: false });
  api.onCloseRequested.mockImplementation(async (cb: typeof closeRequested) => {
    closeRequested = cb;
    return () => {};
  });
  api.onTrayNewNote.mockImplementation(async (cb: () => void) => {
    trayNewNote = cb;
    return () => {};
  });
  api.onQuitRequested.mockImplementation(async (cb: () => void) => {
    quitRequested = cb;
    return () => {};
  });
  api.createNote.mockImplementation(async (language: string, durationMs: number) => ({
    ...note,
    id: '3f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6',
    title: '無題のメモ',
    content: '',
    language,
    duration_ms: durationMs,
    order: 5,
  }));
  api.restoreArchive.mockImplementation(async (name: string, durationMs: number) => {
    calls.push(`restore:${name}:${durationMs}`);
    return restored(name, durationMs);
  });
});

// vitest の globals を使っていないので、testing-library は自分では片付けない。前の画面が残ると window のキーを 2 つの画面が受ける
// (failures #4)
afterEach(cleanup);

function start(prefs: Partial<Prefs> = {}) {
  return render(
    <StrictMode>
      <App initialPrefs={{ ...DEFAULT_PREFS, ruler: false, uiLang: 'ja', ...prefs }} />
    </StrictMode>,
  );
}

/** 打鍵の代わりに、エディタへ直接書き込む (保存は 300 ms 後の予定になる) */
function typeInto(container: HTMLElement, text: string) {
  const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
}

describe('App', () => {
  it('入力できるの知らせに起動の各段の時刻を添える。段は起きた順 (data_contract BenchHook.marks — spec 01 D5 の内訳)', async () => {
    start();
    await waitFor(() => expect(api.benchReady).toHaveBeenCalled());
    const marks = api.benchReady.mock.calls[0][0];
    const order = ['nav_start', 'app_effect', 'host_created', 'notes_listed', 'opened', 'window_ready'];
    expect(Object.keys(marks)).toEqual(expect.arrayContaining(order));
    const times = order.map((k) => marks[k]);
    expect(times).toEqual([...times].sort((a, b) => a - b));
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

  it('AI が足したメモはタブの末尾に増える。切り替えない設定なら、開いているタブはそのままで、開くまで印が付く (spec 03 D1・D7)', async () => {
    start({ aiSwitchTab: false });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    const fromAi: Note = { ...note, id: '3f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '調べた結果', content: '# 調べた結果', order: 2 };

    noteAdded!(fromAi);
    noteAdded!(fromAi); // 同じ知らせが 2 度来ても 1 枚

    const tab = await screen.findByRole('tab', { name: /調べた結果/ });
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getAllByRole('tab').at(-1)).toBe(tab);
    expect(tab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
    expect(tab.querySelector('.tab-fresh')).not.toBeNull();
    expect(screen.getByText('AI がメモを作りました: 調べた結果')).toBeTruthy();

    fireEvent.click(tab);
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    expect(tab.querySelector('.tab-fresh')).toBeNull();
  });

  it('AI の置き換えは開いているタブのエディタに入り、取り消し 1 回で戻る。数を答え、保存の道に載る (spec 03 D9)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(replaceRequested).not.toBeNull());
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n打ちかけ 本文' } });

    replaceRequested!({ request_id: 'r1', id: note.id, pattern: '本文', replacement: '中身', flags: 'g' });
    expect(view.state.doc.toString()).toBe('# 見出し\n\n中身\n打ちかけ 中身');
    await waitFor(() => expect(api.answerReplace).toHaveBeenCalledWith('r1', { replaced: 2 }));
    expect(screen.getByText('AI が置き換えました: 見出し (2 件)')).toBeTruthy();
    await waitFor(() => expect(calls).toContain('save:# 見出し\n\n中身\n打ちかけ 中身'), { timeout: 3000 });

    undo(view);
    expect(view.state.doc.toString()).toBe('# 見出し\n\n本文\n打ちかけ 本文');
  });

  it('AI の置き換えは開いていないタブにも入り、タブは切り替えず印を付ける。不正な式は error で答える (spec 03 D9)', async () => {
    const { container } = start();
    const otherTab = await screen.findByRole('tab', { name: /別のメモ/ });
    await waitFor(() => expect(replaceRequested).not.toBeNull());

    replaceRequested!({ request_id: 'r2', id: other.id, pattern: 'メモ', replacement: 'ノート', flags: 'g' });
    await waitFor(() => expect(api.answerReplace).toHaveBeenCalledWith('r2', { replaced: 1 }));
    expect(otherTab.getAttribute('aria-selected')).toBe('false');
    expect(otherTab.querySelector('.tab-fresh')).not.toBeNull();
    await waitFor(() => expect(calls).toContain('save:別のノート'), { timeout: 3000 });

    fireEvent.click(otherTab);
    await waitFor(() => expect(otherTab.getAttribute('aria-selected')).toBe('true'));
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    expect(view.state.doc.toString()).toBe('別のノート');
    undo(view);
    expect(view.state.doc.toString()).toBe('別のメモ');

    replaceRequested!({ request_id: 'r3', id: other.id, pattern: '(', replacement: '', flags: 'g' });
    await waitFor(() =>
      expect(api.answerReplace).toHaveBeenCalledWith('r3', { error: expect.objectContaining({ code: 'invalid_argument' }) }),
    );
    replaceRequested!({ request_id: 'r4', id: '9f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', pattern: 'a', replacement: 'b', flags: 'g' });
    await waitFor(() => expect(api.answerReplace).toHaveBeenCalledWith('r4', { error: expect.objectContaining({ code: 'not_found' }) }));
  });

  it('Python と Lean のタブにだけ、アーカイブの左に ▶ 実行が出る (spec 05 D2)', async () => {
    api.listNotes.mockResolvedValue([note, py]);
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    expect(screen.queryByRole('button', { name: '実行' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /print/ }));
    const run = await screen.findByRole('button', { name: '実行' });
    const buttons = [...document.querySelectorAll('.toolbar button')];
    expect(buttons.indexOf(run)).toBe(buttons.indexOf(screen.getByRole('button', { name: 'アーカイブ' })) - 1);
  });

  it('▶ でエディタの今の本文を実行し、右のペインに出力が流れ、■ で止める。終わると終了コードと時間 (spec 05 D2・D3)', async () => {
    api.listNotes.mockResolvedValue([py, note]);
    const { container } = start();
    await screen.findByRole('tab', { name: /print/ });
    await waitFor(() => expect(runOutput && runFinished).toBeTruthy());
    typeInto(container, "\nprint('あ')");
    fireEvent.click(await screen.findByRole('button', { name: '実行' }));
    await waitFor(() => expect(api.runCode).toHaveBeenCalledWith(py.id, 'python', "print(1)\nprint('あ')"));

    const pane = await screen.findByRole('region', { name: '出力' });
    expect(within(pane).getByText('実行中…')).toBeTruthy();
    runOutput!({ run_id: 'run-1', stream: 'stdout', text: '1\n' });
    runOutput!({ run_id: 'run-1', stream: 'stderr', text: 'Traceback\n' });
    runOutput!({ run_id: 'run-1', stream: 'stdout', text: 'あ\n' });
    await waitFor(() => expect(pane.querySelector('pre')?.textContent).toBe('1\nTraceback\nあ\n'));
    expect(pane.querySelector('.run-stderr')?.textContent).toBe('Traceback\n');

    const stop = screen.getByRole('button', { name: '止める' });
    fireEvent.click(stop);
    await waitFor(() => expect(api.stopRun).toHaveBeenCalledWith('run-1'));
    runFinished!({ run_id: 'run-1', id: py.id, exit_code: null, duration_ms: 1234, killed: true, truncated: false });
    await within(pane).findByText('止めました · 1.23 秒');
    expect(screen.getByRole('button', { name: '実行' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '実行' }));
    await waitFor(() => expect(api.runCode).toHaveBeenCalledTimes(2));
    runFinished!({ run_id: 'run-1', id: py.id, exit_code: 1, duration_ms: 50, killed: false, truncated: true });
    await within(pane).findByText('終了コード 1 · 0.05 秒（1 MB を超えた分は捨てました）');
    expect(pane.querySelector('pre')?.textContent).toBe(''); // 前の出力は消える

    fireEvent.click(within(pane).getByRole('button', { name: '出力を閉じる' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '出力' })).toBeNull());
  });

  it('F5 で ▶、Shift+F5 で ■。実行中・連打・ほかの言語・設定画面・確認の窓では起こさない。再読み込みは止めたまま (spec 05 D11)', async () => {
    api.listNotes.mockResolvedValue([py, note]);
    const { container } = start();
    await screen.findByRole('tab', { name: /print/ });
    await waitFor(() => expect(runOutput && runFinished && runRequested).toBeTruthy());
    expect(screen.getByRole('button', { name: '実行' }).title).toContain('(F5)');

    // 押しっぱなしの連打では起こさない
    fireEvent.keyDown(window, { key: 'F5', repeat: true });
    expect(api.runCode).not.toHaveBeenCalled();

    typeInto(container, '\nprint(2)');
    // false = 既定の動き (WebView の再読み込み) を止めた
    expect(fireEvent.keyDown(window, { key: 'F5' })).toBe(false);
    await waitFor(() => expect(api.runCode).toHaveBeenCalledWith(py.id, 'python', 'print(1)\nprint(2)'));
    const stop = await screen.findByRole('button', { name: '止める' });
    expect(stop.title).toContain('(Shift+F5)');

    // 実行中にもう一度 F5 を押しても何もしない
    fireEvent.keyDown(window, { key: 'F5' });
    expect(api.runCode).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'F5', shiftKey: true });
    await waitFor(() => expect(api.stopRun).toHaveBeenCalledWith('run-1'));
    runFinished!({ run_id: 'run-1', id: py.id, exit_code: null, duration_ms: 10, killed: true, truncated: false });
    await screen.findByRole('button', { name: '実行' });

    // Markdown のタブでは起こさないが、再読み込みは止める
    fireEvent.click(screen.getByRole('tab', { name: /見出し/ }));
    expect(fireEvent.keyDown(window, { key: 'F5' })).toBe(false);
    expect(api.runCode).toHaveBeenCalledTimes(1);

    // 設定画面の間は、見えていないタブを起こさない
    fireEvent.click(screen.getByRole('tab', { name: /print/ }));
    await screen.findByRole('button', { name: '実行' });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    fireEvent.keyDown(window, { key: 'F5' });
    expect(api.runCode).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());

    // AI の実行の確認の窓が出ている間は、F5 で起こさない (窓の「実行」を押す)
    runRequested!({ request_id: 'req-1', id: py.id });
    const dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    fireEvent.keyDown(window, { key: 'F5' });
    expect(api.runCode).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '断る' }));
  });

  it('起こせなかったら出力のペインに理由。実行中のタブを閉じると止める。ほかのタブの ▶ は押せない (spec 05 D5・D8)', async () => {
    const py2: Note = { ...py, id: '6f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: 'two', content: 'two', order: 3 };
    api.listNotes.mockResolvedValue([py, py2]);
    api.runCode.mockRejectedValueOnce({ code: 'io', message: 'python が見つかりません。設定画面の「実行」で道を書いてください' });
    start();
    await screen.findByRole('tab', { name: /print/ });
    fireEvent.click(await screen.findByRole('button', { name: '実行' }));
    const pane = await screen.findByRole('region', { name: '出力' });
    await within(pane).findByText('python が見つかりません。設定画面の「実行」で道を書いてください');

    fireEvent.click(screen.getByRole('button', { name: '実行' }));
    await screen.findByRole('button', { name: '止める' });
    fireEvent.click(screen.getByRole('tab', { name: /two/ }));
    await waitFor(() => expect((screen.getByRole('button', { name: '実行' }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.queryByRole('region', { name: '出力' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /print/ }));
    fireEvent.click(within(screen.getByRole('tab', { name: /print/ })).getByRole('button', { name: /閉じる/ }));
    await waitFor(() => expect(api.stopRun).toHaveBeenCalledWith('run-1'));
  });

  it('AI の実行の頼みは確認の窓。本文の全部を見せ、「実行」で窓に出した本文を request_id 付きで起こす。タブは切り替えない (spec 05 D7・D10)', async () => {
    api.listNotes.mockResolvedValue([note, py]);
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(runRequested).not.toBeNull());
    runRequested!({ request_id: 'req-1', id: py.id });
    const dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    expect(within(dialog).getByText(/print\(1\) · Python/)).toBeTruthy();
    expect(dialog.querySelector('pre')?.textContent).toBe('print(1)');
    fireEvent.click(within(dialog).getByRole('button', { name: '実行' }));
    await waitFor(() => expect(api.runCode).toHaveBeenCalledWith(py.id, 'python', 'print(1)', 'req-1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
    expect(api.denyRunRequest).not.toHaveBeenCalled();
  });

  it('断る・Esc は deny。頼みは 1 つずつ。実行中は「実行」を押せない。閉じたタブの頼みは gone (spec 05 D10)', async () => {
    const py2: Note = { ...py, id: '6f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: 'two', content: 'two', order: 3 };
    api.listNotes.mockResolvedValue([py, py2, note]);
    start();
    await screen.findByRole('tab', { name: /print/ });
    await waitFor(() => expect(runRequested).not.toBeNull());
    runRequested!({ request_id: 'req-1', id: py.id });
    runRequested!({ request_id: 'req-2', id: py2.id });
    runRequested!({ request_id: 'req-3', id: '00000000-0000-4000-8000-000000000000' });
    let dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    expect(dialog.querySelector('pre')?.textContent).toBe('print(1)');
    fireEvent.click(within(dialog).getByRole('button', { name: '断る' }));
    await waitFor(() => expect(api.denyRunRequest).toHaveBeenCalledWith('req-1', false));

    dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    expect(dialog.querySelector('pre')?.textContent).toBe('two');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(api.denyRunRequest).toHaveBeenCalledWith('req-2', false));
    await waitFor(() => expect(api.denyRunRequest).toHaveBeenCalledWith('req-3', true));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 実行中は押せない
    fireEvent.click(await screen.findByRole('button', { name: '実行' }));
    await screen.findByRole('button', { name: '止める' });
    runRequested!({ request_id: 'req-4', id: py2.id });
    dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    expect((within(dialog).getByRole('button', { name: '実行' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '断る' }));
    await waitFor(() => expect(api.denyRunRequest).toHaveBeenCalledWith('req-4', false));

    // 窓に出す前にタブが閉じられたら gone
    runRequested!({ request_id: 'req-5', id: py.id });
    runRequested!({ request_id: 'req-6', id: py2.id });
    await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    fireEvent.click(within(screen.getByRole('tab', { name: /two/ })).getByRole('button', { name: /閉じる/ }));
    await waitFor(() => expect(api.denyRunRequest).toHaveBeenCalledWith('req-6', true));
  });

  it('実行の確認の窓も、外を押しても断らず、焦点は窓から出さない (spec 05 D10)', async () => {
    api.listNotes.mockResolvedValue([note, py]);
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(runRequested).not.toBeNull());
    runRequested!({ request_id: 'req-1', id: py.id });
    const dialog = await screen.findByRole('dialog', { name: 'AI が実行を頼んでいます' });
    fireEvent.mouseDown(document.querySelector('.modal-backdrop')!);
    await new Promise((r) => setTimeout(r, 50));
    expect(api.denyRunRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBe(dialog);
    act(() => EditorView.findFromDOM(document.querySelector('.cm-content') as HTMLElement)!.focus());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('断る'));
  });

  it('設定画面の「実行」で Python・Lean・Lake の道と Lean のプロジェクトを書き、確かめる (spec 05 D5)', async () => {
    api.checkRuntime.mockResolvedValue({ version: 'Python 3.13.1' });
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const python = (await screen.findByLabelText('Python の道')) as HTMLInputElement;
    await waitFor(() => expect(python.value).toBe('python'));
    expect(screen.getByLabelText('Lean のプロジェクト (Lake)')).toBeTruthy();
    fireEvent.change(python, { target: { value: 'C:/Py/python.exe' } });
    fireEvent.blur(python);
    await waitFor(() => expect(api.setRunSettings).toHaveBeenCalledWith({ ...SETTINGS, python: 'C:/Py/python.exe' }));
    fireEvent.click(screen.getByRole('button', { name: 'Python を確かめる' }));
    await screen.findByText('Python 3.13.1');
    expect(api.checkRuntime).toHaveBeenCalledWith('python');
  });

  it('既定では AI が足したタブへ切り替える。印は付けず、窓は前に出さない。設定画面は閉じない (spec 03 D7)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    const fromAi: Note = { ...note, id: '3f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '調べた結果', content: '# 調べた結果', order: 2 };
    noteAdded!(fromAi);
    const tab = await screen.findByRole('tab', { name: /調べた結果/ });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    expect(tab.querySelector('.tab-fresh')).toBeNull();
    expect(screen.getByText('AI がメモを作りました: 調べた結果')).toBeTruthy();
    expect(api.raiseWindow).not.toHaveBeenCalled();

    // 設定画面を開いている間に来ても、設定画面は閉じない
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    noteAdded!({ ...fromAi, id: '4a8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '二つ目', order: 3 });
    const second = await screen.findByRole('tab', { name: /二つ目/ });
    await waitFor(() => expect(second.getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByRole('region', { name: '設定' })).toBeTruthy();
  });

  it('「窓も前に出す」なら、切り替えるときに raise_window を呼ぶ (spec 03 D7)', async () => {
    start({ aiRaiseWindow: true });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    noteAdded!({ ...note, id: '3f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '調べた結果', order: 2 });
    await waitFor(() => expect(api.raiseWindow).toHaveBeenCalledTimes(1));
  });

  it('設定画面の MCP の所に「AI が作ったタブに切り替える」(既定オン) と「窓も前に出す」(既定オフ、切り替えがオフなら押せない) (spec 03 D7)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    const sw = screen.getByRole('checkbox', { name: 'AI が作ったタブに切り替える' }) as HTMLInputElement;
    const raise = screen.getByRole('checkbox', { name: '窓も前に出す' }) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    expect(raise.checked).toBe(false);
    expect(raise.disabled).toBe(false);
    fireEvent.click(raise);
    await waitFor(() => expect(localStorage.getItem('pugi.ai_raise_window')).toBe('true'));
    fireEvent.click(sw);
    await waitFor(() => expect(localStorage.getItem('pugi.ai_switch_tab')).toBe('false'));
    expect(raise.disabled).toBe(true);
  });

  it('状態欄の「● MCP」で設定画面の MCP の所が開く。名前の無い鍵の登録コマンドと作り直しは無い (spec 03 D4・spec 01 D25・spec 07 D13)', async () => {
    api.setMcpEnabled.mockResolvedValue({ state: 'off' });
    start();
    fireEvent.click(await screen.findByRole('button', { name: '● MCP' }));
    expect(await screen.findByRole('region', { name: '設定' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('待ち受け中: 127.0.0.1:39643')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '登録コマンドをコピー' })).toBeNull();
    expect(screen.queryByRole('button', { name: '鍵を作り直す' })).toBeNull();

    // 設定画面の間は Ctrl+S が見えていないタブをアーカイブしない (アーカイブは保存を待ってから呼ぶので、確かめるのは後の待ちの後)
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });

    fireEvent.click(screen.getByRole('checkbox', { name: '待ち受ける' }));
    await waitFor(() => expect(api.setMcpEnabled).toHaveBeenCalledWith(false));
    expect(await screen.findByText('止めています')).toBeTruthy();

    expect(api.archiveNote).not.toHaveBeenCalled();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });

  it('⚙ で設定画面に切り替わり (タブ列は残る)、もう一度 ⚙・Esc・タブを押すとエディタに戻る (spec 01 D25)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const cog = screen.getByRole('button', { name: '設定' });
    expect(cog.closest('.tabbar')).not.toBeNull();
    // 並びは 目・テーマ・⚙ (spec 01 D27 でテーマを ⚙ の左に入れた)
    expect(cog.previousElementSibling?.getAttribute('aria-label')).toBe('テーマ');
    expect(cog.previousElementSibling?.previousElementSibling?.getAttribute('aria-label')).toBe('プレビュー');
    expect(cog.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(cog);
    expect(await screen.findByRole('region', { name: '設定' })).toBeTruthy();
    expect(cog.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.toolbar')).toBeNull();
    expect((container.querySelector('.workspace') as HTMLElement).hidden).toBe(true);
    expect(screen.getAllByRole('tab')).toHaveLength(2);

    fireEvent.click(cog);
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());
    fireEvent.click(cog);
    await screen.findByRole('region', { name: '設定' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());
    fireEvent.click(cog);
    await screen.findByRole('region', { name: '設定' });
    fireEvent.click(screen.getByRole('tab', { name: /別のメモ/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());
    expect((container.querySelector('.workspace') as HTMLElement).hidden).toBe(false);
  });

  it('設定画面の右上の「戻る」は Esc と同じく閉じ、開いていたタブのまま戻る (spec 01 D25)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const region = await screen.findByRole('region', { name: '設定' });
    const back = within(region).getByRole('button', { name: 'エディタに戻る' });
    expect(back.getAttribute('title')).toContain('Esc');

    fireEvent.click(back);
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());
    expect((container.querySelector('.workspace') as HTMLElement).hidden).toBe(false);
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: '設定' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('文字サイズは 極小・小・標準・大・特大 の 5 段で、標準の px からの比率。設定画面は標準の px だけ (spec 01 D28)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    const slider = screen.getByRole('slider', { name: '文字サイズ' }) as HTMLInputElement;
    expect(slider.min).toBe('0');
    expect(slider.max).toBe('4');
    expect(slider.value).toBe('2');
    expect(screen.getByText('標準 14px')).toBeTruthy();
    fireEvent.change(slider, { target: { value: '4' } });
    expect(await screen.findByText('特大 21px')).toBeTruthy();
    await waitFor(() => expect(localStorage.getItem('pugi.font_level')).toBe('4'));

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const base = (await screen.findByRole('spinbutton', { name: '標準 (px)' })) as HTMLInputElement;
    expect(screen.queryByRole('spinbutton', { name: '大 (px)' })).toBeNull();
    expect(base.value).toBe('14');
    fireEvent.change(base, { target: { value: '16' } });
    await waitFor(() => expect(localStorage.getItem('pugi.font_base')).toBe('16'));
    expect(screen.getByText('極小 12・小 14・標準 16・大 20・特大 24 px')).toBeTruthy();

    const family = screen.getByRole('combobox', { name: '書体' }) as HTMLInputElement;
    fireEvent.change(family, { target: { value: 'BIZ UDGothic' } });
    await waitFor(() => expect(localStorage.getItem('pugi.font_family')).toBe('BIZ UDGothic'));
    expect((screen.getByTestId('font-sample') as HTMLElement).style.fontFamily).toContain('BIZ UDGothic');
    // 見出しは「フォント表示」、見本は日本語の表示の文 (spec 01 D35)
    expect(screen.getByRole('heading', { name: 'フォント表示' })).toBeTruthy();
    expect(screen.getByTestId('font-sample').textContent).toBe('0Oo 1lI |---| => 日本語のメモ');

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    expect(await screen.findByText('特大 24px')).toBeTruthy();
  });

  it('保持期間と言語は、チェックした物だけを欄に出す。1 つは残す。いまのタブの値は外れていても出す。新しいメモは既定の言語 (spec 01 D25)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    const durations = screen.getByRole('group', { name: '保持期間の一覧' });
    for (const label of ['1時間', '6時間', '12時間', '24時間', '7日間']) {
      fireEvent.click(within(durations).getByRole('checkbox', { name: label }));
    }
    // 残った 3日間 は外せない
    const last = within(durations).getByRole('checkbox', { name: '3日間' }) as HTMLInputElement;
    expect(last.checked).toBe(true);
    expect(last.disabled).toBe(true);
    await waitFor(() => expect(localStorage.getItem('pugi.durations')).toBe('259200000'));

    const languages = screen.getByRole('group', { name: 'メモの言語の一覧' });
    for (const l of LANGS_TO_DROP) fireEvent.click(within(languages).getByRole('checkbox', { name: l }));
    fireEvent.change(screen.getByRole('combobox', { name: '新しいメモの言語' }), { target: { value: 'python' } });
    await waitFor(() => expect(localStorage.getItem('pugi.default_language')).toBe('python'));

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await waitFor(() => expect(container.querySelector('.toolbar')).not.toBeNull());
    // いまのタブ (1時間・Markdown) は一覧から外したが、このタブでは出す
    const [dur, lang] = Array.from(container.querySelectorAll('.toolbar select')) as HTMLSelectElement[];
    expect(Array.from(dur.options).map((o) => o.textContent)).toEqual(['1時間', '3日間']);
    expect(Array.from(lang.options).map((o) => o.textContent)).toEqual(['Markdown', 'Python', 'SQL']);

    fireEvent.click(screen.getByRole('tab', { name: /別のメモ/ }));
    await waitFor(() => expect(Array.from(dur.options).map((o) => o.textContent)).toEqual(['3日間']));

    fireEvent.keyDown(window, { key: 't', ctrlKey: true });
    await waitFor(() => expect(api.createNote).toHaveBeenCalledWith('python', 259_200_000));
  });

  it('✕ は既定で窓を隠してトレイに残す (書きかけを保存してから)。「終了する」を選ぶと閉じる (spec 01 D25)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(closeRequested).not.toBeNull());
    typeInto(container, 'X');
    const ev = { preventDefault: vi.fn() };
    await closeRequested!(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(calls).toContain('save:# 見出し\n\n本文X');
    expect(api.hideWindow).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    fireEvent.click(await screen.findByRole('radio', { name: '終了する' }));
    await waitFor(() => expect(localStorage.getItem('pugi.close_action')).toBe('quit'));
    const ev2 = { preventDefault: vi.fn() };
    vi.mocked(api.hideWindow).mockClear();
    await closeRequested!(ev2);
    expect(ev2.preventDefault).not.toHaveBeenCalled();
    expect(api.hideWindow).not.toHaveBeenCalled();
  });

  it('トレイの「新しいメモ」はメモを足して開き、「終了」は書きかけを保存してから終える (spec 01 D25)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(trayNewNote && quitRequested).toBeTruthy());
    trayNewNote!();
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(3));
    expect(screen.getByRole('tab', { name: /無題のメモ/ }).getAttribute('aria-selected')).toBe('true');

    typeInto(container, 'Y');
    quitRequested!();
    await waitFor(() => expect(api.quitApp).toHaveBeenCalled());
    expect(calls).toContain('save:Y');
  });

  it('サインインで起動は OS の登録を読み、押すと登録する。既定に戻すは画面の好みだけ戻す (spec 01 D25)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const auto = (await screen.findByRole('checkbox', { name: 'サインインしたら起動する' })) as HTMLInputElement;
    await waitFor(() => expect(api.autostartStatus).toHaveBeenCalled());
    expect(auto.checked).toBe(false);
    fireEvent.click(auto);
    await waitFor(() => expect(api.setAutostart).toHaveBeenCalledWith(true));
    await waitFor(() => expect(auto.checked).toBe(true));

    fireEvent.click(screen.getByRole('radio', { name: '終了する' }));
    await waitFor(() => expect(localStorage.getItem('pugi.close_action')).toBe('quit'));
    fireEvent.click(screen.getByRole('button', { name: '既定に戻す' }));
    await waitFor(() => expect(localStorage.getItem('pugi.close_action')).toBe('tray'));
    expect(api.setAutostart).toHaveBeenCalledTimes(1);
  });

  it('AI のフォームは切り替えずに足し、開くと右がフォーム・左は Schema を読むだけ。完了で答えを Rust に渡す (spec 04 D1)', async () => {
    const schema = { type: 'object', required: ['name'], properties: { name: { type: 'string', title: '名前' } } };
    const form: Note = {
      ...note,
      id: '4f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6',
      title: '出張の申請',
      content: JSON.stringify(schema, null, 2),
      language: 'json',
      order: 2,
      form: { title: '出張の申請', schema, status: 'pending' },
    };
    api.submitForm.mockImplementation(async (_id: string, answer: Record<string, unknown>) => ({
      ...form,
      form: { ...form.form!, status: 'submitted', answer, answered_at_ms: Date.now() },
    }));
    const { container } = start({ aiSwitchTab: false });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    noteAdded!(form);

    const tab = await screen.findByRole('tab', { name: /出張の申請/ });
    expect(tab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('AI が入力を求めています: 出張の申請')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '完了' })).toBeNull();

    fireEvent.click(tab);
    const done = await screen.findByRole('button', { name: '完了' });
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    expect(view.state.readOnly).toBe(true);
    expect(view.state.doc.toString()).toContain('"required"');
    expect((screen.getByTitle('言語の色分け').querySelector('select') as HTMLSelectElement).disabled).toBe(true);

    fireEvent.click(done);
    expect(await screen.findByText('入力してください')).toBeTruthy();
    expect(api.submitForm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/名前/), { target: { value: '高橋' } });
    fireEvent.click(done);
    await waitFor(() => expect(api.submitForm).toHaveBeenCalledWith(form.id, { name: '高橋' }));
    expect(await screen.findByText(/送信済み/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '完了' })).toBeNull();

    // ふつうのメモに戻ると、エディタは書けて、右のフォームは消える
    fireEvent.click(screen.getByRole('tab', { name: /見出し/ }));
    await waitFor(() => expect(screen.queryByText(/送信済み/)).toBeNull());
    expect(EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!.state.readOnly).toBe(false);
  });


  it('状態欄の知らせは、失敗だけ赤い字 (error) にする (spec 01 D17)', async () => {
    api.archiveNote.mockRejectedValueOnce({ code: 'invalid_argument', message: '完了するか、やめるを押してからしまえます' });
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    const failed = await screen.findByText(/アーカイブできません: 完了するか/);
    expect(failed.classList.contains('error')).toBe(true);

    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    const done = await screen.findByText(/アーカイブしました/);
    expect(done.classList.contains('error')).toBe(false);
  });


  it('エディタと右のペインの間の仕切りは、← → で動き、ダブルクリックで半分に戻り、位置を覚える (spec 01 D16)', async () => {
    const { container } = render(
      <StrictMode>
        <App initialPrefs={{ ...DEFAULT_PREFS, ruler: false, uiLang: 'ja', preview: 'split', splitRatio: 0.5 }} />
      </StrictMode>,
    );
    const bar = await screen.findByRole('separator', { name: /幅/ });
    const workspace = container.querySelector('.workspace') as HTMLElement;
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    fireEvent.keyDown(bar, { key: 'ArrowLeft' });
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('40'));
    expect(workspace.style.getPropertyValue('--split')).toBe('0.4');
    await waitFor(() => expect(localStorage.getItem('pugi.split_ratio')).toBe('0.4'));
    fireEvent.doubleClick(bar);
    await waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('50'));
    await waitFor(() => expect(localStorage.getItem('pugi.split_ratio')).toBe('0.5'));
  });

  it('右のペインが無いときは仕切りも出さない', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    expect(screen.queryByRole('separator', { name: /幅/ })).toBeNull();
  });


  it('タブ列の空いた所は窓をつかむ所 (data-tauri-drag-region)。タブとボタンはつかむ所にしない (spec 01 D19)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const bar = container.querySelector('.tabbar')!;
    expect(bar.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(container.querySelector('.tab-list')!.hasAttribute('data-tauri-drag-region')).toBe(true);
    for (const el of container.querySelectorAll('.tab, .tabbar button')) {
      expect(el.hasAttribute('data-tauri-drag-region')).toBe(false);
    }
  });

  it('プレビューの切り替えはタイトルバーにあり、押されているかを見せる (spec 01 D21)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const eye = screen.getByRole('button', { name: 'プレビュー' });
    expect(eye.closest('.tabbar')).not.toBeNull();
    expect(eye.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(eye);
    expect(eye.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(container.querySelector('.preview h1')?.textContent).toBe('見出し'), { timeout: 5000 });
    fireEvent.click(eye);
    await waitFor(() => expect(container.querySelector('.preview')).toBeNull());
  });

  it('プレビューのチェックを押すと本文の [ ] と [x] が入れ替わり、取り消し 1 回で戻る (spec 01 D30)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# 見出し\n\n- [ ] 牛乳\n- [ ] パン' } });
    await waitFor(() => expect(container.querySelectorAll('.preview input[data-task]')).toHaveLength(2), { timeout: 5000 });
    fireEvent.click(container.querySelectorAll('.preview input[data-task]')[1]);
    expect(view.state.doc.toString()).toBe('# 見出し\n\n- [ ] 牛乳\n- [x] パン');
    await waitFor(() => expect((container.querySelectorAll('.preview input[data-task]')[1] as HTMLInputElement).checked).toBe(true));
    undo(view);
    expect(view.state.doc.toString()).toBe('# 見出し\n\n- [ ] 牛乳\n- [ ] パン');
  });

  it('プレビューの #見出し のリンクはプレビューの中で飛ぶ (spec 01 D30)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '[下へ](#下の見出し)\n\n## 下の見出し' } });
    const link = await waitFor(
      () => {
        const a = container.querySelector('.preview a') as HTMLElement;
        expect(a).not.toBeNull();
        return a;
      },
      { timeout: 5000 },
    );
    const target = container.querySelector('.preview [id="下の見出し"]') as HTMLElement;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    fireEvent.click(link);
    expect(scroll).toHaveBeenCalled();
  });

  it('プレビューの http・https のリンクは既定のブラウザで開く。画面は移らず、中クリックも同じ。ほかのリンクは何もしない (spec 01 D40)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '[表](https://example.com/a?b=1&c=2) と https://example.org/x と [便り](mailto:a@example.com)' } });
    const links = await waitFor(
      () => {
        const l = [...container.querySelectorAll<HTMLElement>('.preview a')];
        expect(l).toHaveLength(3);
        return l;
      },
      { timeout: 5000 },
    );
    // 文と行き先が違っても、押す前に分かる
    expect(links[0].title).toBe('https://example.com/a?b=1&c=2');
    vi.mocked(api.openUrl).mockClear();
    expect(fireEvent.click(links[0])).toBe(false);
    expect(api.openUrl).toHaveBeenLastCalledWith('https://example.com/a?b=1&c=2');
    expect(fireEvent(links[1], new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))).toBe(false);
    expect(api.openUrl).toHaveBeenLastCalledWith('https://example.org/x');
    // 右クリック (auxclick の button 2) では開かない
    fireEvent(links[1], new MouseEvent('auxclick', { button: 2, bubbles: true, cancelable: true }));
    expect(fireEvent.click(links[2])).toBe(false);
    expect(api.openUrl).toHaveBeenCalledTimes(2);

    vi.mocked(api.openUrl).mockRejectedValueOnce({ code: 'io', message: 'だめ' });
    fireEvent.click(links[0]);
    await screen.findByText(/リンクを開けません: だめ/);
  });

  it('プレビューの右上の −・＋・↺ と Ctrl+ホイールで大きさが 10% ずつ変わる。100% は標準の px。帯は本文と一緒にスクロールしない (spec 01 D29)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'プレビュー' }));
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const body = container.querySelector('.preview .markdown-body') as HTMLElement;
    const plus = screen.getByRole('button', { name: 'プレビューを拡大' });
    const minus = screen.getByRole('button', { name: 'プレビューを縮小' });
    const reset = screen.getByRole('button', { name: 'プレビューの大きさを戻す' });
    // 帯は送られる本文の外 (角に止まる)
    expect(plus.closest('.markdown-body')).toBeNull();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(body.style.fontSize).toBe('14px');

    fireEvent.click(plus);
    expect(screen.getByText('110%')).toBeTruthy();
    expect(body.style.fontSize).toBe('15.4px');
    await waitFor(() => expect(localStorage.getItem('pugi.preview_zoom')).toBe('110'));

    fireEvent.click(minus);
    fireEvent.click(minus);
    expect(screen.getByText('90%')).toBeTruthy();
    fireEvent.click(reset);
    expect(screen.getByText('100%')).toBeTruthy();

    // プレビューの上の Ctrl+ホイール (上へ回すと大きく)。エディタの文字の段は変えない
    fireEvent.wheel(body, { ctrlKey: true, deltaY: -100 });
    expect(screen.getByText('110%')).toBeTruthy();
    expect(screen.getByText('標準 14px')).toBeTruthy();
    // Ctrl なしのホイールは本文の送りのまま
    fireEvent.wheel(body, { deltaY: -100 });
    expect(screen.getByText('110%')).toBeTruthy();
  });

  it('プレビューの帯は右の端にマウスが来たときだけ浮かぶ (spec 01 D29)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'プレビュー' }));
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const pane = container.querySelector('.preview') as HTMLElement;
    const bar = container.querySelector('.preview-zoom') as HTMLElement;
    pane.getBoundingClientRect = () => ({ left: 500, right: 1000, top: 0, bottom: 600, width: 500, height: 600, x: 500, y: 0, toJSON() {} });
    expect(bar.classList.contains('shown')).toBe(false);
    fireEvent.mouseMove(pane, { clientX: 700, clientY: 100 });
    expect(bar.classList.contains('shown')).toBe(false);
    fireEvent.mouseMove(pane, { clientX: 960, clientY: 300 });
    expect(bar.classList.contains('shown')).toBe(true);
    // 端の幅は 96px (2026-12-15 に 56px から広げた — 利用者「ホバー判定が小さい」)
    fireEvent.mouseMove(pane, { clientX: 895, clientY: 300 });
    expect(bar.classList.contains('shown')).toBe(false);
    fireEvent.mouseMove(pane, { clientX: 910, clientY: 300 });
    expect(bar.classList.contains('shown')).toBe(true);
    fireEvent.mouseLeave(pane);
    expect(bar.classList.contains('shown')).toBe(false);
  });

  it('帯のボタンでプレビューをエディタの所まで広げ、もう一度押すと戻る。窓の最大化とは別のボタン (spec 01 D34)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const workspace = container.querySelector('main.workspace') as HTMLElement;
    const widen = screen.getByRole('button', { name: 'プレビューを広げる' });
    expect(widen.closest('.preview-zoom')).not.toBeNull();
    expect(widen.getAttribute('aria-pressed')).toBe('false');
    expect(workspace.classList.contains('preview-max')).toBe(false);

    fireEvent.click(widen);
    expect(workspace.classList.contains('preview-max')).toBe(true);
    expect(widen.getAttribute('aria-pressed')).toBe('true');
    // 仕切りの割合は変えない
    expect(workspace.style.getPropertyValue('--split')).toBe('0.5');

    fireEvent.click(widen);
    expect(workspace.classList.contains('preview-max')).toBe(false);
    expect(widen.getAttribute('aria-pressed')).toBe('false');
    // 戻したらエディタで打てる
    await waitFor(() => expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(true));
  });

  it('F12 でプレビューを広げ、もう一度 F12 か Esc で戻る。連打・設定画面・プレビューが無いときは何もしない (spec 01 D38)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const workspace = container.querySelector('main.workspace') as HTMLElement;
    const wide = () => workspace.classList.contains('preview-max');
    expect(screen.getByRole('button', { name: 'プレビューを広げる' }).title).toContain('(F12)');

    // F12 は自分で受ける (既定の動きは止める)
    expect(fireEvent.keyDown(window, { key: 'F12' })).toBe(false);
    expect(wide()).toBe(true);
    fireEvent.keyDown(window, { key: 'F12', repeat: true });
    expect(wide()).toBe(true);
    fireEvent.keyDown(window, { key: 'F12' });
    expect(wide()).toBe(false);
    await waitFor(() => expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(true));

    fireEvent.keyDown(window, { key: 'F12' });
    expect(wide()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(wide()).toBe(false);

    // 設定画面の間は広げない
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    fireEvent.keyDown(window, { key: 'F12' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: '設定' })).toBeNull());
    expect(wide()).toBe(false);

    // プレビューを閉じていれば何もしない (開き直しても広がっていない)
    const eye = screen.getByRole('button', { name: 'プレビュー' });
    fireEvent.click(eye);
    await waitFor(() => expect(container.querySelector('.preview')).toBeNull());
    fireEvent.keyDown(window, { key: 'F12' });
    fireEvent.click(eye);
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    expect(wide()).toBe(false);
  });

  it('プレビューを押してから Ctrl+A は、プレビューの本文だけを選ぶ。エディタに焦点があれば今までどおり (spec 01 D39)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const pane = container.querySelector('.md-preview') as HTMLElement;
    const body = pane.querySelector('.markdown-body') as HTMLElement;
    const sel = window.getSelection() as Selection;
    sel.removeAllRanges();

    // エディタに焦点がある間は横取りしない (プレビューは選ばれない)
    const content = container.querySelector('.cm-content') as HTMLElement;
    content.focus();
    fireEvent.keyDown(content, { key: 'a', ctrlKey: true });
    expect(sel.rangeCount > 0 && body.contains(sel.getRangeAt(0).startContainer)).toBe(false);

    // 押すと焦点を持てる
    expect(pane.tabIndex).toBe(-1);
    pane.focus();
    expect(fireEvent.keyDown(pane, { key: 'a', ctrlKey: true })).toBe(false);
    expect(sel.toString().trim()).toBe(body.textContent?.trim());
    expect(sel.getRangeAt(0).commonAncestorContainer).toBe(body);
  });

  it('プレビューを広げている間は、押していなくても Ctrl+A はプレビューの本文だけ。設定画面の間は触らない (spec 01 D39)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const body = container.querySelector('.markdown-body') as HTMLElement;
    fireEvent.keyDown(window, { key: 'F12' });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true })).toBe(false);
    expect(window.getSelection()?.getRangeAt(0).commonAncestorContainer).toBe(body);

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    expect(fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true })).toBe(true);
  });

  it('F10 でプレビューを出す・隠す。連打・Shift+F10・設定画面では何もしない。隠したらエディタで打てる (spec 01 D39)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const eye = screen.getByRole('button', { name: 'プレビュー' });
    const on = () => eye.getAttribute('aria-pressed') === 'true';
    expect(eye.title).toContain('(F10)');
    expect(on()).toBe(false);

    expect(fireEvent.keyDown(window, { key: 'F10' })).toBe(false);
    expect(on()).toBe(true);
    fireEvent.keyDown(window, { key: 'F10', repeat: true });
    expect(on()).toBe(true);
    // Shift+F10 は右クリックのメニューのキー
    expect(fireEvent.keyDown(window, { key: 'F10', shiftKey: true })).toBe(true);
    expect(on()).toBe(true);
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });

    (container.querySelector('.md-preview') as HTMLElement).focus();
    fireEvent.keyDown(window, { key: 'F10' });
    expect(on()).toBe(false);
    await waitFor(() => expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(true));

    // 広げたまま隠しても、エディタに戻る。広げていたことは覚えない
    fireEvent.keyDown(window, { key: 'F10' });
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    fireEvent.keyDown(window, { key: 'F12' });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: 'F10' });
    expect(container.querySelector('.preview-max')).toBeNull();
    await waitFor(() => expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await screen.findByRole('region', { name: '設定' });
    fireEvent.keyDown(window, { key: 'F10' });
    expect(on()).toBe(false);
  });

  it('設定画面の「一般」でタブの題の文字数を決める。すぐ効いて覚えている (spec 01 D39)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const bar = container.querySelector('.tabbar') as HTMLElement;
    expect(bar.style.getPropertyValue('--tab-title-chars')).toBe('14');

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const page = await screen.findByRole('region', { name: '設定' });
    const input = within(page).getByRole('spinbutton', { name: 'タブの題の文字数' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '6' } });
    expect(bar.style.getPropertyValue('--tab-title-chars')).toBe('6');
    await waitFor(() => expect(localStorage.getItem('pugi.tab_title_chars')).toBe('6'));
    // 範囲の外は効かせず、離れたら今の値に戻す
    fireEvent.change(input, { target: { value: '99' } });
    expect(bar.style.getPropertyValue('--tab-title-chars')).toBe('6');
    fireEvent.blur(input);
    expect(input.value).toBe('6');
  });

  it('設定画面の「エディタ」で行番号を消し、空白と改行の印を出せる。覚えている (spec 01 D38)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    expect(container.querySelector('.cm-lineNumbers')).not.toBeNull();
    expect(container.querySelector('.cm-pg-eol')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const page = await screen.findByRole('region', { name: '設定' });
    expect(within(page).getByRole('heading', { name: 'エディタ' })).toBeTruthy();
    const hide = within(page).getByRole('checkbox', { name: '行番号を消す' }) as HTMLInputElement;
    const marks = within(page).getByRole('checkbox', { name: '空白と改行を表示する' }) as HTMLInputElement;
    expect(hide.checked).toBe(false);
    expect(marks.checked).toBe(false);

    fireEvent.click(hide);
    await waitFor(() => expect(container.querySelector('.cm-lineNumbers')).toBeNull());
    expect(localStorage.getItem('pugi.line_numbers')).toBe('false');
    // 折りたたみの印の列は残す
    expect(container.querySelector('.cm-foldGutter')).not.toBeNull();

    fireEvent.click(marks);
    await waitFor(() => expect(container.querySelector('.cm-pg-eol')).not.toBeNull());
    expect(localStorage.getItem('pugi.whitespace')).toBe('true');
    // タブを切り替えても (取っておいた状態にも) 効く
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('tab', { name: /別のメモ/ }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /別のメモ/ }).getAttribute('aria-selected')).toBe('true'));
    expect(container.querySelector('.cm-lineNumbers')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    fireEvent.click(within(await screen.findByRole('region', { name: '設定' })).getByRole('checkbox', { name: '行番号を消す' }));
    await waitFor(() => expect(container.querySelector('.cm-lineNumbers')).not.toBeNull());
  });

  it('広げている間も AI の足したタブ・TODO の入れ替えが映り、Esc で戻る。プレビューを閉じると覚えていない (spec 01 D34)', async () => {
    const { container } = start({ preview: 'split' });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    const workspace = container.querySelector('main.workspace') as HTMLElement;
    fireEvent.click(screen.getByRole('button', { name: 'プレビューを広げる' }));
    expect(workspace.classList.contains('preview-max')).toBe(true);

    // AI が TODO のメモを足す → そのタブへ切り替わっても広げたまま
    const fromAi: Note = { ...note, id: '3f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '進捗', content: '# 進捗\n\n- [ ] 調べる\n- [ ] 書く', order: 2 };
    noteAdded!(fromAi);
    const tab = await screen.findByRole('tab', { name: /進捗/ });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(container.querySelectorAll('.preview input[data-task]')).toHaveLength(2), { timeout: 5000 });
    expect(workspace.classList.contains('preview-max')).toBe(true);

    // プレビューの TODO を押すと本文が変わる (エディタは隠れているだけ)
    fireEvent.click(container.querySelectorAll('.preview input[data-task]')[0]);
    const view = EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    expect(view.state.doc.toString()).toBe('# 進捗\n\n- [x] 調べる\n- [ ] 書く');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(workspace.classList.contains('preview-max')).toBe(false);

    // 広げたままプレビューを閉じて開き直すと、ふつうの左右
    fireEvent.click(screen.getByRole('button', { name: 'プレビューを広げる' }));
    const eye = screen.getByRole('button', { name: 'プレビュー' });
    fireEvent.click(eye);
    await waitFor(() => expect(container.querySelector('.preview')).toBeNull());
    expect(workspace.classList.contains('preview-max')).toBe(false);
    fireEvent.click(eye);
    await waitFor(() => expect(container.querySelector('.preview h1')).not.toBeNull(), { timeout: 5000 });
    expect(workspace.classList.contains('preview-max')).toBe(false);
  });

  it('タイトルバーの検索で、エディタの検索の欄を開け閉めする (spec 01 D21)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const search = screen.getByRole('button', { name: '検索' });
    expect(search.closest('.tabbar')).not.toBeNull();
    fireEvent.click(search);
    await waitFor(() => expect(container.querySelector('.cm-search')).not.toBeNull());
    fireEvent.click(search);
    await waitFor(() => expect(container.querySelector('.cm-search')).toBeNull());
  });

  it('テーマはタイトルバーの ⚙ の左のトグル。今のテーマの絵 (ダークは月) を出し、押すとライト (太陽) になる。帯の 2 つ並びは無い (spec 01 D27)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    expect(screen.queryByRole('button', { name: 'ライト' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ダーク' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'テーマ' });
    expect(toggle.nextElementSibling?.getAttribute('aria-label')).toBe('設定');
    expect(toggle.querySelector('svg.lucide-moon')).not.toBeNull();
    expect(toggle.getAttribute('title')).toBe('ライトにする');
    fireEvent.click(toggle);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
    expect(toggle.querySelector('svg.lucide-sun')).not.toBeNull();
    expect(toggle.getAttribute('title')).toBe('ダークにする');
    expect(localStorage.getItem('pugi.theme')).toBe('light');
    fireEvent.click(toggle);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  });

  it('タブがあふれていないときは、左右の送りボタンを出さない (spec 01 D21)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    expect(screen.queryByTitle('左へスクロール')).toBeNull();
    expect(screen.queryByTitle('右へスクロール')).toBeNull();
  });


  it('状態欄の MCP の左にマクロのキーを出し、Shift+F1 で記録中に変わる。Ctrl+Shift+F2 で回数を聞く窓を出す (spec 01 D23)', async () => {
    const { container } = start();
    await screen.findByRole('tab', { name: /見出し/ });
    const content = container.querySelector('.cm-content') as HTMLElement;
    const hint = () => screen.getByRole('status', { name: 'キーマクロ' });
    // ふだんは開始と実行のキー。キーは四角 (kbd) で囲む
    expect(hint().textContent).toBe('マクロ開始Shift+F1マクロ実行Shift+F2');
    expect([...hint().querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Shift+F1', 'Shift+F2']);
    fireEvent.keyDown(content, { key: 'F1', shiftKey: true });
    // 記録中は終了のキーと赤い「記録中」
    await waitFor(() => expect(hint().textContent).toBe('マクロ終了Shift+F1記録中'));
    expect(hint().querySelector('.macro-rec')?.textContent).toBe('記録中');
    fireEvent.keyDown(content, { key: 'Delete' });
    fireEvent.keyDown(content, { key: 'F1', shiftKey: true });
    await waitFor(() => expect(hint().textContent).toBe('マクロ開始Shift+F1マクロ実行Shift+F2'));
    expect(screen.getByText('キー操作を記録しました（1 手）')).toBeTruthy();

    fireEvent.keyDown(content, { key: 'F2', shiftKey: true, ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'キー操作のリピート再生' })).toBeTruthy();
    fireEvent.change(screen.getByRole('spinbutton', { name: '回数' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: '再生' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'キー操作のリピート再生' })).toBeNull());
    expect(screen.getByText('キー操作を 2 回再生しました')).toBeTruthy();
  });

  describe('エディタのメニュー・SQL の整形 (spec 01 D33)', () => {
    const sqlNote: Note = { ...note, id: '5f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: 'クエリ', content: 'select a from t', language: 'sql' };
    const menu = () => screen.getByRole('menu', { name: 'エディタのメニュー' });
    const item = (name: string) => within(menu()).getByRole('menuitem', { name }) as HTMLButtonElement;
    const viewOf = (container: HTMLElement) => EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)!;
    const openMenu = (container: HTMLElement) => fireEvent.contextMenu(container.querySelector('.cm-content')!, { clientX: 30, clientY: 40 });
    const clipboard = { readText: vi.fn(async () => ''), writeText: vi.fn(async (_t: string) => {}) };
    beforeEach(() => {
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
      clipboard.readText.mockReset().mockResolvedValue('');
      clipboard.writeText.mockReset().mockResolvedValue(undefined);
    });

    it('右クリックで 切り取り・コピー・貼り付け・すべて選択。選んでいなければ 切り取り・コピーは灰色。SQL でなければ整形は無い。Esc で消える', async () => {
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      openMenu(container);
      expect(within(menu()).getAllByRole('menuitem').map((b) => b.getAttribute('aria-label'))).toEqual(['切り取り', 'コピー', '貼り付け', 'すべて選択']);
      expect(item('切り取り').disabled).toBe(true);
      expect(item('コピー').disabled).toBe(true);
      expect(item('貼り付け').disabled).toBe(false);
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    });

    it('すべて選択・コピー・貼り付けがエディタに効く', async () => {
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      const view = viewOf(container);
      openMenu(container);
      fireEvent.click(item('すべて選択'));
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(view.state.doc.length);
      openMenu(container);
      fireEvent.click(item('コピー'));
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('# 見出し\n\n本文'));
      clipboard.readText.mockResolvedValue('貼った');
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      openMenu(container);
      fireEvent.click(item('貼り付け'));
      await waitFor(() => expect(view.state.doc.toString()).toBe('# 見出し\n\n本文貼った'));
    });

    it('クリップボードが読めなければ状態欄に赤で知らせる', async () => {
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      clipboard.readText.mockRejectedValue(new Error('denied'));
      openMenu(container);
      fireEvent.click(item('貼り付け'));
      expect(await screen.findByText(/貼り付けられません/)).toBeTruthy();
      expect(viewOf(container).state.doc.toString()).toBe('# 見出し\n\n本文');
    });

    it('SQL のタブは「SQL を整形」が増え、押すと整う。取り消し 1 回で戻り、保存の道に載る', async () => {
      api.listNotes.mockResolvedValue([sqlNote]);
      const { container } = start();
      await screen.findByRole('tab', { name: /クエリ/ });
      openMenu(container);
      expect(within(menu()).getAllByRole('menuitem').map((b) => b.getAttribute('aria-label'))).toEqual([
        '切り取り',
        'コピー',
        '貼り付け',
        'すべて選択',
        'SQL を整形',
      ]);
      fireEvent.click(item('SQL を整形'));
      const view = viewOf(container);
      await waitFor(() => expect(view.state.doc.toString()).toBe('SELECT\n  a\nFROM\n  t'));
      await waitFor(() => expect(calls).toContain('save:SELECT\n  a\nFROM\n  t'), { timeout: 3000 });
      undo(view);
      expect(view.state.doc.toString()).toBe('select a from t');
    });

    it('Shift+Alt+F でも整う。読めない SQL は本文を変えず赤で知らせる', async () => {
      api.listNotes.mockResolvedValue([sqlNote]);
      const { container } = start();
      await screen.findByRole('tab', { name: /クエリ/ });
      const view = viewOf(container);
      const shortcut = () =>
        view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', shiftKey: true, altKey: true, bubbles: true, cancelable: true }));
      shortcut();
      await waitFor(() => expect(view.state.doc.toString()).toBe('SELECT\n  a\nFROM\n  t'));
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "select 'abc from t" } });
      shortcut();
      expect(await screen.findByText(/SQL を整形できません/)).toBeTruthy();
      expect(view.state.doc.toString()).toBe("select 'abc from t");
    });
  });

  describe('タブのメニュー (spec 01 D26)', () => {
    const third: Note = { ...note, id: '4f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: '三つ目', content: '三つ目', order: 2 };
    const tabNamed = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });
    // 固定したタブは題の字を出さない (spec 01 D36)。名前は aria-label に残る
    const tabNames = () => screen.getAllByRole('tab').map((t) => t.querySelector('.tab-title')?.textContent ?? t.getAttribute('aria-label'));
    const menu = () => screen.getByRole('menu', { name: 'タブのメニュー' });
    const item = (name: string) => within(menu()).getByRole('menuitem', { name }) as HTMLButtonElement;

    beforeEach(() => {
      api.listNotes.mockResolvedValue([note, other, third]);
      api.deleteNote.mockImplementation(async (id: string) => {
        calls.push(`delete:${id}`);
      });
      api.restoreNote.mockImplementation(async (n: Note) => {
        calls.push(`restoreNote:${n.id}`);
        return n;
      });
    });

    it('全消去のボタンは無い', async () => {
      start();
      await screen.findByRole('tab', { name: /見出し/ });
      expect(screen.queryByRole('button', { name: /すべてのメモを消す|全消去/ })).toBeNull();
      expect(screen.queryByText('全消去')).toBeNull();
    });

    it('右クリックで「閉じる・他のタブを閉じる・右側を閉じる・すべて閉じる・アーカイブにしまう・閉じたタブを開き直す」。効かないものは灰色。Esc と外を押すと消える', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.contextMenu(tabNamed('三つ目'), { clientX: 40, clientY: 12 });
      expect(within(menu()).getAllByRole('menuitem').map((b) => b.getAttribute('aria-label'))).toEqual([
        '固定する',
        'AI に読ませない',
        '閉じる',
        '他のタブを閉じる',
        '右側を閉じる',
        'すべて閉じる',
        'アーカイブにしまう',
        'ファイルに書き出す',
        '宛先を付けて送る…',
        '閉じたタブを開き直す',
      ]);
      // 一番右のタブ・まだ何も閉じていない
      expect(item('右側を閉じる').disabled).toBe(true);
      expect(item('閉じたタブを開き直す').disabled).toBe(true);
      expect(item('他のタブを閉じる').disabled).toBe(false);
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

      fireEvent.contextMenu(tabNamed('見出し'), { clientX: 10, clientY: 12 });
      expect(item('右側を閉じる').disabled).toBe(false);
      fireEvent.pointerDown(document.body);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(api.deleteNote).not.toHaveBeenCalled();
    });

    it('設定画面の上でメニューを Esc で消しても、設定画面は閉じない', async () => {
      start();
      await screen.findByRole('tab', { name: /見出し/ });
      fireEvent.click(screen.getByRole('button', { name: '設定' }));
      await screen.findByRole('region', { name: '設定' });
      fireEvent.contextMenu(tabNamed('別のメモ'));
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(screen.getByRole('region', { name: '設定' })).toBeTruthy();
    });

    it('「他のタブを閉じる」は確認なしで閉じ、Ctrl+Shift+T 1 回で全部を元の位置に戻し、閉じる前のタブを開く', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');

      fireEvent.contextMenu(tabNamed('別のメモ'));
      fireEvent.click(item('他のタブを閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['別のメモ']));
      expect(calls.filter((c) => c.startsWith('delete:')).sort()).toEqual([`delete:${note.id}`, `delete:${third.id}`].sort());
      expect(tabNamed('別のメモ').getAttribute('aria-selected')).toBe('true');
      expect(screen.getByText('2 枚閉じました（Ctrl+Shift+T で戻す）')).toBeTruthy();
      expect(screen.queryByRole('menu')).toBeNull();

      fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(tabNames()).toEqual(['見出し', '別のメモ', '三つ目']));
      expect(calls.filter((c) => c.startsWith('restoreNote:'))).toEqual([`restoreNote:${note.id}`, `restoreNote:${third.id}`]);
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');
    });

    it('「右側を閉じる」は押したタブより右だけ。開いていたタブが閉じたら押したタブを開く', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.click(tabNamed('三つ目'));
      fireEvent.contextMenu(tabNamed('見出し'));
      fireEvent.click(item('右側を閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['見出し']));
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');
    });

    it('「閉じる」は押したタブを閉じ、開いているタブは変えない。「すべて閉じる」の後は空のメモが 1 枚でき、メニューの「開き直す」で戻る', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.contextMenu(tabNamed('三つ目'));
      fireEvent.click(item('閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['見出し', '別のメモ']));
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');

      fireEvent.contextMenu(tabNamed('見出し'));
      fireEvent.click(item('すべて閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['無題のメモ']));
      expect(api.createNote).toHaveBeenCalledTimes(1);

      fireEvent.contextMenu(tabNamed('無題のメモ'));
      expect(item('閉じたタブを開き直す').disabled).toBe(false);
      fireEvent.click(item('閉じたタブを開き直す'));
      await waitFor(() => expect(tabNames()).toEqual(['見出し', '別のメモ', '無題のメモ']));
    });

    it('戻すときに保持期間を過ぎていたものは戻さず、そう知らせる', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      api.restoreNote.mockImplementation(async (n: Note) => {
        if (n.id === third.id) throw { code: 'expired', message: '期限切れ' };
        return n;
      });
      fireEvent.contextMenu(tabNamed('見出し'));
      fireEvent.click(item('右側を閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['見出し']));
      fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(tabNames()).toEqual(['見出し', '別のメモ']));
      expect(screen.getByText('1 枚は保持期間を過ぎていたので戻せません')).toBeTruthy();
    });

    it('「アーカイブにしまう」は押したタブをしまう (開いているタブでなくてよい)', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.contextMenu(tabNamed('別のメモ'));
      fireEvent.click(item('アーカイブにしまう'));
      await waitFor(() => expect(calls).toContain(`archive:${other.id}`));
      await waitFor(() => expect(tabNames()).toEqual(['見出し', '三つ目']));
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');
    });

    it('「固定する」でタブは左端へ移って細くなり ✕ が消える。「固定を外す」で戻る。保持期間は変えない (spec 01 D36)', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      api.setNotePinned.mockResolvedValueOnce([
        { ...third, pinned: true, order: 0 },
        { ...note, order: 1 },
        { ...other, order: 2 },
      ]);
      fireEvent.contextMenu(tabNamed('三つ目'));
      fireEvent.click(item('固定する'));
      await waitFor(() => expect(tabNames()).toEqual(['三つ目', '見出し', '別のメモ']));
      expect(api.setNotePinned).toHaveBeenCalledWith(third.id, true);
      expect(api.setNoteDuration).not.toHaveBeenCalled();
      const pinned = tabNamed('三つ目');
      expect(pinned.classList.contains('pinned')).toBe(true);
      expect(within(pinned).queryByRole('button', { name: 'タブを閉じる' })).toBeNull();
      // 📌 だけ。題の字は出さず、名前と吹き出しに残す (2026-12-15 利用者「タイトルの文字はいらない」)
      expect(pinned.querySelector('.tab-title')).toBeNull();
      expect(pinned.querySelector('.tab-pin')).not.toBeNull();
      expect(pinned.getAttribute('aria-label')).toBe('三つ目');
      expect(pinned.title).toBe('三つ目');
      expect(within(tabNamed('見出し')).getByRole('button', { name: 'タブを閉じる' })).toBeTruthy();

      api.setNotePinned.mockResolvedValueOnce([{ ...third, order: 0 }, { ...note, order: 1 }, { ...other, order: 2 }]);
      fireEvent.contextMenu(pinned);
      fireEvent.click(item('固定を外す'));
      await waitFor(() => expect(tabNamed('三つ目').classList.contains('pinned')).toBe(false));
      expect(api.setNotePinned).toHaveBeenLastCalledWith(third.id, false);
    });

    it('「AI に読ませない」でタブに印が付き、アーカイブにしまえなくなる。「AI に読ませる」で外れる (spec 03 D10)', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      api.setNoteHiddenFromAi.mockResolvedValueOnce({ ...third, hidden_from_ai: true });
      fireEvent.contextMenu(tabNamed('三つ目'));
      fireEvent.click(item('AI に読ませない'));
      await waitFor(() => expect(tabNamed('三つ目').querySelector('.tab-ai-hidden')).not.toBeNull());
      expect(api.setNoteHiddenFromAi).toHaveBeenCalledWith(third.id, true);
      expect(api.setNoteDuration).not.toHaveBeenCalled();
      expect(tabNames()).toEqual(['見出し', '別のメモ', '三つ目']);
      const hidden = tabNamed('三つ目');
      expect(within(hidden).getByRole('img', { name: 'AI に読ませない' })).toBeTruthy();
      expect(hidden.title).toContain('AI に読ませない');

      fireEvent.contextMenu(hidden);
      expect(item('アーカイブにしまう').disabled).toBe(true);
      api.setNoteHiddenFromAi.mockResolvedValueOnce({ ...third, hidden_from_ai: false });
      fireEvent.click(item('AI に読ませる'));
      await waitFor(() => expect(tabNamed('三つ目').querySelector('.tab-ai-hidden')).toBeNull());
      expect(api.setNoteHiddenFromAi).toHaveBeenLastCalledWith(third.id, false);
      fireEvent.contextMenu(tabNamed('三つ目'));
      expect(item('アーカイブにしまう').disabled).toBe(false);
    });

    it('印の付いたタブは Ctrl+S・道具の帯でもしまわず状態欄で知らせる。開き直すと印も戻る (spec 03 D10)', async () => {
      api.listNotes.mockResolvedValue([{ ...note, hidden_from_ai: true }, other, third]);
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
      await waitFor(() => expect(screen.getByText('AI に読ませないタブはしまえません')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'アーカイブ' }));
      await new Promise((r) => setTimeout(r, 0));
      expect(api.archiveNote).not.toHaveBeenCalled();

      fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      await waitFor(() => expect(calls).toContain(`delete:${note.id}`));
      fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(calls).toContain(`restoreNote:${note.id}`));
      expect(api.restoreNote.mock.calls[0][0].hidden_from_ai).toBe(true);
      await waitFor(() => expect(tabNamed('見出し').querySelector('.tab-ai-hidden')).not.toBeNull());
    });

    it('フォームのタブには「AI に読ませない」を出さない (spec 03 D10)', async () => {
      const formTab: Note = {
        ...note,
        id: '5f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6',
        title: '申請',
        language: 'json',
        order: 3,
        form: { title: '申請', schema: { type: 'object' }, status: 'pending' },
      };
      api.listNotes.mockResolvedValue([note, other, third, formTab]);
      start();
      await screen.findByRole('tab', { name: /申請/ });
      fireEvent.contextMenu(tabNamed('申請'));
      expect(within(menu()).queryByRole('menuitem', { name: 'AI に読ませない' })).toBeNull();
      expect(item('固定する')).toBeTruthy();
    });

    it('まとめて閉じても固定したタブは残る。閉じるものが無ければ灰色。Ctrl+W では閉じる (spec 01 D36)', async () => {
      api.listNotes.mockResolvedValue([{ ...third, pinned: true, order: 0 }, { ...note, order: 1 }, { ...other, order: 2 }]);
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.contextMenu(tabNamed('見出し'));
      fireEvent.click(item('すべて閉じる'));
      await waitFor(() => expect(tabNames()).toEqual(['三つ目']));
      // 固定したタブが残るので、空のメモは作らない
      expect(api.createNote).not.toHaveBeenCalled();
      expect(tabNamed('三つ目').getAttribute('aria-selected')).toBe('true');

      fireEvent.contextMenu(tabNamed('三つ目'));
      expect(item('他のタブを閉じる').disabled).toBe(true);
      expect(item('すべて閉じる').disabled).toBe(true);
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

      fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
      await waitFor(() => expect(calls).toContain(`delete:${third.id}`));
    });

    it('固定したタブはアーカイブにしまえない。メニューは灰色、Ctrl+S・道具の帯は状態欄で知らせる。外せばしまえる (spec 01 D38)', async () => {
      api.listNotes.mockResolvedValue([{ ...note, pinned: true, order: 0 }, { ...other, order: 1 }, { ...third, order: 2 }]);
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      fireEvent.contextMenu(tabNamed('見出し'));
      expect(item('アーカイブにしまう').disabled).toBe(true);
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
      await waitFor(() => expect(screen.getByText('固定を外してからしまえます')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'アーカイブ' }));
      await new Promise((r) => setTimeout(r, 0));
      expect(api.archiveNote).not.toHaveBeenCalled();

      api.setNotePinned.mockResolvedValueOnce([{ ...note, order: 0 }, { ...other, order: 1 }, { ...third, order: 2 }]);
      fireEvent.contextMenu(tabNamed('見出し'));
      fireEvent.click(item('固定を外す'));
      await waitFor(() => expect(tabNamed('見出し').classList.contains('pinned')).toBe(false));
      fireEvent.contextMenu(tabNamed('見出し'));
      expect(item('アーカイブにしまう').disabled).toBe(false);
      fireEvent.click(item('アーカイブにしまう'));
      await waitFor(() => expect(calls).toContain(`archive:${note.id}`));
    });

    it('固定で期限なしのタブは火がつかず、残り時間は「期限なし」(spec 01 D38)', async () => {
      const forever: Note = { ...note, pinned: true, no_expiry: true, created_at_ms: Date.now() - 2 * 3_600_000, order: 0 };
      api.listNotes.mockResolvedValue([forever, { ...other, order: 1 }]);
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      await waitFor(() => expect(container.querySelector('.keep-none')?.textContent).toBe('期限なし'));
      expect(tabNamed('見出し').classList.contains('burning')).toBe(false);
      expect(screen.queryByText('期限切れ')).toBeNull();
      // 保持期間の欄は出さず、欄と残り時間の 2 つ分の幅に「期限なし」を出す (2026-12-19 利用者)。
      // 幅を取っておくため欄と残り時間は描いたまま隠す (読み上げ・Tab からも外す)
      const group = container.querySelector('.keep-group') as HTMLElement;
      expect(group.classList.contains('no-expiry')).toBe(true);
      expect(within(group).queryByRole('combobox')).toBeNull();
      expect(group.querySelector('select')).not.toBeNull();
      expect(group.querySelector('select')?.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(group.querySelector('select')?.tabIndex).toBe(-1);

      // 期限のあるタブに切り替えると、欄と残り時間に戻る
      fireEvent.click(tabNamed('別のメモ'));
      await waitFor(() => expect(container.querySelector('.keep-group')?.classList.contains('no-expiry')).toBe(false));
      expect(within(container.querySelector('.keep-group') as HTMLElement).getByRole('combobox')).toBeTruthy();
      expect(container.querySelector('.keep-none')).toBeNull();
    });

    it('固定したタブを開いている間は、道具の帯の「アーカイブ」を押せない (2026-12-19 利用者)', async () => {
      api.listNotes.mockResolvedValue([{ ...note, pinned: true, order: 0 }, { ...other, order: 1 }]);
      start();
      await screen.findByRole('tab', { name: /見出し/ });
      const button = () => screen.getByRole('button', { name: 'アーカイブ' }) as HTMLButtonElement;
      await waitFor(() => expect(button().disabled).toBe(true));
      expect(button().title).toBe('固定を外してからしまえます');
      fireEvent.click(tabNamed('別のメモ'));
      await waitFor(() => expect(button().disabled).toBe(false));
    });

    it('設定画面の「保持期間」で固定したタブを期限なしにでき、Rust の返したタブに揃う (spec 01 D38)', async () => {
      api.listNotes.mockResolvedValue([{ ...note, pinned: true, order: 0 }, { ...other, order: 1 }]);
      api.setPinnedNoExpiry.mockResolvedValueOnce([{ ...note, pinned: true, no_expiry: true, order: 0 }, { ...other, order: 1 }]);
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      fireEvent.click(screen.getByRole('button', { name: '設定' }));
      const page = await screen.findByRole('region', { name: '設定' });
      const box = within(page).getByRole('checkbox', { name: '固定したタブは期限なしにする' }) as HTMLInputElement;
      await waitFor(() => expect(box.disabled).toBe(false));
      expect(box.checked).toBe(false);
      fireEvent.click(box);
      await waitFor(() => expect(api.setPinnedNoExpiry).toHaveBeenCalledWith(true));
      await waitFor(() => expect(box.checked).toBe(true));
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => expect(container.querySelector('.keep-none')?.textContent).toBe('期限なし'));
    });

    describe('書き出しとドロップ (spec 01 D38 の 3 回目)', () => {
      beforeEach(() => {
        api.exportNote.mockImplementation(async (id: string) => {
          calls.push(`export:${id}`);
          return '見出し.md';
        });
        api.openDroppedFile.mockImplementation(async (name: string, content: string, durationMs: number) => {
          calls.push(`drop:${name}`);
          return { ...note, id: `d0000000-0000-4000-8000-00000000000${calls.length}`, title: content.split('\n')[0], content, duration_ms: durationMs, order: 9 };
        });
      });

      it('設定画面の「一般」で Ctrl+S を選べて覚える。既定はアーカイブ', async () => {
        start();
        await screen.findByRole('tab', { name: /見出し/ });
        fireEvent.click(screen.getByRole('button', { name: '設定' }));
        const page = await screen.findByRole('region', { name: '設定' });
        const choice = within(page).getByRole('combobox', { name: 'Ctrl+S' }) as HTMLSelectElement;
        expect(choice.value).toBe('archive');
        fireEvent.change(choice, { target: { value: 'export' } });
        expect(localStorage.getItem('pugi.ctrl_s')).toBe('export');
      });

      it('「ファイルに書き出す」にすると、Ctrl+S は書き出してタブを残す。窓でやめたら何も言わない', async () => {
        start({ ctrlS: 'export' });
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await waitFor(() => expect(calls).toContain(`export:${note.id}`));
        expect(await screen.findByText('書き出しました: 見出し.md')).toBeTruthy();
        expect(api.archiveNote).not.toHaveBeenCalled();
        expect(tabNames()).toEqual(['見出し', '別のメモ', '三つ目']);

        // キーの表示も設定に合わせる: 帯の「アーカイブ」の吹き出しと、メニューの Ctrl+S は「ファイルに書き出す」の側
        expect(screen.getByRole('button', { name: 'アーカイブ' }).title).toBe('タブをファイルにしまう');
        fireEvent.contextMenu(tabNamed('三つ目'));
        expect(item('ファイルに書き出す').getAttribute('aria-keyshortcuts')).toBe('Control+S');
        expect(item('アーカイブにしまう').getAttribute('aria-keyshortcuts')).toBeNull();
        fireEvent.keyDown(window, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

        api.exportNote.mockResolvedValueOnce(null);
        fireEvent.click(tabNamed('別のメモ'));
        fireEvent.keyDown(window, { key: 's', ctrlKey: true });
        await waitFor(() => expect(api.exportNote).toHaveBeenLastCalledWith(other.id));
        expect(screen.queryByText(/書き出しました: 別のメモ/)).toBeNull();
      });

      it('タブのメニューの「ファイルに書き出す」は Ctrl+S の設定に関わらず書き出す。固定したタブも書き出せ、回答待ちのフォームは灰色', async () => {
        const pending: Note = { ...third, language: 'json', form: { title: '三つ目', schema: { type: 'object' }, status: 'pending', answer: null, answered_at_ms: null } };
        api.listNotes.mockResolvedValue([{ ...note, pinned: true, order: 0 }, { ...other, order: 1 }, pending]);
        start();
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.contextMenu(tabNamed('見出し'));
        expect(item('アーカイブにしまう').disabled).toBe(true);
        expect(item('ファイルに書き出す').disabled).toBe(false);
        fireEvent.click(item('ファイルに書き出す'));
        await waitFor(() => expect(calls).toContain(`export:${note.id}`));
        expect(api.archiveNote).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

        fireEvent.contextMenu(tabNamed('三つ目'));
        expect(item('ファイルに書き出す').disabled).toBe(true);
      });

      it('ファイルを落とすと、UTF-8 の文字のファイルは 1 枚ずつ新しいタブに (BOM は落とす)。開けないものはまとめて 1 回言う', async () => {
        start();
        await screen.findByRole('tab', { name: /三つ目/ });
        const files = [
          new File(['\ufeffx = 1\n'], 'calc.py'),
          new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe])], 'image.png'),
          new File(['started\n'], 'server.log'),
        ];
        const ev = createEvent.drop(window, { dataTransfer: { types: ['Files'], files } });
        fireEvent(window, ev);
        expect(ev.defaultPrevented).toBe(true);
        await waitFor(() => expect(calls.filter((c) => c.startsWith('drop:'))).toEqual(['drop:calc.py', 'drop:server.log']));
        expect(api.openDroppedFile).toHaveBeenCalledWith('calc.py', 'x = 1\n', note.duration_ms);
        await waitFor(() => expect(tabNames()).toEqual(['見出し', '別のメモ', '三つ目', 'x = 1', 'started']));
        expect(tabNamed('started').getAttribute('aria-selected')).toBe('true');
        expect(screen.getByText('開けなかったファイル: image.png（UTF-8 の文字のファイルで 5 MB まで）')).toBeTruthy();
      });

      it('タブの並べ替えのドラッグ (ファイルを運ばない) と、設定画面の間に落としたファイルは開かない', async () => {
        start();
        await screen.findByRole('tab', { name: /三つ目/ });
        const move = createEvent.dragOver(window, { dataTransfer: { types: ['text/plain'], files: [] } });
        fireEvent(window, move);
        expect(move.defaultPrevented).toBe(false);

        fireEvent.click(screen.getByRole('button', { name: '設定' }));
        await screen.findByRole('region', { name: '設定' });
        const ev = createEvent.drop(window, { dataTransfer: { types: ['Files'], files: [new File(['a'], 'a.md')] } });
        fireEvent(window, ev);
        // 落とした先を WebView が開かないように止めるが、タブにはしない
        expect(ev.defaultPrevented).toBe(true);
        await new Promise((r) => setTimeout(r, 20));
        expect(api.openDroppedFile).not.toHaveBeenCalled();
      });
    });

    describe('閉じるときにアーカイブ (spec 01 D38)', () => {
      beforeEach(() => {
        api.restoreArchive.mockImplementation(async (name: string, ms: number) => {
          calls.push(`restoreArchive:${name}`);
          return restored(name, ms);
        });
      });

      it('設定画面の「一般」で選べて覚える。既定はオフ (閉じると消す)', async () => {
        start();
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
        await waitFor(() => expect(calls).toContain(`delete:${note.id}`));
        expect(api.archiveNote).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: '設定' }));
        const page = await screen.findByRole('region', { name: '設定' });
        const box = within(page).getByRole('checkbox', { name: 'タブを閉じるときにアーカイブにしまう' }) as HTMLInputElement;
        expect(box.checked).toBe(false);
        fireEvent.click(box);
        expect(localStorage.getItem('pugi.close_archive')).toBe('true');
      });

      it('オンなら Ctrl+W はしまってタブを外し、Ctrl+Shift+T でアーカイブから戻す', async () => {
        start({ closeArchive: true });
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
        await waitFor(() => expect(calls).toContain(`archive:${note.id}`));
        await waitFor(() => expect(tabNames()).toEqual(['別のメモ', '三つ目']));
        expect(api.deleteNote).not.toHaveBeenCalled();
        expect(screen.getByText(`アーカイブしました: ${ARCHIVE_NAME}（Ctrl+Shift+T で戻す）`)).toBeTruthy();

        fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
        await waitFor(() => expect(calls).toContain(`restoreArchive:${ARCHIVE_NAME}`));
        expect(api.restoreArchive).toHaveBeenCalledWith(ARCHIVE_NAME, note.duration_ms);
      });

      it('まとめて閉じると、しまえるものはしまい、しまえないもの (空・AI に読ませない) はふつうに閉じて 1 回言う。Ctrl+Shift+T で両方戻る', async () => {
        const empty: Note = { ...other, content: '  \n', title: '無題のメモ' };
        const hidden: Note = { ...third, hidden_from_ai: true };
        api.listNotes.mockResolvedValue([note, empty, hidden]);
        start({ closeArchive: true });
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.contextMenu(tabNamed('見出し'));
        fireEvent.click(item('すべて閉じる'));
        await waitFor(() => expect(tabNames()).toEqual(['無題のメモ']));
        expect(calls.filter((c) => c.startsWith('archive:'))).toEqual([`archive:${note.id}`]);
        expect(calls.filter((c) => c.startsWith('delete:')).sort()).toEqual([`delete:${empty.id}`, `delete:${hidden.id}`].sort());
        expect(screen.getByText('1 枚をアーカイブにしまい、しまえない 2 枚はふつうに閉じました（Ctrl+Shift+T で戻す）')).toBeTruthy();

        fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
        await waitFor(() => expect(calls).toContain(`restoreArchive:${ARCHIVE_NAME}`));
        expect(calls.filter((c) => c.startsWith('restoreNote:'))).toEqual([`restoreNote:${empty.id}`, `restoreNote:${hidden.id}`]);
      });

      it('固定したタブを Ctrl+W で閉じると、しまわずに閉じてそう言う', async () => {
        api.listNotes.mockResolvedValue([{ ...third, pinned: true, order: 0 }, { ...note, order: 1 }]);
        start({ closeArchive: true });
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
        await waitFor(() => expect(calls).toContain(`delete:${third.id}`));
        expect(api.archiveNote).not.toHaveBeenCalled();
        expect(screen.getByText('しまえないタブなので、ふつうに閉じました（Ctrl+Shift+T で戻す）')).toBeTruthy();
      });

      it('アーカイブに書けなかったタブは閉じない (本文を失わない)', async () => {
        api.archiveNote.mockRejectedValueOnce({ code: 'io', message: 'ディスクがいっぱい' });
        start({ closeArchive: true });
        await screen.findByRole('tab', { name: /三つ目/ });
        fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
        await waitFor(() => expect(screen.getByText('アーカイブできません: ディスクがいっぱい')).toBeTruthy());
        expect(tabNames()).toEqual(['見出し', '別のメモ', '三つ目']);
        expect(api.deleteNote).not.toHaveBeenCalled();
      });
    });

    it('ドラッグは同じ列の中だけ。ふつうのタブを固定の列に落とすと列の端に止まる (spec 01 D36)', async () => {
      api.listNotes.mockResolvedValue([{ ...third, pinned: true, order: 0 }, { ...note, order: 1 }, { ...other, order: 2 }]);
      api.reorderNotes.mockResolvedValue(undefined);
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      const dt = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
      fireEvent.dragStart(tabNamed('別のメモ'), { dataTransfer: dt });
      fireEvent.dragOver(tabNamed('三つ目'), { dataTransfer: dt });
      fireEvent.drop(tabNamed('三つ目'), { dataTransfer: dt });
      await waitFor(() => expect(api.reorderNotes).toHaveBeenCalledWith([third.id, other.id, note.id]));
      expect(tabNames()).toEqual(['三つ目', '別のメモ', '見出し']);
    });

    it('長押し (約 0.5 秒) でもメニューが出て、離してもタブは切り替わらない。動かしたら出さない', async () => {
      start();
      await screen.findByRole('tab', { name: /三つ目/ });
      const t = tabNamed('三つ目');
      fireEvent.pointerDown(t, { button: 0, clientX: 50, clientY: 10 });
      fireEvent.pointerMove(t, { clientX: 70, clientY: 10 });
      await new Promise((r) => setTimeout(r, 700));
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.pointerUp(t);

      fireEvent.pointerDown(t, { button: 0, clientX: 50, clientY: 10 });
      await waitFor(() => expect(screen.getByRole('menu', { name: 'タブのメニュー' })).toBeTruthy(), { timeout: 1500 });
      fireEvent.pointerUp(t);
      fireEvent.click(t);
      expect(tabNamed('見出し').getAttribute('aria-selected')).toBe('true');
      expect(item('右側を閉じる').disabled).toBe(true);
    });
  });

  describe('タブの火 (spec 01 D37)', () => {
    const M = 60_000;
    /** 期限まで leftMs のメモ (保持 1 時間) */
    const leaving = (n: Note, leftMs: number): Note => ({ ...n, created_at_ms: Date.now() - 3_600_000 + leftMs, duration_ms: 3_600_000 });
    const tabNamed = (name: string) => screen.getByRole('tab', { name: new RegExp(name) });

    it('期限まで 15 分を切ったタブに火がつく。起動したときに既に切っていれば状態欄には出さない', async () => {
      api.listNotes.mockResolvedValue([leaving(note, 10 * M), { ...other, order: 1 }]);
      start();
      await screen.findByRole('tab', { name: /別のメモ/ });
      const burning = tabNamed('見出し');
      expect(burning.classList.contains('burning')).toBe(true);
      expect(within(burning).getByRole('img', { name: 'まもなく消えます' })).toBeTruthy();
      expect(burning.title).toContain('まもなく消えます（15 分以内）');
      expect(tabNamed('別のメモ').querySelector('.tab-fire')).toBeNull();
      expect(screen.queryByText(/あと 15 分で消えます/)).toBeNull();
      // 道具の帯の残り時間も赤
      expect(document.querySelector('.countdown')?.classList.contains('danger')).toBe(true);
    });

    it('15 分を切った瞬間に火がつき、状態欄に 1 回知らせる。保持期間を延ばすと火は消える', async () => {
      api.listNotes.mockResolvedValue([leaving(note, 15 * M + 300), { ...other, order: 1 }]);
      start();
      await screen.findByRole('tab', { name: /別のメモ/ });
      expect(tabNamed('見出し').querySelector('.tab-fire')).toBeNull();
      await waitFor(() => expect(tabNamed('見出し').querySelector('.tab-fire')).not.toBeNull(), { timeout: 2000 });
      expect(screen.getByText('見出し はあと 15 分で消えます')).toBeTruthy();

      api.setNoteDuration.mockImplementation(async (_id: string, ms: number) => ({ ...leaving(note, 15 * M), duration_ms: ms }));
      fireEvent.change(screen.getByRole('combobox', { name: /保持/ }), { target: { value: '259200000' } });
      await waitFor(() => expect(tabNamed('見出し').querySelector('.tab-fire')).toBeNull());
    });

    it('固定した細いタブは 📌 の代わりに炎', async () => {
      api.listNotes.mockResolvedValue([{ ...leaving(note, 5 * M), pinned: true }, { ...other, order: 1 }]);
      start();
      await screen.findByRole('tab', { name: /別のメモ/ });
      const pinned = tabNamed('見出し');
      expect(pinned.querySelector('.tab-pin')).toBeNull();
      expect(pinned.querySelector('.tab-fire')).not.toBeNull();
      expect(pinned.getAttribute('aria-label')).toContain('まもなく消えます');
    });
  });

  describe('表示の言語 (spec 06)', () => {
    afterEach(async () => {
      const { setLanguage } = await import('./i18n');
      setLanguage('ja');
    });

    it('English なら画面の文言が英語になり、無題のメモは Untitled と出る。<html lang> も en', async () => {
      start({ uiLang: 'en' });
      await screen.findByRole('tab', { name: /見出し/ });
      expect(document.documentElement.lang).toBe('en');
      // Rust へは window_ready より先に知らせる (トレイのメニュー・エラー文・無題の題 — spec 06 D4)
      expect(api.setUiLanguage).toHaveBeenCalledWith('en');
      expect(api.setUiLanguage.mock.invocationCallOrder[0]).toBeLessThan(api.windowReady.mock.invocationCallOrder[0]);
      expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'New note' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'New note' }));
      expect(await screen.findByRole('tab', { name: /Untitled/ })).toBeTruthy();
      expect(screen.queryByText(/無題のメモ/)).toBeNull();
    });

    it('設定画面の書体の見本は表示の言語の文。English では日本語の字を見せない (spec 01 D35)', async () => {
      start({ uiLang: 'en' });
      await screen.findByRole('tab', { name: /見出し/ });
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      expect(await screen.findByRole('heading', { name: 'Fonts' })).toBeTruthy();
      const sample = screen.getByTestId('font-sample');
      expect(sample.textContent).toBe('0Oo 1lI |---| => quick notes');
      expect(/[぀-ヿ一-鿿]/.test(sample.textContent ?? '')).toBe(false);
    });

    it('設定画面の「表示の言語」で English を選ぶと、すぐに画面が英語になり、次の起動のために残る', async () => {
      start();
      await screen.findByRole('tab', { name: /見出し/ });
      fireEvent.click(screen.getByRole('button', { name: '設定' }));
      const group = await screen.findByRole('radiogroup', { name: '表示の言語' });
      fireEvent.click(within(group).getByLabelText('English'));
      expect(await screen.findByRole('radiogroup', { name: 'Display language' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Note languages' })).toBeTruthy();
      await waitFor(() => expect(localStorage.getItem('pugi.ui_lang')).toBe('en'));
      expect(api.setUiLanguage).toHaveBeenLastCalledWith('en');

      fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Display language' })).getByLabelText('日本語'));
      expect(await screen.findByRole('button', { name: '設定' })).toBeTruthy();
      expect(document.documentElement.lang).toBe('ja');
    });

    it('エディタの検索の欄 (CodeMirror) も表示の言語に合わせ、開いたまま言語が変わっても付いていく', async () => {
      const { container } = start();
      await screen.findByRole('tab', { name: /見出し/ });
      fireEvent.click(screen.getByRole('button', { name: '検索' }));
      const field = () => container.querySelector<HTMLInputElement>('.cm-search input[name=search]');
      await waitFor(() => expect(field()).not.toBeNull());
      expect(field()!.placeholder).toBe('検索');
      const panel = () => container.querySelector<HTMLElement>('.cm-search')!;
      expect(within(panel()).getByRole('button', { name: '次へ' })).toBeTruthy();
      expect(within(panel()).getByLabelText('大文字と小文字を区別')).toBeTruthy();

      fireEvent.change(field()!, { target: { value: 'abc' } });
      const { setLanguage } = await import('./i18n');
      act(() => setLanguage('en'));
      await waitFor(() => expect(field()!.placeholder).toBe('Find'));
      expect(within(panel()).getByRole('button', { name: 'next' })).toBeTruthy();
      expect(field()!.value).toBe('abc'); // 開き直しても打ちかけの語は残る
    });
  });
});

describe('宛先付きタブ (spec 07 P1 の 2 回目)', () => {
  const at = (id: string, title: string, addressed: NonNullable<Note['addressed']>, order: number): Note => ({
    ...note,
    id,
    title,
    content: `# ${title}\n本文の全部`,
    order,
    addressed,
  });
  const sent = at('7a8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '頼んだこと', { from: 'user', to: 'cc', state: 'deliverable', state_changed_at_ms: 0 }, 1);
  const toMe = at('7b8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '結果', { from: 'muse', to: 'user', state: 'read', state_changed_at_ms: 0, read_at_ms: 1 }, 2);
  const declined = at('7c8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '断ったもの', { from: 'muse', to: 'cc', state: 'rejected', state_changed_at_ms: 0 }, 3);
  const pending = (id: string, title: string, order: number) =>
    at(id, title, { from: 'muse', to: 'cc', state: 'pending_approval', state_changed_at_ms: 0 }, order);

  it('タブに相手と状態の札が付き、開くとエディタも言語も変えられない (D4)', async () => {
    api.listNotes.mockResolvedValue([note, sent, toMe, declined]);
    start();
    const tab = await screen.findByRole('tab', { name: /頼んだこと/ });
    expect(tab.querySelector('.tab-addressed')?.textContent).toBe('→cc');
    expect(screen.getByRole('tab', { name: /結果/ }).querySelector('.tab-addressed')?.textContent).toBe('muse→✓');
    expect(screen.getByRole('tab', { name: /断ったもの/ }).querySelector('.tab-addressed.rejected')).toBeTruthy();
    expect(tab.getAttribute('title')).toContain('→ cc');
    fireEvent.click(tab);
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(EditorView.findFromDOM(document.querySelector('.cm-content') as HTMLElement)!.state.readOnly).toBe(true));
    expect(document.querySelector('.cm-content')?.textContent).toContain('本文の全部');
    expect((screen.getByRole('combobox', { name: /言語/ }) as HTMLSelectElement).disabled).toBe(true);
  });

  it('AI が足した宛先付きタブも「AI が作ったタブに切り替える」に従う (D19 — D1 を改めた)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    noteAdded!(at('7d8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '届いた指令', { from: 'muse', to: 'cc', state: 'deliverable', state_changed_at_ms: 0 }, 4));
    const tab = await screen.findByRole('tab', { name: /届いた指令/ });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    expect(tab.querySelector('.tab-fresh')).toBeNull();
    expect(api.raiseWindow).not.toHaveBeenCalled();
  });

  it('切り替えない設定なら、AI が足した宛先付きタブには点だけ付ける (D19)', async () => {
    start({ aiSwitchTab: false });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    noteAdded!(at('7d8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '届いた指令', { from: 'muse', to: 'cc', state: 'deliverable', state_changed_at_ms: 0 }, 4));
    const tab = await screen.findByRole('tab', { name: /届いた指令/ });
    expect(tab.getAttribute('aria-selected')).toBe('false');
    expect(tab.querySelector('.tab-fresh')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('承認待ちの宛先付きタブにも切り替え、窓も前に出す設定なら窓を出す。確認の窓は前に出る (D19・D3)', async () => {
    start({ aiRaiseWindow: true });
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    noteAdded!(pending('7c8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '承認待ちの指令', 4));
    const tab = await screen.findByRole('tab', { name: /承認待ちの指令/ });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(api.raiseWindow).toHaveBeenCalledTimes(1));
  });

  it('承認待ちのタブは起動したときにも確認の窓に出て、1 つずつ。送るは approve、断る・Esc は reject (D3・D9)', async () => {
    const p1 = pending('7e8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '一つ目の指令', 1);
    const p2 = pending('7f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '二つ目の指令', 2);
    api.listNotes.mockResolvedValue([note, p1, p2]);
    api.approveAddressedNote.mockImplementation(async (id: string) => ({ ...p1, id, addressed: { ...p1.addressed!, state: 'deliverable' } }));
    api.rejectAddressedNote.mockImplementation(async (id: string) => ({ ...p2, id, addressed: { ...p2.addressed!, state: 'rejected' } }));
    start();
    let dialog = await screen.findByRole('dialog', { name: 'AI が宛先付きタブを送ろうとしています' });
    expect(within(dialog).getByText(/muse → cc/)).toBeTruthy();
    expect(dialog.querySelector('pre')?.textContent).toBe('# 一つ目の指令\n本文の全部');
    expect(document.activeElement?.textContent).toBe('断る');
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }));
    await waitFor(() => expect(api.approveAddressedNote).toHaveBeenCalledWith(p1.id));

    await waitFor(() => expect(screen.getByRole('dialog').querySelector('pre')?.textContent).toBe('# 二つ目の指令\n本文の全部'));
    dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(api.rejectAddressedNote).toHaveBeenCalledWith(p2.id));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: /二つ目の指令/ }).querySelector('.tab-addressed.rejected')).toBeTruthy();
    expect(api.approveAddressedNote).toHaveBeenCalledTimes(1);
  });

  it('宛先が読むと札が ✓ に、返信が来ると元のタブは ↩ に (D5・D12)', async () => {
    api.listNotes.mockResolvedValue([note, sent]);
    start();
    const tab = await screen.findByRole('tab', { name: /頼んだこと/ });
    await waitFor(() => expect(addressedChanged).not.toBeNull());
    addressedChanged!({ ...sent, addressed: { ...sent.addressed!, state: 'read', read_at_ms: 5 } });
    await waitFor(() => expect(tab.querySelector('.tab-addressed')?.textContent).toBe('→cc✓'));
    // 返事は利用者宛てなので切り替わって既読になる (D19)
    const reply = at('7a9e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '返事', { from: 'cc', to: 'user', state: 'deliverable', state_changed_at_ms: 9, in_reply_to: sent.id }, 9);
    api.markAddressedRead.mockImplementation(async (id: string) => ({ ...reply, id, addressed: { ...reply.addressed!, state: 'read', read_at_ms: 10 } }));
    noteAdded!(reply);
    await waitFor(() => expect(tab.querySelector('.tab-addressed')?.textContent).toBe('→cc↩'));
    // 行き詰まった返信が来たら元のタブは ⚠、後で done が来たら ↩ に戻る (D24 — 最新の返信で決める)
    const stuck = at('7a8f2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '止まった', { from: 'cc', to: 'user', state: 'deliverable', state_changed_at_ms: 11, in_reply_to: sent.id, outcome: 'blocked' }, 10);
    noteAdded!(stuck);
    await waitFor(() => expect(tab.querySelector('.tab-addressed')?.textContent).toBe('→cc⚠'));
    expect(tab.querySelector('.tab-addressed')?.classList.contains('blocked')).toBe(true);
    expect(tab.querySelector('.tab-addressed')?.getAttribute('aria-label')).toContain('行き詰まり');
    const done = at('7a8f3c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', 'できた', { from: 'cc', to: 'user', state: 'deliverable', state_changed_at_ms: 12, in_reply_to: sent.id, outcome: 'done' }, 11);
    noteAdded!(done);
    await waitFor(() => expect(tab.querySelector('.tab-addressed')?.textContent).toBe('→cc↩'));
  });

  it('確認の窓の外を押しても断らない。焦点は窓から出さない — 外へ出たら「断る」へ戻り、前の窓に答えた後も次の窓に残る (D9 の画面の作り)', async () => {
    const p1 = pending('7e8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '一つ目の指令', 1);
    const p2 = pending('7f8e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '二つ目の指令', 2);
    api.listNotes.mockResolvedValue([note, p1, p2]);
    api.approveAddressedNote.mockImplementation(async (id: string) => ({ ...p1, id, addressed: { ...p1.addressed!, state: 'deliverable' } }));
    start();
    const dialog = await screen.findByRole('dialog', { name: 'AI が宛先付きタブを送ろうとしています' });
    fireEvent.mouseDown(document.querySelector('.modal-backdrop')!);
    fireEvent.click(document.querySelector('.modal-backdrop')!);
    await new Promise((r) => setTimeout(r, 50));
    expect(api.rejectAddressedNote).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBe(dialog);

    // 後ろのエディタが焦点を取っても、窓の「断る」へ戻る
    act(() => EditorView.findFromDOM(document.querySelector('.cm-content') as HTMLElement)!.focus());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('断る'));

    // 答えた後のエディタへの戻しが、次の窓の焦点を奪わない
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }));
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('pre')?.textContent).toBe('# 二つ目の指令\n本文の全部'));
    await waitFor(() => expect(api.approveAddressedNote).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement?.textContent).toBe('断る');
  });

  it('AI が承認待ちのタブを足したら、そのまま確認の窓に出る (D3)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(noteAdded).not.toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    noteAdded!(pending('708e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '新しい指令', 5));
    const dialog = await screen.findByRole('dialog', { name: 'AI が宛先付きタブを送ろうとしています' });
    expect(dialog.querySelector('pre')?.textContent).toBe('# 新しい指令\n本文の全部');
  });

  it('設定画面の MCP の所: 送る前に確かめるチェック・ID の一覧・登録コマンドのコピー・作る・消す (D7・D9)', async () => {
    const line = 'claude mcp add --scope user --transport http pugillares http://127.0.0.1:39643/mcp --header "Authorization: Bearer secret9"';
    api.listAgents.mockResolvedValue({ agents: [{ id: 'cc', description: 'Claude Code', created_at_ms: 0, enabled: true }], confirm_before_delivery: true, unnamed_key: false });
    api.agentConnectLine.mockResolvedValue(line);
    api.createAgent.mockImplementation(async (id: string, description: string) => ({ id, description, created_at_ms: 1, enabled: true }));
    api.retireAgent.mockResolvedValue([note]);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    api.listNotes.mockResolvedValue([note, sent]);
    start();
    await screen.findByRole('tab', { name: /頼んだこと/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    const check = (await screen.findByRole('checkbox', { name: '送る前に確かめる' })) as HTMLInputElement;
    expect(check.checked).toBe(true);
    expect(screen.getByText('Claude Code')).toBeTruthy();
    fireEvent.click(check);
    await waitFor(() => expect(api.setConfirmBeforeDelivery).toHaveBeenCalledWith(false));

    fireEvent.click(screen.getByRole('button', { name: 'cc の登録コマンドをコピー' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(line));
    expect(document.body.textContent).not.toContain('secret9');

    fireEvent.change(screen.getByLabelText('新しい ID'), { target: { value: 'muse' } });
    fireEvent.change(screen.getByLabelText('説明'), { target: { value: 'ミュゼ' } });
    fireEvent.click(screen.getByRole('button', { name: 'ID を作る' }));
    await waitFor(() => expect(api.createAgent).toHaveBeenCalledWith('muse', 'ミュゼ'));
    expect(await screen.findByText('ミュゼ')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'cc を消す' }));
    expect(api.retireAgent).not.toHaveBeenCalled();
    // cc が関わるタブの数を出して聞く (D7 — v46)
    expect(await screen.findByText('cc のタブが 1 件あります（未読 1・既読と返信あり・却下 0・cc が送ったもの 0）。ID を消すと、これらのタブも消えます。残したいタブは、先にアーカイブにしまうか書き出してください。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ID とタブを消す' }));
    await waitFor(() => expect(api.retireAgent).toHaveBeenCalledWith('cc'));
    await waitFor(() => expect(screen.queryByText('Claude Code')).toBeNull());
    // 消した名前はまた作れる (D7 — v46)
    fireEvent.change(screen.getByLabelText('新しい ID'), { target: { value: 'cc' } });
    fireEvent.change(screen.getByLabelText('説明'), { target: { value: '二代目' } });
    expect((screen.getByRole('button', { name: 'ID を作る' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /頼んだこと/ })).toBeNull());
  });

  it('タイトルバーの AI のアイコンで、ID ごとに MCP の ON・OFF を切り替える (spec 07 D14)', async () => {
    api.listAgents.mockResolvedValue({
      agents: [
        { id: 'cc', description: 'Claude Code', created_at_ms: 0, enabled: true },
        { id: 'muse', description: 'ミュゼ', created_at_ms: 0, enabled: false },
      ],
      confirm_before_delivery: true,
      unnamed_key: false,
    });
    api.setAgentEnabled.mockImplementation(async (id: string, enabled: boolean) => ({ id, description: 'x', created_at_ms: 0, enabled }));
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'AI の接続' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI の接続' });
    const cc = (await within(dialog).findByRole('switch', { name: 'cc を MCP につなぐ' })) as HTMLInputElement;
    expect(cc.checked).toBe(true);
    expect((within(dialog).getByRole('switch', { name: 'muse を MCP につなぐ' }) as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).getByText('ミュゼ')).toBeTruthy();
    fireEvent.click(cc);
    await waitFor(() => expect(api.setAgentEnabled).toHaveBeenCalledWith('cc', false));
    await waitFor(() => expect(cc.checked).toBe(false));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'AI の接続' }));
    fireEvent.click(await screen.findByRole('button', { name: '設定を開く' }));
    expect(await screen.findByRole('region', { name: '設定' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ID が無いときの AI の接続の窓は、設定で作るよう案内する (spec 07 D14)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: 'AI の接続' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI の接続' });
    expect(await within(dialog).findByText('ID がまだありません。設定画面の MCP で AI ごとに ID を作ります。')).toBeTruthy();
    expect(within(dialog).queryByRole('switch')).toBeNull();
  });

  it('名前の無い鍵: 使う AI が 1 つだけなら ID に移し、2 つ以上なら止める (spec 07 D13)', async () => {
    api.listAgents.mockResolvedValue({ agents: [], confirm_before_delivery: true, unnamed_key: true });
    api.adoptUnnamedKey.mockImplementation(async (id: string, description: string) => ({ id, description, created_at_ms: 1, enabled: true }));
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    expect(await screen.findByText('名前の無い鍵（今までの登録 pugillares）')).toBeTruthy();
    expect(screen.getByText('この鍵を使っている AI は 1 つだけですか？')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '1 つだけ' }));
    fireEvent.change(screen.getByLabelText('この鍵の ID'), { target: { value: 'cc' } });
    fireEvent.change(screen.getByLabelText('この鍵の説明'), { target: { value: 'Claude Code' } });
    fireEvent.click(screen.getByRole('button', { name: 'ID にする' }));
    await waitFor(() => expect(api.adoptUnnamedKey).toHaveBeenCalledWith('cc', 'Claude Code'));
    await waitFor(() => expect(screen.queryByText('名前の無い鍵（今までの登録 pugillares）')).toBeNull());
    expect(screen.getByText('Claude Code')).toBeTruthy();
  });

  it('名前の無い鍵を 2 つ以上の AI が使っていれば、AI ごとに ID を作ってから止める (spec 07 D13)', async () => {
    api.listAgents.mockResolvedValue({ agents: [], confirm_before_delivery: true, unnamed_key: true });
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    fireEvent.click(await screen.findByRole('button', { name: '2 つ以上・分からない' }));
    expect(screen.getByText('AI ごとに ID を作って登録し直してもらい、済んだらこの鍵を止めてください。')).toBeTruthy();
    expect(screen.queryByLabelText('この鍵の ID')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'この鍵を止める' }));
    expect(api.stopUnnamedKey).not.toHaveBeenCalled();
    expect(screen.getByText('この鍵でつないでいる AI は、すべてつながらなくなります。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '止める' }));
    await waitFor(() => expect(api.stopUnnamedKey).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('名前の無い鍵（今までの登録 pugillares）')).toBeNull());
  });

  it('関わるタブが無い ID は、ふつうの確かめで消す (D7)', async () => {
    api.listAgents.mockResolvedValue({ agents: [{ id: 'dots', description: 'ドッツ', created_at_ms: 0, enabled: true }], confirm_before_delivery: true, unnamed_key: false });
    api.retireAgent.mockResolvedValue([note]);
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    fireEvent.click(await screen.findByRole('button', { name: 'dots を消す' }));
    expect(await screen.findByText('dots を消すと、この ID の鍵は効かなくなります。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ID を消す' }));
    await waitFor(() => expect(api.retireAgent).toHaveBeenCalledWith('dots'));
  });

  it('タブのメニューの「宛先を付けて送る…」: ID を選んで写しを送る。タブは切り替えない (D11 の 1)', async () => {
    api.listAgents.mockResolvedValue({ agents: [{ id: 'cc', description: 'Claude Code', created_at_ms: 0 }, { id: 'muse', description: 'ミュゼ', created_at_ms: 0, enabled: true }], confirm_before_delivery: true, unnamed_key: false });
    api.sendNoteToAgent.mockImplementation(async (_id: string, to: string) => ({ ...other, id: '7a7e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', order: 7, addressed: { from: 'user', to, state: 'deliverable', state_changed_at_ms: 1 } }));
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /別のメモ/ }), { clientX: 40, clientY: 12 });
    fireEvent.click(within(screen.getByRole('menu', { name: 'タブのメニュー' })).getByRole('menuitem', { name: '宛先を付けて送る…' }));
    const dialog = await screen.findByRole('dialog', { name: '宛先を付けて送る' });
    expect((within(dialog).getByRole('button', { name: '送る' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await within(dialog).findByRole('radio', { name: /muse/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }));
    await waitFor(() => expect(api.sendNoteToAgent).toHaveBeenCalledWith(other.id, 'muse'));
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(3));
    const copy = screen.getAllByRole('tab')[2];
    expect(copy.querySelector('.tab-addressed')?.textContent).toBe('→muse');
    expect(copy.getAttribute('title')).toContain('別のメモ');
    expect(screen.getByRole('tab', { name: /見出し/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('muse に送りました: 別のメモ')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('AI に読ませないタブ・フォームのタブでは「宛先を付けて送る…」は灰色。ID が無ければ設定画面へ案内する (D11)', async () => {
    const hidden: Note = { ...other, hidden_from_ai: true };
    api.listNotes.mockResolvedValue([note, hidden]);
    api.listAgents.mockResolvedValue({ agents: [], confirm_before_delivery: true, unnamed_key: false });
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /別のメモ/ }), { clientX: 40, clientY: 12 });
    expect((within(screen.getByRole('menu', { name: 'タブのメニュー' })).getByRole('menuitem', { name: '宛先を付けて送る…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('menu', { name: 'タブのメニュー' }), { key: 'Escape' });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /見出し/ }), { clientX: 40, clientY: 12 });
    fireEvent.click(within(screen.getByRole('menu', { name: 'タブのメニュー' })).getByRole('menuitem', { name: '宛先を付けて送る…' }));
    const dialog = await screen.findByRole('dialog', { name: '宛先を付けて送る' });
    expect(await within(dialog).findByText('宛先の ID がまだありません。設定画面の MCP で作れます。')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '設定を開く' }));
    expect(await screen.findByRole('region', { name: '設定' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('宛先付きタブのメニューの「編集できる写しを開く」: 宛先なしの写しを末尾に作って切り替え、元は既読にしない (D25)', async () => {
    const toMe = at('7c9e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '下書き', { from: 'muse', to: 'user', state: 'deliverable', state_changed_at_ms: 0 }, 2);
    api.listNotes.mockResolvedValue([note, toMe]);
    api.copyNote.mockImplementation(async (_id: string, duration_ms: number) => ({ ...toMe, id: '7d9e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', order: 3, duration_ms, addressed: undefined }));
    start();
    const tab = await screen.findByRole('tab', { name: /下書き/ });
    fireEvent.contextMenu(screen.getByRole('tab', { name: /見出し/ }), { clientX: 40, clientY: 12 });
    expect(within(screen.getByRole('menu', { name: 'タブのメニュー' })).queryByRole('menuitem', { name: '編集できる写しを開く' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'タブのメニュー' }), { key: 'Escape' });
    fireEvent.contextMenu(tab, { clientX: 40, clientY: 12 });
    fireEvent.click(within(screen.getByRole('menu', { name: 'タブのメニュー' })).getByRole('menuitem', { name: '編集できる写しを開く' }));
    await waitFor(() => expect(api.copyNote).toHaveBeenCalledWith(toMe.id, expect.any(Number)));
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(3));
    const copy = screen.getAllByRole('tab')[2];
    expect(copy.querySelector('.tab-addressed')).toBeNull();
    await waitFor(() => expect(copy.getAttribute('aria-selected')).toBe('true'));
    expect(tab.querySelector('.tab-addressed')?.textContent).toBe('muse→');
    expect(api.markAddressedRead).not.toHaveBeenCalled();
  });

  it('利用者宛ての届けてよいタブは、今のタブになったら既読にする。1 回だけ (D11 の 3)', async () => {
    const toMeUnread = at('7b9e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '知らせ', { from: 'muse', to: 'user', state: 'deliverable', state_changed_at_ms: 0 }, 2);
    api.listNotes.mockResolvedValue([note, toMeUnread]);
    api.markAddressedRead.mockImplementation(async (id: string) => ({ ...toMeUnread, id, addressed: { ...toMeUnread.addressed!, state: 'read', read_at_ms: 5 } }));
    start();
    const tab = await screen.findByRole('tab', { name: /知らせ/ });
    await new Promise((r) => setTimeout(r, 50));
    expect(api.markAddressedRead).not.toHaveBeenCalled();
    fireEvent.click(tab);
    await waitFor(() => expect(api.markAddressedRead).toHaveBeenCalledWith(toMeUnread.id));
    await waitFor(() => expect(tab.querySelector('.tab-addressed')?.textContent).toBe('muse→✓'));
    fireEvent.click(screen.getByRole('tab', { name: /見出し/ }));
    fireEvent.click(tab);
    await new Promise((r) => setTimeout(r, 50));
    expect(api.markAddressedRead).toHaveBeenCalledTimes(1);
  });

  it('自動で切り替わっても、窓に焦点が無い間は利用者宛てのタブを既読にしない。窓が前に出たら既読 (D19)', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    try {
      const toMe = at('7a9e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', '留守中の知らせ', { from: 'muse', to: 'user', state: 'deliverable', state_changed_at_ms: 0 }, 4);
      api.markAddressedRead.mockImplementation(async (id: string) => ({ ...toMe, id, addressed: { ...toMe.addressed!, state: 'read', read_at_ms: 5 } }));
      start();
      await screen.findByRole('tab', { name: /見出し/ });
      await waitFor(() => expect(noteAdded).not.toBeNull());
      noteAdded!(toMe);
      const tab = await screen.findByRole('tab', { name: /留守中の知らせ/ });
      await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
      await new Promise((r) => setTimeout(r, 50));
      expect(api.markAddressedRead).not.toHaveBeenCalled();
      focused.mockReturnValue(true);
      fireEvent.focus(window);
      await waitFor(() => expect(api.markAddressedRead).toHaveBeenCalledWith(toMe.id));
    } finally {
      focused.mockRestore();
    }
  });
  it('往復の上限で断ったら、状態欄に札を出したまま。3 秒の文は出さず、AI がタブを足しても流されない。押すと AI の接続 (spec 07 D21)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(rateLimited).not.toBeNull());
    act(() => rateLimited!({ from: 'muse', retry_after_ms: 25 * 60_000 }));
    const badge = await screen.findByRole('button', { name: 'muse 上限・あと 25 分' });
    expect(badge.classList.contains('rate-badge')).toBe(true);
    expect(badge.getAttribute('title')).toBe('muse は直近 1 時間に宛先付きタブを 30 枚作りました。あと 25 分で送れます（押すと AI の接続）');
    expect(screen.queryByText(/送る数が上限に達しました/)).toBeNull();
    // 状態欄の文 (AI がタブを足しました) が出ても札は残る
    act(() => noteAdded!({ ...note, id: '6a7e2c1a-1b2c-4d3e-8f90-a1b2c3d4e5f6', title: 'AI のメモ', content: 'AI のメモ', order: 9 }));
    await screen.findByText(/AI のメモ/, { selector: '.message' });
    expect(screen.getByRole('button', { name: 'muse 上限・あと 25 分' })).toBeTruthy();
    fireEvent.click(badge);
    expect(await screen.findByRole('dialog', { name: 'AI の接続' })).toBeTruthy();
  });

  it('上限の札は、送れるようになる時刻に自分で消える (spec 07 D21)', async () => {
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(rateLimited).not.toBeNull());
    act(() => rateLimited!({ from: 'cc', retry_after_ms: 80 }));
    await screen.findByRole('button', { name: 'cc 上限・あと 1 分' });
    await waitFor(() => expect(screen.queryByRole('button', { name: /cc 上限/ })).toBeNull());
  });

  it('ID を消したら、その ID の上限の札も消す (spec 07 D21)', async () => {
    api.listAgents.mockResolvedValue({ agents: [{ id: 'dots', description: 'ドッツ', created_at_ms: 0, enabled: true }], confirm_before_delivery: true, unnamed_key: false });
    api.retireAgent.mockResolvedValue([note]);
    start();
    await screen.findByRole('tab', { name: /見出し/ });
    await waitFor(() => expect(rateLimited).not.toBeNull());
    act(() => rateLimited!({ from: 'dots', retry_after_ms: 25 * 60_000 }));
    await screen.findByRole('button', { name: 'dots 上限・あと 25 分' });
    fireEvent.click(screen.getByRole('button', { name: '設定' }));
    fireEvent.click(await screen.findByRole('button', { name: 'dots を消す' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ID を消す' }));
    await waitFor(() => expect(api.retireAgent).toHaveBeenCalledWith('dots'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /dots 上限/ })).toBeNull());
  });
});
