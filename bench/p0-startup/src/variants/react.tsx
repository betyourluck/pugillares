// React で <textarea> 1 つ。
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { INITIAL_TEXT, signalReady } from '../ready';

function App() {
  const el = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(INITIAL_TEXT);
  useEffect(() => {
    el.current?.focus();
    signalReady();
  }, []);
  return <textarea ref={el} value={text} onChange={(e) => setText(e.target.value)} />;
}

export function mount(root: HTMLElement): void {
  createRoot(root).render(<App />);
}
