import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';
import { taskChange } from './tasks';

describe('TODO の切り替え (spec 01 D30)', () => {
  const text = [
    '- [ ] 一つ目',
    '```',
    '- [ ] 囲みの中は数えない',
    '```',
    '  * [x] 二つ目',
    '> - [ ] 引用の中の三つ目',
    '1. [X] 四つ目',
    '- [] 形の違うものは数えない',
  ].join('\n');

  it('n 番目のチェックの [ ] と [x] を入れ替える変更を返す', () => {
    const apply = (n: number) => {
      const c = taskChange(text, n)!;
      return text.slice(0, c.from) + c.insert + text.slice(c.to);
    };
    expect(apply(0).split('\n')[0]).toBe('- [x] 一つ目');
    expect(apply(1).split('\n')[4]).toBe('  * [ ] 二つ目');
    expect(apply(2).split('\n')[5]).toBe('> - [x] 引用の中の三つ目');
    expect(apply(3).split('\n')[6]).toBe('1. [ ] 四つ目');
    expect(taskChange(text, 4)).toBeNull();
  });

  it('プレビューのチェックの数と、本文で数えた数がそろう', () => {
    const n = new DOMParser().parseFromString(renderMarkdown(text), 'text/html').querySelectorAll('input[data-task]').length;
    expect(n).toBe(4);
  });
});
