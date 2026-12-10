// spec 01 D19: 画面側のタイトルバーの窓のボタン (Windows)。Mac は OS のボタンを残すので出さない
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { api } = vi.hoisted(() => ({
  api: {
    minimizeWindow: vi.fn(async () => {}),
    toggleMaximizeWindow: vi.fn(async () => {}),
    closeWindow: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn(),
  },
}));
vi.mock('../lib/tauri', () => ({ api }));
const { WindowControls } = await import('./WindowControls');

let resized: (() => void) | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  api.isMaximized.mockResolvedValue(false);
  api.onResized.mockImplementation(async (cb: () => void) => {
    resized = cb;
    return () => {
      resized = null;
    };
  });
});
afterEach(cleanup);

describe('WindowControls', () => {
  it('Windows: 最小化・最大化・閉じるを押すと窓を動かす', async () => {
    render(<WindowControls platform="windows" />);
    fireEvent.click(screen.getByRole('button', { name: '最小化' }));
    fireEvent.click(screen.getByRole('button', { name: '最大化' }));
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    expect(api.minimizeWindow).toHaveBeenCalledTimes(1);
    expect(api.toggleMaximizeWindow).toHaveBeenCalledTimes(1);
    expect(api.closeWindow).toHaveBeenCalledTimes(1);
  });

  it('最大化されると「元に戻す」に変わり、戻ると「最大化」に戻る', async () => {
    render(<WindowControls platform="windows" />);
    await waitFor(() => expect(resized).not.toBeNull());
    api.isMaximized.mockResolvedValue(true);
    await act(async () => resized!());
    expect(await screen.findByRole('button', { name: '元に戻す' })).toBeTruthy();
    api.isMaximized.mockResolvedValue(false);
    await act(async () => resized!());
    expect(await screen.findByRole('button', { name: '最大化' })).toBeTruthy();
  });

  it('Mac は OS の赤・黄・緑を使うので、何も描かない', () => {
    const { container } = render(<WindowControls platform="mac" />);
    expect(container.innerHTML).toBe('');
    expect(api.onResized).not.toHaveBeenCalled();
  });
});
