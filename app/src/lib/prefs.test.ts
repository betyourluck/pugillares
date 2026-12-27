import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, clampPreviewZoom, clampTabTitle, clampSplit, fontPx, levelPxs, loadPrefs, previewZoomStep, resetPrefs, savePrefs, visibleChoices, zoomStep } from './prefs';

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
  it('何も無ければ既定 (ダーク・標準 14px・ルーラーあり・一覧は全部・閉じるとトレイ)', () => {
    const p = loadPrefs(memoryStorage());
    expect(p).toEqual(DEFAULT_PREFS);
    expect(fontPx(p)).toBe(14);
    expect(p.fontBase).toBe(14);
    expect(p.fontLevel).toBe(2);
    expect(p.durations).toHaveLength(6);
    expect(p.languages).toHaveLength(11);
    expect(p.defaultLanguage).toBe('markdown');
    expect(p.closeAction).toBe('tray');
    expect(p.fontFamily).toBe('');
    expect(p.aiSwitchTab).toBe(true);
    expect(p.aiRaiseWindow).toBe(false);
    expect(p.uiLang).toBe('auto');
  });
  it('行番号は既定で出し、空白の印は既定で出さない。書いて読め、既定に戻しても残す (spec 01 D38)', () => {
    const s = memoryStorage();
    expect(loadPrefs(s).lineNumbers).toBe(true);
    expect(loadPrefs(s).whitespace).toBe(false);
    const p = { ...DEFAULT_PREFS, lineNumbers: false, whitespace: true };
    savePrefs(p, s);
    expect(s.getItem('pugi.line_numbers')).toBe('false');
    expect(s.getItem('pugi.whitespace')).toBe('true');
    expect(loadPrefs(s)).toEqual(p);
    expect(resetPrefs(p).lineNumbers).toBe(false);
    expect(resetPrefs(p).whitespace).toBe(true);
  });
  it('表示の言語は auto・ja・en。ほかは auto (spec 06 D2)', () => {
    const s = memoryStorage();
    s.setItem('pugi.ui_lang', 'en');
    expect(loadPrefs(s).uiLang).toBe('en');
    s.setItem('pugi.ui_lang', 'fr');
    expect(loadPrefs(s).uiLang).toBe('auto');
    savePrefs({ ...DEFAULT_PREFS, uiLang: 'ja' }, s);
    expect(s.getItem('pugi.ui_lang')).toBe('ja');
  });
  it('既定に戻しても表示の言語は残す', () => {
    expect(resetPrefs({ ...DEFAULT_PREFS, uiLang: 'en' }).uiLang).toBe('en');
  });
  it('書いて読める', () => {
    const s = memoryStorage();
    const p = {
      ...DEFAULT_PREFS,
      theme: 'light' as const,
      fontLevel: 4,
      fontBase: 16,
      fontFamily: 'BIZ UDGothic',
      ruler: false,
      preview: 'split' as const,
      splitRatio: 0.35,
      durations: [3_600_000, 604_800_000],
      languages: ['python' as const, 'sql' as const],
      defaultLanguage: 'sql' as const,
      closeAction: 'quit' as const,
      previewZoom: 130,
      aiSwitchTab: false,
      aiRaiseWindow: true,
      uiLang: 'en' as const,
    };
    savePrefs(p, s);
    expect(loadPrefs(s)).toEqual(p);
    expect(fontPx(loadPrefs(s))).toBe(24);
  });
  it('壊れた値は既定か範囲内に寄せる', () => {
    const s = memoryStorage();
    s.setItem('pugi.theme', 'purple');
    s.setItem('pugi.font_level', '9');
    s.setItem('pugi.font_base', 'abc');
    s.setItem('pugi.durations', '5,6');
    s.setItem('pugi.languages', 'cobol');
    s.setItem('pugi.default_language', 'cobol');
    s.setItem('pugi.close_action', 'explode');
    const p = loadPrefs(s);
    expect(p.theme).toBe('dark');
    expect(p.fontLevel).toBe(4);
    expect(p.fontBase).toBe(14);
    expect(p.durations).toEqual(DEFAULT_PREFS.durations);
    expect(p.languages).toEqual(DEFAULT_PREFS.languages);
    expect(p.defaultLanguage).toBe('markdown');
    expect(p.closeAction).toBe('tray');
    s.setItem('pugi.font_base', '99');
    expect(loadPrefs(s).fontBase).toBe(48);
    s.setItem('pugi.font_base', '2');
    expect(loadPrefs(s).fontBase).toBe(8);
  });
  it('プレビューの大きさは 50〜200% の 10 刻み。読めなければ 100 (spec 01 D29)', () => {
    expect(DEFAULT_PREFS.previewZoom).toBe(100);
    expect(clampPreviewZoom(250)).toBe(200);
    expect(clampPreviewZoom(30)).toBe(50);
    expect(clampPreviewZoom(114)).toBe(110);
    expect(clampPreviewZoom(Number.NaN)).toBe(100);
    expect(previewZoomStep(100, 1)).toBe(110);
    expect(previewZoomStep(50, -1)).toBe(50);
    expect(previewZoomStep(200, 1)).toBe(200);
    const s = memoryStorage();
    s.setItem('pugi.preview_zoom', 'abc');
    expect(loadPrefs(s).previewZoom).toBe(100);
    s.setItem('pugi.preview_zoom', '999');
    expect(loadPrefs(s).previewZoom).toBe(200);
  });
  it('5 段の px は標準 × 0.75・0.875・1・1.25・1.5 を四捨五入し、8〜48 に寄せる (spec 01 D28)', () => {
    expect(levelPxs(14)).toEqual([11, 12, 14, 18, 21]);
    expect(levelPxs(16)).toEqual([12, 14, 16, 20, 24]);
    expect(levelPxs(40)).toEqual([30, 35, 40, 48, 48]);
    expect(levelPxs(8)).toEqual([8, 8, 8, 10, 12]);
    expect(fontPx({ fontLevel: 4, fontBase: 14 })).toBe(21);
  });
  it('D25 の 4 段の px (pugi.font_levels) は、3 つ目 (中) を標準として読み、書くときに消す。段の番号はそのまま (spec 01 D28)', () => {
    const s = memoryStorage();
    s.setItem('pugi.font_levels', '10,13,15,22');
    s.setItem('pugi.font_level', '3');
    const p = loadPrefs(s);
    expect(p.fontBase).toBe(15);
    expect(p.fontLevel).toBe(3);
    savePrefs(p, s);
    expect(s.getItem('pugi.font_levels')).toBeNull();
    expect(s.getItem('pugi.font_base')).toBe('15');
    // font_base があれば font_levels は見ない
    s.setItem('pugi.font_levels', '10,13,30,22');
    expect(loadPrefs(s).fontBase).toBe(15);
  });
  it('今の版の px (pugi.font_size) は一番近い段に寄せる (spec 01 D25)', () => {
    const s = memoryStorage();
    s.setItem('pugi.font_size', '20');
    expect(loadPrefs(s).fontLevel).toBe(4);
    s.setItem('pugi.font_size', '13');
    expect(loadPrefs(s).fontLevel).toBe(1);
    s.setItem('pugi.font_level', '0');
    expect(loadPrefs(s).fontLevel).toBe(0);
  });
  it('一覧は決まった並びにそろえ、既定の言語が一覧に無ければ一覧の先頭', () => {
    const s = memoryStorage();
    s.setItem('pugi.durations', '604800000,3600000,3600000');
    s.setItem('pugi.languages', 'sql,python');
    s.setItem('pugi.default_language', 'markdown');
    const p = loadPrefs(s);
    expect(p.durations).toEqual([3_600_000, 604_800_000]);
    expect(p.languages).toEqual(['python', 'sql', 'lean']);
    expect(p.defaultLanguage).toBe('python');
  });
  it('後から足した言語 (Lean) は、前に書いた一覧にも出る。外したものは外したまま (spec 05 D8・pugi.languages_known)', () => {
    const s = memoryStorage();
    s.setItem('pugi.languages', 'markdown,python');
    expect(loadPrefs(s).languages).toEqual(['markdown', 'python', 'lean']);
    savePrefs({ ...loadPrefs(s), languages: ['markdown', 'python'] }, s);
    expect(s.getItem('pugi.languages_known')).toContain('lean');
    expect(loadPrefs(s).languages).toEqual(['markdown', 'python']);
  });
  it('欄に出す選択肢: 一覧に無くても、いまのタブの値は出す', () => {
    const all = [1, 2, 3, 4];
    expect(visibleChoices(all, [2, 4], 4)).toEqual([2, 4]);
    expect(visibleChoices(all, [2, 4], 3)).toEqual([2, 3, 4]);
  });
  it('既定に戻すのは書体・文字サイズ・一覧・既定の言語・閉じたとき。テーマ・ルーラー・プレビュー・仕切りは残す', () => {
    const p = {
      ...DEFAULT_PREFS,
      theme: 'light' as const,
      ruler: false,
      preview: 'split' as const,
      splitRatio: 0.3,
      fontLevel: 0,
      fontBase: 20,
      previewZoom: 150,
      aiSwitchTab: false,
      aiRaiseWindow: true,
      fontFamily: 'Meiryo',
      durations: [3_600_000],
      languages: ['sql' as const],
      defaultLanguage: 'sql' as const,
      closeAction: 'quit' as const,
    };
    // AI のタブの切り替え (spec 03 D7) は MCP の設定と同じく戻さない
    expect(resetPrefs(p)).toEqual({
      ...DEFAULT_PREFS,
      theme: 'light',
      ruler: false,
      preview: 'split',
      splitRatio: 0.3,
      aiSwitchTab: false,
      aiRaiseWindow: true,
    });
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
  it('Ctrl+ホイールは 5 段を 1 つずつ。端で止まる (spec 01 D25・D28)', () => {
    expect(zoomStep(2, 1)).toBe(3);
    expect(zoomStep(2, -1)).toBe(1);
    expect(zoomStep(3, 1)).toBe(4);
    expect(zoomStep(4, 1)).toBe(4);
    expect(zoomStep(0, -1)).toBe(0);
  });
});

describe('タブの題の文字数 (spec 01 D39)', () => {
  it('2〜40 に寄せ、読めなければ 14。書いて読め、「既定に戻す」でも残す', () => {
    expect(clampTabTitle(1)).toBe(2);
    expect(clampTabTitle(99)).toBe(40);
    expect(clampTabTitle(Number.NaN)).toBe(14);
    localStorage.clear();
    expect(loadPrefs().tabTitleChars).toBe(14);
    const p = { ...DEFAULT_PREFS, tabTitleChars: 6 };
    savePrefs(p);
    expect(loadPrefs().tabTitleChars).toBe(6);
    expect(resetPrefs(p).tabTitleChars).toBe(6);
    localStorage.setItem('pugi.tab_title_chars', 'x');
    expect(loadPrefs().tabTitleChars).toBe(14);
    localStorage.clear();
  });
});
