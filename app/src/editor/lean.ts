// Lean 4 の小さな色分け (spec 05 D1)。CodeMirror の部品が無いので、キーワード・注釈・文字列・数・#命令だけを分ける。
// 開いたときに読む (languages.ts から lazy)
import { StreamLanguage, type StreamParser } from '@codemirror/language';

const KEYWORDS = new Set(
  (
    'def theorem lemma example abbrev instance class structure inductive where extends deriving fun λ let have show from ' +
    'by do return if then else match with for in at import open namespace section end variable universe mutual ' +
    'private protected noncomputable partial unsafe macro syntax notation infix infixl infixr prefix postfix calc ' +
    'termination_by decreasing_by try sorry rfl simp exact intro intros apply cases induction rw constructor omega decide'
  ).split(' '),
);

interface State {
  /** /- -/ の入れ子の深さ (Lean の塊の注釈は入れ子にできる) */
  depth: number;
}

function blockComment(stream: Parameters<StreamParser<State>['token']>[0], state: State): string {
  while (!stream.eol()) {
    if (stream.match('/-')) state.depth++;
    else if (stream.match('-/')) {
      state.depth--;
      if (state.depth === 0) break;
    } else stream.next();
  }
  return 'comment';
}

const parser: StreamParser<State> = {
  name: 'lean',
  startState: () => ({ depth: 0 }),
  token(stream, state) {
    if (state.depth > 0) return blockComment(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.match('--')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/-')) {
      state.depth = 1;
      return blockComment(stream, state);
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(/^#[a-zA-Z_]+/)) return 'meta';
    if (stream.match(/^\d+(\.\d+)?/)) return 'number';
    if (stream.match(/^[\p{L}_][\p{L}\p{N}_'.!?]*/u)) {
      return KEYWORDS.has(stream.current()) ? 'keyword' : null;
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '--', block: { open: '/-', close: '-/' } } },
};

export function lean() {
  return StreamLanguage.define(parser);
}
