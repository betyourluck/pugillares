// AI の実行の頼み (spec 05 D7・D10): 確認の窓。本文の全部を見せ、「実行」で窓に出した本文を起こす
import { useRef } from 'react';
import { holdOutside, useApprovalFocus } from './approvalFocus';
import { noteTitle, t } from '../i18n';

interface Props {
  title: string;
  language: string;
  content: string;
  /** ほかのタブが実行中 (終われば押せる) */
  busy: boolean;
  onRun(): void;
  onDeny(): void;
}

export function RunApproval({ title, language, content, busy, onRun, onDeny }: Props) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // 既定は「断る」に置く (Enter で思わず実行しないように)。焦点は窓から出さない
  useApprovalFocus(dialogRef, denyRef, null);
  return (
    <div className="modal-backdrop" onMouseDown={holdOutside}>
      <div
        ref={dialogRef}
        className="modal run-approval"
        role="dialog"
        aria-modal="true"
        aria-labelledby="run-approval-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onDeny();
          }
        }}
      >
        <h2 id="run-approval-title">{t('runApproval.title')}</h2>
        <p className="run-approval-meta">
          {title ? noteTitle(title) : t('note.untitled')} · {language}
        </p>
        <pre className="run-approval-code">{content}</pre>
        <div className="modal-actions">
          {busy && <span className="run-approval-note">{t('toolbar.runBusy')}</span>}
          <button ref={denyRef} className="btn" onClick={onDeny}>
            {t('runApproval.deny')}
          </button>
          <button className="btn btn-primary" onClick={onRun} disabled={busy}>
            {t('toolbar.run')}
          </button>
        </div>
      </div>
    </div>
  );
}
