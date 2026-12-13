import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { lean } from './lean';

/** 本文を色分けして、[種類, 字] の並びにする (空白は落とす) */
function tokens(doc: string): [string, string][] {
  const state = EditorState.create({ doc, extensions: [lean()] });
  const tree = ensureSyntaxTree(state, doc.length, 5000)!;
  const out: [string, string][] = [];
  tree.iterate({
    enter: (n) => {
      if (n.name !== 'Document' && n.from < n.to) out.push([n.name, doc.slice(n.from, n.to)]);
    },
  });
  return out;
}

describe('Lean の色分け (spec 05 D1)', () => {
  it('キーワード・コメント・文字列・数・#eval を分ける', () => {
    const t = tokens('theorem foo : 1 + 1 = 2 := by rfl -- 説明\n#eval "あ"\n/- 塊\nの注釈 -/ def x := 3');
    expect(t).toContainEqual(['keyword', 'theorem']);
    expect(t).toContainEqual(['keyword', 'by']);
    expect(t).toContainEqual(['keyword', 'def']);
    expect(t).toContainEqual(['comment', '-- 説明']);
    expect(t).toContainEqual(['meta', '#eval']);
    expect(t).toContainEqual(['string', '"あ"']);
    expect(t).toContainEqual(['number', '3']);
    expect(t.find(([k, s]) => k === 'comment' && s.includes('塊'))).toBeTruthy();
    expect(t.find(([k, s]) => k === 'comment' && s.includes('の注釈 -/'))).toBeTruthy();
  });
});
