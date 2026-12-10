// spec 01 D22: 秀丸に合わせた BOX 選択。画面の寸法を測る部分は jsdom では測れないので (実物で見る)、
// 測った結果 (段ごとの左右の位置と、行末より右なら埋める空白の数) から先の決まりを確かめる
import { afterEach, describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  applyBox,
  boxPasteSpec,
  boxSelection,
  boxState,
  boxText,
  deleteInBox,
  isBoxGesture,
  padCount,
  toLeftEdges,
  type Pick,
} from './box';

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
});

function viewOf(doc: string): EditorView {
  const v = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, extensions: [EditorState.allowMultipleSelections.of(true), boxSelection()] }),
  });
  views.push(v);
  return v;
}

/** 3 行。2 行目は短く、BOX の左の辺 (2 桁目) が行末より 1 字ぶん右にある */
const DOC = 'abcdef\na\nabcdef';
const PICKS: Pick[] = [
  { from: 2, to: 4, pad: 0, top: 0, bottom: 20 },
  { from: 8, to: 8, pad: 1, top: 20, bottom: 40 },
  { from: 11, to: 13, pad: 0, top: 40, bottom: 60 },
];
const BOX = { anchor: { x: 20, y: 5 }, head: { x: 40, y: 45 } };

describe('padCount', () => {
  it('行末より右にある辺までの空白の数 (字の幅で割って丸める)', () => {
    expect(padCount(100, 130, 10)).toBe(3);
    expect(padCount(100, 115, 10)).toBe(2);
    expect(padCount(100, 104, 10)).toBe(0);
    expect(padCount(100, 90, 10)).toBe(0);
  });
});

describe('isBoxGesture', () => {
  it('Alt か Ctrl を押した左ボタン (Mac は Option か Cmd)', () => {
    const e = (m: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; button: number }>) => ({
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      button: 0,
      ...m,
    });
    expect(isBoxGesture(e({ altKey: true }), 'windows')).toBe(true);
    expect(isBoxGesture(e({ ctrlKey: true }), 'windows')).toBe(true);
    expect(isBoxGesture(e({ metaKey: true }), 'windows')).toBe(false);
    expect(isBoxGesture(e({ metaKey: true }), 'mac')).toBe(true);
    expect(isBoxGesture(e({ ctrlKey: true }), 'mac')).toBe(false);
    expect(isBoxGesture(e({ altKey: true, button: 2 }), 'windows')).toBe(false);
    expect(isBoxGesture(e({}), 'windows')).toBe(false);
  });
});

describe('BOX の状態', () => {
  it('段ごとに 1 つずつ選び、BOX を覚える。ほかの選択に変わると忘れる', () => {
    const v = viewOf(DOC);
    applyBox(v, BOX, PICKS);
    expect(v.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [2, 4],
      [8, 8],
      [11, 13],
    ]);
    expect(boxState(v.state)?.picks).toEqual(PICKS);
    expect(boxText(v.state)).toBe('cd\n\ncd');

    v.dispatch({ selection: EditorSelection.cursor(0) });
    expect(boxState(v.state)).toBeNull();
  });

  it('打つときは左の辺に幅ゼロのカーソルを並べ、行末より右の行は空白で埋める (秀丸の既定)', () => {
    const v = viewOf(DOC);
    applyBox(v, BOX, PICKS);
    v.dispatch(toLeftEdges(v.state, PICKS));
    expect(boxState(v.state)).toBeNull();
    v.dispatch(v.state.replaceSelection('X'));
    expect(v.state.doc.toString()).toBe('abXcdef\na X\nabXcdef');
  });

  it('打鍵の合図を経ない入力 (IME の確定・ブラウザの入力) も左の辺に入る', () => {
    const v = viewOf(DOC);
    applyBox(v, BOX, PICKS);
    const main = v.state.selection.main;
    const handled = v.state
      .facet(EditorView.inputHandler)
      .some((h) => h(v, main.from, main.to, 'X', () => v.state.update({ changes: { from: main.from, to: main.to, insert: 'X' } })));
    expect(handled).toBe(true);
    expect(v.state.doc.toString()).toBe('abXcdef\na X\nabXcdef');
  });

  it('Backspace・Delete は BOX の中の字だけを消し、左の辺にカーソルを残す', () => {
    const v = viewOf(DOC);
    applyBox(v, BOX, PICKS);
    v.dispatch(deleteInBox(v.state, PICKS));
    expect(v.state.doc.toString()).toBe('abef\na\nabef');
    // 1 行目が 2 字縮むので、2 行目は 5 から・3 行目は 7 から始まる
    expect(v.state.selection.ranges.map((r) => r.head)).toEqual([2, 5 + 1, 7 + 2]);
    expect(boxState(v.state)).toBeNull();
  });
});

describe('boxPasteSpec', () => {
  it('カーソルの x から下の行へ四角く入れる。短い行は空白で埋め、文末より下は行を足す', () => {
    const state = EditorState.create({ doc: 'abc\nab\na' });
    // 2 桁目に貼る。1 行目は 2 の位置、2 行目は行末 (埋めなし)、3 行目は行末から 1 字ぶん右、4 行目は無い
    const place = (lineNo: number) =>
      ({ 1: { pos: 2, pad: 0 }, 2: { pos: 6, pad: 0 }, 3: { pos: 8, pad: 1 } })[lineNo] ?? null;
    const tr = state.update(boxPasteSpec(state, 1, ['XY', 'Z', 'W', 'V'], place, 2));
    expect(tr.state.doc.toString()).toBe('abXYc\nabZ\na W\n  V');
  });
});
