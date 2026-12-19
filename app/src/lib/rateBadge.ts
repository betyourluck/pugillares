// 往復の上限の札 (spec 07 D21)。断られた ID ごとに、送れるようになる時刻まで状態欄に出したままにする。
// 札は画面のメモリだけ (再起動で消える — AI がまた送れば断られて出る)

const MINUTE = 60_000;

/** 送り手の ID ごとに、直近 1 時間に作れる宛先付きタブの数 (Rust の store::ADDRESSED_PER_HOUR と同じ — spec 07 D20) */
export const ADDRESSED_PER_HOUR = 30;

export interface RateBadge {
  from: string;
  /** 送れるようになる時刻 (UNIX ms)。断りを受けた時刻 + retry_after_ms */
  until_ms: number;
}

/** 札を足す。同じ ID の札は新しい時刻で置き換えて後ろへ */
export function addRateBadge(list: readonly RateBadge[], from: string, until_ms: number): RateBadge[] {
  return [...list.filter((b) => b.from !== from), { from, until_ms }];
}

/** 時刻を過ぎていない札だけ (その時刻ちょうどで消える) */
export function liveRateBadges(list: readonly RateBadge[], now: number): RateBadge[] {
  return list.filter((b) => b.until_ms > now);
}

/** 札に出す「あと N 分」。切り上げで、最後の 1 分も 1 */
export function minutesLeft(b: RateBadge, now: number): number {
  return Math.max(1, Math.ceil((b.until_ms - now) / MINUTE));
}

/**
 * 次に札を描き直す時刻までの ms。どれかの札の分が 1 つ減るか、札が消える時刻のうち早いほう。
 * 札が無ければ null (タイマーを置かない)
 */
export function nextRateTick(list: readonly RateBadge[], now: number): number | null {
  let next: number | null = null;
  for (const b of list) {
    const left = b.until_ms - now;
    const wait = left - (minutesLeft(b, now) - 1) * MINUTE;
    if (next === null || wait < next) next = wait;
  }
  return next;
}
