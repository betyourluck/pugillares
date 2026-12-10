// 桁のルーラー (spec 01 D14)。前身と同じく上に目盛り (10 桁ごとに数字、80 は青・120 は橙)、カーソルの桁に印、
// 本文に 80 桁と 120 桁の縦線。CodeMirror 6 の panel と layer で作り直した。
import type { Extension } from '@codemirror/state';
import { EditorView, RectangleMarker, layer, showPanel, type Panel, type ViewUpdate } from '@codemirror/view';

/** .cm-line の左の余白 (テーマで固定している値と同じ) */
export const LINE_PAD_LEFT = 6;
const MARK_COLUMNS = [80, 120] as const;
const MAX_COLUMN = 300;
const HEIGHT = 22;

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** 本文の 0 桁目の x (el の左端から) */
function columnZeroX(view: EditorView, el: HTMLElement): number {
  return view.contentDOM.getBoundingClientRect().left + LINE_PAD_LEFT - el.getBoundingClientRect().left - view.scrollDOM.scrollLeft;
}

function cursorColumn(view: EditorView): number {
  const head = view.state.selection.main.head;
  return head - view.state.doc.lineAt(head).from + 1;
}

function rulerPanel(view: EditorView): Panel {
  const dom = document.createElement('div');
  dom.className = 'cm-pg-ruler';
  dom.style.height = `${HEIGHT}px`;
  const canvas = document.createElement('canvas');
  const cursor = document.createElement('div');
  cursor.className = 'cm-pg-ruler-cursor';
  dom.append(canvas, cursor);

  let scheduled = false;
  const redraw = () => {
    if (scheduled) return;
    scheduled = true;
    view.requestMeasure({
      read: (v) => ({
        width: dom.clientWidth,
        x0: columnZeroX(v, dom),
        cw: v.defaultCharacterWidth,
        col: cursorColumn(v),
      }),
      write: (m) => {
        scheduled = false;
        draw(canvas, m.width, m.x0, m.cw);
        cursor.style.transform = `translate3d(${Math.round(m.x0 + (m.col - 1) * m.cw)}px, 0, 0)`;
        cursor.style.width = `${Math.max(1, Math.round(m.cw))}px`;
      },
    });
  };

  return {
    dom,
    top: true,
    mount: redraw,
    update(u: ViewUpdate) {
      if (u.geometryChanged || u.viewportChanged || u.selectionSet || u.docChanged) redraw();
    },
  };
}

function draw(canvas: HTMLCanvasElement, width: number, x0: number, cw: number) {
  if (width <= 0 || cw <= 0) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(HEIGHT * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(HEIGHT * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${HEIGHT}px`;
  }
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = cssVar('--ruler-bg', '#18181b');
  ctx.fillRect(0, 0, width, HEIGHT);

  const minor = cssVar('--ruler-minor', '#323238');
  const medium = cssVar('--ruler-medium', '#4a4a52');
  const major = cssVar('--ruler-major', '#71717a');
  const text = cssVar('--ruler-text', '#8e8e96');
  const c80 = cssVar('--ruler-80', '#60a5fa');
  const c120 = cssVar('--ruler-120', '#f59e0b');
  const font = "9px 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace";
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';

  const endCol = Math.min(MAX_COLUMN, Math.ceil((width - x0) / cw));
  for (let col = 0; col <= endCol; col++) {
    const x = Math.round(x0 + col * cw);
    if (x < 0) continue;
    if (col % 10 === 0) {
      ctx.fillStyle = major;
      ctx.fillRect(x, HEIGHT - 10, 1, 10);
      if (col > 0) {
        ctx.fillStyle = col === 80 ? c80 : col === 120 ? c120 : text;
        ctx.font = col === 80 || col === 120 ? `bold ${font}` : font;
        ctx.fillText(String(col), x, 2);
      }
    } else if (col % 5 === 0) {
      ctx.fillStyle = medium;
      ctx.fillRect(x, HEIGHT - 6, 1, 6);
    } else {
      ctx.fillStyle = minor;
      ctx.fillRect(x, HEIGHT - 3, 1, 3);
    }
  }
  ctx.restore();
}

/**
 * 縦線を引く桁と x。本文の右端 (limit) より右の線は引かない — 引くと線が送りの対象になり、
 * 文字が大きい・窓が狭いときに横の送りが出る (spec 01 D14)
 */
export function columnMarks(x0: number, cw: number, limit: number): { col: number; x: number }[] {
  return MARK_COLUMNS.map((col) => ({ col, x: x0 + col * cw })).filter((m) => m.x + 1 <= limit);
}

/** 本文に 80 桁と 120 桁の縦線 */
const columnLines = layer({
  above: false,
  class: 'cm-pg-col-layer',
  update: (u) => u.geometryChanged || u.viewportChanged || u.docChanged,
  markers(view) {
    const base = view.scrollDOM.getBoundingClientRect();
    const x0 = view.contentDOM.getBoundingClientRect().left - base.left + view.scrollDOM.scrollLeft + LINE_PAD_LEFT;
    const cw = view.defaultCharacterWidth;
    const h = Math.max(view.contentHeight, view.scrollDOM.clientHeight);
    // 本文は折り返すので横には送らない。見えている幅が右端
    const limit = view.scrollDOM.clientWidth;
    return columnMarks(x0, cw, limit).map((m) => new RectangleMarker(`cm-pg-col cm-pg-col-${m.col}`, m.x, 0, 1, h));
  },
});

const rulerTheme = EditorView.baseTheme({
  '.cm-pg-ruler': { position: 'relative', overflow: 'hidden', borderBottom: '1px solid var(--ruler-border, #2e2e33)' },
  '.cm-pg-ruler canvas': { display: 'block' },
  '.cm-pg-ruler-cursor': {
    position: 'absolute',
    left: '0',
    bottom: '0',
    height: '4px',
    background: 'var(--accent-primary, #3b82f6)',
    willChange: 'transform',
  },
  '.cm-pg-col': { background: 'var(--ruler-mark, #3f3f46)', opacity: '0.6' },
  '.cm-pg-col-80': { background: 'var(--ruler-80, #60a5fa)', opacity: '0.35' },
  '.cm-pg-col-120': { background: 'var(--ruler-120, #f59e0b)', opacity: '0.35' },
});

export function rulerExtension(): Extension {
  return [showPanel.of(rulerPanel), columnLines, rulerTheme];
}
