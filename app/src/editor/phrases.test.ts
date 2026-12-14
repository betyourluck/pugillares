import { afterEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { setLanguage } from '../i18n';
import { phrasesExtension } from './phrases';

describe('CodeMirror の文言 (spec 06 D8)', () => {
  afterEach(() => setLanguage('ja'));

  it('原文のどれもが辞書に引き当たる (鍵のまま出ない)', () => {
    for (const lang of ['ja', 'en'] as const) {
      setLanguage(lang);
      const state = EditorState.create({ extensions: phrasesExtension() });
      for (const source of ['Find', 'replace all', 'Go to line', 'replaced $ matches', 'Folded lines', 'Selection deleted']) {
        expect(state.phrase(source)).not.toMatch(/^codemirror\./);
      }
    }
  });

  it('ja は訳し、en は原文のまま。$ の差し込みも効く', () => {
    setLanguage('ja');
    const ja = EditorState.create({ extensions: phrasesExtension() });
    expect(ja.phrase('match case')).toBe('大文字と小文字を区別');
    expect(ja.phrase('replaced $ matches', 3)).toBe('3 件を置換しました');
    setLanguage('en');
    const en = EditorState.create({ extensions: phrasesExtension() });
    expect(en.phrase('match case')).toBe('match case');
    expect(en.phrase('replaced $ matches', 3)).toBe('replaced 3 matches');
  });
});
