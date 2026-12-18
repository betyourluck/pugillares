// spec 01 D38: 空白と改行の印。字は置き換えず、印を重ねるだけ (幅は jsdom では測れないので、実物で見る)
import { afterEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { whitespaceExtension } from './whitespace';

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
});

function viewOf(doc: string): EditorView {
  const v = new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [whitespaceExtension()] }) });
  views.push(v);
  return v;
}

describe('whitespaceExtension', () => {
  it('半角空白は 1 字ずつ枡、続いても 1 つの枠にまとめない (秀丸と同じ — 2026-12-18 利用者)', () => {
    const v = viewOf('a   b');
    const boxes = v.dom.querySelectorAll('.cm-pg-space');
    expect(boxes).toHaveLength(3);
    boxes.forEach((b) => expect(b.textContent).toBe(' '));
    // CodeMirror の点 (背景の円) は使わない — 点と四角が混ざって見えた
    expect(v.dom.querySelector('.cm-highlightSpace')).toBeNull();
  });

  it('全角空白も続いて 1 つの枠にまとめない', () => {
    const v = viewOf('\u3000\u3000');
    expect(v.dom.querySelectorAll('.cm-pg-fwspace')).toHaveLength(2);
  });

  it('半角空白・タブ・全角空白に印を付け、改行のある行末に ↵ を置く。最後の行には置かない', () => {
    const doc = 'a b\tc\u3000d\n\nend';
    const v = viewOf(doc);
    expect(v.dom.querySelectorAll('.cm-pg-space')).toHaveLength(1);
    expect(v.dom.querySelectorAll('.cm-pg-tab')).toHaveLength(1);
    expect(v.dom.querySelectorAll('.cm-pg-fwspace')).toHaveLength(1);
    expect(v.dom.querySelector('.cm-pg-fwspace')?.textContent).toBe('\u3000');
    // 3 行のうち改行で終わるのは 2 行 (空の行も)
    const eols = v.dom.querySelectorAll('.cm-pg-eol');
    expect(eols).toHaveLength(2);
    expect(eols[0].getAttribute('aria-hidden')).toBe('true');
    // 本文は変えない
    expect(v.state.doc.toString()).toBe(doc);
  });

  it('打って行が増えると ↵ も増える', () => {
    const v = viewOf('one');
    expect(v.dom.querySelectorAll('.cm-pg-eol')).toHaveLength(0);
    v.dispatch({ changes: { from: 3, insert: '\ntwo\n' } });
    expect(v.dom.querySelectorAll('.cm-pg-eol')).toHaveLength(2);
  });
});
