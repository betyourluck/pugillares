// 枠組みなし: <textarea> 1 つ。
import { INITIAL_TEXT, signalReady } from '../ready';

export function mount(root: HTMLElement): void {
  const ta = document.createElement('textarea');
  ta.value = INITIAL_TEXT;
  root.appendChild(ta);
  ta.focus();
  signalReady();
}
