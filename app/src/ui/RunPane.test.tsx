import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import RunPane from './RunPane';

afterEach(cleanup);

describe('RunPane (spec 05 D3・D9)', () => {
  it('stderr (Lean の誤り) は赤、warning は琥珀色、stdout はそのまま', () => {
    const { container } = render(
      <RunPane
        view={{
          chunks: [
            { stream: 'stdout', text: '2\n' },
            { stream: 'warning', text: '4:8: warning: declaration uses `sorry`\n' },
            { stream: 'stderr', text: '8:22: error: Tactic `rfl` failed\n' },
          ],
          result: null,
          error: null,
        }}
        onClose={() => {}}
      />,
    );
    expect(container.querySelector('pre')?.textContent).toBe('2\n4:8: warning: declaration uses `sorry`\n8:22: error: Tactic `rfl` failed\n');
    expect(container.querySelector('.run-warning')?.textContent).toContain('warning');
    expect(container.querySelector('.run-stderr')?.textContent).toContain('error');
  });
});
