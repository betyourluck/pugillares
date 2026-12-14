// CodeMirror の部品が出す文言 (検索の欄・行へ移動・折りたたみ・読み上げ) を表示の言語に合わせる (spec 06 D8)。
// CodeMirror は EditorState.phrases で英語の原文を引き当てる。原文 → 辞書の鍵 (codemirror.*) の表を持ち、
// 今の言語で引いた写しを渡す。原文は @codemirror/* の phrase("...") の文字列 — 版を上げたら grep で突き合わせる。
import { EditorState, type Extension } from '@codemirror/state';
import { t } from '../i18n';

const KEYS: Record<string, string> = {
  Find: 'find',
  Replace: 'replaceField',
  next: 'next',
  previous: 'previous',
  all: 'selectAll',
  'match case': 'matchCase',
  regexp: 'regexp',
  'by word': 'byWord',
  replace: 'replaceOne',
  'replace all': 'replaceAll',
  close: 'close',
  'Go to line': 'goToLine',
  go: 'go',
  'current match': 'currentMatch',
  'on line': 'onLine',
  'replaced match on line $': 'replacedOnLine',
  'replaced $ matches': 'replacedCount',
  'Folded lines': 'foldedLines',
  'Unfolded lines': 'unfoldedLines',
  to: 'to',
  'Fold line': 'foldLine',
  'Unfold line': 'unfoldLine',
  'folded code': 'foldedCode',
  unfold: 'unfold',
  'Control character': 'controlCharacter',
  'Selection deleted': 'selectionDeleted',
};

/** 今の言語の写し。言語が変わったら作り直して Compartment で差し替える */
export function phrasesExtension(): Extension {
  const phrases: Record<string, string> = {};
  for (const [source, key] of Object.entries(KEYS)) phrases[source] = t(`codemirror.${key}`);
  return EditorState.phrases.of(phrases);
}
