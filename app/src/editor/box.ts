// 秀丸に合わせた BOX 選択 (spec 01 D22)。CodeMirror の rectangularSelection の代わり。
//
// - 形は画面の x 座標の長方形。見た目の 1 段ずつ (折り返した行は段ごと)、左右の辺の x に一番近い文字の境目を取る。
//   字の数で数えないので、全角・タブ・折り返しが混ざっても見た目どおりの四角になる
// - 選択は段ごとの範囲 (複数選択) で持ち、BOX であることと各段の寸法を StateField に覚える。ほかの選択に変わると忘れる
// - 打つと左の辺に幅ゼロのカーソルを並べてから入れる (秀丸の既定「自動的に複数選択に変換(幅ゼロ)」)。行末より右の段は空白で埋める
// - このアプリの中で BOX からコピーしたものは、ふつうに貼れば BOX 貼り付けになる
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type ChangeSpec,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView, RectangleMarker, keymap, layer, type Command } from '@codemirror/view';
import { platform as currentPlatform, type Platform } from '../lib/platform';
import { LINE_PAD_LEFT } from './ruler';

/** BOX の角。x は本文の左端から、y は文書の上端からの px */
export interface BoxPoint {
  x: number;
  y: number;
}
export interface Box {
  anchor: BoxPoint;
  head: BoxPoint;
}
/** 1 段ぶんの選択。pad は左の辺が行末より右にあるとき、埋める空白の数。top / bottom は段の縦の位置 (文書の上端から) */
export interface Pick {
  from: number;
  to: number;
  pad: number;
  top: number;
  bottom: number;
}
interface BoxValue {
  box: Box;
  picks: Pick[];
}

// --- 決まり (寸法に依らない部分) ---

/** 行末 (eolX) より右にある辺 (x) までの空白の数。字の幅 (cw) で割って丸める */
export function padCount(eolX: number, x: number, cw: number): number {
  if (cw <= 0) return 0;
  return Math.max(0, Math.round((x - eolX) / cw));
}

/** BOX を始める押し方: Alt か Ctrl を押した左ボタン。Mac は Option か Cmd (spec 01 D22) */
export function isBoxGesture(
  e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; button: number },
  p: Platform = currentPlatform,
): boolean {
  if (e.button !== 0) return false;
  return e.altKey || (p === 'mac' ? e.metaKey : e.ctrlKey);
}

const setBox = StateEffect.define<BoxValue | null>();

const boxField = StateField.define<BoxValue | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBox)) return e.value;
    // 本文が変わった・ほかの選択に変わったら、もう BOX ではない
    if (tr.docChanged || tr.selection) return null;
    return value;
  },
});

export function boxState(state: EditorState): BoxValue | null {
  return state.field(boxField, false) ?? null;
}

/** BOX から写す文字列。段ごとに改行でつなぐ (行末より右の段は空の行) */
export function boxText(state: EditorState): string {
  const v = boxState(state);
  if (!v) return '';
  return v.picks.map((p) => state.sliceDoc(p.from, p.to)).join('\n');
}

/** 測った段で BOX を選ぶ */
export function applyBox(view: EditorView, box: Box, picks: Pick[]): void {
  if (!picks.length) return;
  const ranges = picks.map((p) => EditorSelection.range(p.from, p.to));
  const main = box.head.y >= box.anchor.y ? ranges.length - 1 : 0;
  view.dispatch({
    selection: EditorSelection.create(ranges, main),
    effects: setBox.of({ box, picks }),
    userEvent: 'select.pointer',
  });
}

/** 左の辺に幅ゼロのカーソルを並べる。行末より右の段は空白で埋める (打つ・1 行の貼り付けの前に) */
export function toLeftEdges(state: EditorState, picks: Pick[]): TransactionSpec {
  const changes = state.changes(picks.filter((p) => p.pad > 0).map((p) => ({ from: p.from, insert: ' '.repeat(p.pad) })));
  const cursors = picks.map((p) => EditorSelection.cursor(changes.mapPos(p.from, 1)));
  return { changes, selection: EditorSelection.create(cursors, cursors.length - 1), effects: setBox.of(null), userEvent: 'input' };
}

/** BOX の中の字だけを消し、左の辺にカーソルを残す */
export function deleteInBox(state: EditorState, picks: Pick[]): TransactionSpec {
  const changes = state.changes(picks.filter((p) => p.to > p.from).map((p) => ({ from: p.from, to: p.to })));
  const cursors = picks.map((p) => EditorSelection.cursor(changes.mapPos(p.from, -1)));
  return { changes, selection: EditorSelection.create(cursors, cursors.length - 1), effects: setBox.of(null), userEvent: 'delete' };
}

/**
 * BOX 貼り付け。startLine から下の行へ 1 行ずつ、place が返す位置に入れる (pad は埋める空白)。
 * 文末より下の行は行を足し、newPad 個の空白の後ろに入れる
 */
export function boxPasteSpec(
  state: EditorState,
  startLine: number,
  lines: string[],
  place: (lineNo: number) => { pos: number; pad: number } | null,
  newPad: number,
): TransactionSpec {
  const specs: ChangeSpec[] = [];
  let tail = '';
  let first: number | null = null;
  lines.forEach((text, i) => {
    const lineNo = startLine + i;
    const at = lineNo <= state.doc.lines ? place(lineNo) : null;
    if (at) {
      if (first === null) first = at.pos;
      if (text) specs.push({ from: at.pos, insert: ' '.repeat(at.pad) + text });
    } else {
      tail += '\n' + (text ? ' '.repeat(newPad) + text : '');
    }
  });
  if (tail) specs.push({ from: state.doc.length, insert: tail });
  const changes = state.changes(specs);
  const head = first === null ? changes.newLength : changes.mapPos(first, 1);
  return { changes, selection: EditorSelection.cursor(head), userEvent: 'input.paste', scrollIntoView: true };
}

// --- 寸法を測る部分 (画面が要る。jsdom では測れないので実物で見る) ---

function contentLeft(view: EditorView): number {
  return view.contentDOM.getBoundingClientRect().left;
}

/** 画面の座標を BOX の座標へ。x は字の幅の目盛りに寄せる (左右の辺が字の境目に乗るように) */
function toBoxPoint(view: EditorView, clientX: number, clientY: number): BoxPoint {
  const cw = view.defaultCharacterWidth;
  const raw = Math.max(LINE_PAD_LEFT, clientX - contentLeft(view));
  return { x: LINE_PAD_LEFT + Math.round((raw - LINE_PAD_LEFT) / cw) * cw, y: Math.max(0, clientY - view.documentTop) };
}

/** BOX に掛かる見た目の段を順に測る */
function measure(view: EditorView, box: Box): Pick[] {
  const left = Math.min(box.anchor.x, box.head.x);
  const right = Math.max(box.anchor.x, box.head.x);
  const y1 = Math.min(box.anchor.y, box.head.y);
  const y2 = Math.max(box.anchor.y, box.head.y);
  const cl = contentLeft(view);
  const top0 = view.documentTop;
  const cw = view.defaultCharacterWidth;
  const lh = view.defaultLineHeight;
  const doc = view.state.doc;
  const picks: Pick[] = [];
  let block = view.lineBlockAtHeight(y1);
  for (;;) {
    const rows = Math.max(1, Math.round(block.height / lh));
    const rh = block.height / rows;
    for (let k = 0; k < rows; k++) {
      const top = block.top + k * rh;
      const bottom = top + rh;
      if (bottom <= y1 || top > y2) continue;
      const y = top0 + top + rh / 2;
      const lp = view.posAtCoords({ x: cl + left, y }, false);
      const rp = view.posAtCoords({ x: cl + right, y }, false);
      const from = Math.min(lp, rp);
      const to = Math.max(lp, rp);
      let pad = 0;
      // 行の最後の段で、左の辺が行末より右なら空白で埋める
      const line = doc.lineAt(from);
      if (k === rows - 1 && from === line.to) {
        const end = view.coordsAtPos(line.to, -1);
        if (end) pad = padCount(end.left - cl, left, cw);
      }
      picks.push({ from, to, pad, top, bottom });
    }
    if (block.bottom > y2 || block.to >= doc.length) break;
    block = view.lineBlockAt(block.to + 1);
  }
  return picks;
}

function selectBox(view: EditorView, box: Box): void {
  applyBox(view, box, measure(view, box));
}

/** 貼り付け先の位置: その行の最初の段で x に一番近い境目。行末より右なら埋める空白の数 */
function placeAt(view: EditorView, lineNo: number, x: number): { pos: number; pad: number } {
  const line = view.state.doc.line(lineNo);
  const cw = view.defaultCharacterWidth;
  const cl = contentLeft(view);
  const block = view.lineBlockAt(line.from);
  const y = view.documentTop + block.top + Math.min(block.height, view.defaultLineHeight) / 2;
  const pos = view.posAtCoords({ x: cl + x, y }, false);
  if (pos >= line.from && pos <= line.to) {
    if (pos < line.to) return { pos, pad: 0 };
    const end = view.coordsAtPos(line.to, -1);
    if (end) return { pos, pad: padCount(end.left - cl, x, cw) };
  }
  // 描かれていない行は字の数で寄せる
  const col = Math.max(0, Math.round((x - LINE_PAD_LEFT) / cw));
  return { pos: line.from + Math.min(col, line.length), pad: Math.max(0, col - line.length) };
}

// --- 操作 ---

/** このアプリの中で最後に BOX から写した文字列。同じものを貼ると BOX 貼り付け */
let lastBoxText: string | null = null;

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function boxPaste(view: EditorView, text: string): void {
  const state = view.state;
  const head = state.selection.main.head;
  const cl = contentLeft(view);
  const c = view.coordsAtPos(head, 1);
  const x = c ? c.left - cl : LINE_PAD_LEFT;
  const cw = view.defaultCharacterWidth;
  const newPad = Math.max(0, Math.round((x - LINE_PAD_LEFT) / cw));
  view.dispatch(
    boxPasteSpec(state, state.doc.lineAt(head).number, text.split('\n'), (n) => placeAt(view, n, x), newPad),
  );
}

function leftEdges(view: EditorView): boolean {
  const v = boxState(view.state);
  if (!v) return false;
  view.dispatch(toLeftEdges(view.state, v.picks));
  return true;
}

const deleteCmd: Command = (view) => {
  const v = boxState(view.state);
  if (!v) return false;
  view.dispatch(deleteInBox(view.state, v.picks));
  return true;
};

/** Shift+Alt+矢印で BOX を広げる。BOX が無ければカーソルの位置から始める */
function extend(dx: number, dy: number): Command {
  return (view) => {
    const cw = view.defaultCharacterWidth;
    const lh = view.defaultLineHeight;
    let box = boxState(view.state)?.box;
    if (!box) {
      const r = view.coordsAtPos(view.state.selection.main.head, 1);
      if (!r) return false;
      const p = toBoxPoint(view, r.left, (r.top + r.bottom) / 2);
      box = { anchor: p, head: p };
    }
    const x = Math.max(LINE_PAD_LEFT, box.head.x + dx * cw);
    const y = Math.min(Math.max(0, box.head.y + dy * lh), Math.max(0, view.contentHeight - 1));
    const next = { anchor: box.anchor, head: { x, y } };
    selectBox(view, next);
    const main = view.state.selection.main.head;
    view.dispatch({ effects: EditorView.scrollIntoView(main) });
    return true;
  };
}

const handlers = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (!isBoxGesture(e)) return false;
    e.preventDefault();
    view.focus();
    const start = toBoxPoint(view, e.clientX, e.clientY);
    let moved = false;
    const move = (ev: MouseEvent) => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      moved = true;
      selectBox(view, { anchor: start, head: toBoxPoint(view, ev.clientX, ev.clientY) });
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) return;
      // 動かさずに離した: Ctrl (Mac は Cmd) はカーソルを足す、Alt はそこへカーソルを置く
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos === null) return;
      const add = currentPlatform === 'mac' ? e.metaKey : e.ctrlKey;
      view.dispatch({
        selection: add ? view.state.selection.addRange(EditorSelection.cursor(pos)) : EditorSelection.cursor(pos),
        userEvent: 'select.pointer',
      });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return true;
  },
  compositionstart(_e, view) {
    // IME は変換を始める前に左の辺の幅ゼロのカーソルへ変える (変換中の字が BOX を置き換えないように)
    leftEdges(view);
    return false;
  },
  copy(e, view) {
    if (!boxState(view.state)) {
      lastBoxText = null;
      return false;
    }
    const text = boxText(view.state);
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
    lastBoxText = text;
    return true;
  },
  cut(e, view) {
    const v = boxState(view.state);
    if (!v) {
      lastBoxText = null;
      return false;
    }
    if (view.state.readOnly) return false;
    const text = boxText(view.state);
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
    lastBoxText = text;
    view.dispatch(deleteInBox(view.state, v.picks));
    return true;
  },
  paste(e, view) {
    const raw = e.clipboardData?.getData('text/plain');
    if (raw == null || view.state.readOnly) return false;
    const text = normalize(raw);
    if (boxState(view.state) && !text.includes('\n')) {
      // 1 行のものを BOX に貼ると、各行の左の辺に入れる (秀丸の既定)
      e.preventDefault();
      leftEdges(view);
      view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' });
      return true;
    }
    if (lastBoxText !== null && text === lastBoxText && view.state.selection.ranges.length === 1) {
      e.preventDefault();
      boxPaste(view, text);
      return true;
    }
    return false;
  },
});

/** 打った字は左の辺に入れる。keydown ではなく入力そのものを拾う (IME の確定・ブラウザの入力も通るように) */
const typing = EditorView.inputHandler.of((view, _from, _to, text) => {
  if (!boxState(view.state)) return false;
  leftEdges(view);
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' });
  return true;
});

/** BOX を長方形そのもので塗る (行末より右も) */
const boxLayer = layer({
  above: false,
  class: 'cm-pg-box-layer',
  update: (u) => boxState(u.startState) !== boxState(u.state) || u.geometryChanged || u.viewportChanged,
  markers(view) {
    const v = boxState(view.state);
    if (!v || !v.picks.length) return [];
    const sr = view.scrollDOM.getBoundingClientRect();
    const baseLeft = sr.left - view.scrollDOM.scrollLeft;
    const baseTop = sr.top - view.scrollDOM.scrollTop;
    const cl = contentLeft(view);
    const left = Math.min(v.box.anchor.x, v.box.head.x);
    const right = Math.max(v.box.anchor.x, v.box.head.x);
    const top = Math.min(...v.picks.map((p) => p.top));
    const bottom = Math.max(...v.picks.map((p) => p.bottom));
    return [new RectangleMarker('cm-pg-box', cl + left - baseLeft, view.documentTop + top - baseTop, Math.max(2, right - left), bottom - top)];
  },
});

const boxTheme = EditorView.baseTheme({
  '.cm-pg-box': { background: 'var(--box-bg, rgba(96, 165, 250, 0.28))' },
  // BOX のあいだは、CodeMirror の段ごとの塗りと各段のカーソルを出さない (長方形と主のカーソルだけ)
  '&.cm-pg-boxing .cm-selectionLayer': { display: 'none' },
  '&.cm-pg-boxing .cm-cursor-secondary': { display: 'none' },
});

export function boxSelection(): Extension {
  return [
    boxField,
    EditorView.editorAttributes.compute([boxField], (s): Record<string, string> => (s.field(boxField) ? { class: 'cm-pg-boxing' } : {})),
    handlers,
    typing,
    Prec.highest(
      keymap.of([
        { key: 'Backspace', run: deleteCmd },
        { key: 'Delete', run: deleteCmd },
        { key: 'Shift-Alt-ArrowLeft', run: extend(-1, 0) },
        { key: 'Shift-Alt-ArrowRight', run: extend(1, 0) },
        { key: 'Shift-Alt-ArrowUp', run: extend(0, -1) },
        { key: 'Shift-Alt-ArrowDown', run: extend(0, 1) },
      ]),
    ),
    boxLayer,
    boxTheme,
  ];
}
