// 画面の設定 (data_contract UiPrefs)。localStorage に置く — 起動直後に同期で読めるので、最初の描画から正しいテーマで出せる

export type Theme = 'dark' | 'light';
export type PreviewMode = 'off' | 'split';

export interface Prefs {
  theme: Theme;
  fontSize: number;
  ruler: boolean;
  preview: PreviewMode;
  /** エディタの幅の割合 (右のペインがあるとき)。0.2〜0.8 (spec 01 D16) */
  splitRatio: number;
}

export const FONT_SIZES = [11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32] as const;
export const MIN_FONT = 11;
export const MAX_FONT = 32;

const KEYS = {
  theme: 'pugi.theme',
  fontSize: 'pugi.font_size',
  ruler: 'pugi.ruler',
  preview: 'pugi.preview',
  splitRatio: 'pugi.split_ratio',
} as const;

export const DEFAULT_PREFS: Prefs = { theme: 'dark', fontSize: 14, ruler: true, preview: 'off', splitRatio: 0.5 };
export const MIN_SPLIT = 0.2;
export const MAX_SPLIT = 0.8;

export function clampFontSize(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.fontSize;
  return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(n)));
}

/** Ctrl+ホイールの 1 段。今より大きい (小さい) 次の段へ。スライダーで段の間にいても段を飛ばさない (spec 01 D21) */
export function zoomStep(current: number, step: 1 | -1): number {
  const next = step > 0 ? FONT_SIZES.find((s) => s > current) : [...FONT_SIZES].reverse().find((s) => s < current);
  return clampFontSize(next ?? current);
}

/** 仕切りの位置を 0.2〜0.8 に寄せ、小数 2 桁に丸める。読めなければ半分 */
export function clampSplit(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.splitRatio;
  return Math.round(Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, n)) * 100) / 100;
}

export function loadPrefs(storage: Storage = localStorage): Prefs {
  const theme = storage.getItem(KEYS.theme);
  const font = storage.getItem(KEYS.fontSize);
  const ruler = storage.getItem(KEYS.ruler);
  const preview = storage.getItem(KEYS.preview);
  const split = storage.getItem(KEYS.splitRatio);
  return {
    theme: theme === 'light' ? 'light' : 'dark',
    fontSize: font === null ? DEFAULT_PREFS.fontSize : clampFontSize(Number.parseInt(font, 10)),
    ruler: ruler !== 'false',
    preview: preview === 'split' ? 'split' : 'off',
    splitRatio: split === null ? DEFAULT_PREFS.splitRatio : clampSplit(Number.parseFloat(split)),
  };
}

export function savePrefs(p: Prefs, storage: Storage = localStorage): void {
  storage.setItem(KEYS.theme, p.theme);
  storage.setItem(KEYS.fontSize, String(p.fontSize));
  storage.setItem(KEYS.ruler, p.ruler ? 'true' : 'false');
  storage.setItem(KEYS.preview, p.preview);
  storage.setItem(KEYS.splitRatio, String(p.splitRatio));
}
