import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

const strong = (source: string): string[] => [...renderMarkdown(source).matchAll(/<strong>(.*?)<\/strong>/g)].map((m) => m[1]);

// 判定は Fuseforks の lib/markdownEmphasis.ts と同じ (spec 01 D39)。向こうの検査を写した
describe('日本語・中国語・韓国語の中の強調 (spec 01 D39)', () => {
  it('記号で終わる太字のすぐ後に文字が続いても閉じる', () => {
    expect(strong('現金創出力を持つ**「The Good（優良な事業）」**に分類できます')).toEqual(['「The Good（優良な事業）」']);
    expect(strong('**76点（100点満点）**とします')).toEqual(['76点（100点満点）']);
    expect(strong('**A (x)**は')).toEqual(['A (x)']);
    expect(strong('这是**“重点”**的内容')).toEqual(['“重点”']);
    expect(strong('이것은 **「강조」**입니다')).toEqual(['「강조」']);
  });

  it('同じ段落の後ろの太字まで範囲がずれない', () => {
    const source =
      '現金創出力を持つ**「優良な事業」**に分類できますが、**終値3,400円には安全域がありません。** 採点では**76点（100点満点）**、投資判断は**見送り**とします。';
    expect(strong(source)).toEqual(['「優良な事業」', '終値3,400円には安全域がありません。', '76点（100点満点）', '見送り']);
    expect(renderMarkdown(source)).not.toContain('**');
  });

  it('開けなかった ** があっても、句読点の前の ** は次と組にならない', () => {
    expect(strong('売上**+12%**、利益**-3%**。')).toEqual(['+12%', '-3%']);
    expect(strong('A社**（注）**、B社**（注）**です')).toEqual(['（注）', '（注）']);
    expect(strong('前**「（**甲**）')).toEqual(['甲']);
    expect(strong('FCF**-678億**、純利益**-151億**でした')).toEqual(['-151億']);
    expect(strong('FCF**-5億（予想）**、純利益**-151億**でした')).toEqual(['-151億']);
  });

  it('1 字だけ挟んで並ぶ太字も、それぞれ閉じる', () => {
    expect(strong('**甲**、**乙**と**（丙）**・**「丁」**')).toEqual(['甲', '乙', '（丙）', '「丁」']);
    expect(strong('**甲**「**乙**」')).toEqual(['甲', '乙']);
  });

  it('半角の記号で始まる語も太字にできる', () => {
    expect(strong('この**.env**を編集')).toEqual(['.env']);
    expect(strong('CSSの**!important**を使う')).toEqual(['!important']);
    expect(strong('擬似クラス**:root**に書く')).toEqual([':root']);
    expect(strong('Rustの**?演算子**を使う')).toEqual(['?演算子']);
  });

  it('斜体・取り消し線・入れ子・見出し・表・コード・リンクにも効く', () => {
    expect(renderMarkdown('これは*「斜体」*です')).toContain('<em>「斜体」</em>');
    expect(renderMarkdown('これは~~「旧版」~~です')).toContain('<del>「旧版」</del>');
    expect(renderMarkdown('**全体の*「一部」*です**')).toContain('<strong>全体の<em>「一部」</em>です</strong>');
    expect(renderMarkdown('# これは**「題」**です')).toMatch(/<h1 id="これは題です">これは<strong>「題」<\/strong>です<\/h1>/);
    expect(strong('| a |\n|---|\n| 値は**「甲」**です |')).toEqual(['「甲」']);
    expect(strong('これは**`a**b`**です')).toEqual(['<code>a**b</code>']);
    expect(strong('これは**[表](https://example.com)**です')).toEqual(['<a href="https://example.com">表</a>']);
  });

  it('記号を重ねても効く (太字と取り消し線・斜体)', () => {
    expect(renderMarkdown('これは**~~「甲」~~**です')).toContain('<strong><del>「甲」</del></strong>です');
    expect(renderMarkdown('これは~~**「甲」**~~です')).toContain('<del><strong>「甲」</strong></del>です');
    expect(renderMarkdown('これは***「甲」***です')).toContain('<em><strong>「甲」</strong></em>です');
  });

  it('1 つの長い段落に太字が 1,600 並んでも、手間が 2 乗にならない', () => {
    const ms = (n: number) => {
      const source = '現金を持つ**「事業」**に分類し、**普通**。'.repeat(n);
      const t = performance.now();
      expect(strong(source)).toHaveLength(n * 2);
      return performance.now() - t;
    };
    ms(50);
    // 直す前は 3 秒前後。遅い機械でも落ちない余裕を取る
    expect(ms(800)).toBeLessThan(1500);
  });

  it('サロゲートペアの漢字の隣でも閉じ、字を壊さない', () => {
    expect(strong('**「𠮷野」**𠮷')).toEqual(['「𠮷野」']);
    expect(strong('𠮷**「野」**は')).toEqual(['「野」']);
    expect(strong('𠮷**(a)**')).toEqual(['(a)']);
    expect(strong('は**「𠮷」𠮷**は')).toEqual(['「𠮷」𠮷']);
  });

  it('標準の規則を変えない (空白の隣・英文・下線・コードの中・エスケープ)', () => {
    expect(strong('値は ** 空白 ** です')).toEqual([]);
    expect(strong('値は** 空白 **です')).toEqual([]);
    expect(strong('a**(b)**c')).toEqual([]);
    expect(renderMarkdown('変数_「名前」_です')).not.toContain('<em>');
    expect(renderMarkdown('`持つ**「A」**に`')).toContain('**「A」**');
    expect(strong('持つ\\*\\*「A」\\*\\*に')).toEqual([]);
  });
});
