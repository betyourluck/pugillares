// 起動の各段の時刻 (data_contract BenchHook.marks — spec 01 D5 の内訳)。UNIX ミリ秒 (小数)。
// 計測しないときも時刻を 1 つずつ取るだけで、送った先の Rust が環境変数を見て捨てる。
export const benchMarks: Record<string, number> = {};

export function mark(name: string): void {
  benchMarks[name] = performance.timeOrigin + performance.now();
}

/** 送る形。nav_start は WebKit / WebView2 がページを開き始めた時刻 */
export function collectMarks(): Record<string, number> {
  return { nav_start: performance.timeOrigin, ...benchMarks };
}
