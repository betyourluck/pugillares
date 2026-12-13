// 言語の色分けは、そのメモを開いたときに読む (起動時には読まない — spec 01 D9・棚卸し #7)
import type { Extension } from '@codemirror/state';
import type { Language } from '../lib/types';

export async function loadLanguage(lang: Language): Promise<Extension> {
  switch (lang) {
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'javascript':
      return (await import('@codemirror/lang-javascript')).javascript();
    case 'typescript':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true });
    case 'python':
      return (await import('@codemirror/lang-python')).python();
    case 'rust':
      return (await import('@codemirror/lang-rust')).rust();
    case 'html':
      return (await import('@codemirror/lang-html')).html();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'json':
      return (await import('@codemirror/lang-json')).json();
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql();
    case 'plaintext':
      return [];
    case 'lean':
      return (await import('./lean')).lean();
  }
}
