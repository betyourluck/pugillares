// CodeMirror 6: basicSetup (行番号・履歴・折りたたみ・検索など) + Markdown + 折り返し。
import { basicSetup, EditorView } from 'codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { INITIAL_TEXT, signalReady } from '../ready';

export function mount(root: HTMLElement): void {
  const view = new EditorView({
    doc: INITIAL_TEXT,
    extensions: [
      basicSetup,
      markdown(),
      EditorView.lineWrapping,
      EditorView.theme({ '&': { height: '100%', fontSize: '14px' }, '.cm-scroller': { overflow: 'auto' } }),
    ],
    parent: root,
  });
  view.focus();
  signalReady();
}
