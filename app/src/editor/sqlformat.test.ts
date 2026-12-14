import { describe, expect, it } from 'vitest';
import { formatSqlRange } from './sqlformat';

/** change を当てた後の本文 */
function apply(doc: string, r: ReturnType<typeof formatSqlRange>): string {
  if ('error' in r) throw new Error(r.error);
  if (!r.change) return doc;
  return doc.slice(0, r.change.from) + r.change.insert + doc.slice(r.change.to);
}

describe('formatSqlRange (spec 01 D33)', () => {
  it('選んでいなければ全文を整え、キーワードは大文字・字下げは空白 2 つ', () => {
    const doc = 'select a, b from t where x = 1';
    expect(apply(doc, formatSqlRange(doc, 0, 0))).toBe('SELECT\n  a,\n  b\nFROM\n  t\nWHERE\n  x = 1');
  });

  it('全文の前後の空白・末尾の改行は残す', () => {
    const doc = '\nselect 1 from t;\n\n';
    expect(apply(doc, formatSqlRange(doc, 5, 5))).toBe('\nSELECT\n  1\nFROM\n  t;\n\n');
  });

  it('選んでいればその部分だけ整え、整えた所を選び直す', () => {
    const head = '-- 前置き\n';
    const sql = 'select a from t';
    const doc = `${head}${sql}\n-- 後ろ\n`;
    const r = formatSqlRange(doc, head.length, head.length + sql.length);
    expect(apply(doc, r)).toBe(`${head}SELECT\n  a\nFROM\n  t\n-- 後ろ\n`);
    if ('error' in r) throw new Error(r.error);
    const formatted = 'SELECT\n  a\nFROM\n  t';
    expect(r.selection).toEqual({ anchor: head.length, head: head.length + formatted.length });
  });

  it('PostgreSQL の書き方 (::・$1・ILIKE) を読める', () => {
    const doc = "select id::text from users where name ilike $1";
    expect(apply(doc, formatSqlRange(doc, 0, 0))).toBe('SELECT\n  id::TEXT\nFROM\n  users\nWHERE\n  name ILIKE $1');
  });

  it('変わる所だけを 1 つの change にする (前後の同じ所は含めない)', () => {
    const doc = 'SELECT\n  a\nFROM\n  t\nwhere\n  x = 1';
    const r = formatSqlRange(doc, 0, 0);
    if ('error' in r) throw new Error(r.error);
    expect(r.change).toEqual({ from: doc.indexOf('where'), to: doc.indexOf('where') + 5, insert: 'WHERE' });
  });

  it('もう整っていれば change は無い', () => {
    const doc = 'SELECT\n  a\nFROM\n  t';
    const r = formatSqlRange(doc, 0, 0);
    expect(r).toEqual({ change: null, selection: null });
  });

  it('空・空白だけなら何もしない', () => {
    expect(formatSqlRange('  \n', 0, 0)).toEqual({ change: null, selection: null });
  });

  it('読めない SQL は error を返す (本文は変えない)', () => {
    const r = formatSqlRange("select 'abc from t", 0, 0);
    expect('error' in r).toBe(true);
  });
});
