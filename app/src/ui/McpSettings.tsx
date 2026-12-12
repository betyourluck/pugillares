// MCP の設定 (spec 03 D4)。設定画面の「MCP」の中身 (spec 01 D25 で窓から移した)。状態欄の「● MCP」はここを開く
import { useEffect, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type McpStatus } from '../lib/types';

interface Props {
  status: McpStatus;
  onStatus(s: McpStatus): void;
}

export function statusText(s: McpStatus): string {
  switch (s.state) {
    case 'listening':
      return `待ち受け中: 127.0.0.1:${s.port}`;
    case 'off':
      return '止めています';
    case 'failed':
      return `待ち受けられません: ${s.message}`;
  }
}

export default function McpSettings({ status, onStatus }: Props) {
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
      setNote('登録コマンドをコピーしました。ターミナルに貼って実行してください');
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
        <span>待ち受ける</span>
      </label>
      <div className="mcp-row">
        <label htmlFor="mcp-port">ポート</label>
        <input
          id="mcp-port"
          className="mcp-port"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))}
        />
        <button className="btn" disabled={busy || !portValid} onClick={() => void run(() => api.setMcpPort(portNumber))}>
          適用
        </button>
        <span className="mcp-hint">127.0.0.1 だけで待ち受けます（他の端末からはつながりません）</span>
      </div>
      <div className="mcp-section">
        <div className="mcp-row">
          <button className="btn" onClick={() => void copyLine()}>
            登録コマンドをコピー
          </button>
        </div>
        <p className="mcp-hint">
          ターミナルで実行してください（Claude Code の設定ファイルには貼らない）。どのフォルダの Claude Code からも使えます。
          pugillares を終了していると AI からは使えません（トレイにしまっている間は使えます）。
        </p>
      </div>
      <div className="mcp-section">
        {confirmRegen ? (
          <div className="mcp-row">
            <span className="mcp-warn">作り直すと、今の鍵で登録した Claude Code はつながらなくなります。</span>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                setConfirmRegen(false);
                void run(() => api.regenerateMcpToken(), '鍵を作り直しました。登録コマンドをコピーして登録し直してください');
              }}
            >
              作り直す
            </button>
            <button className="btn" onClick={() => setConfirmRegen(false)}>
              やめる
            </button>
          </div>
        ) : (
          <div className="mcp-row">
            <button className="btn" disabled={busy} onClick={() => setConfirmRegen(true)}>
              鍵を作り直す
            </button>
            <span className="mcp-hint">鍵は画面に出しません（登録コマンドに入ります）</span>
          </div>
        )}
      </div>
      {error && <p className="mcp-error">{error}</p>}
      {note && <p className="mcp-note">{note}</p>}
    </div>
  );
}
