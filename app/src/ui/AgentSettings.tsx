// AI ごとの ID と鍵 (spec 07 D7・D9・D13・D14)。設定画面の MCP の所の下半分。名前の無い鍵の移し方・送る前に確かめるチェック・ID の一覧・作る・消す。
// ID ごとの ON・OFF はタイトルバーの AI の接続の窓 (AgentSwitch)。
// 鍵は画面に出さない: 登録コマンドは受け取ったらすぐクリップボードへ書く (spec 03 D4 と同じ)
import { useEffect, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type AgentList, type Note } from '../lib/types';
import type { AgentTabs } from '../lib/addressed';
import { t } from '../i18n';

interface Props {
  /** ID を消した後の期限内の全部 (その ID 宛ての未読は消えている — D7) と、消した ID (その ID の上限の札も消す — D21) */
  onRetired(listed: Note[], id: string): void;
  /** その ID が関わるタブの数 (消す前に聞く — D7) */
  tabsOf(id: string): AgentTabs;
}

const ID_FORM = /^[a-z][a-z0-9-]{0,31}$/;

const tabsTotal = (c: AgentTabs) => c.unread + c.done + c.sent;

/** 消す前の確かめ (D7)。関わるタブがあれば数を出し、それも消えると言う */
function retireText(id: string, c: AgentTabs): string {
  const total = tabsTotal(c);
  return total > 0 ? t('agents.retireTabs', { id, total, unread: c.unread, done: c.done, sent: c.sent }) : t('agents.retireWarn', { id });
}

export default function AgentSettings({ onRetired, tabsOf }: Props) {
  const [list, setList] = useState<AgentList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmRetire, setConfirmRetire] = useState<string | null>(null);
  const [newId, setNewId] = useState('');
  const [description, setDescription] = useState('');
  /** 名前の無い鍵: 1 つだけ (移す) か 2 つ以上 (止める) か。止める前の確かめ */
  const [unnamed, setUnnamed] = useState<'ask' | 'one' | 'many' | 'stop'>('ask');
  const [adoptId, setAdoptId] = useState('');
  const [adoptDesc, setAdoptDesc] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .listAgents()
      .then((l) => live && setList(l))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, []);

  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!list) return error ? <p className="mcp-error">{error}</p> : null;
  const usable = (id: string) => ID_FORM.test(id) && id !== 'user' && !list.agents.some((a) => a.id === id);
  const idValid = usable(newId);

  return (
    <div className="mcp-section agent-settings">
      <h4 className="agent-title">{t('agents.title')}</h4>
      {list.unnamed_key && (
        <div className="agent-unnamed">
          <p className="agent-unnamed-title">{t('agents.unnamedTitle')}</p>
          <p className="mcp-hint">{t('agents.unnamedHint')}</p>
          <div className="mcp-row">
            <span>{t('agents.unnamedAsk')}</span>
            <button className="btn" aria-pressed={unnamed === 'one'} onClick={() => setUnnamed('one')}>
              {t('agents.unnamedOne')}
            </button>
            <button className="btn" aria-pressed={unnamed === 'many' || unnamed === 'stop'} onClick={() => setUnnamed('many')}>
              {t('agents.unnamedMany')}
            </button>
          </div>
          {unnamed === 'one' && (
            <>
              <div className="mcp-row agent-new">
                <label htmlFor="agent-adopt-id">{t('agents.unnamedId')}</label>
                <input id="agent-adopt-id" className="agent-input" value={adoptId} onChange={(e) => setAdoptId(e.target.value.trim())} />
                <label htmlFor="agent-adopt-desc">{t('agents.unnamedDescription')}</label>
                <input id="agent-adopt-desc" className="agent-input wide" value={adoptDesc} onChange={(e) => setAdoptDesc(e.target.value)} />
                <button
                  className="btn"
                  disabled={busy || !usable(adoptId) || !adoptDesc.trim()}
                  onClick={() =>
                    void act(async () => {
                      const made = await api.adoptUnnamedKey(adoptId, adoptDesc.trim());
                      setList((l) => l && { ...l, unnamed_key: false, agents: [...l.agents, made] });
                      setNote(t('agents.unnamedAdopted', { id: made.id }));
                    })
                  }
                >
                  {t('agents.unnamedAdopt')}
                </button>
              </div>
              <p className="mcp-hint">{t('agents.unnamedAdoptHint')}</p>
            </>
          )}
          {unnamed === 'many' && (
            <div className="mcp-row">
              <span className="mcp-hint">{t('agents.unnamedManyHint')}</span>
              <button className="btn" onClick={() => setUnnamed('stop')}>
                {t('agents.unnamedStop')}
              </button>
            </div>
          )}
          {unnamed === 'stop' && (
            <div className="mcp-row">
              <span className="mcp-warn">{t('agents.unnamedStopWarn')}</span>
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api.stopUnnamedKey();
                    setList((l) => l && { ...l, unnamed_key: false });
                    setNote(t('agents.unnamedStopped'));
                  })
                }
              >
                {t('agents.unnamedStopConfirm')}
              </button>
              <button className="btn" onClick={() => setUnnamed('many')}>
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      )}
      <label className="mcp-row">
        <input
          type="checkbox"
          checked={list.confirm_before_delivery}
          disabled={busy}
          onChange={(e) => {
            const on = e.target.checked;
            void act(async () => {
              await api.setConfirmBeforeDelivery(on);
              setList((l) => l && { ...l, confirm_before_delivery: on });
            });
          }}
        />
        <span>{t('agents.confirm')}</span>
      </label>
      <p className="mcp-hint">{t('agents.confirmHint')}</p>
      {list.agents.length === 0 ? (
        <p className="mcp-hint">{t('agents.empty')}</p>
      ) : (
        <ul className="agent-list">
          {list.agents.map((a) => (
            <li key={a.id} className="agent-row">
              <code className="agent-id">{a.id}</code>
              <span className="agent-desc">{a.description}</span>
              {!a.enabled && <span className="agent-off">{t('agents.off')}</span>}
              {confirmRetire === a.id ? (
                <>
                  <span className="mcp-warn">{retireText(a.id, tabsOf(a.id))}</span>
                  <button
                    className="btn btn-danger"
                    disabled={busy}
                    onClick={() => {
                      setConfirmRetire(null);
                      void act(async () => {
                        const listed = await api.retireAgent(a.id);
                        setList((l) => l && { ...l, agents: l.agents.filter((x) => x.id !== a.id) });
                        onRetired(listed, a.id);
                      });
                    }}
                  >
                    {tabsTotal(tabsOf(a.id)) > 0 ? t('agents.retireWithTabs') : t('agents.retireConfirm')}
                  </button>
                  <button className="btn" onClick={() => setConfirmRetire(null)}>
                    {t('common.cancel')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="btn"
                    aria-label={t('agents.copyLabel', { id: a.id })}
                    onClick={() =>
                      void act(async () => {
                        await navigator.clipboard.writeText(await api.agentConnectLine(a.id));
                        setNote(t('agents.copied', { id: a.id }));
                      })
                    }
                  >
                    {t('agents.copy')}
                  </button>
                  <button className="btn" aria-label={t('agents.retireLabel', { id: a.id })} disabled={busy} onClick={() => setConfirmRetire(a.id)}>
                    {t('agents.retire')}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mcp-row agent-new">
        <label htmlFor="agent-new-id">{t('agents.newId')}</label>
        <input id="agent-new-id" className="agent-input" value={newId} onChange={(e) => setNewId(e.target.value.trim())} />
        <label htmlFor="agent-new-desc">{t('agents.description')}</label>
        <input id="agent-new-desc" className="agent-input wide" value={description} onChange={(e) => setDescription(e.target.value)} />
        <button
          className="btn"
          disabled={busy || !idValid}
          onClick={() =>
            void act(async () => {
              const made = await api.createAgent(newId, description.trim());
              setList((l) => l && { ...l, agents: [...l.agents, made] });
              setNewId('');
              setDescription('');
              setNote(t('agents.created', { id: made.id }));
            })
          }
        >
          {t('agents.create')}
        </button>
      </div>
      <p className="mcp-hint">{t('agents.newIdHint')}</p>
      <p className="mcp-hint">{t('agents.copyHint')}</p>
      {error && <p className="mcp-error">{error}</p>}
      {note && <p className="mcp-note">{note}</p>}
    </div>
  );
}
