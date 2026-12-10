import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, clampFontSize, clampSplit, loadPrefs, savePrefs, zoomStep } from './prefs';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('prefs', () => {
  it('何も無ければ前身と同じ既定 (ダーク・14px・ルーラーあり)', () => {
    expect(loadPrefs(memoryStorage())).toEqual(DEFAULT_PREFS);
  });
  it('書いて読める', () => {
    const s = memoryStorage();
    savePrefs({ theme: 'light', fontSize: 20, ruler: false, preview: 'split', splitRatio: 0.35 }, s);
    expect(loadPrefs(s)).toEqual({ theme: 'light', fontSize: 20, ruler: false, preview: 'split', splitRatio: 0.35 });
  });
  it('壊れた値は既定か範囲内に寄せる', () => {
    const s = memoryStorage();
    s.setItem('pugi.font_size', '999');
    s.setItem('pugi.theme', 'purple');
    expect(loadPrefs(s).fontSize).toBe(32);
    expect(loadPrefs(s).theme).toBe('dark');
    expect(clampFontSize(Number.NaN)).toBe(14);
  });
  it('仕切りの位置は 0.2〜0.8 に寄せ、読めなければ半分 (spec 01 D16)', () => {
    const s = memoryStorage();
    expect(loadPrefs(s).splitRatio).toBe(0.5);
    s.setItem('pugi.split_ratio', '0.95');
    expect(loadPrefs(s).splitRatio).toBe(0.8);
    s.setItem('pugi.split_ratio', '0.05');
    expect(loadPrefs(s).splitRatio).toBe(0.2);
    s.setItem('pugi.split_ratio', 'wide');
    expect(loadPrefs(s).splitRatio).toBe(0.5);
    expect(clampSplit(Number.NaN)).toBe(0.5);
  });
  it('Ctrl+ホイールは段の次の大きさへ。スライダーで段の間 (17px) にいても段を飛ばさない (spec 01 D21)', () => {
    expect(zoomStep(14, 1)).toBe(16);
    expect(zoomStep(14, -1)).toBe(13);
    expect(zoomStep(17, 1)).toBe(18);
    expect(zoomStep(17, -1)).toBe(16);
    expect(zoomStep(32, 1)).toBe(32);
    expect(zoomStep(11, -1)).toBe(11);
  });
});
