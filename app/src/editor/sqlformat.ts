// SQL の整形 (spec 01 D33)。sql-formatter の PostgreSQL の分だけを使う。
// このファイルは初めて整形したときに読む (host が import() する — 起動の道筋に入れない。D9)
import { formatDialect, postgresql } from 'sql-formatter';
import { minimalChange, type TextChange } from './diff';

export type SqlFormatResult =
  | {
      change: TextChange | null;
      /** 選んだ所を整えたときは、整えた所を選び直す。全文なら null (カーソルは change に合わせて動く) */
      selection: { anchor: number; head: number } | null;
    }
  | { error: string };

const NOTHING: SqlFormatResult = { change: null, selection: null };

/** 選んだ所 (from < to) か、選んでいなければ全文を整える。前後の空白・末尾の改行は残す */
export function formatSqlRange(doc: string, from: number, to: number): SqlFormatResult {
  const whole = from === to;
  const start = whole ? 0 : Math.min(from, to);
  const end = whole ? doc.length : Math.max(from, to);
  const part = doc.slice(start, end);
  const lead = /^\s*/.exec(part)![0];
  const core = part.slice(lead.length).trimEnd();
  if (!core) return NOTHING;
  const trail = part.slice(lead.length + core.length);
  let formatted: string;
  try {
    formatted = formatDialect(core, { dialect: postgresql, keywordCase: 'upper', dataTypeCase: 'upper', tabWidth: 2 });
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    return { error: text.split('\n')[0] };
  }
  const nextPart = lead + formatted + trail;
  const c = minimalChange(part, nextPart);
  if (!c) return NOTHING;
  const change = { from: start + c.from, to: start + c.to, insert: c.insert };
  const selection = whole ? null : { anchor: start + lead.length, head: start + lead.length + formatted.length };
  return { change, selection };
}
