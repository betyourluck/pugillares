/** from の要素を to の位置へ動かした新しい配列 (to は動かした後の位置) */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const out = items.slice();
  if (from < 0 || from >= out.length) return out;
  const [it] = out.splice(from, 1);
  const at = Math.max(0, Math.min(to, out.length));
  out.splice(at, 0, it);
  return out;
}

/** 並びの番号を 0 から振り直す */
export function renumber<T extends { order: number }>(items: readonly T[]): T[] {
  return items.map((it, i) => (it.order === i ? it : { ...it, order: i }));
}
