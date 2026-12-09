import { describe, expect, it } from 'vitest';
import { moveItem, renumber } from './order';

describe('moveItem', () => {
  it('前へ・後ろへ・端', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 3)).toEqual(['b', 'c', 'd', 'a']);
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 0, 99)).toEqual(['b', 'c', 'a']);
  });
  it('元の配列は変えない', () => {
    const a = ['a', 'b'];
    moveItem(a, 0, 1);
    expect(a).toEqual(['a', 'b']);
  });
});

describe('renumber', () => {
  it('0 から振り直す', () => {
    expect(renumber([{ order: 5 }, { order: 1 }]).map((x) => x.order)).toEqual([0, 1]);
  });
});
