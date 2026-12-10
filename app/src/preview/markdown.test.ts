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
