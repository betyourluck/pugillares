// 日本語・中国語・韓国語の中の強調 (** と * と ~~) の判定 (spec 01 D39)。規則は Fuseforks の lib/markdownEmphasis.ts と同じ。
//
// CommonMark は 」 や ） の隣の ** を、反対側が空白か記号のときだけ開き・閉じとみなす。空白で語を区切らない文では
// 持つ**「事業」**に分類 の ** がどちらにもならず、そのまま字で出て、後ろの太字の範囲までずれる。
//
// 規則: 両隣が空白でなく、どちらかが CJK の文字か記号なら、開きにも閉じにもなれる。
// ただし直後が閉じる側の記号 (億**、) なら閉じるだけ、直前が開く側の記号 (（**甲) なら開くだけ。
// 空白の隣・行の端・CJK を含まない文・_ (snake_case を壊さない) は標準のまま。
//
// marked は開きを引数の前の字で、閉じを探すための写し (maskedSrc。本文と同じ長さ) の両隣の字で決める。
// なので写しを作る段 (hooks.emStrongMask) で、並びの両隣だけを望む判定になる字 (a = 文字、# = 記号) に替える。本文は触らない。
// 後の段で写しを替えると、marked が写しごとに持つ閉じの控えが効かず、長い段落で 2 乗の手間になる
import { Tokenizer, type MarkedExtension } from 'marked';

/** CJK の文字 (ー 「 。 など複数の文字体系で共有するものを含む) と、全角の記号・英数字 */
const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Bopomofo}\u3000-\u303f\uff00-\uffef]/u;
/** この字の前の ** は閉じるだけ。半角の . ! ? : は語の先頭にも来る (.env :root) ので入れない */
const CLOSING = /[、。，．！？：；）］｝」』】〉》〕”’,;)\]}]/;
/** この字の後の ** は開くだけ */
const OPENING = /[（［｛「『【〈《〔“‘([{]/;

type Side = 'both' | 'open' | 'close';

const RUNS = /\*+|~+/g;
/** 隣の並びの記号は替えない (**~~「甲」~~** — marked は ~ を文字の側、* を記号の側に数える) */
const DELIM = /[*_~]/;

/** 記号の並び [start, end) の働き。null は標準の規則のまま */
function sideOf(s: string, start: number, end: number): Side | null {
  if (start === 0 || end >= s.length) return null;
  const before = [...s.slice(Math.max(0, start - 2), start)].pop() ?? '';
  const after = String.fromCodePoint(s.codePointAt(end) ?? 0x20);
  if (/\s/.test(before) || /\s/.test(after)) return null;
  if (!CJK.test(before) && !CJK.test(after)) return null;
  const closes = CLOSING.test(after);
  const opens = OPENING.test(before);
  if (closes === opens) return 'both';
  return closes ? 'close' : 'open';
}

function rewrite(masked: string): string {
  // UTF-16 の 1 つずつを替える (長さを変えない)。サロゲートペアは両方とも
  const marks = new Map<number, 'a' | '#'>();
  const mark = (at: number, to: 'a' | '#') => {
    // 2 つの並びに挟まれた 1 字は # を残す (甲**、**乙 — 前は閉じるだけ、後ろは開くだけになる)
    if (marks.get(at) === '#' || DELIM.test(masked[at])) return;
    const c = masked.charCodeAt(at);
    marks.set(at, to);
    if (c >= 0xd800 && c <= 0xdbff) marks.set(at + 1, to);
    if (c >= 0xdc00 && c <= 0xdfff) marks.set(at - 1, to);
  };
  for (const m of masked.matchAll(RUNS)) {
    const end = m.index + m[0].length;
    const side = sideOf(masked, m.index, end);
    if (!side) continue;
    mark(m.index - 1, side === 'open' ? '#' : 'a');
    // ~~ の直前が * (替えられない記号) なら、後ろも記号にそろえて閉じられるようにする (~~**甲**~~は)
    const stuck = side === 'both' && m[0][0] === '~' && masked[m.index - 1] === '*';
    mark(end, side === 'close' || stuck ? '#' : 'a');
  }
  if (marks.size === 0) return masked;
  const out = masked.split('');
  for (const [at, to] of marks) out[at] = to;
  return out.join('');
}

/** 替えた写し → 元の写し。開きの判定は元の字で見る。1 回描く間だけ持つ (resetEmphasis) */
const originals = new Map<string, string>();

export function resetEmphasis(): void {
  originals.clear();
}

/** 今の位置の並びの働きと、marked に渡す前の字。空なら行頭と同じで開ける */
function opener(src: string, masked: string, prevChar: string): { side: Side | null; prev: string } {
  const original = originals.get(masked) ?? masked;
  const at = original.length - src.length;
  let start = at;
  while (start > 0 && original[start - 1] === src[0]) start--;
  let end = at;
  while (original[end] === src[0]) end++;
  const side = sideOf(original, start, end);
  return { side, prev: side && start === at ? '' : prevChar };
}

export const cjkEmphasis: MarkedExtension = {
  hooks: {
    emStrongMask(masked) {
      const to = rewrite(masked);
      if (to !== masked) originals.set(to, masked);
      return to;
    },
  },
  tokenizer: {
    emStrong(src, maskedSrc, prevChar = '') {
      if (src[0] !== '*') return false;
      const { side, prev } = opener(src, maskedSrc, prevChar);
      if (side === 'close') return undefined;
      return Tokenizer.prototype.emStrong.call(this, src, maskedSrc, prev);
    },
    del(src, maskedSrc, prevChar = '') {
      if (src[0] !== '~') return false;
      const { side, prev } = opener(src, maskedSrc, prevChar);
      if (side === 'close') return undefined;
      return Tokenizer.prototype.del.call(this, src, maskedSrc, prev);
    },
  },
};
