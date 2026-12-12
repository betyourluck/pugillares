// タブ列: 切り替え・閉じる・ドラッグで並べ替え・ホイールで横送り・左右の送りボタン (棚卸し #4)
// HTML5 のドラッグを使うので tauri.conf.json の dragDropEnabled は false (Kataribe #88)
// タブ列はタイトルバーを兼ねる (spec 01 D19): 空いた所 (data-tauri-drag-region) で窓を動かし、ダブルクリックで最大化。
// Tauri は押した要素そのものに属性があるときだけ動かすので、タブとボタンには付けない
// 右端に検索とプレビュー (spec 01 D21)。絵は lucide-react (使う絵だけが束に入る)
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Plus, Search, Settings, X } from 'lucide-react';
import type { Note } from '../lib/types';
import { platform } from '../lib/platform';
import { WindowControls } from './WindowControls';

interface Props {
  notes: Note[];
  activeId: string | null;
  /** AI (MCP) が足して、まだ開いていないタブ。頭に点を付ける (spec 03 D1) */
  fresh: ReadonlySet<string>;
  onSelect(id: string): void;
  onClose(id: string): void;
  onMove(from: number, to: number): void;
  onNew(): void;
  /** 右のプレビューが出ているか (タイトルバーの目の押された状態) */
  previewOn: boolean;
  onTogglePreview(): void;
  onSearch(): void;
  /** 設定画面が出ているか (⚙ の押された状態 — spec 01 D25) */
  settingsOn: boolean;
  onToggleSettings(): void;
}

/** タブの説明。フォーム (spec 04) は今の状態を添える */
function tabTitle(n: Note, fresh: boolean): string {
  if (n.form) {
    const state = { pending: '入力を待っています', submitted: '送信済み', cancelled: 'やめました' }[n.form.status];
    return `${n.form.title}（AI のフォーム — ${state}）`;
  }
  return fresh ? `${n.title}（AI が作ったメモ）` : n.title;
}

export function TabBar({ notes, activeId, fresh, onSelect, onClose, onMove, onNew, previewOn, onTogglePreview, onSearch, settingsOn, onToggleSettings }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  /** タブがあふれているか。あふれたときだけ送りボタンを出す (spec 01 D21) */
  const [overflow, setOverflow] = useState(false);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  const updateButtons = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setOverflow(el.scrollWidth > el.clientWidth + 1);
    setCanLeft(el.scrollLeft > 0);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(updateButtons);
    ro.observe(el);
    return () => {
      el.removeEventListener('wheel', onWheel);
      ro.disconnect();
    };
  }, [updateButtons]);

  useEffect(() => {
    updateButtons();
    listRef.current?.querySelector('.tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [notes, activeId, updateButtons]);

  const scrollBy = (dx: number) => listRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  return (
    <div className={`tabbar platform-${platform}`} data-tauri-drag-region>
      {overflow && (
        <button className="tab-scroll" disabled={!canLeft} onClick={() => scrollBy(-160)} title="左へスクロール" aria-label="左へスクロール">
          <ChevronLeft size={15} aria-hidden="true" />
        </button>
      )}
      <div className="tab-list" ref={listRef} onScroll={updateButtons} role="tablist" data-tauri-drag-region>
        {notes.map((n, i) => (
          <div
            key={n.id}
            role="tab"
            aria-selected={n.id === activeId}
            className={[
              'tab',
              n.id === activeId ? 'active' : '',
              dragFrom === i ? 'dragging' : '',
              dropAt === i && dragFrom !== null && dragFrom !== i ? (dragFrom < i ? 'drop-after' : 'drop-before') : '',
            ].join(' ')}
            draggable
            onClick={() => onSelect(n.id)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(n.id);
              }
            }}
            onDragStart={(e) => {
              setDragFrom(i);
              e.dataTransfer.setData('text/plain', n.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDropAt(i);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragFrom !== null && dragFrom !== i) onMove(dragFrom, i);
              setDragFrom(null);
              setDropAt(null);
            }}
            onDragEnd={() => {
              setDragFrom(null);
              setDropAt(null);
            }}
            title={tabTitle(n, fresh.has(n.id))}
          >
            {fresh.has(n.id) && <span className="tab-fresh" aria-label="AI が作ったメモ" />}
            {n.form && (
              <span className={`tab-form ${n.form.status}`} aria-label="フォーム">
                ✎
              </span>
            )}
            <span className="tab-title">{n.title}</span>
            <button
              className="tab-close"
              title="閉じる (Ctrl+W)"
              aria-label="タブを閉じる"
              onClick={(e) => {
                e.stopPropagation();
                onClose(n.id);
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      {overflow && (
        <button className="tab-scroll" disabled={!canRight} onClick={() => scrollBy(160)} title="右へスクロール" aria-label="右へスクロール">
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      )}
      <button className="tab-new" onClick={onNew} title="新しいメモ (Ctrl+T)" aria-label="新しいメモ">
        <Plus size={16} aria-hidden="true" />
      </button>
      <div className="tabbar-drag" data-tauri-drag-region />
      <div className="titlebar-actions">
        <button className="tb-btn" onClick={onSearch} title="検索 (Ctrl+F)" aria-label="検索">
          <Search size={16} aria-hidden="true" />
        </button>
        <button
          className={`tb-btn${previewOn ? ' pressed' : ''}`}
          onClick={onTogglePreview}
          title="Markdown のプレビュー"
          aria-label="プレビュー"
          aria-pressed={previewOn}
        >
          <Eye size={17} aria-hidden="true" />
        </button>
        <button
          className={`tb-btn${settingsOn ? ' pressed' : ''}`}
          onClick={onToggleSettings}
          title="設定"
          aria-label="設定"
          aria-pressed={settingsOn}
        >
          <Settings size={16} aria-hidden="true" />
        </button>
      </div>
      <WindowControls platform={platform} />
    </div>
  );
}
