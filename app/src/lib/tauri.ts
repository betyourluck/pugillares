// Tauri との境界。画面のコードは @tauri-apps/api を直接呼ばず、ここを通す。
// テストはこのモジュールを差し替える (Lorelei #14: @tauri-apps/api を直接 vi.mock すると途中で本物に入れ替わった)
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { UiLanguage } from '../i18n';
import type {
  AgentEntry,
  AgentList,
  ArchiveEntry,
  ArchiveResult,
  Language,
  McpStatus,
  Note,
  ReplaceAnswer,
  ReplaceRequest,
  RetentionSettings,
  RunOutput,
  RunRequested,
  RunResult,
  RunSettings,
  Saved,
} from './types';

export const api = {
  listNotes: () => invoke<Note[]>('list_notes'),
  createNote: (language?: Language, durationMs?: number) => invoke<Note>('create_note', { language, durationMs }),
  updateNoteContent: (id: string, content: string) =>
    invoke<Saved & { id: string }>('update_note_content', { id, content }),
  setNoteDuration: (id: string, durationMs: number) => invoke<Note>('set_note_duration', { id, durationMs }),
  setNoteLanguage: (id: string, language: Language) => invoke<Note>('set_note_language', { id, language }),
  deleteNote: (id: string) => invoke<void>('delete_note', { id }),
  restoreNote: (note: Note) => invoke<Note>('restore_note', { note }),
  reorderNotes: (ids: string[]) => invoke<void>('reorder_notes', { ids }),
  /** タブを固定する・外す (spec 01 D36)。並べ直した後の全部が返る */
  setNotePinned: (id: string, pinned: boolean) => invoke<Note[]>('set_note_pinned', { id, pinned }),
  /** 固定で期限なし (spec 01 D38)。設定画面を開いたときだけ読む (起動の道筋では呼ばない) */
  retentionSettings: () => invoke<RetentionSettings>('retention_settings'),
  setPinnedNoExpiry: (enabled: boolean) => invoke<Note[]>('set_pinned_no_expiry', { enabled }),
  /** AI に読ませない印を付ける・外す (spec 03 D10)。並びは変わらない */
  setNoteHiddenFromAi: (id: string, hidden: boolean) => invoke<Note>('set_note_hidden_from_ai', { id, hidden }),
  /** メモをアーカイブにしまう (spec 02 D8)。ファイルに書けたらメモは消える。呼ぶ前に書きかけを保存しておく */
  archiveNote: (id: string) => invoke<ArchiveResult>('archive_note', { id }),
  /** 書き出し (spec 01 D38 の 3 回目)。保存の窓は Rust が開く。書いたファイルの名前、窓でやめたら null */
  exportNote: (id: string) => invoke<string | null>('export_note', { id }),
  /** 落としたファイルの写しを新しいタブに (spec 01 D38 の 3 回目)。name は言語を決めるためだけ */
  openDroppedFile: (name: string, content: string, durationMs: number) => invoke<Note>('open_dropped_file', { name, content, durationMs }),
  listArchives: () => invoke<ArchiveEntry[]>('list_archives'),
  /** アーカイブを期限付きのメモに戻す。ファイルは消える (spec 02 D9・D10) */
  restoreArchive: (name: string, durationMs: number) => invoke<Note>('restore_archive', { name, durationMs }),
  /** アーカイブのフォルダを OS のファイルマネージャで開く。返すのはフォルダのパス */
  openArchiveFolder: () => invoke<string>('open_archive_folder'),
  /** プレビューの http・https のリンクを既定のブラウザで開く (spec 01 D40) */
  openUrl: (url: string) => invoke<null>('open_url', { url }),
  /** フォームの完了 (spec 04 D1 の 3)。Schema どおりかは画面が先に確かめる (D3) */
  submitForm: (id: string, answer: Record<string, unknown>) => invoke<Note>('submit_form', { id, answer }),
  cancelForm: (id: string) => invoke<Note>('cancel_form', { id }),
  mcpStatus: () => invoke<McpStatus>('mcp_status'),
  setMcpEnabled: (enabled: boolean) => invoke<McpStatus>('set_mcp_enabled', { enabled }),
  setMcpPort: (port: number) => invoke<McpStatus>('set_mcp_port', { port }),
  /** 宛先の ID の一覧と、送る前に確かめるか (spec 07 D7・D9)。設定画面を開いたときだけ読む */
  listAgents: () => invoke<AgentList>('list_agents'),
  createAgent: (id: string, description: string) => invoke<AgentEntry>('create_agent', { id, description }),
  /** ID ごとの ON・OFF (spec 07 D14)。タイトルバーの AI の接続の窓から */
  setAgentEnabled: (id: string, enabled: boolean) => invoke<AgentEntry>('set_agent_enabled', { id, enabled }),
  /** 名前の無い鍵を ID に移す。先に「この鍵を使っている AI は 1 つだけか」を利用者に聞く (spec 07 D13) */
  adoptUnnamedKey: (id: string, description: string) => invoke<AgentEntry>('adopt_unnamed_key', { id, description }),
  /** 名前の無い鍵を止める (spec 07 D13) */
  stopUnnamedKey: () => invoke<null>('stop_unnamed_key'),
  /** ID を消す。その ID 宛ての未読のタブも消え、期限内の全部が返る (spec 07 D7) */
  retireAgent: (id: string) => invoke<Note[]>('retire_agent', { id }),
  /** その ID の鍵で登録する 1 行 (名前はどれも pugillares — spec 07 D13)。受け取ったらすぐクリップボードへ書き、画面に出さない・残さない */
  agentConnectLine: (id: string) => invoke<string>('agent_connect_line', { id }),
  setConfirmBeforeDelivery: (enabled: boolean) => invoke<null>('set_confirm_before_delivery', { enabled }),
  /** 確認の窓の「送る」「断る」(spec 07 D3・D9) */
  approveAddressedNote: (id: string) => invoke<Note>('approve_addressed_note', { id }),
  rejectAddressedNote: (id: string) => invoke<Note>('reject_addressed_note', { id }),
  /** タブの写しを宛先付きにして送る (spec 07 D11 の 1) */
  sendNoteToAgent: (id: string, to: string) => invoke<Note>('send_note_to_agent', { id, to }),
  /** 宛先付きタブの編集できる写し (spec 07 D25)。宛先なしで末尾に */
  copyNote: (id: string, durationMs: number) => invoke<Note>('copy_note', { id, durationMs }),
  /** 利用者宛てのタブを開いた (spec 07 D11 の 3) */
  markAddressedRead: (id: string) => invoke<Note>('mark_addressed_read', { id }),
  /** AI の操作で宛先付きタブの状態が変わった (data_contract events.addressed_changed) */
  onAddressedChanged: (cb: (n: Note) => void): Promise<UnlistenFn> => listen<Note>('addressed_changed', (e) => cb(e.payload)),
  /** 往復の上限で AI の宛先付きタブを断った (data_contract events.addressed_rate_limited — spec 07 D20) */
  onAddressedRateLimited: (cb: (r: { from: string; retry_after_ms: number }) => void): Promise<UnlistenFn> =>
    listen<{ from: string; retry_after_ms: number }>('addressed_rate_limited', (e) => cb(e.payload)),
  benchReady: (marks: Record<string, number>) => invoke<void>('bench_ready', { marks }),
  /** 画面ができた。窓を出す (隠したまま起動する形のとき)。サインインで起動したときは出さずトレイで待つ (spec 01 D25) */
  windowReady: () => invoke<void>('window_ready'),
  /** 窓を隠す。✕ で閉じたときの動きが tray のとき (spec 01 D25)。トレイの絵で戻る */
  hideWindow: () => getCurrentWindow().hide(),
  /** アプリを終える。呼ぶ前に書きかけを保存しておく */
  quitApp: () => invoke<void>('quit_app'),
  /** 窓を出して前に出す (spec 03 D7) */
  raiseWindow: () => invoke<void>('raise_window'),
  /** サインインで起動するよう OS に登録されているか */
  /** 表示の言語を Rust に知らせる (spec 06 D4 — トレイのメニュー・エラー文・無題の題) */
  setUiLanguage: (lang: UiLanguage) => invoke<null>('set_ui_language', { lang }),
  autostartStatus: () => invoke<boolean>('autostart_status'),
  setAutostart: (enabled: boolean) => invoke<boolean>('set_autostart', { enabled }),
  /** トレイのメニューの「新しいメモ」。Rust が窓を出してから送る */
  onTrayNewNote: (cb: () => void): Promise<UnlistenFn> => listen('tray_new_note', () => cb()),
  /** トレイのメニューの「終了」。書きかけを保存して quitApp を呼ぶ */
  onQuitRequested: (cb: () => void): Promise<UnlistenFn> => listen('quit_requested', () => cb()),
  /** 画面側のタイトルバーの窓のボタン (spec 01 D19)。閉じるは onCloseRequested を通る (書きかけを保存してから閉じる) */
  minimizeWindow: () => getCurrentWindow().minimize(),
  toggleMaximizeWindow: () => getCurrentWindow().toggleMaximize(),
  closeWindow: () => getCurrentWindow().close(),
  isMaximized: () => getCurrentWindow().isMaximized(),
  /** 窓の大きさが変わった (最大化・元に戻すを含む)。ボタンの絵を合わせるのに使う */
  onResized: (cb: () => void): Promise<UnlistenFn> => getCurrentWindow().onResized(() => cb()),
  onNotesExpired: (cb: (ids: string[]) => void): Promise<UnlistenFn> =>
    listen<{ ids: string[] }>('notes_expired', (e) => cb(e.payload.ids)),
  /** MCP の create_note・ask_form がタブを足した (spec 03 D1・spec 04 D1)。切り替えるかは設定 (spec 03 D7) */
  onNoteAdded: (cb: (note: Note) => void): Promise<UnlistenFn> => listen<{ note: Note }>('note_added', (e) => cb(e.payload.note)),
  onMcpStatus: (cb: (s: McpStatus) => void): Promise<UnlistenFn> => listen<McpStatus>('mcp_status', (e) => cb(e.payload)),
  /** MCP の replace_in_note (spec 03 D9)。画面はエディタに当てて answerReplace で答える */
  onReplaceRequested: (cb: (r: ReplaceRequest) => void): Promise<UnlistenFn> =>
    listen<ReplaceRequest>('replace_requested', (e) => cb(e.payload)),
  answerReplace: (requestId: string, result: ReplaceAnswer): Promise<void> => invoke('answer_replace', { requestId, result }),
  /** コードの実行 (spec 05)。道は Rust の run.json にだけある */
  /** requestId は AI の頼み (MCP の run_note) を確認の窓で承認したとき (spec 05 D7) */
  runCode: (id: string, language: Language, content: string, requestId?: string): Promise<{ run_id: string }> =>
    invoke('run_code', { id, language, content, requestId: requestId ?? null }),
  onRunRequested: (cb: (r: RunRequested) => void): Promise<UnlistenFn> => listen<RunRequested>('run_requested', (e) => cb(e.payload)),
  /** 確認の窓で断った・閉じた。gone はタブが閉じられていた */
  denyRunRequest: (requestId: string, gone: boolean): Promise<void> => invoke('deny_run_request', { requestId, gone }),
  stopRun: (runId: string): Promise<void> => invoke('stop_run', { runId }),
  runSettings: (): Promise<RunSettings> => invoke('run_settings'),
  setRunSettings: (settings: RunSettings): Promise<RunSettings> => invoke('set_run_settings', { settings }),
  checkRuntime: (kind: 'python' | 'lean' | 'lake'): Promise<{ version: string }> => invoke('check_runtime', { kind }),
  onRunOutput: (cb: (o: RunOutput) => void): Promise<UnlistenFn> => listen<RunOutput>('run_output', (e) => cb(e.payload)),
  onRunFinished: (cb: (r: RunResult) => void): Promise<UnlistenFn> => listen<RunResult>('run_finished', (e) => cb(e.payload)),
  /** 閉じる前に呼ぶ。preventDefault しなければ、終わったら窓は閉じる (capabilities の window:allow-destroy が要る)。
   *  preventDefault すると閉じない (トレイにしまうとき — spec 01 D25) */
  onCloseRequested: (cb: (e: { preventDefault(): void }) => Promise<void>): Promise<UnlistenFn> =>
    getCurrentWindow().onCloseRequested(cb),
};

export type Api = typeof api;
