// Markdown の左右分割プレビュー。開いたときにだけ読む (React.lazy — 起動時には読まない)
import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { renderMarkdown } from './markdown';
import { previewZoomStep } from '../lib/prefs';

/** 右の端からこの幅にマウスが入ると、大きさの帯が浮かぶ (spec 01 D29) */
const EDGE_PX = 56;

interface Props {
  text: string;
  /** 100% の px (設定の「標準」 — spec 01 D28) */
  basePx: number;
  /** 大きさ (%) */
  zoom: number;
  onZoom(zoom: number): void;
}

export default function Preview({ text, basePx, zoom, onZoom }: Props) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const paneRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;

  // Ctrl+ホイール。React の onWheel は passive で既定の動きを止められないので、ここで足す
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      onZoomRef.current(previewZoomStep(zoomRef.current, e.deltaY < 0 ? 1 : -1));
    };
    pane.addEventListener('wheel', onWheel, { passive: false });
    return () => pane.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div
      ref={paneRef}
      className="preview md-preview"
      // 透明な板を重ねると、その幅の本文が選べなくなるので、マウスの位置で決める
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const onBar = !!barRef.current?.contains(e.target as Node);
        setShown(onBar || e.clientX >= rect.right - EDGE_PX);
      }}
      onMouseLeave={() => setShown(false)}
    >
      <div
        className="markdown-body"
        style={{ fontSize: `${Math.round(basePx * zoom) / 100}px` }}
        // リンクを押しても画面ごと移らない (アプリの中で外のページを開かない)
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) e.preventDefault();
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <div ref={barRef} className={`preview-zoom ${shown ? 'shown' : ''}`} role="toolbar" aria-label="プレビューの大きさ">
        <button type="button" aria-label="プレビューを縮小" title="縮小 (Ctrl+ホイール)" onClick={() => onZoom(previewZoomStep(zoom, -1))}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <span className="preview-zoom-value">{zoom}%</span>
        <button type="button" aria-label="プレビューを拡大" title="拡大 (Ctrl+ホイール)" onClick={() => onZoom(previewZoomStep(zoom, 1))}>
          <Plus size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label="プレビューの大きさを戻す" title="100% に戻す" onClick={() => onZoom(100)}>
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
