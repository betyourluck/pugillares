// タブ列: 切り替え・閉じる・ドラッグで並べ替え・ホイールで横送り・左右の送りボタン (棚卸し #4)
// HTML5 のドラッグを使うので tauri.conf.json の dragDropEnabled は false (Kataribe #88)
// タブ列はタイトルバーを兼ねる (spec 01 D19): 空いた所 (data-tauri-drag-region) で窓を動かし、ダブルクリックで最大化。
// Tauri は押した要素そのものに属性があるときだけ動かすので、タブとボタンには付けない
// 右端に検索とプレビュー (spec 01 D21)。絵は lucide-react (使う絵だけが束に入る)
// タブを右クリックか長押し (約 0.5 秒、動かしたら長押しにしない — ドラッグとぶつけない) でメニュー (spec 01 D26)
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Bot, BotOff, ChevronLeft, Flame, ChevronRight, Eye, Moon, Pin, Plus, Search, Settings, Sun, X } from 'lucide-react';
import type { Note } from '../lib/types';
import type { CtrlSAction, Theme } from '../lib/prefs';
import { platform } from '../lib/platform';
import { WindowControls } from './WindowControls';
import { TabMenu, type TabAction } from './TabMenu';
import { noteTitle, t } from '../i18n';
import { badgeMark, badgeText, isBlocked, USER } from '../lib/addressed';

/** 長押しでメニューを出すまで */
const LONG_PRESS_MS = 500;
/** これより動いたら長押しにしない (px) */
const LONG_PRESS_SLOP = 6;

interface Props {
  notes: Note[];
  activeId: string | null;
  /** AI (MCP) が足して、まだ開いていないタブ。頭に点を付ける (spec 03 D1) */
  fresh: ReadonlySet<string>;
  /** 期限まで 15 分を切ったタブ。火を付ける (spec 01 D37) */
  burning: ReadonlySet<string>;
  onSelect(id: string): void;
  onClose(id: string): void;
  onMove(from: number, to: number): void;
  onNew(): void;
  /** 右のプレビューが出ているか (タイトルバーの目の押された状態) */
  previewOn: boolean;
  onTogglePreview(): void;
  onSearch(): void;
  /** AI の接続の窓を開く (spec 07 D14) */
  onAgents(): void;
  /** 今のテーマ。⚙ の左のトグルは今のテーマの絵を出す (ダークは月 — spec 01 D27) */
  theme: Theme;
  onToggleTheme(): void;
  /** 設定画面が出ているか (⚙ の押された状態 — spec 01 D25) */
  settingsOn: boolean;
  onToggleSettings(): void;
  /** タブのメニューの項目 (spec 01 D26)。id は押したタブ */
  onTabAction(action: TabAction, id: string): void;
  /** Ctrl+Shift+T で戻すものがあるか */
  canReopen: boolean;
  /** Ctrl+S の動き (spec 01 D38 の 3 回目)。メニューのキーの印に使う。既定はアーカイブ */
  ctrlS?: CtrlSAction;
  /** メニューが出ているか。App は Esc を先に取らないために使う */
  onMenuOpenChange(open: boolean): void;
  /** 題を全角で何文字分まで出すか (spec 01 D39) */
  titleChars: number;
}

/** 宛先付きタブの説明 (spec 07)。利用者は「あなた」 */
export function addressedLabel(a: NonNullable<Note['addressed']>): string {
  const who = (x: string) => (x === USER ? t('addressed.you') : x);
  const state = t(`addressed.state.${a.state}`);
  return t('addressed.badge', { from: who(a.from), to: who(a.to), state: isBlocked(a) ? t('addressed.blocked', { state }) : state });
}

/** タブの説明。フォーム (spec 04) は今の状態を添える */
function tabTitle(n: Note, fresh: boolean, burning: boolean): string {
  let shown: string;
  if (n.form) {
    shown = t('tabBar.formTitle', { title: n.form.title, state: t(`tabBar.formState.${n.form.status}`) });
  } else {
    const title = noteTitle(n.title);
    shown = fresh ? t('tabBar.freshTitle', { title }) : title;
    if (n.hidden_from_ai) shown = t('tabBar.aiHiddenTitle', { title: shown });
    if (n.addressed) shown = t('tabBar.addressedTitle', { title: shown, badge: addressedLabel(n.addressed) });
  }
  return burning ? t('tabBar.burningTitle', { title: shown }) : shown;
}

/** 固定した細いタブの名前 (題の字を出さないので aria-label に)。AI に読ませない・火も足す */
function pinnedName(n: Note, burning: boolean): string {
  const title = noteTitle(n.title);
  const shown = n.hidden_from_ai ? t('tabBar.aiHiddenTitle', { title }) : title;
  return burning ? t('tabBar.burningTitle', { title: shown }) : shown;
}

export function TabBar({
  notes,
  activeId,
  fresh,
  burning,
  onSelect,
  onClose,
  onMove,
  onNew,
  previewOn,
  onTogglePreview,
  onSearch,
  onAgents,
  theme,
  onToggleTheme,
  settingsOn,
  onToggleSettings,
  onTabAction,
  canReopen,
  ctrlS = 'archive',
  onMenuOpenChange,
  titleChars,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  /** タブがあふれているか。あふれたときだけ送りボタンを出す (spec 01 D21) */
  const [overflow, setOverflow] = useState(false);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  /** 長押しでメニューを出した後の離した click で、タブを切り替えない */
  const suppressClick = useRef(false);

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const dismissMenu = useCallback(() => setMenu(null), []);
  const menuOpen = menu !== null;
  useEffect(() => onMenuOpenChange(menuOpen), [menuOpen, onMenuOpenChange]);
  useEffect(() => () => cancelPress(), []);
  // メニューの相手のタブが消えたら (期限切れ・AI の操作でなく Rust の掃除) メニューも消す
  useEffect(() => {
    if (menu && !notes.some((n) => n.id === menu.id)) setMenu(null);
  }, [menu, notes]);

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
  }, [notes, activeId, titleChars, updateButtons]);

  const scrollBy = (dx: number) => listRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  return (
    <div className={`tabbar platform-${platform}`} style={{ '--tab-title-chars': String(titleChars) } as CSSProperties} data-tauri-drag-region>
      {overflow && (
        <button className="tab-scroll" disabled={!canLeft} onClick={() => scrollBy(-160)} title={t('tabBar.scrollLeft')} aria-label={t('tabBar.scrollLeft')}>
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
              n.pinned ? 'pinned' : '',
              burning.has(n.id) ? 'burning' : '',
              n.id === activeId ? 'active' : '',
              dragFrom === i ? 'dragging' : '',
              dropAt === i && dragFrom !== null && dragFrom !== i ? (dragFrom < i ? 'drop-after' : 'drop-before') : '',
            ].join(' ')}
            draggable
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              onSelect(n.id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              cancelPress();
              setMenu({ id: n.id, x: e.clientX, y: e.clientY });
            }}
            onPointerDown={(e) => {
              suppressClick.current = false;
              cancelPress();
              if (e.button !== 0) return;
              const x = e.clientX;
              const y = e.clientY;
              press.current = {
                x,
                y,
                timer: window.setTimeout(() => {
                  press.current = null;
                  suppressClick.current = true;
                  setMenu({ id: n.id, x, y });
                }, LONG_PRESS_MS),
              };
            }}
            onPointerMove={(e) => {
              const p = press.current;
              if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_SLOP) cancelPress();
            }}
            onPointerUp={cancelPress}
            onPointerCancel={cancelPress}
            onPointerLeave={cancelPress}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(n.id);
              }
            }}
            onDragStart={(e) => {
              cancelPress();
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
            title={tabTitle(n, fresh.has(n.id), burning.has(n.id))}
            aria-label={n.pinned ? pinnedName(n, burning.has(n.id)) : undefined}
          >
            {fresh.has(n.id) && <span className="tab-fresh" aria-label={t('tabBar.fresh')} />}
            {n.form && (
              <span className={`tab-form ${n.form.status}`} aria-label={t('tabBar.form')}>
                ✎
              </span>
            )}
            {/* 宛先付きタブの札 (spec 07): 相手と状態。固定した細いタブには出さない (吹き出しにある) */}
            {n.addressed && !n.pinned && (
              <span className={`tab-addressed ${n.addressed.state}${isBlocked(n.addressed) ? ' blocked' : ''}`} aria-label={addressedLabel(n.addressed)}>
                {badgeText(n.addressed)}
                {badgeMark(n.addressed)}
              </span>
            )}
            {/* 消える 15 分前の火 (spec 01 D37)。固定した細いタブでは 📌 の代わり */}
            {burning.has(n.id) && (
              <Flame className="tab-fire" size={13} role="img" aria-label={t('tabBar.burning')} aria-hidden={n.pinned ? 'true' : undefined} />
            )}
            {/* AI に読ませない印 (spec 03 D10)。プレビューの目と紛れない絵 */}
            {n.hidden_from_ai && (
              <BotOff className="tab-ai-hidden" size={13} role="img" aria-label={t('tabBar.aiHidden')} aria-hidden={n.pinned ? 'true' : undefined} />
            )}
            {/* 固定したタブは 📌 だけの細い形。題は名前 (aria-label) と吹き出しに残す。誤って閉じないように ✕ は出さない (spec 01 D36) */}
            {n.pinned ? (
              !burning.has(n.id) && <Pin className="tab-pin" size={13} aria-hidden="true" />
            ) : (
              <span className="tab-title">{noteTitle(n.title)}</span>
            )}
            {!n.pinned && (
              <button
                className="tab-close"
                title={t('tabBar.closeTitle')}
                aria-label={t('tabBar.close')}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(n.id);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        ))}
      </div>
      {overflow && (
        <button className="tab-scroll" disabled={!canRight} onClick={() => scrollBy(160)} title={t('tabBar.scrollRight')} aria-label={t('tabBar.scrollRight')}>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      )}
      <button className="tab-new" onClick={onNew} title={t('tabBar.newTitle')} aria-label={t('tabBar.new')}>
        <Plus size={16} aria-hidden="true" />
      </button>
      <div className="tabbar-drag" data-tauri-drag-region />
      <div className="titlebar-actions">
        <button className="tb-btn" onClick={onSearch} title={t('tabBar.searchTitle')} aria-label={t('tabBar.search')}>
          <Search size={16} aria-hidden="true" />
        </button>
        <button
          className={`tb-btn${previewOn ? ' pressed' : ''}`}
          onClick={onTogglePreview}
          title={t('tabBar.previewTitle')}
          aria-label={t('tabBar.preview')}
          aria-pressed={previewOn}
        >
          <Eye size={17} aria-hidden="true" />
        </button>
        <button className="tb-btn" onClick={onToggleTheme} title={theme === 'dark' ? t('tabBar.toLight') : t('tabBar.toDark')} aria-label={t('tabBar.theme')}>
          {theme === 'dark' ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
        </button>
        <button
          className={`tb-btn${settingsOn ? ' pressed' : ''}`}
          onClick={onToggleSettings}
          title={t('settings.title')}
          aria-label={t('settings.title')}
          aria-pressed={settingsOn}
        >
          <Settings size={16} aria-hidden="true" />
        </button>
        <button className="tb-btn" onClick={onAgents} title={t('tabBar.agentsTitle')} aria-label={t('tabBar.agents')}>
          <Bot size={16} aria-hidden="true" />
        </button>
      </div>
      <WindowControls platform={platform} />
      {menu && (
        <TabMenu
          x={menu.x}
          y={menu.y}
          pinned={!!notes.find((n) => n.id === menu.id)?.pinned}
          hiddenFromAi={menuHiddenFromAi(notes, menu.id)}
          addressed={!!notes.find((n) => n.id === menu.id)?.addressed}
          ctrlS={ctrlS}
          disabled={menuDisabled(notes, menu.id, canReopen)}
          onAction={(action) => onTabAction(action, menu.id)}
          onDismiss={dismissMenu}
        />
      )}
    </div>
  );
}

/** 効かないメニューの項目: まとめて閉じる 3 つは閉じるもの (固定していないタブ — spec 01 D36) が無ければ、戻すものが無ければ「開き直す」 */
function menuDisabled(notes: readonly Note[], id: string, canReopen: boolean): ReadonlySet<TabAction> {
  const off = new Set<TabAction>();
  const i = notes.findIndex((n) => n.id === id);
  const closable = (n: Note) => !n.pinned;
  if (!notes.some((n) => n.id !== id && closable(n))) off.add('closeOthers');
  if (!notes.slice(i + 1).some(closable)) off.add('closeRight');
  if (!notes.some(closable)) off.add('closeAll');
  if (!canReopen) off.add('reopen');
  // AI に読ませないタブはアーカイブにしまえない (spec 03 D10)
  // 固定したタブも (spec 01 D38 — 固定を外してから)
  if (notes[i]?.hidden_from_ai || notes[i]?.pinned) off.add('archive');
  // 回答待ちのフォームは書き出せない (spec 01 D38 の 3 回目 — アーカイブと同じ)。固定・AI に読ませないタブは書き出せる
  if (notes[i]?.form?.status === 'pending') off.add('export');
  // 宛先を付けて送れないのは、フォームと AI に読ませないタブ (写しは AI が読めるので印と食い違う — spec 07 D11)
  if (notes[i]?.form || notes[i]?.hidden_from_ai) off.add('sendTo');
  return off;
}

/** メニューの「AI に読ませない／読ませる」。フォームのタブには出さない (null) — spec 03 D10 */
function menuHiddenFromAi(notes: readonly Note[], id: string): boolean | null {
  const n = notes.find((x) => x.id === id);
  return !n || n.form ? null : n.hidden_from_ai;
}
