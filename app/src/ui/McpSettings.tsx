// MCP の設定 (spec 03 D4)。設定画面の「MCP」の中身 (spec 01 D25 で窓から移した)。状態欄の「● MCP」はここを開く
import { useEffect, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type McpStatus, type Note } from '../lib/types';
import AgentSettings from './AgentSettings';
import type { AgentTabs } from '../lib/addressed';
import { t } from '../i18n';

interface Props {
  status: McpStatus;
  onStatus(s: McpStatus): void;
  /** 宛先の ID を消した後の期限内の全部 (spec 07 D7) */
  onAgentRetired(listed: Note[]): void;
  agentTabs(id: string): AgentTabs;
}

export function statusText(s: McpStatus): string {
  switch (s.state) {
    case 'listening':
      return t('mcp.listening', { port: s.port });
    case 'off':
      return t('mcp.off');
    case 'failed':
      return t('mcp.failed', { message: s.message });
  }
}

export default function McpSettings({ status, onStatus, onAgentRetired, agentTabs }: Props) {
  const [port, setPort] = useState(status.state === 'off' ? '' : String(status.port));
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (status.state !== 'off') setPort(String(status.port));
  }, [status]);
  const run = async (f: () => Promise<McpStatus>, done?: string) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      onStatus(await f());
      if (done) setNote(done);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const copyLine = async () => {
    setError(null);
    try {
      await navigator.clipboard.writeText(await api.mcpConnectLine());
      setNote(t('mcp.copied'));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const enabled = status.state !== 'off';
  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;

  return (
    <div className="mcp-settings">
      <p className={`mcp-state ${status.state}`}>{statusText(status)}</p>
      <label className="mcp-row">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => void run(() => api.setMcpEnabled(e.target.checked))}
        />
        <span>{t('mcp.enable')}</span>
      </label>
      <div className="mcp-row">
        <label htmlFor="mcp-port">{t('mcp.port')}</label>
        <input
          id="mcp-port"
          className="mcp-port"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))}
        />
        <button className="btn" disabled={busy || !portValid} onClick={() => void run(() => api.setMcpPort(portNumber))}>
          {t('mcp.apply')}
        </button>
        <span className="mcp-hint">{t('mcp.portHint')}</span>
      </div>
      <div className="mcp-section">
        <div className="mcp-row">
          <button className="btn" onClick={() => void copyLine()}>
            {t('mcp.copyCommand')}
          </button>
        </div>
        <p className="mcp-hint">{t('mcp.copyHint')}</p>
      </div>
      <div className="mcp-section">
        {confirmRegen ? (
          <div className="mcp-row">
            <span className="mcp-warn">{t('mcp.regenWarn')}</span>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                setConfirmRegen(false);
                void run(() => api.regenerateMcpToken(), t('mcp.regenDone'));
              }}
            >
              {t('mcp.regenConfirm')}
            </button>
            <button className="btn" onClick={() => setConfirmRegen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <div className="mcp-row">
            <button className="btn" disabled={busy} onClick={() => setConfirmRegen(true)}>
              {t('mcp.regen')}
            </button>
            <span className="mcp-hint">{t('mcp.regenHint')}</span>
          </div>
        )}
      </div>
      {error && <p className="mcp-error">{error}</p>}
      {note && <p className="mcp-note">{note}</p>}
      <AgentSettings onRetired={onAgentRetired} tabsOf={agentTabs} />
    </div>
  );
}
