// spec 06 D1・D2・D6: 手書きの t() と辞書の網
import { afterEach, describe, expect, it, vi } from 'vitest';

// 型の無い node:fs は名前を変数で渡す。jsdom の下では import.meta.url が file: でないので、テストを回す所 (app/) からの道で読む (styles.test と同じ)
const fsName = 'node:fs';
const { readFileSync, readdirSync, statSync } = (await import(/* @vite-ignore */ fsName)) as {
  readFileSync(path: string, enc: 'utf8'): string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean };
};
import ja from '../locales/ja.json';
import en from '../locales/en.json';
import { detectLanguage, getLanguage, noteTitle, resolveLanguage, setLanguage, subscribeLanguage, t } from './index';

afterEach(() => setLanguage('ja'));

function flatten(node: unknown, prefix = ''): Record<string, string> {
  if (typeof node === 'string') return { [prefix]: node };
  return Object.assign({}, ...Object.entries(node as Record<string, unknown>).map(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k)));
}

describe('辞書', () => {
  it('ja と en の鍵の集合が一致する (訳の漏れ・余りを作らない)', () => {
    expect(Object.keys(flatten(en)).sort()).toEqual(Object.keys(flatten(ja)).sort());
  });

  it('空の値が無い', () => {
    for (const dict of [ja, en]) for (const [k, v] of Object.entries(flatten(dict))) expect(v.trim(), k).not.toBe('');
  });

  it('差し込み {name} の名前が ja と en で同じ', () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const fen = flatten(en);
    for (const [k, v] of Object.entries(flatten(ja))) expect(names(fen[k]), k).toEqual(names(v));
  });

  it('画面のコードに字面で書いた鍵が辞書にある', () => {
    const src = 'src/';
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const p = `${dir}/${name}`;
        if (statSync(p).isDirectory()) return name === 'locales' ? [] : walk(p);
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
      });
    const keys = flatten(ja);
    const missing: string[] = [];
    for (const file of walk('src')) {
      for (const m of readFileSync(file, 'utf8').matchAll(/(?<![\w$.])t\(\s*(['"])([A-Za-z][\w-]*(?:\.[\w-]+)+)\1/g)) {
        if (!(m[2] in keys)) missing.push(`${m[2]} (${file.slice(src.length)})`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('t (spec 06 D1)', () => {
  it('今の言語の文を引き、{name} を差し込む', () => {
    setLanguage('en');
    expect(t('app.saveFailed', { reason: 'disk' })).toBe("Couldn't save: disk");
    setLanguage('ja');
    expect(t('app.saveFailed', { reason: 'disk' })).toBe('保存できません: disk');
  });

  it('無い鍵はそのまま出す', () => {
    expect(t('no.such.key')).toBe('no.such.key');
  });
});

describe('表示の言語 (spec 06 D2)', () => {
  it('自動は navigator.language が ja で始まれば ja、ほかは en', () => {
    expect(detectLanguage('ja')).toBe('ja');
    expect(detectLanguage('ja-JP')).toBe('ja');
    expect(detectLanguage('en-US')).toBe('en');
    expect(detectLanguage('zh-CN')).toBe('en');
    expect(detectLanguage('')).toBe('en');
    expect(resolveLanguage('ja', 'en-US')).toBe('ja');
    expect(resolveLanguage('en', 'ja-JP')).toBe('en');
    expect(resolveLanguage('auto', 'ja-JP')).toBe('ja');
  });

  it('切り替えると知らせ、html の lang も変える。同じ言語なら知らせない', () => {
    const fn = vi.fn();
    const off = subscribeLanguage(fn);
    setLanguage('en');
    expect(getLanguage()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    setLanguage('en');
    expect(fn).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('無題の題 (spec 06 D4)', () => {
  it('日本語・英語どちらの無題も今の言語で出す。ほかの題はそのまま', () => {
    expect(noteTitle('Untitled')).toBe('無題のメモ');
    setLanguage('en');
    expect(noteTitle('無題のメモ')).toBe('Untitled');
    expect(noteTitle('買い物')).toBe('買い物');
  });
});
