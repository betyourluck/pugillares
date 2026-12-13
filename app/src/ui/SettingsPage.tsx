// 設定画面 (spec 01 D25)。窓の中でエディタの所と入れ替わる (ダイアログにしない)。タブ列は残る。
// 開くときに読む (App から lazy) — 起動の道筋に足さない (spec 01 D9)
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { api } from '../lib/tauri';
import {
  DEFAULT_FONT_FAMILY,
  FONT_LEVEL_LABELS,
  MAX_FONT,
  MIN_FONT,
  cssFontFamily,
  fontPx,
  levelPxs,
  normalizePrefs,
  resetPrefs,
  type Prefs,
} from '../lib/prefs';
import { DURATIONS, LANGUAGES, errorText, type Language, type McpStatus } from '../lib/types';
import McpSettings from './McpSettings';
import RunSettings from './RunSettings';

export type SettingsSection = 'general' | 'display' | 'durations' | 'languages' | 'run' | 'mcp';

const SECTIONS: readonly { id: SettingsSection; label: string }[] = [
  { id: 'general', label: '一般' },
  { id: 'display', label: '表示' },
  { id: 'durations', label: '保持期間' },
  { id: 'languages', label: '言語' },
  { id: 'run', label: '実行' },
  { id: 'mcp', label: 'MCP' },
];

/** 書体の候補。入っていない書体を選んでも、見本と本文は次の候補 (等幅) で出る */
const FONT_CANDIDATES = [
  'Cascadia Code',
  'Cascadia Mono',
  'Consolas',
  'BIZ UDGothic',
  'MS Gothic',
  'Meiryo',
  'Yu Gothic',
  'HackGen',
  'Source Han Code JP',
  'Menlo',
  'SF Mono',
  'Osaka',
] as const;

const SAMPLE = '0Oo 1lI |---| => 日本語のメモ';

interface Props {
  prefs: Prefs;
  onPrefs(update: (p: Prefs) => Prefs): void;
  mcp: McpStatus | null;
  onMcpStatus(s: McpStatus): void;
  /** 開いたときに見せる所。nonce が変わるたびにそこへ送る (「● MCP」を押し直したとき) */
  focus: { section: SettingsSection; nonce: number } | null;
  /** 右上の「戻る」。Esc と同じくエディタに戻る */
  onClose(): void;
}

export default function SettingsPage({ prefs, onPrefs, mcp, onMcpStatus, focus, onClose }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  const patch = (p: Partial<Prefs>) => onPrefs((cur) => normalizePrefs({ ...cur, ...p }));

  useEffect(() => {
    let cancelled = false;
    api
      .autostartStatus()
      .then((on) => !cancelled && setAutostart(on))
      .catch((e) => !cancelled && setAutostartError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, []);

  const show = (section: SettingsSection) => {
    bodyRef.current?.querySelector(`#settings-${section}`)?.scrollIntoView?.({ block: 'start' });
  };
  useEffect(() => {
    if (focus) show(focus.section);
  }, [focus]);

  const toggleAutostart = async (on: boolean) => {
    setAutostartError(null);
    try {
      setAutostart(await api.setAutostart(on));
    } catch (e) {
      setAutostartError(errorText(e));
    }
  };

  return (
    <section className="settings" role="region" aria-label="設定">
      <button className="settings-back" onClick={onClose} aria-label="エディタに戻る" title="エディタに戻る (Esc)">
        <ArrowLeft size={16} aria-hidden="true" />
      </button>
      <nav className="settings-nav" aria-label="設定の項目">
        {SECTIONS.map((s) => (
          <button key={s.id} className="settings-nav-item" onClick={() => show(s.id)}>
            {s.label}
          </button>
        ))}
      </nav>
      <div className="settings-body" ref={bodyRef}>
        <section id="settings-general" className="settings-section">
          <h2>一般</h2>
          <div className="settings-field" role="radiogroup" aria-label="窓を閉じたとき">
            <span className="settings-label">窓を閉じたとき (✕・Alt+F4)</span>
            <label className="settings-choice">
              <input
                type="radio"
                name="close-action"
                checked={prefs.closeAction === 'tray'}
                onChange={() => patch({ closeAction: 'tray' })}
              />
              <span>トレイにしまう</span>
            </label>
            <label className="settings-choice">
              <input
                type="radio"
                name="close-action"
                checked={prefs.closeAction === 'quit'}
                onChange={() => patch({ closeAction: 'quit' })}
              />
              <span>終了する</span>
            </label>
            <p className="settings-hint">しまっている間も、期限の来たメモは消えます。終えるのはトレイの右クリックの「終了」。</p>
          </div>
          <div className="settings-field">
            <label className="settings-choice">
              <input
                type="checkbox"
                checked={autostart ?? false}
                disabled={autostart === null}
                onChange={(e) => void toggleAutostart(e.target.checked)}
              />
              <span>サインインしたら起動する</span>
            </label>
            <p className="settings-hint">サインインで起動したときは窓を出さず、トレイで待ちます。</p>
            {autostartError && <p className="settings-error">{autostartError}</p>}
          </div>
        </section>

        <section id="settings-display" className="settings-section">
          <h2>表示</h2>
          <div className="settings-field">
            <label className="settings-label" htmlFor="settings-font-family">
              書体
            </label>
            <input
              id="settings-font-family"
              className="settings-input"
              list="settings-font-candidates"
              aria-label="書体"
              placeholder="既定 (Fira Code ほか)"
              value={prefs.fontFamily}
              onChange={(e) => onPrefs((cur) => ({ ...cur, fontFamily: e.target.value }))}
              onBlur={() => patch({})}
            />
            <datalist id="settings-font-candidates">
              {FONT_CANDIDATES.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <div
              className="settings-sample"
              data-testid="font-sample"
              style={{ fontFamily: cssFontFamily(prefs.fontFamily), fontSize: `${fontPx(prefs)}px` }}
              title={prefs.fontFamily ? undefined : DEFAULT_FONT_FAMILY}
            >
              {SAMPLE}
            </div>
          </div>
          <div className="settings-field">
            <span className="settings-label">標準の文字サイズ (エディタの帯のスライダーは、ここからの比率の 5 段)</span>
            <div className="settings-levels">
              <LevelInput label="標準" value={prefs.fontBase} onCommit={(px) => patch({ fontBase: px })} />
            </div>
            <p className="settings-hint">{levelPxs(prefs.fontBase).map((px, i) => `${FONT_LEVEL_LABELS[i]} ${px}`).join('・')} px</p>
            <p className="settings-hint">
              {MIN_FONT}〜{MAX_FONT} px。Ctrl+ホイールでも段が変わります。
            </p>
          </div>
        </section>

        <section id="settings-durations" className="settings-section">
          <h2>保持期間</h2>
          <p className="settings-hint">帯の「保持」の欄に出すもの。1 つは残します。</p>
          <div className="settings-checks" role="group" aria-label="保持期間の一覧">
            {DURATIONS.map((d) => {
              const on = prefs.durations.includes(d.ms);
              return (
                <label key={d.ms} className="settings-choice">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={on && prefs.durations.length === 1}
                    onChange={() =>
                      patch({ durations: on ? prefs.durations.filter((x) => x !== d.ms) : [...prefs.durations, d.ms] })
                    }
                  />
                  <span>{d.label}</span>
                </label>
              );
            })}
          </div>
        </section>

        <section id="settings-languages" className="settings-section">
          <h2>言語</h2>
          <p className="settings-hint">帯の「言語」の欄に出すもの。1 つは残します。</p>
          <div className="settings-checks" role="group" aria-label="言語の一覧">
            {LANGUAGES.map((l) => {
              const on = prefs.languages.includes(l.value);
              return (
                <label key={l.value} className="settings-choice">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={on && prefs.languages.length === 1}
                    onChange={() =>
                      patch({ languages: on ? prefs.languages.filter((x) => x !== l.value) : [...prefs.languages, l.value] })
                    }
                  />
                  <span>{l.label}</span>
                </label>
              );
            })}
          </div>
          <div className="settings-field">
            <label className="settings-label" htmlFor="settings-default-language">
              新しいメモの言語
            </label>
            <select
              id="settings-default-language"
              className="settings-input"
              value={prefs.defaultLanguage}
              onChange={(e) => patch({ defaultLanguage: e.target.value as Language })}
            >
              {LANGUAGES.filter((l) => prefs.languages.includes(l.value)).map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
        </section>

        <section id="settings-run" className="settings-section">
          <h2>実行（Python・Lean）</h2>
          <RunSettings />
        </section>

        <section id="settings-mcp" className="settings-section">
          <h2>MCP（AI からメモを読み書きする）</h2>
          <div className="settings-field">
            <label className="settings-choice">
              <input type="checkbox" checked={prefs.aiSwitchTab} onChange={(e) => patch({ aiSwitchTab: e.target.checked })} />
              <span>AI が作ったタブに切り替える</span>
            </label>
            <label className="settings-choice settings-sub">
              <input
                type="checkbox"
                checked={prefs.aiRaiseWindow}
                disabled={!prefs.aiSwitchTab}
                onChange={(e) => patch({ aiRaiseWindow: e.target.checked })}
              />
              <span>窓も前に出す</span>
            </label>
            <p className="settings-hint">
              外すと、AI のタブは末尾に印付きで増えるだけになります（書きながら裏で AI に書かせたいとき）。
              切り替える間に打っていた文字は、AI のタブに入ります。
            </p>
          </div>
          {mcp ? <McpSettings status={mcp} onStatus={onMcpStatus} /> : <p className="settings-hint">状態を読んでいます…</p>}
        </section>

        <div className="settings-foot">
          <button className="btn" onClick={() => onPrefs(resetPrefs)}>
            既定に戻す
          </button>
          <span className="settings-hint">書体・文字サイズ・一覧・新しいメモの言語・閉じたときを戻します（MCP とサインインで起動はそのまま）。</span>
        </div>
      </div>
    </section>
  );
}

/** 段の px。打っている途中は字のまま持ち、範囲の中の整数になったら効かせる。離れたら今の値に戻す */
function LevelInput({ label, value, onCommit }: { label: string; value: number; onCommit(px: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="settings-level">
      <span>{label}</span>
      <input
        type="number"
        className="settings-input settings-px"
        aria-label={`${label} (px)`}
        min={MIN_FONT}
        max={MAX_FONT}
        step={1}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (Number.isInteger(n) && n >= MIN_FONT && n <= MAX_FONT) onCommit(n);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}
