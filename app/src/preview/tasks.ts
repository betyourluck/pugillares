// プレビューの TODO を押したとき、本文の [ ] と [x] を入れ替える (spec 01 D30)。
// 何番目かは markdown.ts の data-task と同じ順 (本文の上から)。コードの囲みの中は数えない
/** 行頭 (引用の > と字下げを含む) の箇条書きの印の後ろの [ ] / [x] */
const TASK = /^([ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/;
const FENCE = /^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})/;

/** n 番目 (0 から) の TODO を入れ替える変更。無ければ null */
export function taskChange(text: string, n: number): { from: number; to: number; insert: string } | null {
  let offset = 0;
  let fence: string | null = null;
  let seen = 0;
  for (const line of text.split('\n')) {
    const f = FENCE.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
    } else if (fence === null) {
      const m = TASK.exec(line);
      if (m) {
        if (seen === n) {
          const from = offset + m[1].length + 1;
          return { from, to: from + 1, insert: m[2] === ' ' ? 'x' : ' ' };
        }
        seen++;
      }
    }
    offset += line.length + 1;
  }
  return null;
}
