// Markdown を HTML にする。本文中の生の HTML は描かずに文字として出す (spec 01 棚卸し #9)。属性の無い <br> だけは改行にする (D20)。
// 前身は marked の出力をそのまま innerHTML に入れていたので、本文に貼った <img onerror=…> が動いた。
// Tauri では画面のスクリプトが Rust のコマンドを呼べるので、前身より害が大きい。
import { Marked, type Tokens } from 'marked';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 通す HTML は属性の無い改行だけ。表のセルの中で改行するには <br> しか書き方が無い (spec 01 D20) */
const BARE_BR = /^<br\s*\/?>$/i;

/** リンク先として通すもの。それ以外 (javascript: など) はリンクにしない */
const SAFE_HREF = /^(https?:|mailto:|#)/i;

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
  },
});

export function renderMarkdown(text: string): string {
  return md.parse(text, { async: false });
}
