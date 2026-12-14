import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectMarks } from './bench';

afterEach(() => vi.restoreAllMocks());

describe('collectMarks', () => {
  it('描画の時刻 (paint) を UNIX ミリ秒の段にして送る — data_contract BenchHook.marks v29', () => {
    const spy = vi
      .spyOn(performance, 'getEntriesByType')
      .mockReturnValue([
        { name: 'first-paint', startTime: 100.5 },
        { name: 'first-contentful-paint', startTime: 120 },
      ] as unknown as PerformanceEntryList);
    const m = collectMarks();
    expect(spy).toHaveBeenCalledWith('paint');
    expect(m.first_paint).toBeCloseTo(performance.timeOrigin + 100.5);
    expect(m.first_contentful_paint).toBeCloseTo(performance.timeOrigin + 120);
  });

  it('描画の時刻が取れなければ段を書かない', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([]);
    const m = collectMarks();
    expect('first_paint' in m).toBe(false);
    expect('first_contentful_paint' in m).toBe(false);
  });
});
