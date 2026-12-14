// 表示の言語 (spec 06)。Lorekeel と同じ手書きの t(鍵, { name }) — 鍵は area.key の形。部品を足さない (spec 01 D9)。
//
// - 辞書は locales/ja.json・en.json (Fuseforks と同じ置き場)。訳が無ければ ja、それも無ければ鍵をそのまま出す
// - 言語は 1 つの値。React は useLanguage() で読み、変わったら描き直す (App の一番上で読めば下は全部描き直る)
// - 既定は ja。機械の言語からは暗黙に決めない (テストと CI で結果を変えないため — spec 06 D6)。自動は resolveLanguage で明示して決める
import { useSyncExternalStore } from 'react';
import ja from '../locales/ja.json';
import en from '../locales/en.json';

export type UiLanguage = 'ja' | 'en';
/** 設定の値。auto は OS (navigator.language) に合わせる */
export type UiLanguagePref = 'auto' | UiLanguage;

type Dict = { [key: string]: string | Dict };
const DICTS: Record<UiLanguage, Dict> = { ja, en };

let current: UiLanguage = 'ja';
const listeners = new Set<() => void>();

/** navigator.language が ja で始まれば ja、ほかは en */
export function detectLanguage(nav: string): UiLanguage {
  return /^ja(?:-|$)/i.test(nav) ? 'ja' : 'en';
}

export function resolveLanguage(pref: UiLanguagePref, nav: string = navigator.language): UiLanguage {
  return pref === 'auto' ? detectLanguage(nav) : pref;
}

export function getLanguage(): UiLanguage {
  return current;
}

export function setLanguage(lang: UiLanguage): void {
  document.documentElement.lang = lang;
  if (lang === current) return;
  current = lang;
  for (const fn of [...listeners]) fn();
}

export function subscribeLanguage(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 今の言語。変わると描き直す */
export function useLanguage(): UiLanguage {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

function lookup(dict: Dict, key: string): string | undefined {
  let node: string | Dict | undefined = dict;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || !(part in node)) return undefined;
    node = node[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** 辞書を引く。{name} を params で差し込む (複数形・格変化は扱わない) */
export function t(key: string, params?: Record<string, string | number>): string {
  const raw = lookup(DICTS[current], key) ?? lookup(DICTS.ja, key) ?? key;
  return params ? raw.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : raw;
}

/** Rust が付ける無題の題 (作った時の言語で保存される — spec 06 D4)。どちらも今の言語で出す */
const UNTITLED_TITLES = ['無題のメモ', 'Untitled'];

export function noteTitle(title: string): string {
  return UNTITLED_TITLES.includes(title) ? t('note.untitled') : title;
}
