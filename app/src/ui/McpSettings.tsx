// MCP の設定 (spec 03 D4)。鍵と登録コマンドは ID ごと (AgentSettings — spec 07 D13)。設定画面の「MCP」の中身 (spec 01 D25 で窓から移した)。状態欄の「● MCP」はここを開く
import { useEffect, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type McpStatus, type Note } from '../lib/types';
import AgentSettings from './AgentSettings';
import type { AgentTabs } from '../lib/addressed';
import { t } from '../i18n';

interface Props {
  status: McpStatus;
  onStatus(s: McpStatus): void;
  /** 宛先の ID を消した後の期限内の全部 (spec 07 D7) と、消した ID (D21) */
  onAgentRetired(listed: Note[], id: string): void;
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
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (status.state !== 'off') setPort(String(status.port));
  }, [status]);
  const run = async (f: () => Promise<McpStatus>) => {
    setBusy(true);
    setError(null);
    try {
      onStatus(await f());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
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
      {error && <p className="mcp-error">{error}</p>}
      <AgentSettings onRetired={onAgentRetired} tabsOf={agentTabs} />
    </div>
  );
}
