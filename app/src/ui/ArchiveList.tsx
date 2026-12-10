// アーカイブ一覧の窓 (spec 02 D11・D12)。開いたときに一覧を読み、選ぶと期限付きのタブに戻す (戻すとファイルは消える — D8)。
// この部品は開くときに読む (App から lazy)。起動の道筋に足さない (spec 01 D9)
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/tauri';
import { LANGUAGES, errorText, type ArchiveEntry } from '../lib/types';

interface Props {
  onRestore(name: string): Promise<void>;
  onClose(): void;
}

const dateFormat = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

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

  const shown = useMemo(() => (entries ?? []).filter((e) => matches(e, query)), [entries, query]);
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

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal archive-list" role="dialog" aria-modal="true" aria-labelledby="archive-title" onKeyDown={onKeyDown}>
        <div className="archive-head">
          <h2 id="archive-title">アーカイブ一覧</h2>
          <button className="btn" onClick={() => void openFolder()} title="アーカイブのフォルダを開く">
            フォルダ
          </button>
        </div>
        <input
          ref={inputRef}
          className="archive-filter"
          placeholder="名前と本文の先頭で絞り込む"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          aria-label="絞り込み"
        />
        {error && <p className="archive-error">{error}</p>}
        {entries === null && !error && <p className="archive-empty">読み込み中…</p>}
        {entries !== null && shown.length === 0 && (
          <p className="archive-empty">{entries.length === 0 ? 'アーカイブはまだありません' : '合うものがありません'}</p>
        )}
        <ul className="archive-items" ref={listRef} role="listbox" aria-label="アーカイブ">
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
                <span className="archive-title">{e.title}</span>
                <span className="archive-meta">
                  {LANGUAGES.find((l) => l.value === e.language)?.label} · {dateFormat.format(e.modified_ms)}
                </span>
              </div>
              {snippet(e.preview) && <div className="archive-snippet">{snippet(e.preview)}</div>}
            </li>
          ))}
        </ul>
        <p className="archive-hint">Enter で戻す（期限付きのタブになり、ファイルは消える）· Esc で閉じる</p>
      </div>
    </div>
  );
}
