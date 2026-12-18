// 空白と改行の印 (spec 01 D38)。半角空白は ·、タブは →、全角空白は □、改行は ↵。
// 字は置き換えず、幅も変えない — BOX 選択 (D22) とルーラー (D14) は画面の x で測るので、幅が変わるとずれる。
// 半角空白とタブは CodeMirror の highlightWhitespace (字に地の絵を重ねる)、全角空白は字に枠を重ね、改行は幅 0 の部品を行末に置く。
// 印を付けるのは見えている行だけ。
import type { Extension, Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  highlightWhitespace,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

const fullWidthMark = Decoration.mark({ class: 'cm-pg-fwspace' });
const fullWidthMatcher = new MatchDecorator({ regexp: /\u3000/g, decoration: () => fullWidthMark });

const fullWidthSpaces = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = fullWidthMatcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.decorations = fullWidthMatcher.updateDeco(u, this.decorations);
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
  // 全角空白: 字の内側に薄い枠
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
  return [highlightWhitespace(), fullWidthSpaces, lineEnds, whitespaceTheme];
}
