import { describe, expect, it } from 'vitest';
import { regexReplace } from './replace';

describe('regexReplace (spec 03 D9 — AI の sed)', () => {
  it('JavaScript の置き換え ($1・$<名前>・$&) で全部を置き換え、数を返す', () => {
    expect(regexReplace('a1 b2 c3', '([a-z])(\\d)', '$2$1', 'g')).toEqual({ text: '1a 2b 3c', count: 3, change: { from: 0, to: 8, insert: '1a 2b 3c' } });
    expect(regexReplace('x=1', '(?<k>\\w)=(?<v>\\d)', '$<v>=$<k>', 'g')).toMatchObject({ text: '1=x', count: 1 });
    expect(regexReplace('ab', 'b', '[$&]', 'g')).toMatchObject({ text: 'a[b]', count: 1 });
  });

  it('g が無ければ最初の 1 つ。i・m が効く', () => {
    expect(regexReplace('aaa', 'a', 'b', '')).toMatchObject({ text: 'baa', count: 1 });
    expect(regexReplace('A a', 'a', 'b', 'gi')).toMatchObject({ text: 'b b', count: 2 });
    expect(regexReplace('x\ny', '^', '> ', 'gm')).toMatchObject({ text: '> x\n> y', count: 2 });
  });

  it('変わった所だけを change にする (前後の同じ所は含めない — カーソルが飛ばない)', () => {
    expect(regexReplace('前 牛乳 後', '牛乳', 'パン', 'g')).toEqual({ text: '前 パン 後', count: 1, change: { from: 2, to: 4, insert: 'パン' } });
  });

  it('当たらなければ count 0 で change なし', () => {
    expect(regexReplace('abc', 'z', 'y', 'g')).toEqual({ text: 'abc', count: 0, change: null });
  });

  it('不正な式・知らない flags・1 MB を超える結果は error', () => {
    expect(regexReplace('a', '(', '', 'g')).toMatchObject({ error: { code: 'invalid_argument' } });
    expect(regexReplace('a', 'a', '', 'gy')).toMatchObject({ error: { code: 'invalid_argument' } });
    expect(regexReplace('a', 'a', 'x'.repeat(1_048_577), 'g')).toMatchObject({ error: { code: 'invalid_argument' } });
  });
});
