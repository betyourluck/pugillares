// AI の sed (spec 03 D9): JavaScript の正規表現で本文を置き換える。エディタに入れる change は変わった所だけ
import type { ReplaceAnswer } from '../lib/types';
import { minimalChange, type TextChange } from './diff';

/** 本文の上限 (data_contract Note.content — 1 MB) */
const CONTENT_LIMIT_BYTES = 1_048_576;

export interface Replaced {
  text: string;
  count: number;
  /** 前後の同じ所を除いた 1 つの change。当たらなければ null */
  change: TextChange | null;
}

type Failure = Extract<ReplaceAnswer, { error: unknown }>;

function invalid(message: string): Failure {
  return { error: { code: 'invalid_argument', message } };
}

export function regexReplace(text: string, pattern: string, replacement: string, flags: string): Replaced | Failure {
  if (!/^[gim]*$/.test(flags) || new Set(flags).size !== flags.length) return invalid(`flags must be a combination of g, i, and m (${flags})`);
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch (e) {
    return invalid(`invalid regular expression: ${e instanceof Error ? e.message : String(e)}`);
  }
  let count = 0;
  // 数を数える (同じ式で同じ所に当たる)。置き換えの文字の展開は String.replace に任せる
  text.replace(re, (m) => {
    count++;
    return m;
  });
  if (count === 0) return { text, count: 0, change: null };
  re.lastIndex = 0;
  const next = text.replace(re, replacement);
  if (new TextEncoder().encode(next).length > CONTENT_LIMIT_BYTES) return invalid('the note would exceed 1 MB after replacement');
  return { text: next, count, change: minimalChange(text, next) };
}
