// Monaco の最小: API の核と Markdown の登録だけ (検索・折りたたみ・アイコンの CSS などの機能は入らない)。
// Monaco の下限を見るためのもの。実用にするにはここへ機能を足していくことになる。
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/languages/definitions/markdown/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { INITIAL_TEXT, signalReady } from '../ready';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

export function mount(root: HTMLElement): void {
  const editor = monaco.editor.create(root, {
    value: INITIAL_TEXT,
    language: 'markdown',
    wordWrap: 'on',
    minimap: { enabled: false },
    automaticLayout: true,
    fontSize: 14,
  });
  editor.focus();
  signalReady();
}
