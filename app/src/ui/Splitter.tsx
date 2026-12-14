// エディタと右のペイン (プレビュー・フォーム) の間の仕切り (spec 01 D16)。
// ドラッグの間は React の状態を変えず、作業域の CSS 変数 --split だけを書く (描き直さない)。離したときに onCommit で覚える
import { useRef, type RefObject } from 'react';
import { DEFAULT_PREFS, clampSplit } from '../lib/prefs';
import { t } from '../i18n';

const STEP = 0.05;

interface Props {
  ratio: number;
  /** 幅を測り、--split を書く先 (.workspace) */
  area: RefObject<HTMLElement | null>;
  onCommit(ratio: number): void;
}

export function Splitter({ ratio, area, onCommit }: Props) {
  const dragging = useRef<number | null>(null);

  const at = (clientX: number): number | null => {
    const rect = area.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    return clampSplit((clientX - rect.left) / rect.width);
  };

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('splitter.label')}
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      title={t('splitter.title')}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = ratio;
        document.body.classList.add('resizing');
      }}
      onPointerMove={(e) => {
        if (dragging.current === null) return;
        const r = at(e.clientX);
        if (r === null) return;
        dragging.current = r;
        area.current?.style.setProperty('--split', String(r));
      }}
      onPointerUp={(e) => {
        const r = dragging.current;
        dragging.current = null;
        document.body.classList.remove('resizing');
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        if (r !== null) onCommit(r);
      }}
      onDoubleClick={() => onCommit(DEFAULT_PREFS.splitRatio)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          onCommit(clampSplit(ratio + (e.key === 'ArrowLeft' ? -STEP : STEP)));
        }
      }}
    />
  );
}
