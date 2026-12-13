// 描いた後に足すもの (数式・図・色分け)。部品はその書き方があるときだけ読む (spec 01 D30)
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mermaidRender = vi.fn(async (_id: string, src: string) => ({ svg: `<svg data-src="${src.length}"></svg>` }));
const mermaidInit = vi.fn();
vi.mock('mermaid', () => ({ default: { initialize: mermaidInit, render: mermaidRender } }));

const { enhance } = await import('./enhance');
const { renderMarkdown } = await import('./markdown');

function mount(md: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = renderMarkdown(md);
  document.body.append(el);
  return el;
}

describe('enhance', () => {
  beforeEach(() => {
    mermaidRender.mockClear();
    mermaidInit.mockClear();
    document.body.innerHTML = '';
  });

  it('数式を KaTeX で描く。描けない式は原文を残して印を付ける', async () => {
    const el = mount('$a^2$ と $\\frac{1}{$\n\n$$\nx\n$$');
    await enhance(el, 'dark');
    expect(el.querySelectorAll('.math .katex')).toHaveLength(2);
    expect(el.querySelector('.math-display .katex-display')).not.toBeNull();
  });

  it('```mermaid を図にする。テーマはアプリに合わせ、同じ図は描き直さない', async () => {
    const el = mount('```mermaid\ngraph TD\nA-->B\n```');
    await enhance(el, 'light');
    expect(el.querySelector('.mermaid-block svg')).not.toBeNull();
    expect(mermaidInit).toHaveBeenCalledWith(expect.objectContaining({ theme: 'default', securityLevel: 'strict', startOnLoad: false }));
    const again = mount('```mermaid\ngraph TD\nA-->B\n```');
    await enhance(again, 'light');
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(again.querySelector('.mermaid-block svg')).not.toBeNull();
    await enhance(mount('```mermaid\ngraph TD\nA-->B\n```'), 'dark');
    expect(mermaidRender).toHaveBeenCalledTimes(2);
  });

  it('図が描けないときは、中身とエラーを出す', async () => {
    mermaidRender.mockRejectedValueOnce(new Error('Parse error on line 1'));
    const el = mount('```mermaid\nnot a graph\n```');
    await enhance(el, 'dark');
    expect(el.querySelector('.mermaid-error')?.textContent).toContain('Parse error');
    expect(el.textContent).toContain('not a graph');
  });

  it('数式も図も無ければ、部品を読まない', async () => {
    const el = mount('# ふつう\n\n- a');
    await enhance(el, 'dark');
    expect(mermaidInit).not.toHaveBeenCalled();
  });

  it('コードの囲みをエディタと同じ部品で色分けする', async () => {
    const el = mount('```js\nconst a = 1;\n```');
    await enhance(el, 'dark');
    expect(el.querySelector('code .tok-keyword')?.textContent).toBe('const');
  });
});
