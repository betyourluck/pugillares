// 名詞の形の正本は data_contract.yaml (Note・ArchiveEntry・ArchiveResult・Language・RetentionPolicy・CommandError)。ここはその写し。

import { t } from '../i18n';

export type Language =
  | 'markdown'
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'rust'
  | 'html'
  | 'css'
  | 'json'
  | 'sql'
  | 'plaintext'
  | 'lean';

export interface Note {
  v: number;
  id: string;
  /** Rust が content から作る。画面は書かない */
  title: string;
  /** 一覧を受け取った時点の本文。編集中の本文は EditorHost が持つ */
  content: string;
  language: Language;
  created_at_ms: number;
  duration_ms: number;
  order: number;
  /** タブを固定している (spec 01 D36)。固定したタブは order の頭にまとまる。保持期間に関わるのは「固定で期限なし」がオンのときだけ (no_expiry) */
  pinned: boolean;
  /** 期限が無い (spec 01 D38)。固定したタブで「固定で期限なし」がオンのときだけ。決めるのは Rust */
  no_expiry?: boolean;
  /** 保持期間を数え直した起点 (期限なしを外した時刻)。無ければ作成時刻から */
  counted_from_ms?: number | null;
  /** AI に読ませない (spec 03 D10)。MCP の道具から見えない・アーカイブにしまえない。保持期間には関わらない */
  hidden_from_ai: boolean;
  /** フォームのタブのときだけ (spec 04 D4)。エディタ側は読むだけ、右がフォームになる */
  form?: FormState | null;
  /** 宛先付きタブのときだけ (spec 07)。本文と言語は作った時から変えられない (D4) */
  addressed?: Addressed | null;
}

/** data_contract Addressed.outcome (spec 07 D24) */
export type Outcome = 'done' | 'blocked';

/** data_contract DeliveryState (spec 07 D5) */
export type DeliveryState = 'pending_approval' | 'deliverable' | 'rejected' | 'read' | 'replied';

/** data_contract Addressed (spec 07) */
export interface Addressed {
  /** 宛先の ID か user */
  to: string;
  /** 作った ID か user */
  from: string;
  state: DeliveryState;
  state_changed_at_ms: number;
  /** 宛先が初めて読んだ時刻。期限はここから (D8) */
  read_at_ms?: number | null;
  /** 返信の元のタブの id (D12) */
  in_reply_to?: string | null;
  /** 人が確かめて届けたか (D17)。札には出さない */
  approved?: boolean;
  /** 返信の結果の状態 (D24)。返信した AI の申告 */
  outcome?: Outcome | null;
  /** 元のタブに写した、いちばん新しい返信の outcome (D24) */
  reply_outcome?: Outcome | null;
}

/** 宛先の ID (data_contract AgentId — spec 07 D7)。鍵は画面に来ない */
export interface AgentEntry {
  id: string;
  description: string;
  created_at_ms: number;
  /** ID ごとの ON・OFF (spec 07 D14)。OFF の鍵は MCP に一切つながらない */
  enabled: boolean;
}

/** data_contract commands.list_agents */
export interface AgentList {
  agents: AgentEntry[];
  confirm_before_delivery: boolean;
  /** 名前の無い鍵 (今までの利用者の鍵) がまだあるか (spec 07 D13) */
  unnamed_key: boolean;
}

/** 宛先付きタブが読まれるまでの期限 (data_contract Addressed.expiry — spec 07 D8) */
export const ADDRESSED_UNREAD_LIMIT_MS = 604_800_000;

/** data_contract FormState (spec 04) */
export interface FormState {
  title: string;
  schema: Record<string, unknown>;
  status: 'pending' | 'submitted' | 'cancelled';
  answer?: Record<string, unknown> | null;
  answered_at_ms?: number | null;
}

/** update_note_content の返り値 */
export interface Saved {
  title: string;
}

/** アーカイブ一覧の 1 行 (spec 02 D11) */
export interface ArchiveEntry {
  /** ファイル名。restore_archive に渡す */
  name: string;
  title: string;
  language: Language;
  modified_ms: number;
  size_bytes: number;
  /** 本文の先頭 4 KB */
  preview: string;
}

/** archive_note の返り値 */
export interface ArchiveResult {
  name: string;
  path: string;
}

export const LANGUAGES: readonly { value: Language; label: string }[] = [
  { value: 'markdown', label: 'Markdown' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'python', label: 'Python' },
  { value: 'rust', label: 'Rust' },
  { value: 'html', label: 'HTML' },
  { value: 'css', label: 'CSS' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'plaintext', label: 'Plain Text' },
  { value: 'lean', label: 'Lean' },
];

/** ▶ で実行できる言語 (spec 05 D2) */
export const RUNNABLE: readonly Language[] = ['python', 'lean'];

/** label は読むたびに今の表示の言語で引く (spec 06) */
export const DURATIONS: readonly { ms: number; readonly label: string }[] = [
  { ms: 3_600_000, get label() { return t('duration.h1'); } },
  { ms: 21_600_000, get label() { return t('duration.h6'); } },
  { ms: 43_200_000, get label() { return t('duration.h12'); } },
  { ms: 86_400_000, get label() { return t('duration.h24'); } },
  { ms: 259_200_000, get label() { return t('duration.d3'); } },
  { ms: 604_800_000, get label() { return t('duration.d7'); } },
];

export const DEFAULT_DURATION_MS = 86_400_000;

/** 期限 (data_contract Note.expires_at_ms)。期限なしなら null。消すかは決めない (決めるのは Rust — spec 01 D13) */
export function expiresAt(n: Pick<Note, 'created_at_ms' | 'duration_ms' | 'no_expiry' | 'counted_from_ms' | 'addressed'>): number | null {
  if (n.no_expiry) return null;
  // 宛先付きタブは読まれるまで作ってから 7 日 (spec 07 D8)。読まれたら counted_from_ms (読んだ時刻) から
  if (n.addressed && n.addressed.read_at_ms == null) return n.created_at_ms + ADDRESSED_UNREAD_LIMIT_MS;
  return (n.counted_from_ms ?? n.created_at_ms) + n.duration_ms;
}

/** data_contract RetentionSettings (spec 01 D38) */
export interface RetentionSettings {
  pinned_no_expiry: boolean;
}

/** MCP の待ち受けの状態 (data_contract McpStatus — spec 03 D4) */
/** 実行に使うものの道 (data_contract RunSettings — spec 05 D5) */
export interface RunSettings {
  python: string;
  lean: string;
  lake: string;
  lean_project: string;
}

/** data_contract events.run_output */
/** data_contract events.run_requested (spec 05 D7)。MCP の run_note */
export interface RunRequested {
  request_id: string;
  id: string;
}

export interface RunOutput {
  run_id: string;
  /** warning は Lean の警告 (spec 05 D9) */
  stream: 'stdout' | 'stderr' | 'warning';
  text: string;
}

/** data_contract RunResult */
export interface RunResult {
  run_id: string;
  id: string;
  exit_code: number | null;
  duration_ms: number;
  killed: boolean;
  truncated: boolean;
  error?: string;
}

/** MCP の replace_in_note の頼み (data_contract events.replace_requested — spec 03 D9) */
export interface ReplaceRequest {
  request_id: string;
  id: string;
  pattern: string;
  replacement: string;
  flags: string;
}

/** replace_requested への答え (data_contract commands.answer_replace) */
export type ReplaceAnswer = { replaced: number } | { error: { code: string; message: string } };

export type McpStatus =
  | { state: 'off' }
  | { state: 'listening'; port: number }
  | { state: 'failed'; port: number; message: string };

export interface CommandError {
  code: 'not_found' | 'expired' | 'invalid_argument' | 'io' | 'unavailable' | 'permission_denied';
  message: string;
}

export function isCommandError(e: unknown): e is CommandError {
  return typeof e === 'object' && e !== null && 'code' in e && 'message' in e;
}

export function errorText(e: unknown): string {
  if (isCommandError(e)) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
