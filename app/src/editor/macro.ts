// 秀丸のキーマクロ (spec 01 D23): Shift+F1 で記録の始め・終わり、Shift+F2 で再生、Ctrl+Shift+F2 で回数を聞いて繰り返す。
//
// - 記録するのは「エディタのキー割り当てに当たったキー」「打った字 (IME は確定した文字列)」「コピー・切り取り・貼り付け」。
//   アプリのキー (Ctrl+S など) はキー割り当てに無いので記録されない。マウスは記録しない (秀丸と同じ)
// - 再生はキーをもう一度キー割り当てに通し、字は入力の受け口に通す (BOX 選択中の入力も同じに出る — D22)
// - 再生のあいだは取り消しの記録に積まず、終わってから全部を 1 つの変更として積み直す (取り消し 1 回で戻る)
// - 記録は EditorHost が 1 つ持ち、タブをまたいで使える。アプリを閉じるまで覚える (保存しない)
import { ChangeSet, EditorState, Prec, Transaction, type EditorSelection, type Extension, type Text } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { t } from '../i18n';

export type MacroStep =
  | { kind: 'key'; key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'copy' }
  | { kind: 'cut' }
  | { kind: 'paste'; text: string };

export interface MacroInfo {
  recording: boolean;
  steps: number;
}

export interface MacroEvents {
  onChange(info: MacroInfo): void;
  onMessage(text: string, error: boolean): void;
  /** Ctrl+Shift+F2: 回数を聞いて繰り返す (聞くのは画面の側) */
  onRepeatRequest(): void;
}

/** 繰り返しの上限 (打ち間違いで固まらないように) */
export const MAX_REPEAT = 9999;

/** IME の確定の直後に、同じ字が入力の受け口を通ることがある。その間は二重に記録しない */
const COMPOSITION_ECHO_MS = 100;

function isMacroKey(e: KeyboardEvent): boolean {
  return e.shiftKey && (e.key === 'F1' || e.key === 'F2');
}

/** 取り消し・やり直しのキー (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Ctrl+U / Alt+U。Mac は Cmd) */
function isUndoKey(e: KeyboardEvent): boolean {
  const k = e.key.toLowerCase();
  return ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y' || k === 'u')) || (e.altKey && !e.ctrlKey && k === 'u');
}

function isModifierOnly(e: KeyboardEvent): boolean {
  return e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta';
}

export class KeyMacro {
  private rec = false;
  private list: MacroStep[] = [];
  private playing = false;
  /** メニューの操作の間は記録しない (spec 01 D33 — マウスを記録しないのと同じ) */
  private quiet = false;
  private composed: ChangeSet | null = null;
  private compEndAt = 0;
  private compText: string | null = null;

  constructor(private readonly events: MacroEvents) {}

  get recording(): boolean {
    return this.rec;
  }

  get steps(): readonly MacroStep[] {
    return this.list;
  }

  /** 記録を始める・終える */
  toggle(_view: EditorView): void {
    if (this.playing) return;
    if (!this.rec) {
      this.rec = true;
      this.list = [];
      this.changed();
    } else {
      this.rec = false;
      this.changed();
      this.events.onMessage(t('macro.recorded', { count: this.list.length }), false);
    }
  }

  /** 記録したキー操作を times 回再生する。全部で取り消し 1 回分 */
  play(view: EditorView, times: number): boolean {
    if (this.playing) return false;
    if (this.rec) {
      this.events.onMessage(t('macro.busyRecording'), true);
      return false;
    }
    if (this.list.length === 0) {
      this.events.onMessage(t('macro.nothing'), true);
      return false;
    }
    if (view.state.readOnly) return false;
    const n = Math.max(1, Math.min(MAX_REPEAT, Math.floor(times)));
    const startDoc: Text = view.state.doc;
    const startSel: EditorSelection = view.state.selection;
    let clip: string | null = null;
    this.playing = true;
    this.composed = ChangeSet.empty(startDoc.length);
    try {
      for (let i = 0; i < n; i++) {
        for (const step of this.list) clip = this.run(view, step, clip);
      }
    } finally {
      this.playing = false;
    }
    const changes = this.composed;
    this.composed = null;
    if (!changes.empty) {
      // 再生の変更を一度戻し、1 つの変更として積み直す (取り消しの記録に 1 回分として残る)
      const endSel = view.state.selection;
      view.dispatch({ changes: changes.invert(startDoc), selection: startSel, annotations: Transaction.addToHistory.of(false) });
      view.dispatch({ changes, selection: endSel, userEvent: 'input.macro', scrollIntoView: true });
    } else {
      view.dispatch({ scrollIntoView: true });
    }
    // 再生の中でコピー・切り取りしたものは、最後にクリップボードへ写す (秀丸と同じに、後で貼れる)
    if (clip !== null) void navigator.clipboard?.writeText(clip).catch(() => {});
    return true;
  }

  /** fn の間に起きたコピー・切り取り・貼り付けを記録しない (エディタのメニュー — spec 01 D33) */
  unrecorded<T>(fn: () => T): T {
    this.quiet = true;
    try {
      return fn();
    } finally {
      this.quiet = false;
    }
  }

  extension(): Extension {
    return [
      Prec.highest(
        keymap.of([
          { key: 'Shift-F1', run: (v) => (this.toggle(v), true) },
          { key: 'Shift-F2', run: (v) => (this.play(v, 1), true) },
          { key: 'Mod-Shift-F2', run: () => (this.events.onRepeatRequest(), true) },
        ]),
      ),
      Prec.highest(
        EditorView.domEventHandlers({
          keydown: (e, view) => this.onKeyDown(e, view),
        }),
      ),
      Prec.highest(
        EditorView.inputHandler.of((view, _from, _to, text) => {
          this.onText(view, text);
          return false;
        }),
      ),
      EditorView.domEventObservers({
        compositionend: (e) => {
          if (!this.rec || this.playing || !e.data) return;
          this.push({ kind: 'text', text: e.data });
          this.compEndAt = Date.now();
          this.compText = e.data;
        },
        copy: () => {
          if (this.rec && !this.playing && !this.quiet) this.push({ kind: 'copy' });
        },
        cut: () => {
          if (this.rec && !this.playing && !this.quiet) this.push({ kind: 'cut' });
        },
        paste: (e) => {
          if (this.rec && !this.playing && !this.quiet) this.push({ kind: 'paste', text: e.clipboardData?.getData('text/plain') ?? '' });
        },
      }),
      // 再生のあいだの変更は取り消しの記録に積まない (終わってから 1 つにまとめて積む)
      EditorState.transactionExtender.of(() => (this.playing ? { annotations: Transaction.addToHistory.of(false) } : null)),
      EditorView.updateListener.of((u) => {
        if (!this.playing || !this.composed) return;
        for (const tr of u.transactions) if (!tr.changes.empty) this.composed = this.composed.compose(tr.changes);
      }),
    ];
  }

  // --- 内側 ---

  private onKeyDown(e: KeyboardEvent, view: EditorView): boolean {
    if (!this.rec || this.playing || isMacroKey(e) || isModifierOnly(e)) return false;
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.key === 'Process') return false;
    if (isUndoKey(e)) {
      this.events.onMessage(t('macro.noUndo'), true);
      return true;
    }
    // キー割り当てに通して、当たったものだけ記録する (アプリのキー・ふつうの字は当たらない)
    if (!runScopeHandlers(view, e, 'editor')) return false;
    const { key, code, ctrlKey, shiftKey, altKey, metaKey } = e;
    this.push({ kind: 'key', key, code, ctrlKey, shiftKey, altKey, metaKey });
    return true;
  }

  private onText(view: EditorView, text: string): void {
    if (!this.rec || this.playing || view.composing || view.compositionStarted) return;
    if (this.compText !== null && text === this.compText && Date.now() - this.compEndAt < COMPOSITION_ECHO_MS) {
      this.compText = null;
      return;
    }
    this.push({ kind: 'text', text });
  }

  private run(view: EditorView, step: MacroStep, clip: string | null): string | null {
    switch (step.kind) {
      case 'key': {
        const { key, code, ctrlKey, shiftKey, altKey, metaKey } = step;
        runScopeHandlers(view, new KeyboardEvent('keydown', { key, code, ctrlKey, shiftKey, altKey, metaKey, cancelable: true }), 'editor');
        return clip;
      }
      case 'text': {
        const { from, to } = view.state.selection.main;
        const text = step.text;
        const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' });
        if (!view.state.facet(EditorView.inputHandler).some((h) => h(view, from, to, text, insert))) view.dispatch(insert());
        return clip;
      }
      case 'copy':
      case 'cut': {
        if (typeof DataTransfer === 'undefined') return clip;
        const data = new DataTransfer();
        view.contentDOM.dispatchEvent(new ClipboardEvent(step.kind, { clipboardData: data, bubbles: true, cancelable: true }));
        return data.getData('text/plain');
      }
      case 'paste': {
        if (typeof DataTransfer === 'undefined') return clip;
        const data = new DataTransfer();
        data.setData('text/plain', clip ?? step.text);
        view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        return clip;
      }
    }
  }

  private push(step: MacroStep): void {
    this.list.push(step);
    this.changed();
  }

  private changed(): void {
    this.events.onChange({ recording: this.rec, steps: this.list.length });
  }
}
