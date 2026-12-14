// アーカイブ一覧の窓 (spec 02 D11・D12)。開いたときに一覧を読み、選ぶと期限付きのタブに戻す (戻すとファイルは消える — D8)。
// 見た目はデザイナーの絵に合わせる (spec 02 D15): 件数・言語の札・Esc のボタン・キーの形の案内。
// この部品は開くときに読む (App から lazy)。起動の道筋に足さない (spec 01 D9)
import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Search, X } from 'lucide-react';
import { api } from '../lib/tauri';
import { LANGUAGES, errorText, type ArchiveEntry, type Language } from '../lib/types';
import { getLanguage, noteTitle, t } from '../i18n';

interface Props {
  onRestore(name: string): Promise<void>;
  onClose(): void;
}

/** 日時の書き方は表示の言語に合わせる (spec 06 D3) */
const DATE_FORMATS = {
  ja: new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
  en: new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
};

/** 絞り込み: 空白で区切った語が全部、ファイル名か本文の先頭に入っている (大文字小文字は問わない) */
export function matches(entry: ArchiveEntry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${entry.name}\n${entry.preview}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** 一覧に出す本文の先頭 (タイトルの行を除いた次の行から少し) */
function snippet(preview: string): string {
  const lines = preview.split('\n');
  return lines.slice(1).join(' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export default function ArchiveList({ onRestore, onClose }: Props) {
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** 言語の札で絞る。null は「すべて」 */
  const [lang, setLang] = useState<Language | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    api
      .listArchives()
      .then((list) => !cancelled && setEntries(list))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = useMemo(
    () => (entries ?? []).filter((e) => (lang === null || e.language === lang) && matches(e, query)),
    [entries, query, lang],
  );
  /** 札は一覧に 1 件以上ある言語だけ (並びは言語の表の順) */
  const langs = useMemo(
    () => LANGUAGES.filter((l) => (entries ?? []).some((e) => e.language === l.value)),
    [entries],
  );
  const at = Math.min(selected, Math.max(0, shown.length - 1));

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const restore = async (entry: ArchiveEntry | undefined) => {
    if (!entry || busy) return;
    setBusy(true);
    try {
      await onRestore(entry.name);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const openFolder = async () => {
    try {
      await api.openArchiveFolder();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected(Math.min(at + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected(Math.max(at - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void restore(shown[at]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const pickLang = (value: Language | null) => {
    setLang(value);
    setSelected(0);
    inputRef.current?.focus();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal archive-list" role="dialog" aria-modal="true" aria-labelledby="archive-title" onKeyDown={onKeyDown}>
        <div className="archive-head">
          <h2 id="archive-title">{t('archive.title')}</h2>
          {entries !== null && <span className="archive-count">{t('archive.count', { count: entries.length })}</span>}
          <span className="archive-head-space" />
          <button className="btn" onClick={() => void openFolder()} aria-label={t('archive.openFolderTitle')} title={t('archive.openFolderTitle')}>
            <FolderOpen size={15} aria-hidden="true" />
            <span>{t('archive.openFolder')}</span>
          </button>
          <button className="btn" onClick={onClose} aria-label={t('archive.closeTitle')} title={t('archive.closeTitle')}>
            <X size={15} aria-hidden="true" />
            <span>Esc</span>
          </button>
        </div>
        <div className="archive-body">
          <label className="archive-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={inputRef}
              className="archive-filter"
              placeholder={t('archive.filterPlaceholder')}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelected(0);
              }}
              aria-label={t('archive.filter')}
            />
          </label>
          {langs.length > 0 && (
            <div className="archive-chips" role="group" aria-label={t('archive.kinds')}>
              <button className={`chip${lang === null ? ' on' : ''}`} aria-pressed={lang === null} onClick={() => pickLang(null)}>
                {t('archive.all')}
              </button>
              {langs.map((l) => (
                <button
                  key={l.value}
                  className={`chip${lang === l.value ? ' on' : ''}`}
                  aria-pressed={lang === l.value}
                  onClick={() => pickLang(l.value)}
                >
                  {l.label}
                </button>
              ))}
            </div>
          )}
          {error && <p className="archive-error">{error}</p>}
          {entries === null && !error && <p className="archive-empty">{t('common.loading')}</p>}
          {entries !== null && shown.length === 0 && (
            <p className="archive-empty">{entries.length === 0 ? t('archive.empty') : t('archive.noMatch')}</p>
          )}
          <ul className="archive-items" ref={listRef} role="listbox" aria-label={t('archive.list')}>
            {shown.map((e, i) => (
              <li
                key={e.name}
                data-index={i}
                role="option"
                aria-selected={i === at}
                className={i === at ? 'selected' : ''}
                title={e.name}
                onMouseEnter={() => setSelected(i)}
                onClick={() => void restore(e)}
              >
                <div className="archive-row">
                  <span className="archive-title">{noteTitle(e.title)}</span>
                  <span className="archive-lang">{LANGUAGES.find((l) => l.value === e.language)?.label}</span>
                  <span className="archive-date">{DATE_FORMATS[getLanguage()].format(e.modified_ms)}</span>
                </div>
                {snippet(e.preview) && <div className="archive-snippet">{snippet(e.preview)}</div>}
              </li>
            ))}
          </ul>
        </div>
        <div className="archive-foot">
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          <span>{t('archive.footSelect')}</span>
          <kbd>Enter</kbd>
          <span>{t('archive.footRestore')}</span>
          <span className="archive-head-space" />
          <kbd>Esc</kbd>
          <span>{t('archive.footClose')}</span>
        </div>
      </div>
    </div>
  );
}
