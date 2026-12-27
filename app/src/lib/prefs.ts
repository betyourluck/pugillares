// 画面の設定 (data_contract UiPrefs)。localStorage に置く — 起動直後に同期で読めるので、最初の描画から正しいテーマで出せる

import { DURATIONS, LANGUAGES, type Language } from './types';
import { t, type UiLanguagePref } from '../i18n';

export type Theme = 'dark' | 'light';
export type PreviewMode = 'off' | 'split';
/** ✕・Alt+F4 で窓を隠してトレイに残すか、終えるか (spec 01 D25) */
export type CloseAction = 'tray' | 'quit';

/** Ctrl+S の動き (spec 01 D38 の 3 回目 — data_contract UiPrefs pugi.ctrl_s) */
export type CtrlSAction = 'archive' | 'export';

export interface Prefs {
  theme: Theme;
  /** 文字サイズの段。0〜4 = 極小・小・標準・大・特大 (spec 01 D28) */
  fontLevel: number;
  /** 標準の文字サイズ (px)。各段は ここ × FONT_RATIOS。設定画面で数字で決める */
  fontBase: number;
  /** 書体。空なら既定の並び */
  fontFamily: string;
  ruler: boolean;
  /** エディタの行番号を出すか (spec 01 D38) */
  lineNumbers: boolean;
  /** 半角空白・タブ・全角空白・改行に印を出すか (spec 01 D38) */
  whitespace: boolean;
  /** タブの題を全角で何文字分まで出すか。2〜40 (spec 01 D39) */
  tabTitleChars: number;
  preview: PreviewMode;
  /** エディタの幅の割合 (右のペインがあるとき)。0.2〜0.8 (spec 01 D16) */
  splitRatio: number;
  /** 保持期間の欄に出す ms。DURATIONS の並び、1 つ以上 */
  durations: number[];
  /** 言語の欄に出すもの。LANGUAGES の並び、1 つ以上 */
  languages: Language[];
  /** 新しいメモの言語。languages のうちの 1 つ */
  defaultLanguage: Language;
  closeAction: CloseAction;
  /** タブを閉じるときにアーカイブにしまうか (spec 01 D38)。しまえないタブはふつうに閉じる */
  closeArchive: boolean;
  /** Ctrl+S でアーカイブにしまうか、ファイルに書き出すか (spec 01 D38 の 3 回目) */
  ctrlS: CtrlSAction;
  /** プレビューの文字の大きさ (%)。100% は fontBase の px。50〜200 の 10 刻み (spec 01 D29) */
  previewZoom: number;
  /** AI (MCP) が足したタブ (メモ・フォーム) へ切り替えるか (spec 03 D7) */
  aiSwitchTab: boolean;
  /** 切り替えるとき、窓も前に出すか。aiSwitchTab が false なら効かない (spec 03 D7) */
  aiRaiseWindow: boolean;
  /** 表示の言語。auto は OS に合わせる (spec 06 D2) */
  uiLang: UiLanguagePref;
}

/** 文字サイズの段の名前 (極小・小・標準・大・特大)。今の表示の言語で引く */
const FONT_LEVEL_KEYS = ['fontLevel.xs', 'fontLevel.s', 'fontLevel.m', 'fontLevel.l', 'fontLevel.xl'] as const;
export const FONT_LEVEL_COUNT = FONT_LEVEL_KEYS.length;
export function fontLevelLabel(level: number): string {
  return t(FONT_LEVEL_KEYS[level] ?? FONT_LEVEL_KEYS[2]);
}
/** 各段の比率 (spec 01 D28 — 利用者が選んだ。標準 14 で 11・12・14・18・21) */
export const FONT_RATIOS = [0.75, 0.875, 1, 1.25, 1.5] as const;
const MAX_LEVEL = FONT_LEVEL_COUNT - 1;
export const MIN_FONT = 8;
export const MAX_FONT = 48;
/** 既定の書体の並び。Fira Code は合字で |---| が線の絵になる */
export const DEFAULT_FONT_FAMILY = "'Fira Code', 'Cascadia Code', Consolas, 'SFMono-Regular', Menlo, monospace";

const KEYS = {
  theme: 'pugi.theme',
  /** v12 で廃止。pugi.font_level が無いときだけ読む */
  fontSize: 'pugi.font_size',
  fontLevel: 'pugi.font_level',
  fontBase: 'pugi.font_base',
  /** v19 で廃止 (D25 の 4 段の px)。pugi.font_base が無いときだけ 3 つ目 (中) を標準として読む */
  fontLevels: 'pugi.font_levels',
  fontFamily: 'pugi.font_family',
  ruler: 'pugi.ruler',
  lineNumbers: 'pugi.line_numbers',
  whitespace: 'pugi.whitespace',
  tabTitleChars: 'pugi.tab_title_chars',
  preview: 'pugi.preview',
  splitRatio: 'pugi.split_ratio',
  durations: 'pugi.durations',
  languages: 'pugi.languages',
  languagesKnown: 'pugi.languages_known',
  defaultLanguage: 'pugi.default_language',
  closeAction: 'pugi.close_action',
  closeArchive: 'pugi.close_archive',
  ctrlS: 'pugi.ctrl_s',
  previewZoom: 'pugi.preview_zoom',
  aiSwitchTab: 'pugi.ai_switch_tab',
  aiRaiseWindow: 'pugi.ai_raise_window',
  uiLang: 'pugi.ui_lang',
} as const;

export const DEFAULT_PREFS: Prefs = {
  theme: 'dark',
  fontLevel: 2,
  fontBase: 14,
  fontFamily: '',
  ruler: true,
  lineNumbers: true,
  whitespace: false,
  tabTitleChars: 14,
  preview: 'off',
  splitRatio: 0.5,
  durations: DURATIONS.map((d) => d.ms),
  languages: LANGUAGES.map((l) => l.value),
  defaultLanguage: 'markdown',
  closeAction: 'tray',
  closeArchive: false,
  ctrlS: 'archive',
  previewZoom: 100,
  aiSwitchTab: true,
  aiRaiseWindow: false,
  uiLang: 'auto',
};
export const MIN_SPLIT = 0.2;
export const MAX_SPLIT = 0.8;

/** 書体の名前を CSS の font-family にする。空なら既定の並び。名前 1 つなら引用し、等幅を後ろに足す。, や引用符があればそのまま */
export function cssFontFamily(name: string): string {
  const n = name.trim();
  if (!n) return DEFAULT_FONT_FAMILY;
  if (/[,'"]/.test(n)) return n;
  return `'${n}', monospace`;
}

/** 標準の px から 5 段の px。四捨五入して 8〜48 に寄せる */
export function levelPxs(base: number): number[] {
  return FONT_RATIOS.map((r) => clampFontSize(base * r));
}

export function fontPx(p: Pick<Prefs, 'fontLevel' | 'fontBase'>): number {
  return levelPxs(p.fontBase)[clampLevel(p.fontLevel)];
}

export function clampFontSize(n: number): number {
  if (!Number.isFinite(n)) return 14;
  return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(n)));
}

export function clampLevel(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.fontLevel;
  return Math.min(MAX_LEVEL, Math.max(0, Math.round(n)));
}

/** Ctrl+ホイールの 1 段。5 段を 1 つずつ、端で止まる (spec 01 D25・D28) */
export function zoomStep(level: number, step: 1 | -1): number {
  return clampLevel(level + step);
}

/** px に一番近い段。同じ近さなら小さい方 */
function nearestLevel(px: number, levels: number[]): number {
  let best = 0;
  levels.forEach((l, i) => {
    if (Math.abs(l - px) < Math.abs(levels[best] - px)) best = i;
  });
  return best;
}

export const MIN_PREVIEW_ZOOM = 50;
export const MAX_PREVIEW_ZOOM = 200;

/** プレビューの大きさを 50〜200% の 10 刻みに寄せる。読めなければ 100 (spec 01 D29) */
export function clampPreviewZoom(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.previewZoom;
  return Math.min(MAX_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, Math.round(n / 10) * 10));
}

/** プレビューの −・＋・Ctrl+ホイールの 1 回。10% ずつ、端で止まる */
export function previewZoomStep(zoom: number, step: 1 | -1): number {
  return clampPreviewZoom(zoom + step * 10);
}

export const MIN_TAB_TITLE = 2;
export const MAX_TAB_TITLE = 40;

/** タブの題の文字数を 2〜40 の整数に寄せる。読めなければ 14 (spec 01 D39) */
export function clampTabTitle(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.tabTitleChars;
  return Math.min(MAX_TAB_TITLE, Math.max(MIN_TAB_TITLE, Math.round(n)));
}

/** 仕切りの位置を 0.2〜0.8 に寄せ、小数 2 桁に丸める。読めなければ半分 */
export function clampSplit(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.splitRatio;
  return Math.round(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, n)) * 100) / 100;
}

/** 標準の px。pugi.font_base が無ければ、D25 の 4 段の px (pugi.font_levels) の 3 つ目 (中) を読む (spec 01 D28) */
function parseBase(base: string | null, oldLevels: string | null): number {
  // 空の文字列は Number で 0 になるので、数字だけのものを受ける
  if (base !== null) return /^\d+$/.test(base.trim()) ? clampFontSize(Number(base)) : DEFAULT_PREFS.fontBase;
  const parts = oldLevels?.split(',').map((x) => x.trim()) ?? [];
  if (parts.length === 4 && /^\d+$/.test(parts[2])) return clampFontSize(Number(parts[2]));
  return DEFAULT_PREFS.fontBase;
}

/** 決まった並び (all) のうち、picked にあるものだけ。1 つも無ければ全部 */
/** pugi.languages_known が無いとき — 前身と同じ 10 種を知っていた (data_contract v23) */
const PREDECESSOR_LANGUAGES = ['markdown', 'javascript', 'typescript', 'python', 'rust', 'html', 'css', 'json', 'sql', 'plaintext'];

function pickIn<T>(all: readonly T[], picked: readonly T[]): T[] {
  const out = all.filter((x) => picked.includes(x));
  return out.length > 0 ? out : [...all];
}

function parseList<T>(raw: string | null, all: readonly T[], parse: (s: string) => T): T[] {
  if (raw === null) return [...all];
  return pickIn(all, raw.split(',').map((s) => parse(s.trim())));
}

/** 欄に出す選択肢。一覧 (shown) に無くても、いまのタブの値 (current) は出す。並びは all のまま */
export function visibleChoices<T>(all: readonly T[], shown: readonly T[], current: T | undefined): T[] {
  return all.filter((x) => shown.includes(x) || x === current);
}

/** 一覧と既定の言語を整える (設定画面で変えたときも通す) */
export function normalizePrefs(p: Prefs): Prefs {
  const durations = pickIn(DEFAULT_PREFS.durations, p.durations);
  const languages = pickIn(DEFAULT_PREFS.languages, p.languages);
  const defaultLanguage = languages.includes(p.defaultLanguage) ? p.defaultLanguage : languages[0];
  return {
    ...p,
    fontLevel: clampLevel(p.fontLevel),
    fontBase: clampFontSize(p.fontBase),
    fontFamily: p.fontFamily.trim(),
    previewZoom: clampPreviewZoom(p.previewZoom),
    tabTitleChars: clampTabTitle(p.tabTitleChars),
    durations,
    languages,
    defaultLanguage,
  };
}

/** 「既定に戻す」: 書体・文字サイズ・一覧・既定の言語・閉じたとき。テーマ・ルーラー・行番号・空白の印・閉じたらしまう (D38)・タブの題の文字数 (D39)・プレビュー・仕切り・表示の言語は残す (spec 01 D25・spec 06)。
 *  AI のタブの切り替えも残す (MCP の設定と同じく別に決めるもの — spec 03 D7) */
export function resetPrefs(p: Prefs): Prefs {
  return {
    ...DEFAULT_PREFS,
    theme: p.theme,
    ruler: p.ruler,
    lineNumbers: p.lineNumbers,
    whitespace: p.whitespace,
    tabTitleChars: p.tabTitleChars,
    // 閉じたらしまう (D38) も残す — 既定 (消す) に戻ると、閉じたタブが知らずに消える
    closeArchive: p.closeArchive,
    ctrlS: p.ctrlS,
    preview: p.preview,
    splitRatio: p.splitRatio,
    aiSwitchTab: p.aiSwitchTab,
    aiRaiseWindow: p.aiRaiseWindow,
    uiLang: p.uiLang,
  };
}

export function loadPrefs(storage: Storage = localStorage): Prefs {
  const theme = storage.getItem(KEYS.theme);
  const level = storage.getItem(KEYS.fontLevel);
  const oldSize = storage.getItem(KEYS.fontSize);
  const ruler = storage.getItem(KEYS.ruler);
  const preview = storage.getItem(KEYS.preview);
  const split = storage.getItem(KEYS.splitRatio);
  const close = storage.getItem(KEYS.closeAction);
  const zoom = storage.getItem(KEYS.previewZoom);
  const fontBase = parseBase(storage.getItem(KEYS.fontBase), storage.getItem(KEYS.fontLevels));
  const fontLevel =
    level !== null
      ? clampLevel(Number.parseInt(level, 10))
      : oldSize !== null && Number.isFinite(Number.parseInt(oldSize, 10))
        ? nearestLevel(Number.parseInt(oldSize, 10), levelPxs(fontBase))
        : DEFAULT_PREFS.fontLevel;
  const known = storage.getItem(KEYS.languagesKnown)?.split(',') ?? PREDECESSOR_LANGUAGES;
  // 前に書いた一覧に、そのとき知らなかった言語 (後から足した — Lean は v23) を足す (spec 05 D8)
  const stored = storage.getItem(KEYS.languages);
  const added = DEFAULT_PREFS.languages.filter((l) => !known.includes(l));
  const languages = pickIn(DEFAULT_PREFS.languages, [...parseList(stored, DEFAULT_PREFS.languages, (s) => s as Language), ...added]);
  return normalizePrefs({
    theme: theme === 'light' ? 'light' : 'dark',
    fontLevel,
    fontBase,
    fontFamily: storage.getItem(KEYS.fontFamily) ?? '',
    ruler: ruler !== 'false',
    lineNumbers: storage.getItem(KEYS.lineNumbers) !== 'false',
    whitespace: storage.getItem(KEYS.whitespace) === 'true',
    tabTitleChars: clampTabTitle(Number.parseInt(storage.getItem(KEYS.tabTitleChars) ?? '', 10)),
    preview: preview === 'split' ? 'split' : 'off',
    splitRatio: split === null ? DEFAULT_PREFS.splitRatio : clampSplit(Number.parseFloat(split)),
    durations: parseList(storage.getItem(KEYS.durations), DEFAULT_PREFS.durations, Number),
    languages,
    defaultLanguage: (storage.getItem(KEYS.defaultLanguage) as Language | null) ?? DEFAULT_PREFS.defaultLanguage,
    closeAction: close === 'quit' ? 'quit' : 'tray',
    closeArchive: storage.getItem(KEYS.closeArchive) === 'true',
    ctrlS: storage.getItem(KEYS.ctrlS) === 'export' ? 'export' : 'archive',
    previewZoom: zoom === null ? DEFAULT_PREFS.previewZoom : clampPreviewZoom(Number.parseInt(zoom, 10)),
    aiSwitchTab: storage.getItem(KEYS.aiSwitchTab) !== 'false',
    aiRaiseWindow: storage.getItem(KEYS.aiRaiseWindow) === 'true',
    uiLang: parseUiLang(storage.getItem(KEYS.uiLang)),
  });
}

export function savePrefs(p: Prefs, storage: Storage = localStorage): void {
  storage.setItem(KEYS.theme, p.theme);
  storage.setItem(KEYS.fontLevel, String(p.fontLevel));
  storage.setItem(KEYS.fontBase, String(p.fontBase));
  storage.removeItem(KEYS.fontLevels);
  storage.setItem(KEYS.fontFamily, p.fontFamily);
  storage.removeItem(KEYS.fontSize);
  storage.setItem(KEYS.ruler, p.ruler ? 'true' : 'false');
  storage.setItem(KEYS.lineNumbers, p.lineNumbers ? 'true' : 'false');
  storage.setItem(KEYS.whitespace, p.whitespace ? 'true' : 'false');
  storage.setItem(KEYS.tabTitleChars, String(p.tabTitleChars));
  storage.setItem(KEYS.preview, p.preview);
  storage.setItem(KEYS.splitRatio, String(p.splitRatio));
  storage.setItem(KEYS.durations, p.durations.join(','));
  storage.setItem(KEYS.languages, p.languages.join(','));
  storage.setItem(KEYS.languagesKnown, DEFAULT_PREFS.languages.join(','));
  storage.setItem(KEYS.defaultLanguage, p.defaultLanguage);
  storage.setItem(KEYS.closeAction, p.closeAction);
  storage.setItem(KEYS.closeArchive, p.closeArchive ? 'true' : 'false');
  storage.setItem(KEYS.ctrlS, p.ctrlS);
  storage.setItem(KEYS.previewZoom, String(p.previewZoom));
  storage.setItem(KEYS.aiSwitchTab, p.aiSwitchTab ? 'true' : 'false');
  storage.setItem(KEYS.aiRaiseWindow, p.aiRaiseWindow ? 'true' : 'false');
  storage.setItem(KEYS.uiLang, p.uiLang);
}

function parseUiLang(raw: string | null): UiLanguagePref {
  return raw === 'ja' || raw === 'en' ? raw : 'auto';
}
