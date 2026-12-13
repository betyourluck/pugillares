// 実行の出力 (spec 05 D3)。右のペインにプレビューより先に出る。使うときに読む (lazy — D6)
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { RunOutput, RunResult } from '../lib/types';

/** タブごとの出力。保存しない (閉じる・再起動で消える) */
export interface RunView {
  /** 届いた順。続く同じ流れはつなげる */
  chunks: { stream: RunOutput['stream']; text: string }[];
  result: RunResult | null;
  /** 起こせなかった理由 */
  error: string | null;
}

export function summary(r: RunResult): string {
  const head = r.killed ? '止めました' : r.exit_code === null ? '終わりました' : `終了コード ${r.exit_code}`;
  return `${head} · ${(r.duration_ms / 1000).toFixed(2)} 秒${r.truncated ? '（1 MB を超えた分は捨てました）' : ''}`;
}

export default function RunPane({ view, onClose }: { view: RunView; onClose(): void }) {
  const out = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  // 下端を見ている間は、届いた出力に付いていく
  useEffect(() => {
    const el = out.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [view.chunks]);
  const failed = view.error ?? view.result?.error ?? null;
  const status = view.error ? null : view.result ? summary(view.result) : '実行中…';
  return (
    <section className="preview run-pane" role="region" aria-label="出力">
      <header className="run-head">
        <span className="run-title">出力</span>
        {status && <span className={`run-status ${view.result ? '' : 'running'}`}>{status}</span>}
        <button className="btn btn-icon" onClick={onClose} aria-label="出力を閉じる" title="出力を閉じる">
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      {failed && <p className="run-error">{failed}</p>}
      <pre
        ref={out}
        className="run-out"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
        }}
      >
        {view.chunks.map((c, i) => (
          <span key={i} className={c.stream === 'stdout' ? undefined : `run-${c.stream}`}>
            {c.text}
          </span>
        ))}
      </pre>
    </section>
  );
}
