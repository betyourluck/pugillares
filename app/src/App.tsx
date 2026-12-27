// 画面の殻: タブ列・道具の帯・エディタ (+ プレビュー)・状態欄。本文は EditorHost が持ち、ここは一覧と設定だけを持つ。
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Archive, Copy, List, Play, Ruler, Square } from 'lucide-react';
import { selectPreview } from './preview/select';
import { EditorHost, type Stats } from './editor/host';
import { api } from './lib/tauri';
import { clampMove, moveItem, pinnedFirst, renumber } from './lib/order';
import { FONT_LEVEL_COUNT, clampLevel, fontLevelLabel, fontPx, savePrefs, visibleChoices, zoomStep, type Prefs } from './lib/prefs';
import { noteTitle, resolveLanguage, setLanguage as applyUiLanguage, t, useLanguage } from './i18n';
import {
  DEFAULT_DURATION_MS,
  DURATIONS,
  LANGUAGES,
  RUNNABLE,
  errorText,
  expiresAt,
  isCommandError,
  type Language,
  type McpStatus,
  type Note,
  type ReplaceAnswer,
  type RunRequested,
} from './lib/types';
import { MacroRepeat } from './ui/MacroRepeat';
import { RunApproval } from './ui/RunApproval';
import { AddressedApproval } from './ui/AddressedApproval';
import { agentTabs, approvalQueue, USER } from './lib/addressed';
import { SendToAgent } from './ui/SendToAgent';
import { AgentSwitch } from './ui/AgentSwitch';
import { Countdown } from './ui/Countdown';
import { Splitter } from './ui/Splitter';
import { TabBar } from './ui/TabBar';
import type { TabAction } from './ui/TabMenu';
import { EditorMenu, type EditorMenuState } from './ui/EditorMenu';
import type { SettingsSection } from './ui/SettingsPage';
import type { RunView } from './ui/RunPane';
import { collectMarks, mark } from './lib/bench';
import { burningIds, formatRemaining, nextIgnition } from './lib/time';
import { ADDRESSED_PER_HOUR, addRateBadge, liveRateBadges, minutesLeft, nextRateTick, type RateBadge } from './lib/rateBadge';
import { readDroppedText } from './lib/dropped';

const Preview = lazy(() => import('./preview/Preview'));
// フォームの部品 (rjsf・cfworker) はフォームのタブを開くときに読む (spec 04 D2)
const FormPane = lazy(() => import('./form/FormPane'));
// 一覧の窓は開くときに読む (spec 02 D12)
const ArchiveList = lazy(() => import('./ui/ArchiveList'));
// 設定画面は開くときに読む (spec 01 D25)
const SettingsPage = lazy(() => import('./ui/SettingsPage'));
// 実行の出力は実行したときに読む (spec 05 D6)
const RunPane = lazy(() => import('./ui/RunPane'));

/** 直前に閉じたもの (Ctrl+Shift+T で戻す)。閉じたタブか、アーカイブしたタブ (spec 02 D13) */
/** Ctrl+Shift+T で戻すもの。まとめて閉じたら、まとめて戻す (spec 01 D26)。activeId は閉じる前に開いていたタブ */
/** 閉じたタブを開き直すための控え。閉じるときにしまったタブ (spec 01 D38) は archives — アーカイブから戻す */
type ClosedArchive = { id: string; name: string; durationMs: number };
type Closed =
  | { kind: 'notes'; notes: Note[]; activeId: string | null; archives: ClosedArchive[] }
  | { kind: 'archive'; name: string; durationMs: number };

/** 閉じるときにしまえるか (spec 01 D38)。固定・AI に読ませない・空・回答待ちのフォームはふつうに閉じる (Rust の archive_note と同じ線) */
function archivableOnClose(n: Note): boolean {
  if (n.pinned || n.hidden_from_ai) return false;
  if (n.form) return n.form.status !== 'pending';
  return n.content.trim() !== '';
}

const MESSAGE_MS = 3000;

/** 新しいメモの保持期間: 開いているタブと同じ。一覧に無ければ 24 時間、それも無ければ一覧の先頭 (spec 01 D25) */
function newDuration(current: number | undefined, shown: readonly number[]): number {
  if (current !== undefined && shown.includes(current)) return current;
  return shown.includes(DEFAULT_DURATION_MS) ? DEFAULT_DURATION_MS : shown[0];
}

/** 状態欄の「● MCP」の説明 (設定画面の部品は lazy なので、ここに持つ) */
function mcpTitle(s: McpStatus): string {
  if (s.state === 'listening') return t('app.mcpListening', { port: s.port });
  if (s.state === 'off') return t('app.mcpOff');
  return t('app.mcpFailed', { message: s.message });
}

export function App({ initialPrefs }: { initialPrefs: Prefs }) {
  const editorEl = useRef<HTMLDivElement>(null);
  const workspaceEl = useRef<HTMLElement>(null);
  const hostRef = useRef<EditorHost | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs);
  // 表示の言語 (spec 06 D2)。ここで読むので、変わると画面の全部が描き直る
  useLanguage();
  useLayoutEffect(() => {
    const lang = resolveLanguage(prefs.uiLang);
    applyUiLanguage(lang);
    // Rust へも (window_ready より先に届く — 描画の後の effect より前に走るので)。待たない
    void api.setUiLanguage(lang).catch(() => {});
  }, [prefs.uiLang]);
  const [stats, setStats] = useState<Stats>({ line: 1, col: 1, lines: 1, chars: 0 });
  /** 状態欄の知らせ。error は赤い字 (spec 01 D17) */
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  /** キーマクロ (spec 01 D23): 記録中か・回数を聞く窓を出しているか */
  const [macroRecording, setMacroRecording] = useState(false);
  const [askRepeat, setAskRepeat] = useState(false);
  /** 「宛先を付けて送る…」の窓を開いているタブ (spec 07 D11 の 1) */
  const [sendFrom, setSendFrom] = useState<string | null>(null);
  /** AI の実行の頼み (spec 05 D7)。1 つずつ確認の窓に出す */
  const [runAsks, setRunAsks] = useState<RunRequested[]>([]);
  const runAsksRef = useRef(runAsks);
  runAsksRef.current = runAsks;
  /** 窓に出している頼みと、そのとき見せた本文 (承認したらこれを起こす — D10) */
  const [approval, setApproval] = useState<{ ask: RunRequested; note: Note; content: string } | null>(null);
  const [previewText, setPreviewText] = useState('');
  const closedRef = useRef<Closed | null>(null);
  /** 戻すものがあるか (タブのメニューの「開き直す」を灰色にするか — spec 01 D26) */
  const [canReopen, setCanReopen] = useState(false);
  const setClosed = useCallback((c: Closed | null) => {
    closedRef.current = c;
    setCanReopen(c !== null);
  }, []);
  /** タブのメニューが出ているか。Esc はメニューが先に受ける */
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  /** エディタのメニュー (spec 01 D33) */
  const [editorMenu, setEditorMenu] = useState<{ x: number; y: number; state: EditorMenuState } | null>(null);
  const [showArchives, setShowArchives] = useState(false);
  /** 設定画面 (spec 01 D25)。出ている間はエディタの所と入れ替わる */
  const [showSettings, setShowSettings] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<{ section: SettingsSection; nonce: number } | null>(null);
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  /** AI の接続の窓 (spec 07 D14) */
  const [showAgents, setShowAgents] = useState(false);
  // 往復の上限の札 (spec 07 D21)。送れるようになる時刻まで状態欄に出したまま。rateTick は描き直しの合図 (中では使わず Date.now() を読む)
  const [rateBadges, setRateBadges] = useState<RateBadge[]>([]);
  const [rateTick, setRateTick] = useState(0);
  useEffect(() => {
    if (rateBadges.length === 0) return;
    const now = Date.now();
    const live = liveRateBadges(rateBadges, now);
    if (live.length !== rateBadges.length) {
      setRateBadges(live);
      return;
    }
    // 札がある間だけ、どれかの分が減るか消える時刻にタイマーを 1 つ
    const wait = nextRateTick(live, now);
    if (wait === null) return;
    const timer = setTimeout(() => setRateTick((x) => x + 1), wait);
    return () => clearTimeout(timer);
  }, [rateBadges, rateTick]);
  /** AI (MCP) が足して、まだ開いていないタブ (spec 03 D1)。保存しない */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  /** タブの火 (spec 01 D37) を決め直す合図。火がつく時刻にタイマーが進める */
  const [fireTick, setFireTick] = useState(0);
  /** タブごとの実行の出力 (spec 05 D3)。保存しない */
  const [runs, setRuns] = useState<ReadonlyMap<string, RunView>>(new Map());
  /** 動いている実行 (同時に 1 つ — spec 05 D2)。run_id は run_code が返すまで null (その間の出力もこのタブのもの) */
  const [running, setRunning] = useState<{ noteId: string; runId: string | null } | null>(null);
  const runningRef = useRef(running);
  runningRef.current = running;
  const showArchivesRef = useRef(showArchives);
  // 一覧の窓を開いている間は、裏のタブを動かすキーを効かせない
  showArchivesRef.current = showArchives;
  const showSettingsRef = useRef(showSettings);
  showSettingsRef.current = showSettings;
  /** 窓 (一覧・回数・タブのメニュー) が出ているか。Esc は窓が先に受ける */
  const modalRef = useRef(false);
  modalRef.current = showArchives || askRepeat || tabMenuOpen || !!editorMenu || !!approval;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  /** プレビューをエディタの所まで広げているか (spec 01 D34)。覚えない — プレビューを閉じると戻る */
  const [previewMax, setPreviewMax] = useState(false);
  /** 今その形で見えているか (右がプレビューのとき)。Esc はこれを見る */
  const previewWideRef = useRef(false);
  /** 右がプレビューか (閉じている・フォーム・出力のときは false)。F12 が見る (spec 01 D38) */
  const previewShownRef = useRef(false);
  /** 広げたのを戻した後、エディタに焦点を返す */
  const refocusRef = useRef(false);
  /** F5・Shift+F5 で ▶・■ と同じことをする (spec 05 D11)。中身は ▶ の作りの後で入れる */
  const runKeysRef = useRef<{ run(): void; stop(): void }>({ run() {}, stop() {} });

  // イベントの受け口から最新の値を読むため
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  const say = useCallback((text: string) => setMessage({ text, error: false }), []);
  const fail = useCallback((text: string) => setMessage({ text, error: true }), []);

  // タブの火 (spec 01 D37)。期限まで 15 分を切ったタブ。タブと同じ描画で決める (一覧が変わったとき — 起動・保持期間の変更 — は知らせない)。
  // 毎秒は見ない: 次に火がつく時刻までタイマーを 1 つだけ待たせ、起きたら新しく火がついたタブを状態欄で 1 回知らせる
  // fireTick は時刻が進んだ合図 (中では使わず Date.now() を読む)
  const burning = useMemo(() => burningIds(notes, Date.now()), [notes, fireTick]);
  const burningRef = useRef(burning);
  burningRef.current = burning;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const at = nextIgnition(notesRef.current, Date.now());
      if (at === null) return;
      timer = setTimeout(() => {
        const list = notesRef.current;
        const next = burningIds(list, Date.now());
        const lit = list.filter((n) => next.has(n.id) && !burningRef.current.has(n.id));
        setFireTick((x) => x + 1);
        if (lit.length === 1) say(t('app.burning', { title: noteTitle(lit[0].title) }));
        else if (lit.length > 1) say(t('app.burningMany', { count: lit.length }));
        arm();
      }, Math.max(0, at - Date.now()) + 1);
    };
    arm();
    return () => clearTimeout(timer);
  }, [notes, say]);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), MESSAGE_MS);
    return () => clearTimeout(t);
  }, [message]);

  // --- 設定 ---
  useEffect(() => savePrefs(prefs), [prefs]);
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    hostRef.current?.setTheme(prefs.theme);
  }, [prefs.theme]);
  const px = fontPx(prefs);
  useEffect(() => {
    hostRef.current?.setFont(px, prefs.fontFamily);
  }, [px, prefs.fontFamily]);
  useEffect(() => {
    hostRef.current?.setRuler(prefs.ruler);
  }, [prefs.ruler]);
  useEffect(() => {
    hostRef.current?.setLineNumbers(prefs.lineNumbers);
  }, [prefs.lineNumbers]);
  useEffect(() => {
    hostRef.current?.setWhitespace(prefs.whitespace);
  }, [prefs.whitespace]);
  useEffect(() => {
    hostRef.current?.setTextListener(prefs.preview === 'split' ? setPreviewText : null);
  }, [prefs.preview]);
  // 設定画面から戻ったら、エディタに打てるようにする
  const settingsWasOpen = useRef(false);
  useEffect(() => {
    if (settingsWasOpen.current && !showSettings) hostRef.current?.focus();
    settingsWasOpen.current = showSettings;
  }, [showSettings]);
  const openSettings = useCallback((section: SettingsSection | null) => {
    setShowSettings(true);
    if (section) setSettingsFocus((f) => ({ section, nonce: (f?.nonce ?? 0) + 1 }));
  }, []);

  // --- メモの操作 ---
  const switchTo = useCallback((note: Note) => {
    const host = hostRef.current;
    if (!host) return;
    // タブを開くと設定画面からエディタに戻る (spec 01 D25)
    setShowSettings(false);
    host.open(note);
    setActiveId(note.id);
    host.focus();
    setFresh((f) => {
      if (!f.has(note.id)) return f;
      const next = new Set(f);
      next.delete(note.id);
      return next;
    });
  }, []);

  const newNote = useCallback(async () => {
    const current = notesRef.current.find((n) => n.id === activeRef.current);
    try {
      const p = prefsRef.current;
      const n = await api.createNote(p.defaultLanguage, newDuration(current?.duration_ms, p.durations));
      setNotes((ns) => [...ns, n]);
      switchTo(n);
    } catch (e) {
      fail(errorText(e));
    }
  }, [fail, switchTo]);

  /** 一覧から外す (閉じた・期限切れ)。開いていたメモが外れたら末尾のメモへ、無くなったら新しく作る (前身と同じ) */
  const removeLocal = useCallback(
    (ids: string[]) => {
      const host = hostRef.current;
      for (const id of ids) host?.forget(id);
      // 実行中のタブを閉じた・しまった・期限で消えたら止める (spec 05 D8)
      const run = runningRef.current;
      if (run && ids.includes(run.noteId) && run.runId) void api.stopRun(run.runId).catch(() => {});
      setRuns((m) => (ids.some((id) => m.has(id)) ? new Map([...m].filter(([id]) => !ids.includes(id))) : m));
      // そのタブへの AI の実行の頼みは gone (spec 05 D10)
      const dropped = runAsksRef.current.filter((a) => ids.includes(a.id));
      if (dropped.length > 0) {
        for (const a of dropped) void api.denyRunRequest(a.request_id, true).catch(() => {});
        const rest = runAsksRef.current.filter((a) => !ids.includes(a.id));
        runAsksRef.current = rest;
        setRunAsks(rest);
      }
      const remaining = notesRef.current.filter((n) => !ids.includes(n.id));
      setNotes(remaining);
      notesRef.current = remaining;
      if (activeRef.current && ids.includes(activeRef.current)) {
        activeRef.current = null;
        const last = remaining[remaining.length - 1];
        if (last) switchTo(last);
        else void newNote();
      }
    },
    [newNote, switchTo],
  );

  /** タブを閉じる (メモを消す)。まとめて閉じても確認しない — Ctrl+Shift+T 1 回で全部戻る (spec 01 D26、棚卸し #6)。
   *  「閉じるときにアーカイブ」がオンなら、しまえるタブはしまう (spec 01 D38)。しまえないタブはふつうに閉じ、状態欄に 1 回。
   *  アーカイブに書けなかったタブは閉じない (本文を失わない) */
  const closeNotes = useCallback(
    async (ids: string[]) => {
      const metas = notesRef.current.filter((n) => ids.includes(n.id));
      if (metas.length === 0) return;
      const wasActive = activeRef.current;
      const host = hostRef.current;
      // 閉じた分は、アプリを閉じるまでメモリに持つ (書きかけも含める)
      const snap = metas.map((m) => ({ ...m, content: host?.textOf(m.id) ?? m.content }));
      const toArchive = prefsRef.current.closeArchive ? snap.filter(archivableOnClose) : [];
      const plain = snap.filter((n) => !toArchive.includes(n));
      const archived: ClosedArchive[] = [];
      let archiveError: string | null = null;
      for (const n of toArchive) {
        try {
          await host?.flush(n.id);
          const r = await api.archiveNote(n.id);
          archived.push({ id: n.id, name: r.name, durationMs: n.duration_ms });
        } catch (e) {
          archiveError = errorText(e);
        }
      }
      const results = await Promise.allSettled(plain.map((m) => api.deleteNote(m.id)));
      const closed = plain.filter((_, i) => results[i].status === 'fulfilled');
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (closed.length > 0 || archived.length > 0) {
        setClosed({ kind: 'notes', notes: closed, activeId: wasActive, archives: archived });
        removeLocal([...closed.map((n) => n.id), ...archived.map((a) => a.id)]);
      }
      if (archiveError) fail(t('app.archiveFailed', { reason: archiveError }));
      else if (failed) fail(errorText(failed.reason));
      else if (!prefsRef.current.closeArchive) {
        if (closed.length > 1) say(t('app.closedMany', { count: closed.length }));
      } else if (archived.length > 0 && closed.length > 0) {
        say(t('app.closeArchiveMixed', { archived: archived.length, plain: closed.length }));
      } else if (archived.length === 1) say(t('app.archived', { name: archived[0].name }));
      else if (archived.length > 1) say(t('app.closeArchivedMany', { count: archived.length }));
      else if (closed.length === 1) say(t('app.closePlainOne'));
      else if (closed.length > 1) say(t('app.closePlainMany', { count: closed.length }));
    },
    [fail, removeLocal, say, setClosed],
  );
  const closeNote = useCallback((id: string) => closeNotes([id]), [closeNotes]);

  /** アーカイブを期限付きのタブに戻し、末尾に足して開く (spec 02 D9・D10)。失敗は呼んだ側へ投げる */
  const restoreArchive = useCallback(
    async (name: string, durationMs: number) => {
      const n = await api.restoreArchive(name, durationMs);
      const c = closedRef.current;
      if (c?.kind === 'archive' && c.name === name) setClosed(null);
      // 閉じるときにしまった分 (spec 01 D38) を一覧から戻したら、開き直しの控えからも外す
      if (c?.kind === 'notes' && c.archives.some((a) => a.name === name))
        setClosed({ ...c, archives: c.archives.filter((a) => a.name !== name) });
      const list = [...notesRef.current, n];
      notesRef.current = list;
      setNotes(list);
      switchTo(n);
    },
    [setClosed, switchTo],
  );

  const restoreClosed = useCallback(async () => {
    const closed = closedRef.current;
    if (!closed) return;
    setClosed(null);
    if (closed.kind === 'archive') {
      try {
        await restoreArchive(closed.name, closed.durationMs);
      } catch (e) {
        fail(t('app.restoreFailed', { reason: errorText(e) }));
      }
      return;
    }
    // 元の並びの順に 1 枚ずつ戻す (Rust は note.order の位置に差し込む)
    const back: Note[] = [];
    let expired = 0;
    let error: string | null = null;
    for (const n of [...closed.notes].sort((a, b) => a.order - b.order)) {
      try {
        back.push(await api.restoreNote(n));
      } catch (e) {
        if (isCommandError(e) && e.code === 'expired') expired += 1;
        else error = errorText(e);
      }
    }
    // 閉じるときにしまったタブはアーカイブから戻す (spec 01 D38 — 末尾に入り、戻した時刻から数える。spec 02 D9)
    const fromArchive: Note[] = [];
    let activeFromArchive: Note | undefined;
    for (const a of closed.archives) {
      try {
        const n = await api.restoreArchive(a.name, a.durationMs);
        fromArchive.push(n);
        if (a.id === closed.activeId) activeFromArchive = n;
      } catch (e) {
        error = t('app.restoreFailed', { reason: errorText(e) });
      }
    }
    if (back.length > 0 || fromArchive.length > 0) {
      const list = notesRef.current.slice();
      for (const n of back) list.splice(Math.min(n.order, list.length), 0, n);
      // Rust と同じく、固定したタブは固定の列の中に寄せる (spec 01 D36)
      const next = renumber(pinnedFirst([...list, ...fromArchive]));
      notesRef.current = next;
      setNotes(next);
      switchTo(back.find((n) => n.id === closed.activeId) ?? activeFromArchive ?? back[0] ?? fromArchive[0]);
    }
    if (error) fail(error);
    else if (expired > 0)
      fail(closed.notes.length === 1 ? t('app.restoreExpiredOne') : t('app.restoreExpiredMany', { count: expired }));
  }, [fail, restoreArchive, setClosed, switchTo]);

  const moveTab = useCallback(
    async (from: number, to: number) => {
      // ドラッグは同じ列 (固定・ふつう) の中だけ (spec 01 D36)
      const next = renumber(moveItem(notesRef.current, from, clampMove(notesRef.current, from, to)));
      setNotes(next);
      try {
        await api.reorderNotes(next.map((n) => n.id));
      } catch (e) {
        fail(errorText(e));
        setNotes(await api.listNotes());
      }
    },
    [fail],
  );

  const replaceNote = (n: Note) => setNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, ...n, content: x.content } : x)));

  const setDuration = async (ms: number) => {
    if (!activeId) return;
    try {
      replaceNote(await api.setNoteDuration(activeId, ms));
    } catch (e) {
      fail(errorText(e));
    }
  };

  const setLanguage = async (lang: Language) => {
    if (!activeId) return;
    try {
      replaceNote(await api.setNoteLanguage(activeId, lang));
      hostRef.current?.setLanguage(activeId, lang);
    } catch (e) {
      fail(errorText(e));
    }
  };

  /** フォームの完了・やめる (spec 04 D1 の 3)。失敗は状態欄に出し、フォームはそのまま (直してもう一度押せる) */
  const answerForm = async (run: () => Promise<Note>, done: string) => {
    try {
      replaceNote(await run());
      say(done);
    } catch (e) {
      fail(t('app.sendFailed', { reason: errorText(e) }));
    }
  };

  /** メモをアーカイブにしまう (spec 02 D8。タブのメニューからは開いていないタブも — spec 01 D26)。書きかけを先に保存してから Rust に書かせ、書けたらタブから外す */
  const archiveNote = useCallback(async (id: string | null) => {
    const host = hostRef.current;
    const meta = notesRef.current.find((n) => n.id === id);
    if (!id || !host || !meta) return;
    // AI に読ませないタブはしまわない (spec 03 D10 — ファイルは印を持てない)。Rust も断る
    if (meta.hidden_from_ai) {
      fail(t('app.archiveHidden'));
      return;
    }
    // 固定したタブはしまわない (spec 01 D38 — 固定を外してから)。Rust も断る
    if (meta.pinned) {
      fail(t('app.archivePinned'));
      return;
    }
    try {
      await host.flush(id);
      const r = await api.archiveNote(id);
      setClosed({ kind: 'archive', name: r.name, durationMs: meta.duration_ms });
      removeLocal([id]);
      say(t('app.archived', { name: r.name }));
    } catch (e) {
      fail(t('app.archiveFailed', { reason: errorText(e) }));
    }
  }, [fail, removeLocal, say, setClosed]);

  /** ファイルに書き出す (spec 01 D38 の 3 回目)。写しを書くだけで、タブも期限も変えない。保存の窓でやめたら何も言わない */
  const exportNote = useCallback(async (id: string | null) => {
    const host = hostRef.current;
    if (!id || !host || !notesRef.current.some((n) => n.id === id)) return;
    try {
      await host.flush(id);
      const name = await api.exportNote(id);
      if (name) say(t('app.exported', { name }));
    } catch (e) {
      fail(t('app.exportFailed', { reason: errorText(e) }));
    }
  }, [fail, say]);

  /** 落としたファイルの写しを 1 枚ずつ末尾の新しいタブに (spec 01 D38 の 3 回目)。保持期間は新しいタブと同じ。最後に開いたタブへ切り替える */
  const openDropped = useCallback(async (files: File[], skipped: string[]) => {
    const current = notesRef.current.find((n) => n.id === activeRef.current);
    const duration = newDuration(current?.duration_ms, prefsRef.current.durations);
    const failed = [...skipped];
    let last: Note | null = null;
    for (const f of files) {
      const text = await readDroppedText(f);
      if (text === null) {
        failed.push(f.name);
        continue;
      }
      try {
        const n = await api.openDroppedFile(f.name, text, duration);
        setNotes((ns) => [...ns, n]);
        last = n;
      } catch (e) {
        fail(t('app.dropOpenFailed', { name: f.name, reason: errorText(e) }));
      }
    }
    if (last) switchTo(last);
    if (failed.length) fail(t('app.dropFailed', { names: failed.join(t('app.dropSep')) }));
  }, [fail, switchTo]);
  const openDroppedRef = useRef(openDropped);
  openDroppedRef.current = openDropped;

  // ファイルのドロップ (spec 01 D38 の 3 回目)。dragDropEnabled は false (タブの並べ替えが HTML5 のドラッグ) なので画面が受ける。
  // 窓の捕まえる段で止める — WebView がファイルを開く・CodeMirror が本文に差し込むのを防ぐ。ファイルを運ばないドラッグには触らない
  useEffect(() => {
    const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onOver = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = showSettingsRef.current ? 'none' : 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!carriesFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      e.stopPropagation();
      if (showSettingsRef.current) return;
      // フォルダは読まない (名前だけ「開けなかった」に入れる)。entry は落とした瞬間にしか取れない
      const items = Array.from(e.dataTransfer.items ?? []);
      const isDir = (i: number) => !!items[i]?.webkitGetAsEntry?.()?.isDirectory;
      const all = Array.from(e.dataTransfer.files ?? []);
      void openDroppedRef.current(all.filter((_, i) => !isDir(i)), all.filter((_, i) => isDir(i)).map((f) => f.name));
    };
    window.addEventListener('dragover', onOver, { capture: true });
    window.addEventListener('drop', onDrop, { capture: true });
    return () => {
      window.removeEventListener('dragover', onOver, { capture: true });
      window.removeEventListener('drop', onDrop, { capture: true });
    };
  }, []);

  /** 一覧から戻す。保持期間は新しいタブと同じく、いま開いているタブの長さを継ぐ (spec 02 D9) */
  const restoreFromList = async (name: string) => {
    const current = notesRef.current.find((n) => n.id === activeRef.current);
    await restoreArchive(name, current?.duration_ms ?? DEFAULT_DURATION_MS);
    setShowArchives(false);
  };

  const copyAll = async () => {
    const text = activeId ? hostRef.current?.textOf(activeId) : undefined;
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      say(t('app.copiedAll'));
    } catch (e) {
      fail(t('app.copyFailed', { reason: errorText(e) }));
    }
  };

  /** Rust が並べ直した・期限を揃えた一覧を受け取る。本文は画面の持っているものを残す */
  const takeListed = useCallback((listed: Note[]) => {
    const byId = new Map(listed.map((n) => [n.id, n]));
    const next = notesRef.current
      .map((x) => {
        const r = byId.get(x.id);
        return r ? { ...x, pinned: r.pinned, order: r.order, no_expiry: r.no_expiry, counted_from_ms: r.counted_from_ms } : x;
      })
      .sort((a, b) => a.order - b.order);
    notesRef.current = next;
    setNotes(next);
  }, []);

  const setPinned = async (id: string, pinned: boolean) => {
    try {
      takeListed(await api.setNotePinned(id, pinned));
    } catch (e) {
      fail(errorText(e));
    }
  };

  /** AI に読ませない印を付ける・外す (spec 03 D10)。並び・本文は変えない */
  const setHiddenFromAi = async (id: string, hidden: boolean) => {
    try {
      const r = await api.setNoteHiddenFromAi(id, hidden);
      const next = notesRef.current.map((x) => (x.id === id ? { ...x, hidden_from_ai: r.hidden_from_ai } : x));
      notesRef.current = next;
      setNotes(next);
    } catch (e) {
      fail(errorText(e));
    }
  };

  /** 宛先付きタブの編集できる写しを末尾に開き、そこへ切り替える (spec 07 D25)。元は凍結のまま・既読にしない。保持期間は元に合わせて表の値へ */
  const copyNote = async (id: string) => {
    const src = notesRef.current.find((n) => n.id === id);
    if (!src) return;
    try {
      const n = await api.copyNote(id, newDuration(src.duration_ms, prefsRef.current.durations));
      setNotes((ns) => [...ns, n]);
      switchTo(n);
    } catch (e) {
      fail(errorText(e));
    }
  };

  /** タブのメニュー (spec 01 D26)。id は押したタブ。まとめて閉じる 3 つは固定したタブを残す (D36) */
  const onTabAction = (action: TabAction, id: string) => {
    const ids = notesRef.current.map((n) => n.id);
    const i = ids.indexOf(id);
    if (i < 0) return;
    const closable = new Set(notesRef.current.filter((n) => !n.pinned).map((n) => n.id));
    if (action === 'pin' || action === 'unpin') void setPinned(id, action === 'pin');
    else if (action === 'hideFromAi' || action === 'showToAi') void setHiddenFromAi(id, action === 'hideFromAi');
    else if (action === 'close') void closeNotes([id]);
    else if (action === 'closeOthers') void closeNotes(ids.filter((x) => x !== id && closable.has(x)));
    else if (action === 'closeRight') void closeNotes(ids.slice(i + 1).filter((x) => closable.has(x)));
    else if (action === 'closeAll') void closeNotes(ids.filter((x) => closable.has(x)));
    else if (action === 'archive') void archiveNote(id);
    else if (action === 'export') void exportNote(id);
    else if (action === 'sendTo') setSendFrom(id);
    else if (action === 'copy') void copyNote(id);
    else void restoreClosed();
  };

  // --- 起動: エディタを作り、一覧を読み、最初のメモを開く ---
  useEffect(() => {
    let cancelled = false;
    mark('app_effect');
    const host = new EditorHost(
      editorEl.current!,
      { theme: initialPrefs.theme, fontSize: fontPx(initialPrefs), fontFamily: initialPrefs.fontFamily, ruler: initialPrefs.ruler, lineNumbers: initialPrefs.lineNumbers, whitespace: initialPrefs.whitespace },
      {
        onSaved: (id, saved) =>
          setNotes((ns) => ns.map((n) => (n.id === id && n.title !== saved.title ? { ...n, title: saved.title } : n))),
        onSaveError: (_id, e) => {
          // 期限切れはまもなく notes_expired で消えるので黙る。それ以外は見せる
          if (!(isCommandError(e) && e.code === 'expired')) fail(t('app.saveFailed', { reason: errorText(e) }));
        },
        onStats: setStats,
        onZoom: (step) =>
          setPrefs((p) => ({ ...p, fontLevel: zoomStep(p.fontLevel, step) })),
        onMacro: (info) => setMacroRecording(info.recording),
        onMessage: (text, error) => (error ? fail(text) : say(text)),
        onMacroRepeat: () => setAskRepeat(true),
        onContextMenu: (x, y) => {
          const h = hostRef.current;
          if (h) setEditorMenu({ x, y, state: h.menuState() });
        },
      },
      (id, content) => api.updateNoteContent(id, content),
    );
    hostRef.current = host;
    mark('host_created');
    if (initialPrefs.preview === 'split') host.setTextListener(setPreviewText);

    (async () => {
      mark('list_notes_call');
      // 空の仕事を 1 つ積む。返事より遅れて動けば画面のスレッドが塞がっている (data_contract BenchHook.marks v28)
      setTimeout(() => mark('list_notes_idle'), 0);
      let list = await api.listNotes();
      if (cancelled) return;
      if (list.length === 0) {
        const p = prefsRef.current;
        list = [await api.createNote(p.defaultLanguage, newDuration(undefined, p.durations))];
      }
      if (cancelled) return;
      mark('notes_listed');
      setNotes(list);
      notesRef.current = list;
      const first = list[0];
      host.open(first);
      setActiveId(first.id);
      host.focus();
      mark('opened');
      // 窓を隠したまま起動する形では、ここで初めて窓が出る (サインインで起動したときは出さない)。出てから「入力できる」を知らせる
      mark('window_ready_call');
      setTimeout(() => mark('window_ready_idle'), 0);
      await api.windowReady().catch(() => {});
      if (cancelled) return;
      mark('window_ready');
      // 入力できるようになった時点の知らせ (PUGI_BENCH_OUT があるときだけ Rust が書く — spec 01 D9)
      requestAnimationFrame(() => requestAnimationFrame(() => !cancelled && void api.benchReady(collectMarks())));
    })().catch((e) => fail(errorText(e)));

    return () => {
      cancelled = true;
      host.destroy();
      hostRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Rust からの期限切れ ---
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    api
      .onNotesExpired((ids) => {
        const known = ids.filter((id) => notesRef.current.some((n) => n.id === id));
        if (known.length) removeLocal(known);
      })
      .then((u) => (cancelled ? u() : (unlisten = u)))
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [removeLocal]);

  // --- AI (MCP) が足したメモ: タブを足し、設定によりそのタブへ切り替える (spec 03 D1・D7) ---
  useEffect(() => {
    let cancelled = false;
    const offs: (() => void)[] = [];
    const keep = (u: () => void) => (cancelled ? u() : offs.push(u));
    api
      .onNoteAdded((note) => {
        if (notesRef.current.some((n) => n.id === note.id)) return;
        // 返信 (spec 07 D12) なら、元のタブは Rust の側で 返信あり になった。札をそろえる
        const origin = note.addressed?.in_reply_to;
        const base = origin
          ? notesRef.current.map((n) =>
              n.id === origin && n.addressed
                ? {
                    ...n,
                    addressed: {
                      ...n.addressed,
                      state: 'replied' as const,
                      // 状態が変わるのは初めての返信の時だけ (Rust と同じ)
                      state_changed_at_ms: n.addressed.state === 'replied' ? n.addressed.state_changed_at_ms : note.created_at_ms,
                      read_at_ms: n.addressed.read_at_ms ?? note.created_at_ms,
                      // いちばん新しい返信の結果の状態を写す (D24 — 省いた返信なら消す)
                      reply_outcome: note.addressed?.outcome ?? null,
                    },
                  }
                : n,
            )
          : notesRef.current;
        const next = [...base, note];
        notesRef.current = next;
        setNotes(next);
        const p = prefsRef.current;
        // 宛先付きタブ (返信・承認待ちも) も同じ設定に従う (spec 07 D19)。承認待ちなら確認の窓の列にも入る (列は承認待ちのタブそのもの — D9)
        if (p.aiSwitchTab && hostRef.current) {
          // 設定画面は閉じない (AI が書くたびに設定の途中から追い出さない)。戻るとこのタブが開いている
          hostRef.current.open(note);
          setActiveId(note.id);
          if (p.aiRaiseWindow) api.raiseWindow().catch(() => {});
        } else {
          setFresh((f) => new Set(f).add(note.id));
        }
        say(note.form ? t('app.aiAskedForm', { title: note.form.title }) : t('app.aiCreatedNote', { title: noteTitle(note.title) }));
      })
      .then(keep)
      .catch(() => {});
    api
      .onReplaceRequested((r) => {
        // AI の sed (spec 03 D9)。エディタに当てて答える。タブは切り替えない
        const target = notesRef.current.find((n) => n.id === r.id);
        const host = hostRef.current;
        const answer: ReplaceAnswer = !target
          ? { error: { code: 'not_found', message: `note not found (${r.id})` } }
          : !host
            ? { error: { code: 'unavailable', message: 'the editor is not ready yet' } }
            : host.replaceIn(target, r.pattern, r.replacement, r.flags);
        api.answerReplace(r.request_id, answer).catch(() => {});
        if (target && 'replaced' in answer && answer.replaced > 0) {
          if (host?.active !== target.id) setFresh((f) => new Set(f).add(target.id));
          say(t('app.aiReplaced', { title: noteTitle(target.title), count: answer.replaced }));
        }
      })
      .then(keep)
      .catch(() => {});
    api
      .onAddressedChanged((changed) => {
        // 宛先が読んだ (spec 07 D5)。札と期限 (既読から数える — D8) をそろえる。本文は凍結なので触らない
        const next = notesRef.current.map((n) => (n.id === changed.id ? { ...n, addressed: changed.addressed, counted_from_ms: changed.counted_from_ms } : n));
        notesRef.current = next;
        setNotes(next);
      })
      .then(keep)
      .catch(() => {});
    api
      .onAddressedRateLimited(({ from, retry_after_ms }) =>
        // 往復の上限 (spec 07 D20)。3 秒の文ではなく、送れるようになる時刻まで札を出したまま (D21)
        setRateBadges((l) => addRateBadge(l, from, Date.now() + retry_after_ms)),
      )
      .then(keep)
      .catch(() => {});
    api
      .onRunRequested((r) => setRunAsks((q) => [...q, r]))
      .then(keep)
      .catch(() => {});
    /** この実行の知らせか (run_id がまだ分からない間は、動いている実行のもの) */
    const mine = (runId: string) => {
      const r = runningRef.current;
      return r && (r.runId === null || r.runId === runId) ? r : null;
    };
    api
      .onRunOutput((o) => {
        const r = mine(o.run_id);
        if (!r) return;
        setRuns((m) => {
          const v = m.get(r.noteId);
          if (!v) return m;
          const chunks = [...v.chunks];
          const last = chunks[chunks.length - 1];
          if (last && last.stream === o.stream) chunks[chunks.length - 1] = { stream: o.stream, text: last.text + o.text };
          else chunks.push({ stream: o.stream, text: o.text });
          return new Map(m).set(r.noteId, { ...v, chunks });
        });
      })
      .then(keep)
      .catch(() => {});
    api
      .onRunFinished((result) => {
        const r = mine(result.run_id);
        if (!r) return;
        runningRef.current = null;
        setRunning(null);
        setRuns((m) => {
          const v = m.get(r.noteId);
          return v ? new Map(m).set(r.noteId, { ...v, result }) : m;
        });
      })
      .then(keep)
      .catch(() => {});
    api.onMcpStatus(setMcp).then(keep).catch(() => {});
    api
      .mcpStatus()
      .then((s) => !cancelled && setMcp(s))
      .catch(() => {});
    return () => {
      cancelled = true;
      offs.forEach((u) => u());
    };
  }, [say]);

  // --- 書きかけを逃さない: 窓を閉じる・隠れる・離れるとき ---
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    api
      .onCloseRequested(async (e) => {
        // 既定は窓を隠してトレイに残す。終えるのはトレイの「終了」(spec 01 D25)
        const toTray = prefsRef.current.closeAction === 'tray';
        if (toTray) e.preventDefault();
        await hostRef.current?.flushAll();
        if (toTray) await api.hideWindow().catch(() => {});
      })
      .then((u) => (cancelled ? u() : (unlisten = u)))
      .catch(() => {});
    const flush = () => void hostRef.current?.flushAll();
    const onVisibility = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('blur', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener('blur', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // --- トレイのメニュー (spec 01 D25) ---
  const newNoteRef = useRef(newNote);
  newNoteRef.current = newNote;
  useEffect(() => {
    let cancelled = false;
    const offs: (() => void)[] = [];
    const keep = (u: () => void) => (cancelled ? u() : offs.push(u));
    api
      .onTrayNewNote(() => void newNoteRef.current())
      .then(keep)
      .catch(() => {});
    api
      .onQuitRequested(() => {
        void (async () => {
          await hostRef.current?.flushAll().catch(() => {});
          await api.quitApp();
        })();
      })
      .then(keep)
      .catch(() => {});
    return () => {
      cancelled = true;
      offs.forEach((u) => u());
    };
  }, []);

  /** プレビューを出す・隠す (目のボタンと F10 — spec 01 D39) */
  const togglePreview = useCallback(() => {
    if (prefsRef.current.preview === 'split') {
      // 焦点がプレビューの中にあるか、広げていたら、隠した後はエディタで打てるように
      if (previewWideRef.current) refocusRef.current = true;
      else if (document.activeElement?.closest('.md-preview')) hostRef.current?.focus();
    }
    // 閉じたら広げていたことは覚えない (spec 01 D34)
    setPreviewMax(false);
    setPrefs((p) => ({ ...p, preview: p.preview === 'split' ? 'off' : 'split' }));
  }, []);

  // --- キー (前身と同じ: Ctrl+T 新規・Ctrl+W 閉じる。足したのは Ctrl+Shift+T、Ctrl+S のアーカイブ・Ctrl+O の一覧 — spec 02 D7・D12) ---
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && showSettingsRef.current && !modalRef.current) {
        e.preventDefault();
        setShowSettings(false);
        return;
      }
      if (e.key === 'Escape' && previewWideRef.current && !modalRef.current && !showSettingsRef.current) {
        e.preventDefault();
        refocusRef.current = true;
        setPreviewMax(false);
        return;
      }
      if (e.key === 'F12' && !mod && !e.altKey && !e.shiftKey) {
        // F12 でプレビューを広げる・戻す (spec 01 D38)。右がプレビューのときだけ
        e.preventDefault();
        if (e.repeat || modalRef.current || showSettingsRef.current || !previewShownRef.current) return;
        refocusRef.current = previewWideRef.current;
        setPreviewMax(!previewWideRef.current);
        return;
      }
      if (e.key === 'F10' && !mod && !e.altKey && !e.shiftKey) {
        // F10 でプレビューを出す・隠す (spec 01 D39)。Windows の F10 (メニューへ移る) も止める。Shift+F10 は右クリックのメニュー
        e.preventDefault();
        if (e.repeat || modalRef.current || showSettingsRef.current) return;
        togglePreview();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a' && !modalRef.current && !showSettingsRef.current && selectPreview(previewWideRef.current)) {
        e.preventDefault();
        return;
      }
      if (e.key === 'F5' && !mod && !e.altKey) {
        // F5 は ▶、Shift+F5 は ■ (spec 05 D11)。どちらの場合も WebView の再読み込みは止める
        e.preventDefault();
        if (e.repeat || modalRef.current || showSettingsRef.current) return;
        if (e.shiftKey) runKeysRef.current.stop();
        else runKeysRef.current.run();
        return;
      }
      if (!mod && e.key !== 'F5') return;
      const k = e.key.toLowerCase();
      if (mod && k === 'o') {
        e.preventDefault();
        setShowArchives((v) => !v);
      } else if (showArchivesRef.current) {
        // 一覧の窓を開いている間は、裏のタブを動かすキーを効かせない (窓が自分のキーを持つ)
        if (mod) e.preventDefault();
      } else if (showSettingsRef.current && mod && (k === 'w' || k === 's')) {
        // 設定画面の間は、見えていないタブを閉じる・しまうキーを効かせない
        e.preventDefault();
      } else if (mod && k === 't' && e.shiftKey) {
        e.preventDefault();
        void restoreClosed();
      } else if (mod && k === 't') {
        e.preventDefault();
        void newNote();
      } else if (mod && k === 'w') {
        e.preventDefault();
        if (activeRef.current) void closeNote(activeRef.current);
      } else if (mod && k === 's') {
        e.preventDefault();
        // Ctrl+S の動きは設定で選ぶ (spec 01 D38 の 3 回目)。既定はアーカイブ
        if (!e.repeat) void (prefsRef.current.ctrlS === 'export' ? exportNote : archiveNote)(activeRef.current);
      } else if (!import.meta.env.DEV && ((mod && (k === 'r' || k === 'p')) || e.key === 'F5')) {
        // WebView の再読み込みと印刷を止める (印刷は落とした — spec 01 D12)
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [archiveNote, closeNote, exportNote, newNote, restoreClosed, togglePreview]);

  /** ▶: エディタの今の本文を実行する (spec 05 D2)。出力は右のペイン */
  /** 起こす。requestId は AI の頼みを承認したとき (spec 05 D7) */
  const startRun = useCallback(async (n: Note, content: string, requestId?: string) => {
    if (n.form || !RUNNABLE.includes(n.language) || runningRef.current) return;
    const started = { noteId: n.id, runId: null };
    runningRef.current = started;
    setRunning(started);
    setRuns((m) => new Map(m).set(n.id, { chunks: [], result: null, error: null }));
    try {
      const { run_id } = requestId
        ? await api.runCode(n.id, n.language, content, requestId)
        : await api.runCode(n.id, n.language, content);
      // 終わりの知らせが先に来ていれば、もう動いていない
      if (runningRef.current === started) {
        const known = { noteId: n.id, runId: run_id };
        runningRef.current = known;
        setRunning(known);
      }
    } catch (e) {
      runningRef.current = null;
      setRunning(null);
      setRuns((m) => new Map(m).set(n.id, { chunks: [], result: null, error: errorText(e) }));
    }
  }, []);

  const runActive = useCallback(() => {
    const n = notesRef.current.find((x) => x.id === activeRef.current);
    const host = hostRef.current;
    if (!n || !host) return;
    void startRun(n, host.textOf(n.id) ?? n.content);
  }, [startRun]);

  // 列の頭の頼みを窓に出す。そのときの本文を写す (D10)。タブが無い・実行できないなら gone
  useEffect(() => {
    if (approval) return;
    const head = runAsks[0];
    if (!head) return;
    const n = notesRef.current.find((x) => x.id === head.id);
    if (!n || n.form || !RUNNABLE.includes(n.language)) {
      void api.denyRunRequest(head.request_id, true).catch(() => {});
      setRunAsks((q) => q.slice(1));
      return;
    }
    setApproval({ ask: head, note: n, content: hostRef.current?.textOf(n.id) ?? n.content });
  }, [runAsks, approval]);

  const answerApproval = useCallback(
    (run: boolean) => {
      const a = approval;
      if (!a) return;
      setApproval(null);
      setRunAsks((q) => q.filter((x) => x.request_id !== a.ask.request_id));
      if (run) {
        void startRun(a.note, a.content, a.ask.request_id);
        if (activeRef.current !== a.note.id) setFresh((f) => new Set(f).add(a.note.id));
        say(t('app.aiRunning', { title: noteTitle(a.note.title) }));
      } else {
        void api.denyRunRequest(a.ask.request_id, false).catch(() => {});
      }
      hostRef.current?.focus();
    },
    [approval, startRun, say],
  );

  // 窓に出している頼みのタブが閉じられたら、窓を下げる (gone は removeLocal が送った)
  useEffect(() => {
    if (approval && !runAsks.some((a) => a.request_id === approval.ask.request_id)) setApproval(null);
  }, [runAsks, approval]);

  const stopRun = useCallback(() => {
    const r = runningRef.current;
    if (r?.runId) void api.stopRun(r.runId).catch(() => {});
  }, []);
  // キーの受け口 (上で先に登録している) から呼ぶ。Shift+F5 は ■ と同じく、動いているのが今のタブのときだけ止める
  runKeysRef.current = {
    run: runActive,
    stop: () => {
      if (runningRef.current?.noteId === activeRef.current) stopRun();
    },
  };

  const active = notes.find((n) => n.id === activeId);
  // 宛先付きタブの送る前の確認 (spec 07 D3・D9)。列は承認待ちのタブそのもの。答えた (答えに行った) タブは出し直さない
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const addressedAsk = approval ? undefined : approvalQueue(notes).find((n) => !answered.has(n.id));
  /** タブの写しを宛先付きで送る (D11 の 1)。書きかけを保存してから。写しは末尾に足し、切り替えない */
  const sendToAgent = async (id: string, to: string) => {
    setSendFrom(null);
    const n = notesRef.current.find((x) => x.id === id);
    try {
      await hostRef.current?.flush(id);
      const copy = await api.sendNoteToAgent(id, to);
      setNotes((ns) => [...ns, copy]);
      say(t('addressed.sentTo', { to, title: noteTitle(n?.title ?? copy.title) }));
    } catch (e) {
      fail(errorText(e));
    }
    hostRef.current?.focus();
  };
  // 利用者宛てのタブは、今のタブで窓に焦点があるときに既読 (D11 の 3・D19 — 自動で切り替わっても、トレイや後ろにある間は既読にしない)。1 回だけ頼む
  const readAsked = useRef(new Set<string>());
  const [windowFocused, setWindowFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const on = () => setWindowFocused(document.hasFocus());
    window.addEventListener('focus', on);
    window.addEventListener('blur', on);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', on);
    };
  }, []);
  const unreadToMe = active?.addressed?.to === USER && active.addressed.state === 'deliverable' ? active.id : null;
  useEffect(() => {
    if (!unreadToMe || !windowFocused || readAsked.current.has(unreadToMe)) return;
    readAsked.current.add(unreadToMe);
    api.markAddressedRead(unreadToMe).then(replaceNote, (e) => fail(errorText(e)));
  }, [unreadToMe, windowFocused, replaceNote, fail]);
  const answerAddressed = async (n: Note, send: boolean) => {
    setAnswered((s) => new Set(s).add(n.id));
    try {
      replaceNote(await (send ? api.approveAddressedNote(n.id) : api.rejectAddressedNote(n.id)));
      say(t(send ? 'addressed.sent' : 'addressed.denied', { title: noteTitle(n.title) }));
    } catch (e) {
      fail(errorText(e));
    }
    hostRef.current?.focus();
  };
  /** 開いているタブの期限。期限なし (spec 01 D38) なら null */
  const activeEnd = active ? expiresAt(active) : 0;
  const activeRun = active && !active.form ? runs.get(active.id) : undefined;
  const runnable = !!active && !active.form && RUNNABLE.includes(active.language);
  /** 右のペイン (プレビュー・フォーム・出力) が出ているか */
  const paneOpen = prefs.preview === 'split' || !!active?.form || !!activeRun;
  /** 右がプレビューで、広げている (spec 01 D34)。フォーム・出力のタブではふつうの左右 */
  const previewShown = prefs.preview === 'split' && !active?.form && !activeRun;
  previewShownRef.current = previewShown;
  const previewWide = previewMax && previewShown;
  previewWideRef.current = previewWide;
  // 戻したらエディタで打てるように。隠れている間は焦点を当てられないので、描いた後に当てる
  useEffect(() => {
    if (previewWide || !refocusRef.current) return;
    refocusRef.current = false;
    hostRef.current?.focus();
  }, [previewWide]);
  const languageLabel = LANGUAGES.find((l) => l.value === active?.language)?.label ?? '';
  /** スライダーの塗りの長さ (0〜100%) */
  const fontPct = (prefs.fontLevel / (FONT_LEVEL_COUNT - 1)) * 100;
  const durationChoices = visibleChoices(
    DURATIONS,
    DURATIONS.filter((d) => prefs.durations.includes(d.ms)),
    DURATIONS.find((d) => d.ms === active?.duration_ms),
  );
  const languageChoices = visibleChoices(
    LANGUAGES,
    LANGUAGES.filter((l) => prefs.languages.includes(l.value)),
    LANGUAGES.find((l) => l.value === active?.language),
  );

  return (
    <div className="app">
      {editorMenu && (
        <EditorMenu
          x={editorMenu.x}
          y={editorMenu.y}
          state={editorMenu.state}
          onAction={(action) => void hostRef.current?.menuAction(action)}
          onDismiss={() => {
            setEditorMenu(null);
            hostRef.current?.focus();
          }}
        />
      )}
      <TabBar
        notes={notes}
        activeId={activeId}
        fresh={fresh}
        burning={burning}
        onSelect={(id) => {
          const n = notesRef.current.find((x) => x.id === id);
          if (n) switchTo(n);
        }}
        onClose={(id) => void closeNote(id)}
        onMove={(from, to) => void moveTab(from, to)}
        onNew={() => void newNote()}
        previewOn={prefs.preview === 'split'}
        onTogglePreview={togglePreview}
        onSearch={() => {
          setShowSettings(false);
          hostRef.current?.toggleSearch();
        }}
        theme={prefs.theme}
        onToggleTheme={() => setPrefs((p) => ({ ...p, theme: p.theme === 'dark' ? 'light' : 'dark' }))}
        settingsOn={showSettings}
        onToggleSettings={() => (showSettings ? setShowSettings(false) : openSettings(null))}
        onAgents={() => setShowAgents(true)}
        onTabAction={onTabAction}
        canReopen={canReopen}
        ctrlS={prefs.ctrlS}
        titleChars={prefs.tabTitleChars}
        onMenuOpenChange={setTabMenuOpen}
      />
      {!showSettings && (
        <div className="toolbar">
          {/* 保持期間と残り時間。期限なし (spec 01 D38) なら 2 つを隠して幅だけ残し、その上に「期限なし」を重ねる (2026-12-19 利用者) */}
          <div className={`keep-group${activeEnd === null ? ' no-expiry' : ''}`}>
            <label className="field" title={t('toolbar.durationTitle')} aria-hidden={activeEnd === null || undefined}>
              <span>{t('toolbar.duration')}</span>
              <select
                value={active?.duration_ms ?? DEFAULT_DURATION_MS}
                tabIndex={activeEnd === null ? -1 : undefined}
                onChange={(e) => void setDuration(Number(e.target.value))}
              >
                {durationChoices.map((d) => (
                  <option key={d.ms} value={d.ms}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            {active && activeEnd !== null && <Countdown expiresAt={activeEnd} />}
            {active && activeEnd === null && (
              <>
                {/* 幅の控え: 外したときに数え始める長さ */}
                <span className="countdown" aria-hidden="true">
                  {formatRemaining(active.duration_ms)}
                </span>
                <span className="keep-none" title={t('countdown.noExpiryTitle')}>
                  {t('countdown.noExpiry')}
                </span>
              </>
            )}
          </div>
          <label className="field" title={t('toolbar.languageTitle')}>
            <span>{t('toolbar.language')}</span>
            <select
              value={active?.language ?? 'markdown'}
              disabled={!!active?.form || !!active?.addressed}
              onChange={(e) => void setLanguage(e.target.value as Language)}
            >
              {languageChoices.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field" title={t('toolbar.fontTitle')}>
            <span>{t('toolbar.font')}</span>
            <input
              type="range"
              className="font-slider"
              aria-label={t('toolbar.fontSize')}
              min={0}
              max={FONT_LEVEL_COUNT - 1}
              step={1}
              value={prefs.fontLevel}
              aria-valuetext={`${fontLevelLabel(prefs.fontLevel)} ${px}px`}
              style={{ '--pct': `${fontPct}%` } as CSSProperties}
              onChange={(e) => setPrefs((p) => ({ ...p, fontLevel: clampLevel(Number(e.target.value)) }))}
            />
            <span className="font-value">
              {fontLevelLabel(prefs.fontLevel)} {px}px
            </span>
          </label>
          <span className="spacer" />
          {runnable &&
            (running?.noteId === active.id ? (
              <button className="btn run-btn running" onClick={stopRun} title={t('toolbar.stopTitle')}>
                <Square size={13} aria-hidden="true" />
                <span className="label">{t('toolbar.stop')}</span>
              </button>
            ) : (
              <button
                className="btn run-btn"
                onClick={() => void runActive()}
                disabled={!!running}
                title={running ? t('toolbar.runBusy') : t('toolbar.runTitle')}
              >
                <Play size={13} aria-hidden="true" />
                <span className="label">{t('toolbar.run')}</span>
              </button>
            ))}
          <button
            className="btn"
            onClick={() => void archiveNote(activeRef.current)}
            // 固定したタブはしまえない (spec 01 D38 — 2026-12-19 利用者「ボタンも非活性に」)。Ctrl+S は状態欄で知らせる
            disabled={!!active?.pinned}
            // 吹き出しの (Ctrl+S) は、Ctrl+S がアーカイブのときだけ (spec 01 D38 の 3 回目)
            title={active?.pinned ? t('app.archivePinned') : t(prefs.ctrlS === 'archive' ? 'toolbar.archiveTitle' : 'toolbar.archiveTitleNoKey')}
          >
            <Archive size={14} aria-hidden="true" />
            <span className="label">{t('toolbar.archive')}</span>
          </button>
          <button className="btn" onClick={() => setShowArchives(true)} title={t('toolbar.archivesTitle')}>
            <List size={14} aria-hidden="true" />
            <span className="label">{t('toolbar.archives')}</span>
          </button>
          <button className="btn" onClick={() => void copyAll()} title={t('toolbar.copyAllTitle')}>
            <Copy size={14} aria-hidden="true" />
            <span className="label">{t('toolbar.copyAll')}</span>
          </button>
          <button
            className={`btn ${prefs.ruler ? 'active' : ''}`}
            onClick={() => setPrefs((p) => ({ ...p, ruler: !p.ruler }))}
            title={t('toolbar.rulerTitle')}
            aria-pressed={prefs.ruler}
          >
            <Ruler size={14} aria-hidden="true" />
            <span className="label">{t('toolbar.ruler')}</span>
          </button>
        </div>
      )}
      {showSettings && (
        <Suspense fallback={<div className="settings" />}>
          <SettingsPage
            prefs={prefs}
            onPrefs={setPrefs}
            mcp={mcp}
            onMcpStatus={setMcp}
            focus={settingsFocus}
            onClose={() => setShowSettings(false)}
            onNotes={takeListed}
            onAgentRetired={(listed, id) => {
              setRateBadges((l) => l.filter((b) => b.from !== id));
              const kept = new Set(listed.map((n) => n.id));
              const gone = notesRef.current.filter((n) => !kept.has(n.id)).map((n) => n.id);
              if (gone.length > 0) removeLocal(gone);
            }}
            agentTabs={(id) => agentTabs(notesRef.current, id)}
          />
        </Suspense>
      )}
      <main
        hidden={showSettings}
        ref={workspaceEl}
        className={`workspace ${paneOpen ? 'split' : ''} ${previewWide ? 'preview-max' : ''}`}
        style={{ '--split': String(prefs.splitRatio) } as CSSProperties}
      >
        <div className="editor" ref={editorEl} />
        {paneOpen && (
          <Splitter ratio={prefs.splitRatio} area={workspaceEl} onCommit={(r) => setPrefs((p) => ({ ...p, splitRatio: r }))} />
        )}
        {active?.form ? (
          // フォームのタブは、プレビューの開け閉めに関わらず右がフォームになる (spec 04 D1)
          <Suspense fallback={<div className="preview" />}>
            <FormPane
              key={active.id}
              form={active.form}
              onSubmit={(answer) =>
                answerForm(() => api.submitForm(active.id, answer), t('app.formSubmitted'))
              }
              onCancel={() => answerForm(() => api.cancelForm(active.id), t('app.formCancelled'))}
            />
          </Suspense>
        ) : activeRun ? (
          <Suspense fallback={<div className="preview" />}>
            <RunPane
              view={activeRun}
              onClose={() => {
                if (running?.noteId === active?.id) stopRun();
                setRuns((m) => {
                  const next = new Map(m);
                  if (active) next.delete(active.id);
                  return next;
                });
              }}
            />
          </Suspense>
        ) : (
          prefs.preview === 'split' && (
          <Suspense fallback={<div className="preview" />}>
            <Preview
              text={previewText}
              basePx={prefs.fontBase}
              zoom={prefs.previewZoom}
              onZoom={(z) => setPrefs((p) => ({ ...p, previewZoom: z }))}
              wide={previewWide}
              onToggleWide={() => {
                refocusRef.current = previewWide;
                setPreviewMax(!previewWide);
              }}
              theme={prefs.theme}
              onToggleTask={(n) => hostRef.current?.toggleTask(n)}
              onOpenUrl={(url) => void api.openUrl(url).catch((e) => fail(t('app.openUrlFailed', { reason: errorText(e) })))}
            />
          </Suspense>
          )
        )}
      </main>
      <footer className="statusbar">
        {/* 項目の間の「·」は CSS で描く (spec 01 D21) */}
        <span className="stats">
          <span>{t('status.position', { line: stats.line, col: stats.col })}</span>
          <span>{t('status.lines', { count: stats.lines })}</span>
          <span>{t('status.chars', { count: stats.chars })}</span>
          {languageLabel && <span>{languageLabel}</span>}
        </span>
        <span className="spacer" />
        {/* キーマクロのキーの案内 (spec 01 D23)。記録中は終了のキーと赤い「記録中」 */}
        <span className={`macro-hint${macroRecording ? ' recording' : ''}`} role="status" aria-label={t('status.macro')}>
          {macroRecording ? (
            <>
              <span>{t('status.macroStop')}</span>
              <kbd>Shift+F1</kbd>
              <span className="macro-rec">{t('status.macroRecording')}</span>
            </>
          ) : (
            <>
              <span>{t('status.macroStart')}</span>
              <kbd>Shift+F1</kbd>
              <span>{t('status.macroPlay')}</span>
              <kbd>Shift+F2</kbd>
            </>
          )}
        </span>
        {/* 往復の上限の札 (spec 07 D21)。押すと AI の接続 — 暴走ならそこで ID を OFF にできる (D14) */}
        {rateBadges.map((b) => {
          const min = minutesLeft(b, Date.now());
          return (
            <button
              key={b.from}
              className="rate-badge"
              onClick={() => setShowAgents(true)}
              title={t('addressed.rateBadgeTitle', { from: b.from, n: ADDRESSED_PER_HOUR, min })}
            >
              {t('addressed.rateBadge', { from: b.from, min })}
            </button>
          );
        })}
        {mcp && (
          <button className={`mcp-badge ${mcp.state}`} onClick={() => openSettings('mcp')} title={mcpTitle(mcp)}>
            ● MCP
          </button>
        )}
        {message && <span className={`message${message.error ? ' error' : ''}`}>{message.text}</span>}
      </footer>
      {showArchives && (
        <Suspense fallback={null}>
          <ArchiveList onRestore={restoreFromList} onClose={() => setShowArchives(false)} />
        </Suspense>
      )}
      {approval && (
        <RunApproval
          title={approval.note.title}
          language={LANGUAGES.find((l) => l.value === approval.note.language)?.label ?? approval.note.language}
          content={approval.content}
          busy={!!running}
          onRun={() => answerApproval(true)}
          onDeny={() => answerApproval(false)}
        />
      )}
      {addressedAsk && (
        <AddressedApproval
          note={addressedAsk}
          language={LANGUAGES.find((l) => l.value === addressedAsk.language)?.label ?? addressedAsk.language}
          onSend={() => void answerAddressed(addressedAsk, true)}
          onDeny={() => void answerAddressed(addressedAsk, false)}
        />
      )}
      {showAgents && (
        <AgentSwitch
          mcpOff={mcp?.state === 'off'}
          onOpenSettings={() => {
            setShowAgents(false);
            openSettings('mcp');
          }}
          onClose={() => {
            setShowAgents(false);
            hostRef.current?.focus();
          }}
        />
      )}
      {sendFrom && (
        <SendToAgent
          onSend={(to) => void sendToAgent(sendFrom, to)}
          onOpenSettings={() => {
            setSendFrom(null);
            openSettings('mcp');
          }}
          onCancel={() => {
            setSendFrom(null);
            hostRef.current?.focus();
          }}
        />
      )}
      {askRepeat && (
        <MacroRepeat
          onPlay={(times) => {
            setAskRepeat(false);
            if (hostRef.current?.playMacro(times)) say(t('app.macroPlayed', { count: times }));
          }}
          onCancel={() => {
            setAskRepeat(false);
            hostRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
