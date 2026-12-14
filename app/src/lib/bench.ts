// 起動の各段の時刻 (data_contract BenchHook.marks — spec 01 D5 の内訳)。UNIX ミリ秒 (小数)。
// 計測しないときも時刻を 1 つずつ取るだけで、送った先の Rust が環境変数を見て捨てる。
export const benchMarks: Record<string, number> = {};

export function mark(name: string): void {
  benchMarks[name] = performance.timeOrigin + performance.now();
}

/** 送る形。nav_start は WebKit / WebView2 がページを開き始めた時刻。
 *  描画の時刻 (first-paint・first-contentful-paint) は取れた分だけ足す (v29 — 取れない WebView もある) */
export function collectMarks(): Record<string, number> {
  const paint: Record<string, number> = {};
  for (const e of performance.getEntriesByType?.('paint') ?? []) {
    paint[e.name.replace(/-/g, '_')] = performance.timeOrigin + e.startTime;
  }
  return { nav_start: performance.timeOrigin, ...benchMarks, ...paint };
}
