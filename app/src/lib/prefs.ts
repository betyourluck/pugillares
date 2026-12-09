// 画面の設定 (data_contract UiPrefs)。localStorage に置く — 起動直後に同期で読めるので、最初の描画から正しいテーマで出せる

export type Theme = 'dark' | 'light';
export type PreviewMode = 'off' | 'split';

export interface Prefs {
  theme: Theme;
  fontSize: number;
  ruler: boolean;
  preview: PreviewMode;
}

export const FONT_SIZES = [11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32] as const;
export const MIN_FONT = 11;
export const MAX_FONT = 32;

const KEYS = {
  theme: 'pugi.theme',
  fontSize: 'pugi.font_size',
  ruler: 'pugi.ruler',
  preview: 'pugi.preview',
} as const;

export const DEFAULT_PREFS: Prefs = { theme: 'dark', fontSize: 14, ruler: true, preview: 'off' };

export function clampFontSize(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_PREFS.fontSize;
  return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(n)));
}

export function loadPrefs(storage: Storage = localStorage): Prefs {
  const theme = storage.getItem(KEYS.theme);
  const font = storage.getItem(KEYS.fontSize);
  const ruler = storage.getItem(KEYS.ruler);
  const preview = storage.getItem(KEYS.preview);
  return {
    theme: theme === 'light' ? 'light' : 'dark',
    fontSize: font === null ? DEFAULT_PREFS.fontSize : clampFontSize(Number.parseInt(font, 10)),
    ruler: ruler !== 'false',
    preview: preview === 'split' ? 'split' : 'off',
  };
}

export function savePrefs(p: Prefs, storage: Storage = localStorage): void {
  storage.setItem(KEYS.theme, p.theme);
  storage.setItem(KEYS.fontSize, String(p.fontSize));
  storage.setItem(KEYS.ruler, p.ruler ? 'true' : 'false');
  storage.setItem(KEYS.preview, p.preview);
}
