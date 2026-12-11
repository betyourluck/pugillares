// 画面の殻: タブ列・道具の帯・エディタ (+ プレビュー)・状態欄。本文は EditorHost が持ち、ここは一覧と設定だけを持つ。
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Archive, Copy, List, Ruler, Trash2 } from 'lucide-react';
import { EditorHost, type Stats } from './editor/host';
import { api } from './lib/tauri';
import { moveItem, renumber } from './lib/order';
import { MAX_FONT, MIN_FONT, clampFontSize, savePrefs, zoomStep, type Prefs, type Theme } from './lib/prefs';
import {
  DEFAULT_DURATION_MS,
  DURATIONS,
  LANGUAGES,
  errorText,
  expiresAt,
  isCommandError,
  type Language,
  type McpStatus,
  type Note,
} from './lib/types';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { MacroRepeat } from './ui/MacroRepeat';
import { Countdown } from './ui/Countdown';
import { Splitter } from './ui/Splitter';
import { TabBar } from './ui/TabBar';

const Preview = lazy(() => import('./preview/Preview'));
// フォームの部品 (rjsf・cfworker) はフォームのタブを開くときに読む (spec 04 D2)
const FormPane = lazy(() => import('./form/FormPane'));
// 一覧の窓は開くときに読む (spec 02 D12)
const ArchiveList = lazy(() => import('./ui/ArchiveList'));
const McpSettings = lazy(() => import('./ui/McpSettings'));

/** 直前に閉じたもの (Ctrl+Shift+T で戻す)。閉じたタブか、アーカイブしたタブ (spec 02 D13) */
type Closed = { kind: 'note'; note: Note } | { kind: 'archive'; name: string; durationMs: number };

const MESSAGE_MS = 3000;

/** 状態欄の「● MCP」の説明 (設定の窓の部品は lazy なので、ここに持つ) */
function mcpTitle(s: McpStatus): string {
  if (s.state === 'listening') return `MCP: 待ち受け中 (127.0.0.1:${s.port})。押すと設定`;
  if (s.state === 'off') return 'MCP: 止めています。押すと設定';
  return `MCP: 待ち受けられません — ${s.message}。押すと設定`;
}

export function App({ initialPrefs }: { initialPrefs: Prefs }) {
  const editorEl = useRef<HTMLDivElement>(null);
  const workspaceEl = useRef<HTMLElement>(null);
  const hostRef = useRef<EditorHost | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(initialPrefs);
  const [stats, setStats] = useState<Stats>({ line: 1, col: 1, lines: 1, chars: 0 });
  /** 状態欄の知らせ。error は赤い字 (spec 01 D17) */
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  /** キーマクロ (spec 01 D23): 記録中か・回数を聞く窓を出しているか */
  const [macroRecording, setMacroRecording] = useState(false);
  const [askRepeat, setAskRepeat] = useState(false);
  const [previewText, setPreviewText] = useState('');
  const closedRef = useRef<Closed | null>(null);
  const [showArchives, setShowArchives] = useState(false);
  const [showMcp, setShowMcp] = useState(false);
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  /** AI (MCP) が足して、まだ開いていないタブ (spec 03 D1)。保存しない */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const showArchivesRef = useRef(showArchives);
  // 窓 (一覧・MCP の設定) を開いている間は、裏のタブを動かすキーを効かせない
  showArchivesRef.current = showArchives || showMcp;

  // イベントの受け口から最新の値を読むため
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  const say = useCallback((text: string) => setMessage({ text, error: false }), []);
  const fail = useCallback((text: string) => setMessage({ text, error: true }), []);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), MESSAGE_MS);
    return () => clearTimeout(t);
  }, [message]);

  // --- 設定 ---
  useEffect(() => {
    savePrefs(prefs);
    document.documentElement.dataset.theme = prefs.theme;
    hostRef.current?.setTheme(prefs.theme);
  }, [prefs.theme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    savePrefs(prefs);
    hostRef.current?.setFontSize(prefs.fontSize);
  }, [prefs.fontSize]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    savePrefs(prefs);
    hostRef.current?.setRuler(prefs.ruler);
  }, [prefs.ruler]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    savePrefs(prefs);
    hostRef.current?.setTextListener(prefs.preview === 'split' ? setPreviewText : null);
  }, [prefs.preview]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    savePrefs(prefs);
  }, [prefs.splitRatio]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- メモの操作 ---
  const switchTo = useCallback((note: Note) => {
    const host = hostRef.current;
    if (!host) return;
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
      const n = await api.createNote('markdown', current?.duration_ms ?? DEFAULT_DURATION_MS);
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

  const closeNote = useCallback(
    async (id: string) => {
      const meta = notesRef.current.find((n) => n.id === id);
      if (!meta) return;
      const content = hostRef.current?.textOf(id) ?? meta.content;
      try {
        await api.deleteNote(id);
      } catch (e) {
        fail(errorText(e));
        return;
      }
      // 直前に閉じた 1 枚だけ、アプリを閉じるまでメモリに持つ (Ctrl+Shift+T で戻す — 棚卸し #6)
      closedRef.current = { kind: 'note', note: { ...meta, content } };
      removeLocal([id]);
    },
    [fail, removeLocal],
  );

  /** アーカイブを期限付きのタブに戻し、末尾に足して開く (spec 02 D9・D10)。失敗は呼んだ側へ投げる */
  const restoreArchive = useCallback(
    async (name: string, durationMs: number) => {
      const n = await api.restoreArchive(name, durationMs);
      const c = closedRef.current;
      if (c?.kind === 'archive' && c.name === name) closedRef.current = null;
      const list = [...notesRef.current, n];
      notesRef.current = list;
      setNotes(list);
      switchTo(n);
    },
    [switchTo],
  );

  const restoreClosed = useCallback(async () => {
    const closed = closedRef.current;
    if (!closed) return;
    closedRef.current = null;
    if (closed.kind === 'archive') {
      try {
        await restoreArchive(closed.name, closed.durationMs);
      } catch (e) {
        fail(`戻せません: ${errorText(e)}`);
      }
      return;
    }
    try {
      const n = await api.restoreNote(closed.note);
      const list = notesRef.current.slice();
      list.splice(Math.min(n.order, list.length), 0, n);
      setNotes(renumber(list));
      switchTo(n);
    } catch (e) {
      fail(isCommandError(e) && e.code === 'expired' ? '保持期間を過ぎていたので戻せません' : errorText(e));
    }
  }, [fail, restoreArchive, switchTo]);

  const moveTab = useCallback(
    async (from: number, to: number) => {
      const next = renumber(moveItem(notesRef.current, from, to));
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
      fail(`送れません: ${errorText(e)}`);
    }
  };

  /** 開いているメモをアーカイブにしまう (spec 02 D8)。書きかけを先に保存してから Rust に書かせ、書けたらタブから外す */
  const archiveActive = useCallback(async () => {
    const id = activeRef.current;
    const host = hostRef.current;
    const meta = notesRef.current.find((n) => n.id === id);
    if (!id || !host || !meta) return;
    try {
      await host.flush(id);
      const r = await api.archiveNote(id);
      closedRef.current = { kind: 'archive', name: r.name, durationMs: meta.duration_ms };
      removeLocal([id]);
      say(`アーカイブしました: ${r.name}（Ctrl+Shift+T で戻す）`);
    } catch (e) {
      fail(`アーカイブできません: ${errorText(e)}`);
    }
  }, [fail, removeLocal, say]);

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
      say('全文をコピーしました');
    } catch (e) {
      fail(`コピーできません: ${errorText(e)}`);
    }
  };

  const clearAll = async () => {
    setConfirmClear(false);
    try {
      await api.deleteAllNotes();
    } catch (e) {
      fail(errorText(e));
      return;
    }
    hostRef.current?.forgetAll();
    closedRef.current = null;
    notesRef.current = [];
    activeRef.current = null;
    setNotes([]);
    setActiveId(null);
    await newNote();
  };

  // --- 起動: エディタを作り、一覧を読み、最初のメモを開く ---
  useEffect(() => {
    let cancelled = false;
    const host = new EditorHost(
      editorEl.current!,
      { theme: initialPrefs.theme, fontSize: initialPrefs.fontSize, ruler: initialPrefs.ruler },
      {
        onSaved: (id, saved) =>
          setNotes((ns) => ns.map((n) => (n.id === id && n.title !== saved.title ? { ...n, title: saved.title } : n))),
        onSaveError: (_id, e) => {
          // 期限切れはまもなく notes_expired で消えるので黙る。それ以外は見せる
          if (!(isCommandError(e) && e.code === 'expired')) fail(`保存できません: ${errorText(e)}`);
        },
        onStats: setStats,
        onZoom: (step) =>
          setPrefs((p) => ({ ...p, fontSize: zoomStep(p.fontSize, step) })),
        onMacro: (info) => setMacroRecording(info.recording),
        onMessage: (text, error) => (error ? fail(text) : say(text)),
        onMacroRepeat: () => setAskRepeat(true),
      },
      (id, content) => api.updateNoteContent(id, content),
    );
    hostRef.current = host;
    if (initialPrefs.preview === 'split') host.setTextListener(setPreviewText);

    (async () => {
      let list = await api.listNotes();
      if (cancelled) return;
      if (list.length === 0) list = [await api.createNote('markdown', DEFAULT_DURATION_MS)];
      if (cancelled) return;
      setNotes(list);
      notesRef.current = list;
      const first = list[0];
      host.open(first);
      setActiveId(first.id);
      host.focus();
      // 窓を隠したまま起動する形では、ここで初めて窓が出る。出てから「入力できる」を知らせる
      await api.showWindow().catch(() => {});
      if (cancelled) return;
      // 入力できるようになった時点の知らせ (PUGI_BENCH_OUT があるときだけ Rust が書く — spec 01 D9)
      requestAnimationFrame(() => requestAnimationFrame(() => !cancelled && void api.benchReady()));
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

  // --- AI (MCP) が足したメモ: タブを足すが切り替えない・窓を前に出さない (spec 03 D1) ---
  useEffect(() => {
    let cancelled = false;
    const offs: (() => void)[] = [];
    const keep = (u: () => void) => (cancelled ? u() : offs.push(u));
    api
      .onNoteAdded((note) => {
        if (notesRef.current.some((n) => n.id === note.id)) return;
        const next = [...notesRef.current, note];
        notesRef.current = next;
        setNotes(next);
        setFresh((f) => new Set(f).add(note.id));
        say(note.form ? `AI が入力を求めています: ${note.form.title}` : `AI がメモを作りました: ${note.title}`);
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
      .onCloseRequested(async () => {
        await hostRef.current?.flushAll();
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

  // --- キー (前身と同じ: Ctrl+T 新規・Ctrl+W 閉じる。足したのは Ctrl+Shift+T、Ctrl+S のアーカイブ・Ctrl+O の一覧 — spec 02 D7・D12) ---
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod && e.key !== 'F5') return;
      const k = e.key.toLowerCase();
      if (mod && k === 'o') {
        e.preventDefault();
        setShowArchives((v) => !v);
      } else if (showArchivesRef.current) {
        // 一覧の窓を開いている間は、裏のタブを動かすキーを効かせない (窓が自分のキーを持つ)
        if (mod) e.preventDefault();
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
        if (!e.repeat) void archiveActive();
      } else if (!import.meta.env.DEV && ((mod && (k === 'r' || k === 'p')) || e.key === 'F5')) {
        // WebView の再読み込みと印刷を止める (印刷は落とした — spec 01 D12)
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [archiveActive, closeNote, newNote, restoreClosed]);

  const active = notes.find((n) => n.id === activeId);
  /** 右のペイン (プレビュー・フォーム) が出ているか */
  const paneOpen = prefs.preview === 'split' || !!active?.form;
  const languageLabel = LANGUAGES.find((l) => l.value === active?.language)?.label ?? '';
  const setTheme = (theme: Theme) => setPrefs((p) => (p.theme === theme ? p : { ...p, theme }));
  /** スライダーの塗りの長さ (0〜100%) */
  const fontPct = ((prefs.fontSize - MIN_FONT) / (MAX_FONT - MIN_FONT)) * 100;

  return (
    <div className="app">
      <TabBar
        notes={notes}
        activeId={activeId}
        fresh={fresh}
        onSelect={(id) => {
          const n = notesRef.current.find((x) => x.id === id);
          if (n) switchTo(n);
        }}
        onClose={(id) => void closeNote(id)}
        onMove={(from, to) => void moveTab(from, to)}
        onNew={() => void newNote()}
        previewOn={prefs.preview === 'split'}
        onTogglePreview={() => setPrefs((p) => ({ ...p, preview: p.preview === 'split' ? 'off' : 'split' }))}
        onSearch={() => hostRef.current?.toggleSearch()}
      />
      <div className="toolbar">
        <label className="field" title="保持期間 (作成時刻から数える)">
          <span>保持</span>
          <select value={active?.duration_ms ?? DEFAULT_DURATION_MS} onChange={(e) => void setDuration(Number(e.target.value))}>
            {DURATIONS.map((d) => (
              <option key={d.ms} value={d.ms}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        {active && <Countdown expiresAt={expiresAt(active)} />}
        <label className="field" title="言語の色分け">
          <span>言語</span>
          <select
            value={active?.language ?? 'markdown'}
            disabled={!!active?.form}
            onChange={(e) => void setLanguage(e.target.value as Language)}
          >
            {LANGUAGES.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field" title="文字サイズ (Ctrl+ホイールでも変わる)">
          <span>文字</span>
          <input
            type="range"
            className="font-slider"
            aria-label="文字サイズ"
            min={MIN_FONT}
            max={MAX_FONT}
            step={1}
            value={prefs.fontSize}
            style={{ '--pct': `${fontPct}%` } as CSSProperties}
            onChange={(e) => setPrefs((p) => ({ ...p, fontSize: clampFontSize(Number(e.target.value)) }))}
          />
          <span className="font-value">{prefs.fontSize}px</span>
        </label>
        <span className="spacer" />
        <button className="btn" onClick={() => void archiveActive()} title="タブをファイルにしまう (Ctrl+S)">
          <Archive size={14} aria-hidden="true" />
          <span className="label">アーカイブ</span>
        </button>
        <button className="btn" onClick={() => setShowArchives(true)} title="アーカイブから戻す (Ctrl+O)">
          <List size={14} aria-hidden="true" />
          <span className="label">アーカイブ一覧</span>
        </button>
        <button className="btn" onClick={() => void copyAll()} title="全文をコピー">
          <Copy size={14} aria-hidden="true" />
          <span className="label">コピー</span>
        </button>
        <button
          className={`btn ${prefs.ruler ? 'active' : ''}`}
          onClick={() => setPrefs((p) => ({ ...p, ruler: !p.ruler }))}
          title="桁のルーラー"
          aria-pressed={prefs.ruler}
        >
          <Ruler size={14} aria-hidden="true" />
          <span className="label">ルーラー</span>
        </button>
        <span className="toolbar-sep" aria-hidden="true" />
        <div className="segmented" role="group" aria-label="テーマ">
          <button className={prefs.theme === 'light' ? 'on' : ''} aria-pressed={prefs.theme === 'light'} onClick={() => setTheme('light')}>
            ライト
          </button>
          <button className={prefs.theme === 'dark' ? 'on' : ''} aria-pressed={prefs.theme === 'dark'} onClick={() => setTheme('dark')}>
            ダーク
          </button>
        </div>
        <button className="btn btn-clear" onClick={() => setConfirmClear(true)} title="すべてのメモを消す">
          <Trash2 size={14} aria-hidden="true" />
          <span className="label">全消去</span>
        </button>
      </div>
      <main
        ref={workspaceEl}
        className={`workspace ${paneOpen ? 'split' : ''}`}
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
                answerForm(() => api.submitForm(active.id, answer), '送信しました — AI に答えが渡ります')
              }
              onCancel={() => answerForm(() => api.cancelForm(active.id), 'やめました — AI には「断った」と伝わります')}
            />
          </Suspense>
        ) : (
          prefs.preview === 'split' && (
          <Suspense fallback={<div className="preview" />}>
            <Preview text={previewText} />
          </Suspense>
          )
        )}
      </main>
      <footer className="statusbar">
        {/* 項目の間の「·」は CSS で描く (spec 01 D21) */}
        <span className="stats">
          <span>
            行 {stats.line}, 桁 {stats.col}
          </span>
          <span>{stats.lines}行</span>
          <span>{stats.chars}文字</span>
          {languageLabel && <span>{languageLabel}</span>}
        </span>
        <span className="spacer" />
        {/* キーマクロのキーの案内 (spec 01 D23)。記録中は終了のキーと赤い「記録中」 */}
        <span className={`macro-hint${macroRecording ? ' recording' : ''}`} role="status" aria-label="キーマクロ">
          {macroRecording ? (
            <>
              <span>マクロ終了</span>
              <kbd>Shift+F1</kbd>
              <span className="macro-rec">記録中</span>
            </>
          ) : (
            <>
              <span>マクロ開始</span>
              <kbd>Shift+F1</kbd>
              <span>マクロ実行</span>
              <kbd>Shift+F2</kbd>
            </>
          )}
        </span>
        {mcp && (
          <button className={`mcp-badge ${mcp.state}`} onClick={() => setShowMcp(true)} title={mcpTitle(mcp)}>
            ● MCP
          </button>
        )}
        {message && <span className={`message${message.error ? ' error' : ''}`}>{message.text}</span>}
      </footer>
      {showMcp && mcp && (
        <Suspense fallback={null}>
          <McpSettings status={mcp} onStatus={setMcp} onClose={() => setShowMcp(false)} />
        </Suspense>
      )}
      {showArchives && (
        <Suspense fallback={null}>
          <ArchiveList onRestore={restoreFromList} onClose={() => setShowArchives(false)} />
        </Suspense>
      )}
      {askRepeat && (
        <MacroRepeat
          onPlay={(times) => {
            setAskRepeat(false);
            if (hostRef.current?.playMacro(times)) say(`キー操作を ${times} 回再生しました`);
          }}
          onCancel={() => {
            setAskRepeat(false);
            hostRef.current?.focus();
          }}
        />
      )}
      {confirmClear && (
        <ConfirmDialog
          title="すべてのメモを消す"
          body="すべてのメモを消します。この操作は取り消せません。"
          confirmLabel="全部消す"
          onConfirm={() => void clearAll()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
