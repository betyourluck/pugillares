// Markdown の左右分割プレビュー。開いたときにだけ読む (React.lazy — 起動時には読まない)
import { useMemo } from 'react';
import { renderMarkdown } from './markdown';

export default function Preview({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div
      className="preview markdown-body"
      // リンクを押しても画面ごと移らない (アプリの中で外のページを開かない)
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) e.preventDefault();
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
