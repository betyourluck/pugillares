// Ctrl+A でプレビューの本文だけを選ぶ (spec 01 D39)。App の起動の道筋から使うので、描く側 (lazy) とは分けて小さく置く

/** 焦点がプレビューの中にあるか、プレビューを広げている (エディタは隠れている) なら、本文を全部選んで true。ほかは何もせず false */
export function selectPreview(wide: boolean): boolean {
  const pane = document.querySelector('.md-preview');
  const body = pane?.querySelector('.markdown-body');
  if (!pane || !body) return false;
  const active = document.activeElement;
  // 広げていても、道具の帯などの欄に焦点があればその欄のもの
  if (!pane.contains(active) && (!wide || active?.matches('input, textarea, select'))) return false;
  const range = document.createRange();
  range.selectNodeContents(body);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}
