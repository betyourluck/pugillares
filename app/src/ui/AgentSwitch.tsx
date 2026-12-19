// AI の接続 (spec 07 D14)。タイトルバーのアイコンから開く窓。ID ごとに MCP の ON・OFF を切り替える (押せばすぐ効く)。
// 取り消せる操作なので、外を押しても Esc でも閉じるだけ。ID を作る・消す・登録コマンドは設定画面 (AgentSettings)
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type AgentList } from '../lib/types';
import { t } from '../i18n';

interface Props {
  /** MCP の待ち受けが止まっているか (止まっていれば一言添える) */
  mcpOff: boolean;
  onOpenSettings(): void;
  onClose(): void;
}

export function AgentSwitch({ mcpOff, onOpenSettings, onClose }: Props) {
  const [list, setList] = useState<AgentList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    api
      .listAgents()
      .then((l) => live && setList(l))
      .catch((e) => live && setError(errorText(e)));
    dialogRef.current?.focus();
    return () => {
      live = false;
    };
  }, []);
  const toggle = async (id: string, on: boolean) => {
    setBusy(id);
    setError(null);
    try {
      const e = await api.setAgentEnabled(id, on);
      setList((l) => l && { ...l, agents: l.agents.map((a) => (a.id === id ? e : a)) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal agent-switch"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-switch-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <h2 id="agent-switch-title">{t('agentSwitch.title')}</h2>
        {error && <p className="mcp-error">{error}</p>}
        {mcpOff && <p className="mcp-warn">{t('agentSwitch.mcpOff')}</p>}
        {list && list.agents.length === 0 && <p>{t('agentSwitch.empty')}</p>}
        {list && list.agents.length > 0 && (
          <>
            <p className="send-to-hint">{t('agentSwitch.hint')}</p>
            <ul className="agent-switch-list">
              {list.agents.map((a) => (
                <li key={a.id} className={`agent-switch-row${a.enabled ? '' : ' off'}`}>
                  <code>{a.id}</code>
                  <span className="agent-desc">{a.description}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="agent-switch-toggle"
                    aria-label={t('agentSwitch.switch', { id: a.id })}
                    checked={a.enabled}
                    disabled={busy === a.id}
                    onChange={(e) => void toggle(a.id, e.target.checked)}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        {list?.unnamed_key && <p className="mcp-hint">{t('agentSwitch.unnamed')}</p>}
        <div className="modal-actions">
          <button className="btn" onClick={onOpenSettings}>
            {t('agentSwitch.openSettings')}
          </button>
          <button className="btn btn-primary" onClick={onClose}>
            {t('agentSwitch.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
