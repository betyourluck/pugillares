// Markdown の左右分割プレビュー。開いたときにだけ読む (React.lazy — 起動時には読まない)
import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, PanelLeftClose, PanelLeftOpen, Plus, RotateCcw } from 'lucide-react';
import { renderMarkdown } from './markdown';
import { previewZoomStep, type Theme } from '../lib/prefs';
import { enhance } from './enhance';
import { t } from '../i18n';

/** 右の端からこの幅にマウスが入ると、大きさの帯が浮かぶ (spec 01 D29。2026-12-15 に 56 から広げた) */
const EDGE_PX = 96;

/** 既定のブラウザで開くもの。確かめ直すのは Rust (open_url) */
const WEB_HREF = /^https?:/i;

interface Props {
  text: string;
  /** 100% の px (設定の「標準」 — spec 01 D28) */
  basePx: number;
  /** 大きさ (%) */
  zoom: number;
  onZoom(zoom: number): void;
  /** エディタの所まで広げているか (spec 01 D34) */
  wide: boolean;
  onToggleWide(): void;
  /** Mermaid の色 (spec 01 D30) */
  theme: Theme;
  /** n 番目 (0 から) の TODO を押した (spec 01 D30) */
  onToggleTask(n: number): void;
  /** http・https のリンクを押した (spec 01 D40) */
  onOpenUrl(url: string): void;
}

export default function Preview({ text, basePx, zoom, onZoom, wide, onToggleWide, theme, onToggleTask, onOpenUrl }: Props) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const paneRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // 数式・図・色分けは描いた後に足す。部品はその書き方があるときだけ読む
  useEffect(() => {
    if (bodyRef.current) enhance(bodyRef.current, theme).catch(() => {});
  }, [html, theme]);
  // 文と行き先が違うリンクでも、押す前に行き先が分かるように (spec 01 D40)
  useEffect(() => {
    bodyRef.current?.querySelectorAll<HTMLElement>('a[href]').forEach((a) => {
      const href = a.getAttribute('href') ?? '';
      if (WEB_HREF.test(href)) a.title = a.title ? `${a.title}\n${href}` : href;
    });
  }, [html]);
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
      // 押したら焦点を持つ — Ctrl+A がプレビューの本文だけを選ぶため (選ぶのは App — spec 01 D39)
      tabIndex={-1}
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
        ref={bodyRef}
        className="markdown-body"
        style={{ fontSize: `${Math.round(basePx * zoom) / 100}px` }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          // TODO: 本文の [ ] を入れ替える。チェックの見た目は本文から描き直す
          if (target instanceof HTMLInputElement && target.dataset.task !== undefined) {
            e.preventDefault();
            // 描き直しでチェックごと焦点が消えるので、枠に移しておく
            paneRef.current?.focus({ preventScroll: true });
            onToggleTask(Number(target.dataset.task));
            return;
          }
          // リンクを押しても画面ごと移らない (アプリの中で外のページを開かない)。#見出し・脚注はプレビューの中で飛び、http・https は既定のブラウザで開く
          const a = target.closest('a');
          if (!a) return;
          e.preventDefault();
          const href = a.getAttribute('href') ?? '';
          if (WEB_HREF.test(href)) onOpenUrl(href);
          if (!href.startsWith('#')) return;
          let id = href.slice(1);
          try {
            id = decodeURIComponent(id);
          } catch {
            // そのまま探す
          }
          const to = [...(bodyRef.current?.querySelectorAll<HTMLElement>('[id]') ?? [])].find((el) => el.id === id);
          to?.scrollIntoView({ block: 'start' });
        }}
        // 中クリックも既定のブラウザへ (止めないと WebView が別の窓を開こうとする)。右クリックもここに来るので button で分ける
        onAuxClick={(e) => {
          const a = (e.target as HTMLElement).closest('a');
          if (!a || e.button !== 1) return;
          e.preventDefault();
          const href = a.getAttribute('href') ?? '';
          if (WEB_HREF.test(href)) onOpenUrl(href);
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <div ref={barRef} className={`preview-zoom ${shown ? 'shown' : ''}`} role="toolbar" aria-label={t('preview.zoom')}>
        {/* 窓の最大化 (四角) とは別の意味なので、左の欄を畳む絵 (spec 01 D34) */}
        <button
          type="button"
          className="preview-wide"
          aria-label={t('preview.wide')}
          aria-pressed={wide}
          title={wide ? t('preview.wideOffTitle') : t('preview.wideOnTitle')}
          onClick={onToggleWide}
        >
          {wide ? <PanelLeftOpen size={14} aria-hidden="true" /> : <PanelLeftClose size={14} aria-hidden="true" />}
        </button>
        <button type="button" aria-label={t('preview.zoomOut')} title={t('preview.zoomOutTitle')} onClick={() => onZoom(previewZoomStep(zoom, -1))}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <span className="preview-zoom-value">{zoom}%</span>
        <button type="button" aria-label={t('preview.zoomIn')} title={t('preview.zoomInTitle')} onClick={() => onZoom(previewZoomStep(zoom, 1))}>
          <Plus size={14} aria-hidden="true" />
        </button>
        <button type="button" aria-label={t('preview.zoomReset')} title={t('preview.zoomResetTitle')} onClick={() => onZoom(100)}>
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
