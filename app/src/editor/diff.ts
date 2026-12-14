// 2 つの本文の違いを、前後の同じ所を除いた 1 つの change にする (AI の置き換え spec 03 D9・SQL の整形 spec 01 D33)。
// 変わる所だけを入れるので、カーソルや折りたたみが変わらない所に残る

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** 同じなら null */
export function minimalChange(text: string, next: string): TextChange | null {
  if (next === text) return null;
  let head = 0;
  const max = Math.min(text.length, next.length);
  while (head < max && text.charCodeAt(head) === next.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < max - head && text.charCodeAt(text.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)) tail++;
  return { from: head, to: text.length - tail, insert: next.slice(head, next.length - tail) };
}
