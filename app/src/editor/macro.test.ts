// spec 01 D23: 秀丸のキーマクロ (キー操作の記録と再生)。jsdom の本物のエディタで、キー・打った字・IME の確定を記録して再生する
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { KeyMacro, type MacroEvents } from './macro';

const views: EditorView[] = [];
let events: { onChange: Mock<MacroEvents['onChange']>; onMessage: Mock<MacroEvents['onMessage']>; onRepeatRequest: Mock<MacroEvents['onRepeatRequest']> };
let macro: KeyMacro;

beforeEach(() => {
  events = { onChange: vi.fn<MacroEvents['onChange']>(), onMessage: vi.fn<MacroEvents['onMessage']>(), onRepeatRequest: vi.fn<MacroEvents['onRepeatRequest']>() };
  macro = new KeyMacro(events);
});
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
});

function viewOf(doc: string, head = 0): EditorView {
  const v = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(head),
      extensions: [history(), macro.extension(), keymap.of([...defaultKeymap, ...historyKeymap])],
    }),
  });
  views.push(v);
  return v;
}

function key(v: EditorView, k: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) {
  v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
}

/** CodeMirror が打った字を受けるときと同じに、入力の受け口を順に通す */
function type(v: EditorView, text: string) {
  const { from, to } = v.state.selection.main;
  const insert = () => v.state.update(v.state.replaceSelection(text), { userEvent: 'input.type' });
  if (!v.state.facet(EditorView.inputHandler).some((h) => h(v, from, to, text, insert))) v.dispatch(insert());
}

describe('KeyMacro (spec 01 D23)', () => {
  it('Shift+F1 で記録を始め、キー割り当てに当たったキーと打った字を記録する。再生は回数ぶん繰り返し、取り消し 1 回で戻る', () => {
    const v = viewOf('abcd');
    key(v, 'F1', { shiftKey: true });
    expect(macro.recording).toBe(true);
    key(v, 'Delete');
    type(v, 'X');
    expect(v.state.doc.toString()).toBe('Xbcd');
    key(v, 'F1', { shiftKey: true });
    expect(macro.recording).toBe(false);
    expect(macro.steps).toEqual([{ kind: 'key', key: 'Delete', code: '', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }, { kind: 'text', text: 'X' }]);
    expect(events.onChange).toHaveBeenLastCalledWith({ recording: false, steps: 2 });

    expect(macro.play(v, 2)).toBe(true);
    expect(v.state.doc.toString()).toBe('XXXd');
    expect(v.state.selection.main.head).toBe(3);

    undo(v);
    expect(v.state.doc.toString()).toBe('Xbcd');
  });

  it('Shift+F2 で 1 回再生し、Ctrl+Shift+F2 は回数を聞く', () => {
    const v = viewOf('abcd');
    macro.toggle(v);
    key(v, 'Delete');
    macro.toggle(v);
    key(v, 'F2', { shiftKey: true });
    expect(v.state.doc.toString()).toBe('cd');
    key(v, 'F2', { shiftKey: true, ctrlKey: true });
    expect(events.onRepeatRequest).toHaveBeenCalledTimes(1);
  });

  it('キー割り当てに無いキー (アプリの Ctrl+S・ふつうの字) はキーとして記録しない', () => {
    const v = viewOf('abcd');
    macro.toggle(v);
    key(v, 's', { ctrlKey: true });
    key(v, 'a');
    macro.toggle(v);
    expect(macro.steps).toEqual([]);
  });

  it('記録中は取り消し・やり直しを効かせず、知らせる', () => {
    const v = viewOf('abcd');
    type(v, 'Q');
    macro.toggle(v);
    key(v, 'z', { ctrlKey: true });
    expect(v.state.doc.toString()).toBe('Qabcd');
    expect(macro.steps).toEqual([]);
    expect(events.onMessage).toHaveBeenCalledWith('記録中は取り消せません', true);
  });

  it('IME は確定した文字列を 1 つ記録する (確定の直後に同じ字が入力の受け口を通っても二重にしない)', () => {
    const v = viewOf('');
    macro.toggle(v);
    v.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { data: '漢字', bubbles: true }));
    type(v, '漢字');
    macro.toggle(v);
    expect(macro.steps).toEqual([{ kind: 'text', text: '漢字' }]);
  });

  it('記録が無いとき・記録中は再生しない', () => {
    const v = viewOf('abcd');
    expect(macro.play(v, 1)).toBe(false);
    expect(events.onMessage).toHaveBeenLastCalledWith('キー操作が記録されていません', true);
    macro.toggle(v);
    key(v, 'Delete');
    expect(macro.play(v, 1)).toBe(false);
    expect(v.state.doc.toString()).toBe('bcd');
  });
});
