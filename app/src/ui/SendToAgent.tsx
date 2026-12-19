// タブの写しを宛先付きタブにして送る (spec 07 D11 の 1)。ID を選ぶ窓。取り消せる操作なので、外を押しても Esc でもやめるだけ
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type AgentEntry } from '../lib/types';
import { t } from '../i18n';

interface Props {
  onSend(to: string): void;
  onOpenSettings(): void;
  onCancel(): void;
}

export function SendToAgent({ onSend, onOpenSettings, onCancel }: Props) {
  const [agents, setAgents] = useState<AgentEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    api
      .listAgents()
      .then((l) => live && setAgents(l.agents))
      .catch((e) => live && setError(errorText(e)));
    dialogRef.current?.focus();
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal send-to"
        role="dialog"
        aria-modal="true"
        aria-labelledby="send-to-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <h2 id="send-to-title">{t('sendTo.title')}</h2>
        {error && <p className="mcp-error">{error}</p>}
        {agents && agents.length === 0 && (
          <>
            <p>{t('sendTo.empty')}</p>
            <div className="modal-actions">
              <button className="btn" onClick={onCancel}>
                {t('sendTo.cancel')}
              </button>
              <button className="btn btn-primary" onClick={onOpenSettings}>
                {t('sendTo.openSettings')}
              </button>
            </div>
          </>
        )}
        {agents && agents.length > 0 && (
          <>
            <p className="send-to-hint">{t('sendTo.hint')}</p>
            <div className="send-to-list" role="radiogroup" aria-labelledby="send-to-title">
              {agents.map((a) => (
                <label key={a.id} className="send-to-row">
                  <input type="radio" name="send-to" value={a.id} checked={to === a.id} onChange={() => setTo(a.id)} />
                  <code>{a.id}</code>
                  <span className="agent-desc">{a.description}</span>
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={onCancel}>
                {t('sendTo.cancel')}
              </button>
              <button className="btn btn-primary" disabled={!to} onClick={() => to && onSend(to)}>
                {t('sendTo.send')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
