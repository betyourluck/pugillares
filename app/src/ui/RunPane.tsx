// 実行の出力 (spec 05 D3)。右のペインにプレビューより先に出る。使うときに読む (lazy — D6)
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { RunOutput, RunResult } from '../lib/types';
import { t } from '../i18n';

/** タブごとの出力。保存しない (閉じる・再起動で消える) */
export interface RunView {
  /** 届いた順。続く同じ流れはつなげる */
  chunks: { stream: RunOutput['stream']; text: string }[];
  result: RunResult | null;
  /** 起こせなかった理由 */
  error: string | null;
}

export function summary(r: RunResult): string {
  const head = r.killed ? t('runPane.stopped') : r.exit_code === null ? t('runPane.finished') : t('runPane.exitCode', { code: r.exit_code });
  const time = t('runPane.seconds', { s: (r.duration_ms / 1000).toFixed(2) });
  return `${head} · ${time}${r.truncated ? t('runPane.truncated') : ''}`;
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
  const status = view.error ? null : view.result ? summary(view.result) : t('runPane.running');
  return (
    <section className="preview run-pane" role="region" aria-label={t('runPane.title')}>
      <header className="run-head">
        <span className="run-title">{t('runPane.title')}</span>
        {status && <span className={`run-status ${view.result ? '' : 'running'}`}>{status}</span>}
        <button className="btn btn-icon" onClick={onClose} aria-label={t('runPane.close')} title={t('runPane.close')}>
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
