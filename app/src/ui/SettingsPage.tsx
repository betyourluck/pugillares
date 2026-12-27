// 設定画面 (spec 01 D25)。窓の中でエディタの所と入れ替わる (ダイアログにしない)。タブ列は残る。
// 開くときに読む (App から lazy) — 起動の道筋に足さない (spec 01 D9)
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { api } from '../lib/tauri';
import {
  DEFAULT_FONT_FAMILY,
  fontLevelLabel,
  MAX_FONT,
  MAX_TAB_TITLE,
  MIN_FONT,
  MIN_TAB_TITLE,
  cssFontFamily,
  fontPx,
  levelPxs,
  normalizePrefs,
  resetPrefs,
  type Prefs,
} from '../lib/prefs';
import { DURATIONS, LANGUAGES, errorText, type Language, type McpStatus, type Note } from '../lib/types';
import { t, type UiLanguagePref } from '../i18n';
import type { AgentTabs } from '../lib/addressed';
import McpSettings from './McpSettings';
import RunSettings from './RunSettings';

export type SettingsSection = 'general' | 'display' | 'editor' | 'durations' | 'languages' | 'run' | 'mcp';

const SECTIONS: readonly SettingsSection[] = ['general', 'display', 'editor', 'durations', 'languages', 'run', 'mcp'];

/** 表示の言語の選択肢。日本語・English はその言語で書く (spec 06 D2) */
const UI_LANGS: readonly { value: UiLanguagePref; label: () => string }[] = [
  { value: 'auto', label: () => t('settings.uiLangAuto') },
  { value: 'ja', label: () => '日本語' },
  { value: 'en', label: () => 'English' },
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

interface Props {
  prefs: Prefs;
  onPrefs(update: (p: Prefs) => Prefs): void;
  mcp: McpStatus | null;
  onMcpStatus(s: McpStatus): void;
  /** 開いたときに見せる所。nonce が変わるたびにそこへ送る (「● MCP」を押し直したとき) */
  focus: { section: SettingsSection; nonce: number } | null;
  /** 右上の「戻る」。Esc と同じくエディタに戻る */
  onClose(): void;
  /** 固定で期限なし (spec 01 D38) を変えたあと、Rust が揃えたメモの一覧 */
  onNotes(listed: Note[]): void;
  /** 宛先の ID を消した後の期限内の全部。無いタブは消す (spec 07 D7)。消した ID の上限の札も消す (D21) */
  onAgentRetired(listed: Note[], id: string): void;
  /** その ID が関わるタブの数 (spec 07 D7) */
  agentTabs(id: string): AgentTabs;
}

export default function SettingsPage({ prefs, onPrefs, mcp, onMcpStatus, focus, onClose, onNotes, onAgentRetired, agentTabs }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  /** 固定で期限なし (spec 01 D38)。Rust の retention.json。読めるまで null (押せない) */
  const [pinnedNoExpiry, setPinnedNoExpiry] = useState<boolean | null>(null);
  const [retentionError, setRetentionError] = useState<string | null>(null);

  const patch = (p: Partial<Prefs>) => onPrefs((cur) => normalizePrefs({ ...cur, ...p }));

  useEffect(() => {
    let cancelled = false;
    api
      .autostartStatus()
      .then((on) => !cancelled && setAutostart(on))
      .catch((e) => !cancelled && setAutostartError(errorText(e)));
    api
      .retentionSettings()
      .then((s) => !cancelled && setPinnedNoExpiry(s.pinned_no_expiry))
      .catch((e) => {
        if (cancelled) return;
        // 読めなくても選び直せる (選ぶと書き直す)。いまの値は「オフ」として見せる — 起動でもオフとして読んでいる
        setPinnedNoExpiry(false);
        setRetentionError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const togglePinnedNoExpiry = async (on: boolean) => {
    setRetentionError(null);
    try {
      onNotes(await api.setPinnedNoExpiry(on));
      setPinnedNoExpiry(on);
    } catch (e) {
      setRetentionError(errorText(e));
    }
  };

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
    <section className="settings" role="region" aria-label={t('settings.title')}>
      <button className="settings-back" onClick={onClose} aria-label={t('settings.back')} title={t('settings.backTitle')}>
        <ArrowLeft size={16} aria-hidden="true" />
      </button>
      <nav className="settings-nav" aria-label={t('settings.sections')}>
        {SECTIONS.map((s) => (
          <button key={s} className="settings-nav-item" onClick={() => show(s)}>
            {t(`settings.section.${s}`)}
          </button>
        ))}
      </nav>
      <div className="settings-body" ref={bodyRef}>
        <section id="settings-general" className="settings-section">
          <h2>{t('settings.section.general')}</h2>
          <div className="settings-field" role="radiogroup" aria-label={t('settings.uiLang')}>
            <span className="settings-label">{t('settings.uiLang')}</span>
            {UI_LANGS.map((l) => (
              <label key={l.value} className="settings-choice">
                <input type="radio" name="ui-lang" checked={prefs.uiLang === l.value} onChange={() => patch({ uiLang: l.value })} />
                <span>{l.label()}</span>
              </label>
            ))}
          </div>
          <div className="settings-field" role="radiogroup" aria-label={t('settings.closeAction')}>
            <span className="settings-label">{t('settings.closeActionLabel')}</span>
            <label className="settings-choice">
              <input
                type="radio"
                name="close-action"
                checked={prefs.closeAction === 'tray'}
                onChange={() => patch({ closeAction: 'tray' })}
              />
              <span>{t('settings.closeToTray')}</span>
            </label>
            <label className="settings-choice">
              <input
                type="radio"
                name="close-action"
                checked={prefs.closeAction === 'quit'}
                onChange={() => patch({ closeAction: 'quit' })}
              />
              <span>{t('settings.closeQuits')}</span>
            </label>
            <p className="settings-hint">{t('settings.closeHint')}</p>
          </div>
          <div className="settings-field">
            {/* 閉じるときにアーカイブ (spec 01 D38)。画面の設定 */}
            <label className="settings-choice">
              <input type="checkbox" checked={prefs.closeArchive} onChange={(e) => patch({ closeArchive: e.target.checked })} />
              <span>{t('settings.closeArchive')}</span>
            </label>
            <p className="settings-hint">{t('settings.closeArchiveHint')}</p>
          </div>
          <div className="settings-field">
            {/* Ctrl+S の動き (spec 01 D38 の 3 回目)。道具の帯とタブのメニューは変えない */}
            <label className="settings-label" htmlFor="settings-ctrl-s">
              {t('settings.ctrlS')}
            </label>
            <select
              id="settings-ctrl-s"
              className="settings-input"
              value={prefs.ctrlS}
              onChange={(e) => patch({ ctrlS: e.target.value === 'export' ? 'export' : 'archive' })}
            >
              <option value="archive">{t('settings.ctrlSArchive')}</option>
              <option value="export">{t('settings.ctrlSExport')}</option>
            </select>
            <p className="settings-hint">{t('settings.ctrlSHint')}</p>
          </div>
          <div className="settings-field">
            {/* タブの題の幅 (spec 01 D39)。上のタブ列にすぐ出る */}
            <NumberInput
              label={t('settings.tabTitleChars')}
              min={MIN_TAB_TITLE}
              max={MAX_TAB_TITLE}
              value={prefs.tabTitleChars}
              onCommit={(n) => patch({ tabTitleChars: n })}
            />
            <p className="settings-hint">{t('settings.tabTitleCharsHint', { min: MIN_TAB_TITLE, max: MAX_TAB_TITLE })}</p>
          </div>
          <div className="settings-field">
            <label className="settings-choice">
              <input
                type="checkbox"
                checked={autostart ?? false}
                disabled={autostart === null}
                onChange={(e) => void toggleAutostart(e.target.checked)}
              />
              <span>{t('settings.autostart')}</span>
            </label>
            <p className="settings-hint">{t('settings.autostartHint')}</p>
            {autostartError && <p className="settings-error">{autostartError}</p>}
          </div>
        </section>

        <section id="settings-display" className="settings-section">
          <h2>{t('settings.section.display')}</h2>
          <div className="settings-field">
            <label className="settings-label" htmlFor="settings-font-family">
              {t('settings.font')}
            </label>
            <input
              id="settings-font-family"
              className="settings-input"
              list="settings-font-candidates"
              aria-label={t('settings.font')}
              placeholder={t('settings.fontPlaceholder')}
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
              {/* 書体の見本は表示の言語の文。知らない字は見せない (spec 01 D35) */}
              {t('settings.fontSample')}
            </div>
          </div>
          <div className="settings-field">
            <span className="settings-label">{t('settings.fontBase')}</span>
            <div className="settings-levels">
              <NumberInput label={fontLevelLabel(2)} name={`${fontLevelLabel(2)} (px)`} min={MIN_FONT} max={MAX_FONT} value={prefs.fontBase} onCommit={(px) => patch({ fontBase: px })} />
            </div>
            <p className="settings-hint">{levelPxs(prefs.fontBase).map((px, i) => `${fontLevelLabel(i)} ${px}`).join(t('settings.listSep'))} px</p>
            <p className="settings-hint">
              {t('settings.fontRange', { min: MIN_FONT, max: MAX_FONT })}
            </p>
          </div>
        </section>

        <section id="settings-editor" className="settings-section">
          <h2>{t('settings.section.editor')}</h2>
          <div className="settings-field">
            {/* 行番号を消す・空白と改行の印 (spec 01 D38) */}
            <label className="settings-choice">
              <input type="checkbox" checked={!prefs.lineNumbers} onChange={(e) => patch({ lineNumbers: !e.target.checked })} />
              <span>{t('settings.hideLineNumbers')}</span>
            </label>
            <label className="settings-choice">
              <input type="checkbox" checked={prefs.whitespace} onChange={(e) => patch({ whitespace: e.target.checked })} />
              <span>{t('settings.showWhitespace')}</span>
            </label>
            <p className="settings-hint">{t('settings.whitespaceHint')}</p>
          </div>
        </section>

        <section id="settings-durations" className="settings-section">
          <h2>{t('settings.section.durations')}</h2>
          <p className="settings-hint">{t('settings.durationsHint')}</p>
          <div className="settings-checks" role="group" aria-label={t('settings.durationsList')}>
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
          <div className="settings-field">
            {/* 固定で期限なし (spec 01 D38)。期限を決めるのは Rust なので Rust に書く */}
            <label className="settings-choice">
              <input
                type="checkbox"
                checked={pinnedNoExpiry ?? false}
                disabled={pinnedNoExpiry === null}
                onChange={(e) => void togglePinnedNoExpiry(e.target.checked)}
              />
              <span>{t('settings.pinnedNoExpiry')}</span>
            </label>
            <p className="settings-hint">{t('settings.pinnedNoExpiryHint')}</p>
            {retentionError && <p className="settings-error">{retentionError}</p>}
          </div>
        </section>

        <section id="settings-languages" className="settings-section">
          <h2>{t('settings.section.languages')}</h2>
          <p className="settings-hint">{t('settings.languagesHint')}</p>
          <div className="settings-checks" role="group" aria-label={t('settings.languagesList')}>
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
              {t('settings.defaultLanguage')}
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
          <h2>{t('settings.runHeading')}</h2>
          <RunSettings />
        </section>

        <section id="settings-mcp" className="settings-section">
          <h2>{t('settings.mcpHeading')}</h2>
          <div className="settings-field">
            <label className="settings-choice">
              <input type="checkbox" checked={prefs.aiSwitchTab} onChange={(e) => patch({ aiSwitchTab: e.target.checked })} />
              <span>{t('settings.aiSwitchTab')}</span>
            </label>
            <label className="settings-choice settings-sub">
              <input
                type="checkbox"
                checked={prefs.aiRaiseWindow}
                disabled={!prefs.aiSwitchTab}
                onChange={(e) => patch({ aiRaiseWindow: e.target.checked })}
              />
              <span>{t('settings.aiRaiseWindow')}</span>
            </label>
            <p className="settings-hint">{t('settings.aiSwitchHint')}</p>
          </div>
          {mcp ? <McpSettings status={mcp} onStatus={onMcpStatus} onAgentRetired={onAgentRetired} agentTabs={agentTabs} /> : <p className="settings-hint">{t('settings.mcpLoading')}</p>}
        </section>

        <div className="settings-foot">
          <button className="btn" onClick={() => onPrefs(resetPrefs)}>
            {t('settings.reset')}
          </button>
          <span className="settings-hint">{t('settings.resetHint')}</span>
        </div>
      </div>
    </section>
  );
}

/** 範囲のある整数の欄 (標準の px・タブの題の文字数)。打っている途中は字のまま持ち、範囲の中の整数になったら効かせる。離れたら今の値に戻す */
function NumberInput({
  label,
  name = label,
  min,
  max,
  value,
  onCommit,
}: {
  label: string;
  /** 読み上げの名前。省けば label */
  name?: string;
  min: number;
  max: number;
  value: number;
  onCommit(n: number): void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="settings-level">
      <span>{label}</span>
      <input
        type="number"
        className="settings-input settings-px"
        aria-label={name}
        min={min}
        max={max}
        step={1}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (Number.isInteger(n) && n >= min && n <= max) onCommit(n);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}
