// 設定画面の「実行」(spec 05 D5)。道は Rust の run.json にある (画面は道を渡して起こさない — D4)
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/tauri';
import { errorText, type RunSettings as Settings } from '../lib/types';
import { t } from '../i18n';

type Kind = 'python' | 'lean' | 'lake';

/** label・placeholder は描くたびに今の表示の言語で引く (spec 06) */
const FIELDS: readonly { key: keyof Settings; label: () => string; check?: { kind: Kind; name: string }; placeholder: () => string }[] = [
  { key: 'python', label: () => t('run.pathOf', { name: 'Python' }), check: { kind: 'python', name: 'Python' }, placeholder: () => 'python' },
  { key: 'lean', label: () => t('run.pathOf', { name: 'Lean' }), check: { kind: 'lean', name: 'Lean' }, placeholder: () => 'lean' },
  { key: 'lake', label: () => t('run.pathOf', { name: 'Lake' }), check: { kind: 'lake', name: 'Lake' }, placeholder: () => 'lake' },
  { key: 'lean_project', label: () => t('run.leanProject'), placeholder: () => t('run.leanProjectPlaceholder') },
];

export default function RunSettings() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Partial<Record<Kind, { ok: boolean; text: string }>>>({});
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let alive = true;
    api
      .runSettings()
      .then((s) => {
        if (!alive) return;
        setSaved(s);
        setDraft(s);
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, []);

  if (error && !draft) return <p className="settings-hint settings-error">{error}</p>;
  if (!draft || !saved) return <p className="settings-hint">{t('common.loading')}</p>;

  const commit = () => {
    if (JSON.stringify(draft) === JSON.stringify(saved)) return;
    const p = api.setRunSettings(draft).then(
      (s) => {
        setSaved(s);
        setDraft(s);
        setError(null);
      },
      (e) => setError(errorText(e)),
    );
    saving.current = p;
  };

  const check = async (kind: Kind) => {
    commit();
    await saving.current;
    setChecks((c) => ({ ...c, [kind]: { ok: true, text: t('run.checking') } }));
    try {
      const { version } = await api.checkRuntime(kind);
      setChecks((c) => ({ ...c, [kind]: { ok: true, text: version } }));
    } catch (e) {
      setChecks((c) => ({ ...c, [kind]: { ok: false, text: errorText(e) } }));
    }
  };

  return (
    <div className="run-settings">
      {FIELDS.map((f) => {
        const result = f.check && checks[f.check.kind];
        return (
          <div key={f.key} className="settings-field">
            <label className="settings-label" htmlFor={`run-${f.key}`}>
              {f.label()}
            </label>
            <div className="run-settings-row">
              <input
                id={`run-${f.key}`}
                className="settings-input"
                spellCheck={false}
                placeholder={f.placeholder()}
                value={draft[f.key]}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                onBlur={commit}
                onKeyDown={(e) => e.key === 'Enter' && commit()}
              />
              {f.check && (
                <button className="btn" onClick={() => void check(f.check!.kind)} aria-label={t('run.checkOf', { name: f.check.name })}>
                  {t('run.check')}
                </button>
              )}
            </div>
            {result && <p className={`settings-hint ${result.ok ? '' : 'settings-error'}`}>{result.text}</p>}
          </div>
        );
      })}
      <p className="settings-hint">
        {t('run.pathHintBefore')}<code>lake env lean</code>{t('run.pathHintAfter')}
      </p>
      {error && <p className="settings-hint settings-error">{error}</p>}
    </div>
  );
}
