// プレビューを描いた後に足すもの (spec 01 D30): 数式 (KaTeX)・図 (Mermaid)・コードの色分け (エディタと同じ言語の部品)。
// 部品はその書き方があるときだけ読む (起動の道筋にも、ふつうのプレビューにも入れない — D9)
import type { LanguageSupport } from '@codemirror/language';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import type { Theme } from '../lib/prefs';
import type { Language } from '../lib/types';
import { loadLanguage } from '../editor/languages';
import { escapeHtml } from './markdown';

export async function enhance(root: HTMLElement, theme: Theme): Promise<void> {
  const math = [...root.querySelectorAll<HTMLElement>('.math[data-tex]:not([data-done])')];
  const diagrams = [...root.querySelectorAll<HTMLElement>('.mermaid-block[data-src]')].filter((b) => b.dataset.theme !== theme);
  const code = [...root.querySelectorAll<HTMLElement>('code[data-lang]:not([data-done])')];
  await Promise.all([
    math.length ? renderMath(math) : null,
    diagrams.length ? renderDiagrams(diagrams, theme) : null,
    code.length ? highlight(code) : null,
  ]);
}

async function renderMath(els: HTMLElement[]): Promise<void> {
  const [{ default: katex }] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')]);
  for (const el of els) {
    // 描けない式は原文を赤で出す (throwOnError: false)
    katex.render(el.dataset.tex ?? '', el, { displayMode: el.classList.contains('math-display'), throwOnError: false });
    el.dataset.done = '1';
  }
}

/** 同じ図 (テーマ + 中身) は描き直さない。打つたびに描くと重い */
const svgCache = new Map<string, string>();
let mermaidTheme: Theme | null = null;
let seq = 0;

async function renderDiagrams(blocks: HTMLElement[], theme: Theme): Promise<void> {
  const { default: mermaid } = await import('mermaid');
  if (mermaidTheme !== theme) {
    // strict: 図の中の HTML とスクリプトを通さない
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme === 'dark' ? 'dark' : 'default' });
    mermaidTheme = theme;
  }
  // mermaid.render は同時に呼べないので 1 つずつ
  for (const block of blocks) {
    const src = block.dataset.src ?? '';
    const key = `${theme}\n${src}`;
    let svg = svgCache.get(key);
    if (svg === undefined) {
      const id = `pugi-mermaid-${++seq}`;
      try {
        svg = (await mermaid.render(id, src)).svg;
        svgCache.set(key, svg);
      } catch (e) {
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
        const msg = e instanceof Error ? e.message : String(e);
        block.innerHTML = `<pre class="mermaid-error">${escapeHtml(msg)}</pre><pre><code>${escapeHtml(src)}</code></pre>`;
        block.dataset.theme = theme;
        continue;
      }
    }
    block.innerHTML = svg;
    block.dataset.theme = theme;
  }
}

/** コードの囲みの言語名 → エディタの言語 */
const FENCE_LANGUAGES: Record<string, Language> = {
  js: 'javascript',
  javascript: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  typescript: 'typescript',
  py: 'python',
  python: 'python',
  rs: 'rust',
  rust: 'rust',
  html: 'html',
  htm: 'html',
  xml: 'html',
  css: 'css',
  json: 'json',
  jsonc: 'json',
  sql: 'sql',
  md: 'markdown',
  markdown: 'markdown',
};

async function highlight(els: HTMLElement[]): Promise<void> {
  for (const el of els) {
    el.dataset.done = '1';
    const lang = FENCE_LANGUAGES[el.dataset.lang ?? ''];
    if (!lang) continue;
    const support = (await loadLanguage(lang)) as LanguageSupport;
    const parser = support.language?.parser;
    if (!parser || !el.isConnected) continue;
    const text = el.textContent ?? '';
    const out = document.createDocumentFragment();
    highlightCode(
      text,
      parser.parse(text),
      classHighlighter,
      (t, classes) => {
        if (!classes) {
          out.append(t);
          return;
        }
        const span = document.createElement('span');
        span.className = classes;
        span.textContent = t;
        out.append(span);
      },
      () => out.append('\n'),
    );
    el.replaceChildren(out);
  }
}
