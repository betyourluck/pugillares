// CodeMirror 6 の持ち主。React の外に置く — 本文を React の state に入れず、1 打鍵ごとに描き直さないため (spec 01 P1 設計)。
//
// - EditorView は 1 つ。メモごとの EditorState を持ち、タブの切り替えで差し替える (元に戻す履歴が残る — 棚卸し #20)
// - 保存は打鍵が止まって 300 ms 後にまとめて呼ぶ。切り替え・窓を閉じる・窓が隠れるときは flush (棚卸し #21)
// - 言語の色分けは後から読み、読めたら差し込む
import { Compartment, EditorSelection, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, selectAll } from '@codemirror/commands';
import { taskChange } from '../preview/tasks';
import {
  HighlightStyle,
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, searchKeymap, searchPanelOpen } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { tags } from '@lezer/highlight';
import type { Language, Note, ReplaceAnswer, Saved } from '../lib/types';
import { regexReplace } from './replace';
import { cssFontFamily, type Theme } from '../lib/prefs';
import { boxSelection, boxState } from './box';
import type { EditorAction, EditorMenuState } from '../ui/EditorMenu';
import { platform } from '../lib/platform';
import { KeyMacro, type MacroInfo } from './macro';
import { loadLanguage } from './languages';
import { phrasesExtension } from './phrases';
import { subscribeLanguage } from '../i18n';
import { LINE_PAD_LEFT, rulerExtension } from './ruler';
import { whitespaceExtension } from './whitespace';
import { t } from '../i18n';

export const SAVE_DELAY_MS = 300;
const TEXT_LISTENER_DELAY_MS = 150;

export interface Stats {
  line: number;
  col: number;
  lines: number;
  chars: number;
}

export interface EditorSettings {
  theme: Theme;
  fontSize: number;
  /** 書体。空なら既定の並び (spec 01 D25) */
  fontFamily: string;
  ruler: boolean;
  /** 行番号を出すか (spec 01 D38) */
  lineNumbers: boolean;
  /** 空白と改行の印を出すか (spec 01 D38) */
  whitespace: boolean;
}

export interface HostCallbacks {
  onSaved(id: string, saved: Saved): void;
  onSaveError(id: string, error: unknown): void;
  onStats(stats: Stats): void;
  /** Ctrl+ホイール。+1 で大きく、-1 で小さく */
  onZoom(step: 1 | -1): void;
  /** キーマクロの記録の状態が変わった (spec 01 D23) */
  onMacro(info: MacroInfo): void;
  /** 状態欄に出す知らせ (キーマクロから) */
  onMessage(text: string, error: boolean): void;
  /** Ctrl+Shift+F2: 繰り返しの回数を聞く */
  onMacroRepeat(): void;
  /** エディタを右クリックした (spec 01 D33)。画面がメニューを出す */
  onContextMenu(x: number, y: number): void;
}

type SqlFormatModule = typeof import('./sqlformat');

const PASTE_KEY = platform === 'mac' ? '⌘V' : 'Ctrl+V';

/** 本物のクリップボードの出来事を作れるか (jsdom では作れない) */
const clipboardEvents = (): boolean => typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined';

/**
 * コピー・切り取りをキーで打ったときと同じ受け口 (BOX 選択 D22 を含む) に通し、写す文字を返す。
 * 出来事を作れないときは選んだ所をそのまま写す
 */
function clipboardOut(view: EditorView, kind: 'copy' | 'cut'): string {
  if (clipboardEvents()) {
    const data = new DataTransfer();
    view.contentDOM.dispatchEvent(new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  }
  const s = view.state;
  const text = s.selection.ranges.filter((r) => !r.empty).map((r) => s.sliceDoc(r.from, r.to)).join(s.lineBreak);
  if (kind === 'cut' && text && !s.readOnly) view.dispatch(s.update(s.replaceSelection(''), { userEvent: 'delete.cut', scrollIntoView: true }));
  return text;
}

/** 貼り付けをキーで打ったときと同じ受け口に通す */
function clipboardIn(view: EditorView, text: string): void {
  if (clipboardEvents()) {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return;
  }
  view.dispatch(view.state.update(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true }));
}

export type SaveFn = (id: string, content: string) => Promise<Saved>;

const baseTheme = EditorView.theme({
  '&': { height: '100%' },
  '.cm-scroller': { overflow: 'auto' },
  '.cm-content': { padding: '12px 0 16px' },
  '.cm-line': { padding: `0 2px 0 ${LINE_PAD_LEFT}px` },
  '&.cm-focused': { outline: 'none' },
});

const darkSurface = EditorView.theme(
  {
    '&': { backgroundColor: 'var(--bg-primary)' },
    '.cm-gutters': { backgroundColor: 'var(--bg-primary)', borderRight: '1px solid var(--border-subtle)' },
    '.cm-panels': { backgroundColor: 'var(--bg-secondary)' },
    '.cm-activeLine': { backgroundColor: 'var(--line-active)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--line-active)' },
  },
  { dark: true },
);

const lightSurface = EditorView.theme({
  '&': { backgroundColor: 'var(--bg-primary)', color: 'var(--text-main)' },
  '.cm-gutters': { backgroundColor: 'var(--bg-primary)', borderRight: '1px solid var(--border-subtle)', color: 'var(--text-dim)' },
  '.cm-activeLine': { backgroundColor: 'var(--line-active)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--line-active)', color: 'var(--text-muted)' },
  '.cm-panels': { backgroundColor: 'var(--bg-secondary)', color: 'var(--text-main)' },
});

/** 見出しに下線を引かず、インラインのコードに地の色を敷く (spec 01 D21)。色は画面の変数から */
const marks = HighlightStyle.define([
  { tag: tags.heading, fontWeight: 'bold', textDecoration: 'none', color: 'var(--md-heading)' },
  { tag: tags.monospace, backgroundColor: 'var(--code-bg)', borderRadius: '4px' },
]);

function themeExtension(theme: Theme): Extension {
  // 地の色は画面の他の部分に揃える。oneDark の地の色より強くする
  return theme === 'dark'
    ? [oneDark, Prec.highest(darkSurface), Prec.highest(syntaxHighlighting(marks))]
    : [syntaxHighlighting(defaultHighlightStyle, { fallback: true }), Prec.highest(lightSurface), Prec.highest(syntaxHighlighting(marks))];
}

function fontExtension(px: number, family: string): Extension {
  return EditorView.theme({
    '&': { fontSize: `${px}px` },
    '.cm-scroller': { lineHeight: '1.57', fontFamily: cssFontFamily(family) },
  });
}

function statsOf(state: EditorState): Stats {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return { line: line.number, col: head - line.from + 1, lines: state.doc.lines, chars: state.doc.length };
}

export class EditorHost {
  private readonly view: EditorView;
  private readonly states = new Map<string, EditorState>();
  private readonly languages = new Map<string, Language>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private queue: Promise<void> = Promise.resolve();
  private activeId: string | null = null;
  private settings: EditorSettings;
  private textListener: ((text: string) => void) | null = null;
  private textTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly themeC = new Compartment();
  private readonly fontC = new Compartment();
  private readonly rulerC = new Compartment();
  private readonly lineNumbersC = new Compartment();
  private readonly whitespaceC = new Compartment();
  private readonly langC = new Compartment();
  /** CodeMirror の文言 (検索の欄など) — 表示の言語 (spec 06 D8) */
  private readonly phrasesC = new Compartment();
  private readonly unsubscribeLanguage: () => void;
  private readonly macro: KeyMacro;
  /** SQL の整形の部品。初めて整形したときに読む (spec 01 D33 — 起動の道筋に入れない) */
  private sqlFormat: SqlFormatModule | null = null;

  constructor(
    private readonly parent: HTMLElement,
    settings: EditorSettings,
    private readonly cb: HostCallbacks,
    private readonly save: SaveFn,
  ) {
    this.settings = { ...settings };
    this.macro = new KeyMacro({
      onChange: (info) => cb.onMacro(info),
      onMessage: (text, error) => cb.onMessage(text, error),
      onRepeatRequest: () => cb.onMacroRepeat(),
    });
    this.view = new EditorView({ parent, state: this.createState('') });
    parent.addEventListener('wheel', this.onWheel, { passive: false });
    // 本文と行番号の所だけ (検索の欄は入力の既定のメニューのまま)
    this.view.scrollDOM.addEventListener('contextmenu', this.onContextMenu);
    this.unsubscribeLanguage = subscribeLanguage(this.onUiLanguage);
  }

  destroy(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.textTimer) clearTimeout(this.textTimer);
    this.parent.removeEventListener('wheel', this.onWheel);
    this.view.scrollDOM.removeEventListener('contextmenu', this.onContextMenu);
    this.unsubscribeLanguage();
    this.view.destroy();
  }

  focus(): void {
    this.view.focus();
  }

  /** キーマクロを times 回再生する (spec 01 D23)。Ctrl+Shift+F2 で回数を聞いた後に呼ぶ */
  playMacro(times: number): boolean {
    this.view.focus();
    return this.macro.play(this.view, times);
  }

  get active(): string | null {
    return this.activeId;
  }

  /** メモを開く (初めてなら本文から状態を作る)。開いていたメモの状態は取っておく */
  open(note: Note): void {
    if (this.activeId === note.id) return;
    if (this.activeId) {
      this.states.set(this.activeId, this.view.state);
      this.flush(this.activeId);
    }
    const state = this.stateOf(note);
    this.activeId = note.id;
    this.view.setState(state);
    // 取っておいた状態は古い設定のままなので、今の設定に揃える
    this.view.dispatch({
      effects: [
        this.themeC.reconfigure(themeExtension(this.settings.theme)),
        this.fontC.reconfigure(fontExtension(this.settings.fontSize, this.settings.fontFamily)),
        this.rulerC.reconfigure(this.settings.ruler ? rulerExtension() : []),
        this.lineNumbersC.reconfigure(this.settings.lineNumbers ? lineNumbers() : []),
        this.whitespaceC.reconfigure(this.settings.whitespace ? whitespaceExtension() : []),
        this.phrasesC.reconfigure(phrasesExtension()),
      ],
    });
    this.cb.onStats(statsOf(this.view.state));
    this.emitText(true);
  }

  /** 初めてなら本文から状態を作って取っておく */
  private stateOf(note: Note): EditorState {
    let state = this.states.get(note.id);
    if (!state) {
      // フォームのタブ (spec 04 D1) は Schema を見せるだけ、宛先付きタブ (spec 07 D4) は作った時から凍結。どちらも書き換えさせない
      state = this.createState(note.content, !!note.form || !!note.addressed);
      this.states.set(note.id, state);
      this.languages.set(note.id, note.language);
      void this.applyLanguage(note.id, note.language);
    }
    return state;
  }

  /**
   * AI の置き換え (spec 03 D9)。今の本文 (打ちかけを含む) に当て、1 つの取り消しのまとまりにして保存の道に載せる。
   * 開いていないタブにも入る (取っておいた状態に足す — 開いて Ctrl+Z で戻る)
   */
  replaceIn(note: Note, pattern: string, replacement: string, flags: string): ReplaceAnswer {
    const active = note.id === this.activeId;
    const state = active ? this.view.state : this.stateOf(note);
    if (state.readOnly) return { error: { code: 'invalid_argument', message: note.addressed ? 'addressed tabs cannot be modified' : 'form tabs cannot be modified' } };
    const r = regexReplace(state.doc.toString(), pattern, replacement, flags);
    if ('error' in r) return r;
    if (r.change) {
      const spec = { changes: r.change, userEvent: 'input.replace', annotations: isolateHistory.of('full') };
      if (active) {
        this.view.dispatch(spec); // 保存とプレビューは updateListener が拾う
      } else {
        this.states.set(note.id, state.update(spec).state);
        this.schedule(note.id);
      }
    }
    return { replaced: r.count };
  }

  /** いまの本文 (開いていなければ取っておいた状態から) */
  textOf(id: string): string | undefined {
    if (id === this.activeId) return this.view.state.doc.toString();
    return this.states.get(id)?.doc.toString();
  }

  setLanguage(id: string, lang: Language): void {
    this.languages.set(id, lang);
    void this.applyLanguage(id, lang);
  }

  setTheme(theme: Theme): void {
    this.settings.theme = theme;
    this.view.dispatch({ effects: this.themeC.reconfigure(themeExtension(theme)) });
  }

  setFont(px: number, family: string): void {
    if (this.settings.fontSize === px && this.settings.fontFamily === family) return;
    this.settings.fontSize = px;
    this.settings.fontFamily = family;
    this.view.dispatch({ effects: this.fontC.reconfigure(fontExtension(px, family)) });
  }

  setRuler(on: boolean): void {
    this.settings.ruler = on;
    this.view.dispatch({ effects: this.rulerC.reconfigure(on ? rulerExtension() : []) });
  }

  /** 行番号の列を出す・消す (spec 01 D38)。折りたたみの印の列は残す */
  setLineNumbers(on: boolean): void {
    if (this.settings.lineNumbers === on) return;
    this.settings.lineNumbers = on;
    this.view.dispatch({ effects: this.lineNumbersC.reconfigure(on ? lineNumbers() : []) });
  }

  /** 空白と改行の印を出す・消す (spec 01 D38) */
  setWhitespace(on: boolean): void {
    if (this.settings.whitespace === on) return;
    this.settings.whitespace = on;
    this.view.dispatch({ effects: this.whitespaceC.reconfigure(on ? whitespaceExtension() : []) });
  }

  /** 検索の欄を開け閉めする (タイトルバーの検索 — spec 01 D21。Ctrl+F と同じ欄) */
  toggleSearch(): void {
    if (searchPanelOpen(this.view.state)) {
      closeSearchPanel(this.view);
      this.view.focus();
    } else {
      openSearchPanel(this.view);
    }
  }

  /** プレビューの n 番目の TODO を押した: 本文の [ ] と [x] を入れ替える。取り消し 1 回で戻る (spec 01 D30) */
  toggleTask(n: number): void {
    const change = taskChange(this.view.state.doc.toString(), n);
    if (!change || this.view.state.readOnly) return;
    this.view.dispatch({ changes: change, userEvent: 'input', annotations: isolateHistory.of('full') });
  }

  /** 右クリックした時の様子 (メニューの灰色を決める — spec 01 D33) */
  menuState(): EditorMenuState {
    const s = this.view.state;
    return {
      selection: s.selection.ranges.some((r) => !r.empty) || !!boxState(s),
      readOnly: s.readOnly,
      sql: this.activeLanguage() === 'sql',
    };
  }

  /** エディタのメニューの項目 (spec 01 D33)。キーマクロには記録しない */
  async menuAction(action: EditorAction): Promise<void> {
    const view = this.view;
    view.focus();
    switch (action) {
      case 'selectAll':
        selectAll(view);
        return;
      case 'formatSql':
        return this.formatSql();
      case 'copy':
      case 'cut': {
        const text = this.macro.unrecorded(() => clipboardOut(view, action));
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          this.cb.onMessage(t('editor.clipboardWriteFailed'), true);
        }
        return;
      }
      case 'paste': {
        if (view.state.readOnly) return;
        let text: string;
        try {
          text = await navigator.clipboard.readText();
        } catch {
          this.cb.onMessage(t('editor.pasteFailed', { key: PASTE_KEY }), true);
          return;
        }
        if (text) this.macro.unrecorded(() => clipboardIn(view, text));
        return;
      }
    }
  }

  /**
   * SQL を整形する (spec 01 D33)。選んでいればその所、選んでいなければ全文。取り消し 1 回で戻る。
   * 読めない SQL は本文を変えずに状態欄へ知らせる
   */
  async formatSql(): Promise<void> {
    const id = this.activeId;
    if (!id || this.activeLanguage() !== 'sql' || this.view.state.readOnly) return;
    if (!this.sqlFormat) {
      try {
        this.sqlFormat = await import('./sqlformat');
      } catch (e) {
        this.cb.onMessage(t('editor.sqlLoadFailed', { reason: e instanceof Error ? e.message : String(e) }), true);
        return;
      }
      if (this.activeId !== id) return; // 読んでいる間にタブが変わった
    }
    const state = this.view.state;
    const { from, to } = state.selection.main;
    const r = this.sqlFormat.formatSqlRange(state.doc.toString(), from, to);
    if ('error' in r) {
      this.cb.onMessage(t('editor.sqlFormatFailed', { reason: r.error }), true);
      return;
    }
    if (!r.change) return;
    this.view.dispatch({
      changes: r.change,
      selection: r.selection ? EditorSelection.single(r.selection.anchor, r.selection.head) : undefined,
      userEvent: 'input.format',
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
  }

  /** プレビュー用に本文を受け取る (少し間引く)。null で止める */
  setTextListener(fn: ((text: string) => void) | null): void {
    this.textListener = fn;
    this.emitText(true);
  }

  /** メモを忘れる (閉じた・期限切れ・アーカイブ)。書きかけの保存も捨てる */
  forget(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
    this.states.delete(id);
    this.languages.delete(id);
    if (this.activeId === id) this.activeId = null;
  }

  /** 書きかけの保存をすぐ呼ぶ */
  flush(id: string): Promise<void> {
    const t = this.timers.get(id);
    if (!t) return this.queue;
    clearTimeout(t);
    this.timers.delete(id);
    const text = this.textOf(id);
    if (text === undefined) return this.queue;
    // 保存は 1 本の列に並べる (同じメモの古い本文が新しい本文を追い越さないため)
    this.queue = this.queue.then(() =>
      this.save(id, text).then(
        (r) => this.cb.onSaved(id, r),
        (e) => this.cb.onSaveError(id, e),
      ),
    );
    return this.queue;
  }

  flushAll(): Promise<void> {
    for (const id of [...this.timers.keys()]) void this.flush(id);
    return this.queue;
  }

  // --- 内側 ---

  private createState(doc: string, readOnly = false): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        EditorState.readOnly.of(readOnly),
        this.lineNumbersC.of(this.settings.lineNumbers ? lineNumbers() : []),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        // 矩形選択は秀丸に合わせた自前の BOX 選択 (spec 01 D22)。Alt を押すと十字の形 (Alt＋ドラッグの合図)
        boxSelection(),
        crosshairCursor(),
        // 秀丸のキーマクロ (spec 01 D23)。記録は host が 1 つ持ち、タブをまたぐ
        this.macro.extension(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        // SQL の整形 (spec 01 D33)。SQL のタブでだけ効き、ほかでは素通り
        keymap.of([{ key: 'Shift-Alt-f', run: () => this.activeLanguage() === 'sql' && (void this.formatSql(), true) }]),
        // 補完 (@codemirror/autocomplete) は入れない — IME の確定で補完が走る罠 (Kataribe #102)
        keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
        EditorView.lineWrapping,
        baseTheme,
        this.themeC.of(themeExtension(this.settings.theme)),
        this.fontC.of(fontExtension(this.settings.fontSize, this.settings.fontFamily)),
        this.rulerC.of(this.settings.ruler ? rulerExtension() : []),
        this.whitespaceC.of(this.settings.whitespace ? whitespaceExtension() : []),
        this.langC.of([]),
        this.phrasesC.of(phrasesExtension()),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && this.activeId) {
            this.schedule(this.activeId);
            this.emitText(false);
          }
          if (u.docChanged || u.selectionSet) this.cb.onStats(statsOf(u.state));
        }),
      ],
    });
  }

  private schedule(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.set(
      id,
      setTimeout(() => void this.flush(id), SAVE_DELAY_MS),
    );
  }

  private async applyLanguage(id: string, lang: Language): Promise<void> {
    const ext = await loadLanguage(lang);
    if (this.languages.get(id) !== lang) return; // 読んでいる間に変わった・閉じた
    const effects = this.langC.reconfigure(ext);
    if (id === this.activeId) {
      this.view.dispatch({ effects });
    } else {
      const s = this.states.get(id);
      if (s) this.states.set(id, s.update({ effects }).state);
    }
  }

  private activeLanguage(): Language | undefined {
    return this.activeId ? this.languages.get(this.activeId) : undefined;
  }

  private emitText(now: boolean): void {
    const fn = this.textListener;
    if (!fn) return;
    if (this.textTimer) clearTimeout(this.textTimer);
    const run = () => {
      this.textTimer = null;
      if (this.activeId) fn(this.view.state.doc.toString());
    };
    if (now) run();
    else this.textTimer = setTimeout(run, TEXT_LISTENER_DELAY_MS);
  }

  /**
   * 表示の言語が変わった。CodeMirror は開いている検索の欄を描き直さないので、開いていれば閉じて開き直す
   * (打ちかけの語は検索の状態に残っている)。開き直すと欄に入力が移るので、元の所へ返す (設定画面で切り替えたとき)
   */
  private readonly onUiLanguage = () => {
    this.view.dispatch({ effects: this.phrasesC.reconfigure(phrasesExtension()) });
    if (!searchPanelOpen(this.view.state)) return;
    const focused = document.activeElement;
    closeSearchPanel(this.view);
    openSearchPanel(this.view);
    if (focused instanceof HTMLElement && !this.view.dom.contains(focused)) focused.focus();
  };

  private readonly onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    this.cb.onContextMenu(e.clientX, e.clientY);
  };

  private readonly onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    this.cb.onZoom(e.deltaY < 0 ? 1 : -1);
  };
}
