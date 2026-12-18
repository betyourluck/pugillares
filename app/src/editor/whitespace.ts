// 空白と改行の印 (spec 01 D38)。秀丸に合わせ、半角空白は点線の枡、全角空白は実線の枡、タブは →、改行は ↵。
// 字は置き換えず、幅も変えない — BOX 選択 (D22) とルーラー (D14) は画面の x で測るので、幅が変わるとずれる。
// 空白とタブは 1 字ずつ印の部品で包んで枠・矢印を重ね、改行は幅 0 の部品を行末に置く。印を付けるのは見えている行だけ。
// CodeMirror の highlightWhitespace (地に描いた円) は使わない — 実機で点と枠の無い四角が混ざって見えた (2026-12-18)。
import type { Extension, Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

const spaceMark = Decoration.mark({ class: 'cm-pg-space' });
const tabMark = Decoration.mark({ class: 'cm-pg-tab' });
const fullWidthMark = Decoration.mark({ class: 'cm-pg-fwspace' });
const spaceMatcher = new MatchDecorator({
  regexp: /[ \t\u3000]/g,
  decoration: (m) => (m[0] === ' ' ? spaceMark : m[0] === '\t' ? tabMark : fullWidthMark),
});

const spaces = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = spaceMatcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.decorations = spaceMatcher.updateDeco(u, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

class EolWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-pg-eol';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = '↵';
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

const eolMark = Decoration.widget({ widget: new EolWidget(), side: 1 });

/** 見えている行のうち、改行で終わる行の行末に ↵。最後の行には置かない */
function eolDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const out: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      if (line.number < doc.lines) out.push(eolMark.range(line.to));
      pos = line.to + 1;
    }
  }
  return Decoration.set(out);
}

const lineEnds = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = eolDecorations(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = eolDecorations(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

const whitespaceTheme = EditorView.baseTheme({
  // 半角空白: 字の内側に点線の枡 (秀丸と同じ)
  '.cm-pg-space': { outline: '1px dotted var(--text-dim, #71717a)', outlineOffset: '-2px' },
  // タブ: 字の左に → (タブの幅は変えない)
  '.cm-pg-tab': { position: 'relative' },
  '.cm-pg-tab::before': {
    content: '"→"',
    position: 'absolute',
    left: '0',
    color: 'var(--text-dim, #71717a)',
    pointerEvents: 'none',
  },
  // 全角空白: 字の内側に実線の枡
  '.cm-pg-fwspace': { outline: '1px solid var(--text-dim, #71717a)', outlineOffset: '-3px', borderRadius: '2px' },
  // 改行: 幅 0 で行末にはみ出して描く (折り返しの位置を変えない)
  '.cm-pg-eol': {
    display: 'inline-block',
    width: '0',
    overflow: 'visible',
    whiteSpace: 'nowrap',
    color: 'var(--text-dim, #71717a)',
    pointerEvents: 'none',
    userSelect: 'none',
  },
});

export function whitespaceExtension(): Extension {
  return [spaces, lineEnds, whitespaceTheme];
}
