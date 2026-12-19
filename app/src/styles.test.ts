// 見た目の約束のうち、jsdom では重なりを描けないので CSS の字で確かめるもの
import { describe, expect, it } from 'vitest';

// vitest は CSS を ?raw でも空の文字列にするので、ファイルを直に読む (型の無い node:fs は名前を変数で渡す)
// jsdom の下では import.meta.url が file: でないので、テストを回す所 (app/) からの道で読む
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(path: string, enc: 'utf8'): string };
// Windows で取り出すと改行が CRLF になる (CI のランナー)。探し方は \n で書くので LF にそろえる
const css = readFileSync('src/styles.css', 'utf8').replace(/\r\n/g, '\n');

/** `selector {` で始まる規則の中身 (最初の 1 つ) */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1] ?? '';
}

function zIndex(selector: string): number {
  return Number(rule(selector).match(/z-index:\s*(-?\d+)/)?.[1] ?? NaN);
}

describe('styles.css', () => {
  it('読めている', () => {
    expect(rule('.app')).not.toBe('');
  });

  it('CodeMirror の上の欄 (ルーラー・検索) と吹き出しは、アーカイブ一覧の窓とタブのメニューより下 (failures #13)', () => {
    // CodeMirror の既定は欄 300・吹き出し 500。エディタの外の窓と同じ土俵で比べられる
    const panels = zIndex('.editor .cm-editor .cm-panels');
    const tooltip = zIndex('.editor .cm-editor .cm-tooltip');
    // 本文の送り (.cm-scroller、CodeMirror が z-index 0) より上には出す
    expect(panels).toBeGreaterThan(0);
    expect(tooltip).toBeGreaterThan(panels);
    expect(tooltip).toBeLessThan(zIndex('.modal-backdrop'));
    expect(zIndex('.modal-backdrop')).toBeLessThan(zIndex('.tab-menu'));
  });

  it('期限なしの帯は、保持期間の欄と残り時間を隠して幅だけ残し、その上に「期限なし」を重ねる (spec 01 D38)', () => {
    expect(rule('.keep-group')).toMatch(/position:\s*relative/);
    expect(rule('.keep-group.no-expiry > .field,\n.keep-group.no-expiry > .countdown')).toMatch(/visibility:\s*hidden/);
    expect(rule('.keep-none')).toMatch(/position:\s*absolute/);
    expect(rule('.keep-none')).toMatch(/inset:\s*0/);
  });

  it('プレビューの帯は、消えている間はマウスを通し、浮かぶと押せる (spec 01 D29)', () => {
    expect(rule('.preview-zoom')).toMatch(/opacity:\s*0/);
    expect(rule('.preview-zoom')).toMatch(/pointer-events:\s*none/);
    expect(rule('.preview-zoom.shown')).toMatch(/opacity:\s*1/);
    expect(rule('.preview-zoom.shown')).toMatch(/pointer-events:\s*auto/);
  });

  it('プレビューを広げている間は、エディタと仕切りを隠す (spec 01 D34)', () => {
    expect(css).toMatch(/\n\.workspace\.preview-max \.editor,\s*\n\.workspace\.preview-max \.splitter \{\s*display:\s*none;/);
  });

  it('書体の見本は枠なしで、地は設定画面と同じ色 (spec 01 D35)', () => {
    const sample = rule('.settings-sample');
    expect(sample).not.toBe('');
    expect(sample).not.toMatch(/border:\s*1px/);
    expect(sample).not.toMatch(/--bg-secondary/);
  });

  it('エディタの所には重なりの層を足さない (isolation は起動を平均 +50 ms 遅くした — failures #13)', () => {
    expect(rule('.workspace')).not.toMatch(/isolation/);
  });
});
