// 右クリックのメニュー (タブ — spec 01 D26、エディタ — D33)。押した所に出し、窓からはみ出すなら内へ寄せる。
// Esc・外を押す・窓の大きさが変わる・窓から離れると消える。↑↓ で項目を動く
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** 画面の端からあける幅 */
const MARGIN = 4;

export interface MenuItem<A extends string> {
  action: A;
  label: string;
  keys?: string;
  /** aria-keyshortcuts の形 */
  aria?: string;
}

interface Props<A extends string> {
  /** メニューの名前 (aria-label) */
  label: string;
  groups: readonly (readonly MenuItem<A>[])[];
  x: number;
  y: number;
  /** 効かない項目 (灰色にする) */
  disabled: ReadonlySet<A>;
  onAction(action: A): void;
  onDismiss(): void;
}

export function ContextMenu<A extends string>({ label, groups, x, y, disabled, onAction, onDismiss }: Props<A>) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(MARGIN, Math.min(x, window.innerWidth - r.width - MARGIN)),
      top: Math.max(MARGIN, Math.min(y, window.innerHeight - r.height - MARGIN)),
    });
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next].focus();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [onDismiss]);

  return createPortal(
    <div
      ref={ref}
      className="tab-menu"
      role="menu"
      aria-label={label}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {groups.map((group, gi) => (
        <div key={gi} className="tab-menu-group" role="none">
          {gi > 0 && <div className="tab-menu-sep" role="separator" />}
          {group.map((it) => (
            <button
              key={it.action}
              role="menuitem"
              className="tab-menu-item"
              aria-label={it.label}
              aria-keyshortcuts={it.aria}
              disabled={disabled.has(it.action)}
              onClick={() => {
                onDismiss();
                onAction(it.action);
              }}
            >
              <span>{it.label}</span>
              {it.keys && <kbd>{it.keys}</kbd>}
            </button>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  );
}
