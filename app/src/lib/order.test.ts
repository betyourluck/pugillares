import { describe, expect, it } from 'vitest';
import { clampMove, moveItem, pinnedFirst, renumber } from './order';

describe('固定したタブ (spec 01 D36)', () => {
  const tabs = [{ id: 'p', pinned: true }, { id: 'q', pinned: true }, { id: 'a', pinned: false }, { id: 'b', pinned: false }];
  it('pinnedFirst は固定を頭にまとめ、それぞれの中の順は変えない', () => {
    const mixed = [{ id: 'a', pinned: false }, { id: 'p', pinned: true }, { id: 'b', pinned: false }, { id: 'q', pinned: true }];
    expect(pinnedFirst(mixed).map((x) => x.id)).toEqual(['p', 'q', 'a', 'b']);
  });
  it('clampMove はドラッグを同じ列の中に止める', () => {
    expect(clampMove(tabs, 3, 0)).toBe(2); // ふつうは固定の列に入らない
    expect(clampMove(tabs, 0, 3)).toBe(1); // 固定は列の外に出ない
    expect(clampMove(tabs, 1, 0)).toBe(0);
    expect(clampMove(tabs, 2, 3)).toBe(3);
  });
});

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
