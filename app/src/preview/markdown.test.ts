import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('描く: 見出し・リスト・コード', () => {
    const html = renderMarkdown('# 見出し\n\n- a\n- b\n\n```\ncode\n```');
    expect(html).toContain('<h1');
    expect(html).toContain('<li>a</li>');
    expect(html).toContain('<code>code');
  });

  it('本文中の生の HTML は文字として出す (前身の穴)', () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)">\n\n文中の <script>alert(2)</script> も');
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('javascript: のリンクはリンクにしない', () => {
    const html = renderMarkdown('[押す](javascript:alert(1)) と [外](https://example.com)');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).toContain('押す');
    expect(html).toContain('<a href="https://example.com">外</a>');
  });

  it('字のままの URL は、日本語の句読点と括弧の手前で切る。日本語の道はつなげる (spec 01 D40)', () => {
    const hrefs = (s: string) => [...renderMarkdown(s).matchAll(/<a href="([^"]*)"/g)].map((m) => decodeURI(m[1]));
    expect(hrefs('詳細は（https://example.com/a）を見て')).toEqual(['https://example.com/a']);
    expect(hrefs('https://example.com/a、https://example.com/b。')).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(hrefs('「https://example.com/a?x=1&y=2」')).toEqual(['https://example.com/a?x=1&amp;y=2']);
    expect(hrefs('https://ja.wikipedia.org/wiki/日本 を')).toEqual(['https://ja.wikipedia.org/wiki/日本']);
    expect(hrefs('[表](https://example.com/（甲）)')).toEqual(['https://example.com/（甲）']);
    expect(renderMarkdown('（https://example.com/a）を見て')).toContain('</a>）を見て');
  });

  it('表のセルの <br> は改行にする (spec 01 D20)。<br/>・<BR /> も同じ', () => {
    const html = renderMarkdown('| 根拠 | 結論 |\n|---|---|\n| ・a<br>・b<br/>・c<BR /> | d |');
    expect(html).toContain('<td>・a<br>・b<br>・c<br></td>');
    expect(html).not.toContain('&lt;br');
  });

  it('属性の付いた <br> や、<br> の後ろの HTML は今までどおり文字にする', () => {
    const html = renderMarkdown('| a |\n|---|\n| x<br onclick="alert(1)">y<br><img src=x onerror=alert(2)> |');
    expect(html).not.toMatch(/<br onclick/i);
    expect(html).toContain('&lt;br onclick=');
    expect(html).not.toMatch(/<img/i);
    expect(html).toContain('&lt;img');
  });

});

describe('GitHub の書き方 (spec 01 D30)', () => {
  it('TODO のチェックは押せる形で、本文の順に番号が付く。描くたびに 0 から', () => {
    const html = renderMarkdown('- [ ] 買う\n- [x] 済み\n\n1. [ ] 三つ目');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const boxes = [...doc.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[];
    expect(boxes.map((b) => b.dataset.task)).toEqual(['0', '1', '2']);
    expect(boxes.map((b) => b.checked)).toEqual([false, true, false]);
    expect(boxes.every((b) => !b.disabled)).toBe(true);
    expect(doc.querySelectorAll('li.task-list-item')).toHaveLength(3);
    const again = new DOMParser().parseFromString(renderMarkdown('- [ ] a'), 'text/html');
    expect((again.querySelector('input') as HTMLInputElement).dataset.task).toBe('0');
  });

  it('注意書き > [!NOTE] など 5 種。知らない種類はふつうの引用', () => {
    const html = renderMarkdown('> [!WARNING]\n> 消えます\n\n> [!FOO]\n> ふつう');
    expect(html).toContain('class="markdown-alert markdown-alert-warning"');
    expect(html).toContain('<p class="markdown-alert-title">Warning</p>');
    expect(html).toContain('消えます');
    expect(html).not.toContain('[!WARNING]');
    expect(html).toMatch(/<blockquote>\s*<p>\[!FOO\]/);
  });

  it('脚注', () => {
    const html = renderMarkdown('本文[^1]\n\n[^1]: 注の中身');
    expect(html).toMatch(/href="#footnote-1"/);
    expect(html).toContain('注の中身');
  });

  it('数式: $…$ は行の中、$$…$$ と ```math は段落。$ の内側に空白があれば数式にしない。中身は文字のまま持つ', () => {
    const html = renderMarkdown('式 $a<b$ と $ 5 $ ドル\n\n$$\nx^2\n$$\n\n```math\n\\frac{1}{2}\n```');
    expect(html).toContain('<span class="math math-inline" data-tex="a&lt;b">a&lt;b</span>');
    expect(html).toContain('$ 5 $');
    expect(html).toContain('<div class="math math-display" data-tex="x^2">x^2</div>');
    expect(html).toContain('data-tex="\\frac{1}{2}"');
  });

  it('```mermaid は図の置き場。中身は文字のまま (HTML を通さない)', () => {
    const html = renderMarkdown('```mermaid\ngraph TD\nA["<img src=x onerror=alert(1)>"]-->B\n```');
    expect(html).toContain('class="mermaid-block"');
    expect(html).not.toMatch(/<img/i);
    expect(html).toContain('&lt;img');
  });

  it('コードの囲みは言語の印を付ける (色分けは後で)', () => {
    expect(renderMarkdown('```js\nconst a = 1;\n```')).toContain('<code class="language-js" data-lang="js">');
  });

  it('見出しに GitHub と同じ形の id。重なれば -1', () => {
    const html = renderMarkdown('# Hello World!\n\n## 日本語 の 見出し\n\n# Hello World!');
    expect(html).toContain('id="hello-world"');
    expect(html).toContain('id="日本語-の-見出し"');
    expect(html).toContain('id="hello-world-1"');
  });
});
