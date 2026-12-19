import { describe, expect, it } from 'vitest';
import { addRateBadge, liveRateBadges, minutesLeft, nextRateTick } from './rateBadge';

const MIN = 60_000;

describe('往復の上限の札 (spec 07 D21)', () => {
  it('同じ ID は新しい時刻で置き換え、ほかの ID は後ろに並べる', () => {
    let list = addRateBadge([], 'cc', 1_000);
    list = addRateBadge(list, 'muse', 2_000);
    list = addRateBadge(list, 'cc', 3_000);
    expect(list).toEqual([
      { from: 'muse', until_ms: 2_000 },
      { from: 'cc', until_ms: 3_000 },
    ]);
  });

  it('送れるようになる時刻を過ぎた札は消える (その時刻ちょうども)', () => {
    const list = [
      { from: 'cc', until_ms: 1_000 },
      { from: 'muse', until_ms: 2_000 },
    ];
    expect(liveRateBadges(list, 999)).toEqual(list);
    expect(liveRateBadges(list, 1_000)).toEqual([{ from: 'muse', until_ms: 2_000 }]);
    expect(liveRateBadges(list, 5_000)).toEqual([]);
  });

  it('残りの分は切り上げ。最後の 1 分も「あと 1 分」', () => {
    expect(minutesLeft({ from: 'cc', until_ms: 25 * MIN }, 0)).toBe(25);
    expect(minutesLeft({ from: 'cc', until_ms: 25 * MIN }, 1)).toBe(25);
    expect(minutesLeft({ from: 'cc', until_ms: 25 * MIN }, MIN)).toBe(24);
    expect(minutesLeft({ from: 'cc', until_ms: 80 }, 0)).toBe(1);
  });

  it('次に起きるのは、どれかの札の分が 1 つ減るか、札が消える時刻', () => {
    // cc はあと 25 分ちょうど → 1 分後に 24 分へ。muse はあと 90 秒 → 30 秒後に 1 分へ
    expect(nextRateTick([{ from: 'cc', until_ms: 25 * MIN }], 0)).toBe(MIN);
    expect(nextRateTick([{ from: 'cc', until_ms: 25 * MIN }, { from: 'muse', until_ms: 90_000 }], 0)).toBe(30_000);
    // 最後の 1 分は消える時刻まで
    expect(nextRateTick([{ from: 'cc', until_ms: 80 }], 0)).toBe(80);
  });

  it('札が無ければ起きない', () => {
    expect(nextRateTick([], 0)).toBeNull();
  });
});
