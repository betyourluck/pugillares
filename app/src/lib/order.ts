/** from の要素を to の位置へ動かした新しい配列 (to は動かした後の位置) */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const out = items.slice();
  if (from < 0 || from >= out.length) return out;
  const [it] = out.splice(from, 1);
  const at = Math.max(0, Math.min(to, out.length));
  out.splice(at, 0, it);
  return out;
}

/** 固定したタブを頭にまとめる。それぞれの中の順は変えない (spec 01 D36) */
export function pinnedFirst<T extends { pinned?: boolean }>(items: readonly T[]): T[] {
  return [...items.filter((x) => x.pinned), ...items.filter((x) => !x.pinned)];
}

/** ドラッグの落とし先を、動かすタブと同じ列 (固定・ふつう) の中に止める (spec 01 D36) */
export function clampMove(items: readonly { pinned?: boolean }[], from: number, to: number): number {
  const pinnedCount = items.filter((x) => x.pinned).length;
  return items[from]?.pinned ? Math.min(to, pinnedCount - 1) : Math.max(to, pinnedCount);
}

/** 並びの番号を 0 から振り直す */
export function renumber<T extends { order: number }>(items: readonly T[]): T[] {
  return items.map((it, i) => (it.order === i ? it : { ...it, order: i }));
}
