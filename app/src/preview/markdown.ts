// Markdown を HTML にする。本文中の生の HTML は描かずに文字として出す (spec 01 棚卸し #9)。属性の無い <br> だけは改行にする (D20)。
// 前身は marked の出力をそのまま innerHTML に入れていたので、本文に貼った <img onerror=…> が動いた。
// Tauri では画面のスクリプトが Rust のコマンドを呼べるので、前身より害が大きい。
// GitHub の書き方 (spec 01 D30): TODO・注意書き・脚注・数式・Mermaid・見出しの id。
// 数式と図と色分けは、ここでは置き場 (中身は文字のまま) だけを作り、描くのは enhance.ts (部品はその書き方があるときだけ読む)
import { Marked, Tokenizer, type Tokens, type TokenizerAndRendererExtension } from 'marked';
import markedFootnote from 'marked-footnote';
import { cjkEmphasis, resetEmphasis } from './emphasis';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 通す HTML は属性の無い改行だけ。表のセルの中で改行するには <br> しか書き方が無い (spec 01 D20) */
const BARE_BR = /^<br\s*\/?>$/i;

/** リンク先として通すもの。それ以外 (javascript: など) はリンクにしない */
const SAFE_HREF = /^(https?:|mailto:|#)/i;

/** GitHub の注意書きの種類 (> [!NOTE] など) */
const ALERTS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
const ALERT_START = /^<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|<\/p>\n?)/i;

/** 1 回描く間の数え (TODO の番号・見出しの id の重なり)。renderMarkdown の頭で 0 に戻す */
let taskIndex = 0;
const slugs = new Map<string, number>();

/** GitHub と同じ形の見出しの id: 小文字、文字・数字・空白・- _ 以外を消し、空白を - に。重なれば -1, -2 */
export function slugify(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
  const n = slugs.get(base);
  slugs.set(base, (n ?? -1) + 1);
  return n === undefined ? base : `${base}-${n + 1}`;
}

/** 文字参照を戻す (見出しの文字から id を作るため) */
function decodeEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? _);
}

function mathHtml(tex: string, display: boolean): string {
  const t = escapeHtml(tex);
  return display ? `<div class="math math-display" data-tex="${t}">${t}</div>` : `<span class="math math-inline" data-tex="${t}">${t}</span>`;
}

/** $…$ (行の中)。GitHub と同じく $ のすぐ内側の空白は数式にしない。閉じの後ろが数字 ($5) も数式にしない */
const inlineMath: TokenizerAndRendererExtension = {
  name: 'inlineMath',
  level: 'inline',
  start: (src) => src.indexOf('$'),
  tokenizer(src) {
    const m = /^\$(?!\$)(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    if (m) return { type: 'inlineMath', raw: m[0], text: m[1] };
    return undefined;
  },
  renderer: (token) => mathHtml(token.text as string, false),
};

/** $$…$$ (段落)。前後の $$ を別の行に置く形と、1 行の形 */
const blockMath: TokenizerAndRendererExtension = {
  name: 'blockMath',
  level: 'block',
  start: (src) => src.match(/^\$\$/m)?.index,
  tokenizer(src) {
    const m = /^\$\$[ \t]*\n([\s\S]+?)\n[ \t]*\$\$[ \t]*(?:\n+|$)/.exec(src) ?? /^\$\$([^\n]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
    if (m) return { type: 'blockMath', raw: m[0], text: m[1].trim() };
    return undefined;
  },
  renderer: (token) => mathHtml(token.text as string, true) + '\n',
};

/** 字のままの URL を切る記号。空白で区切らない文では、句読点と括弧がすぐ後ろに付く (spec 01 D40)。日本語の字は道にも使うので切らない */
const URL_STOP = /[、。，．！？：；（）「」『』【】〔〕〈〉《》［］｛｝“”‘’…]/;

const md = new Marked({
  gfm: true,
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag) {
      if (BARE_BR.test(token.text.trim())) return '<br>';
      return escapeHtml(token.text);
    },
    link(token: Tokens.Link) {
      const text = this.parser.parseInline(token.tokens);
      if (!SAFE_HREF.test(token.href.trim())) return text;
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<a href="${escapeHtml(token.href)}"${title}>${text}</a>`;
    },
    // TODO: 押せるチェック。何番目かを data-task に (本文の [ ] を入れ替えるため — tasks.ts と同じ順)
    checkbox({ checked }: Tokens.Checkbox) {
      return `<input type="checkbox" data-task="${taskIndex++}"${checked ? ' checked' : ''}> `;
    },
    listitem(item: Tokens.ListItem) {
      const body = this.parser.parse(item.tokens);
      return item.task ? `<li class="task-list-item">${body}</li>\n` : `<li>${body}</li>\n`;
    },
    heading({ tokens, depth }: Tokens.Heading) {
      const html = this.parser.parseInline(tokens);
      const id = slugify(decodeEntities(this.parser.parseInline(tokens, this.parser.textRenderer)));
      return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`;
    },
    code({ text, lang }: Tokens.Code) {
      const name = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
      if (name === 'mermaid') {
        const src = escapeHtml(text);
        return `<div class="mermaid-block" data-src="${src}"><pre><code>${src}</code></pre></div>\n`;
      }
      if (name === 'math') return mathHtml(text, true) + '\n';
      if (!name) return `<pre><code>${escapeHtml(text)}\n</code></pre>\n`;
      const l = escapeHtml(name);
      return `<pre><code class="language-${l}" data-lang="${l}">${escapeHtml(text)}\n</code></pre>\n`;
    },
    blockquote({ tokens }: Tokens.Blockquote) {
      const body = this.parser.parse(tokens);
      const m = ALERT_START.exec(body);
      if (!m) return `<blockquote>\n${body}</blockquote>\n`;
      const kind = m[1].toLowerCase() as (typeof ALERTS)[number];
      const rest = body.slice(m[0].length);
      const inner = m[0].endsWith('\n') && !m[0].includes('</p>') ? `<p>${rest}` : rest;
      const title = kind[0].toUpperCase() + kind.slice(1);
      return `<div class="markdown-alert markdown-alert-${kind}">\n<p class="markdown-alert-title">${title}</p>\n${inner}</div>\n`;
    },
  },
});
md.use(markedFootnote());
md.use({ extensions: [blockMath, inlineMath] });
md.use(cjkEmphasis);
md.use({
  tokenizer: {
    url(src) {
      // ここは本文のどの位置でも呼ばれる。残りの全部を毎回は探さず、URL と分かったものの中だけを見る
      const found = Tokenizer.prototype.url.call(this, src);
      const end = found ? found.raw.search(URL_STOP) : -1;
      return end < 0 ? found : Tokenizer.prototype.url.call(this, src.slice(0, end));
    },
  },
});

export function renderMarkdown(text: string): string {
  taskIndex = 0;
  slugs.clear();
  resetEmphasis();
  return md.parse(text, { async: false });
}
