// 宛先付きタブの送る前の確認 (spec 07 D3・D9)。本文の全部・送り手・宛先を見せ、「送る」でだけ宛先に届く。
// 形は実行の確認の窓 (RunApproval — spec 05 D7) と同じ。既定は「断る」、Esc も「断る」(取り消せない)。窓の外を押しても何もしない
import { useRef } from 'react';
import { holdOutside, useApprovalFocus } from './approvalFocus';
import type { Note } from '../lib/types';
import { USER } from '../lib/addressed';
import { noteTitle, t } from '../i18n';

interface Props {
  note: Note;
  language: string;
  onSend(): void;
  onDeny(): void;
}

export function AddressedApproval({ note, language, onSend, onDeny }: Props) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useApprovalFocus(dialogRef, denyRef, note.id);
  const a = note.addressed!;
  const who = (x: string) => (x === USER ? t('addressed.you') : x);
  return (
    <div className="modal-backdrop" onMouseDown={holdOutside}>
      <div
        ref={dialogRef}
        className="modal run-approval addressed-approval"
        role="dialog"
        aria-modal="true"
        aria-labelledby="addressed-approval-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onDeny();
          }
        }}
      >
        <h2 id="addressed-approval-title">{t('addressed.approvalTitle')}</h2>
        <p className="run-approval-meta">
          {t('addressed.approvalMeta', { from: who(a.from), to: who(a.to), title: noteTitle(note.title), language })}
        </p>
        <pre className="run-approval-code">{note.content}</pre>
        <div className="modal-actions">
          <span className="run-approval-note">{t('addressed.denyHint')}</span>
          <button ref={denyRef} className="btn" onClick={onDeny}>
            {t('addressed.deny')}
          </button>
          <button className="btn btn-primary" onClick={onSend}>
            {t('addressed.send')}
          </button>
        </div>
      </div>
    </div>
  );
}
