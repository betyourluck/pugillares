// Monaco を全部読む形 ('monaco-editor' の入口 = 全言語と全機能)。普通に使うとこうなる。
import * as monaco from 'monaco-editor';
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
