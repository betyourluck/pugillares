// spec 02 D15: アーカイブ一覧の窓をデザイナーの絵に合わせる (件数・言語の札・Esc のボタン・フォルダを開く)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ArchiveEntry } from '../lib/types';

const { api } = vi.hoisted(() => ({
  api: {
    listArchives: vi.fn(),
    openArchiveFolder: vi.fn(async () => ''),
  },
}));
vi.mock('../lib/tauri', () => ({ api }));
const { default: ArchiveList } = await import('./ArchiveList');

const entry = (name: string, title: string, language: ArchiveEntry['language'], preview: string): ArchiveEntry => ({
  name,
  title,
  language,
  modified_ms: Date.UTC(2026, 11, 10, 12, 0),
  size_bytes: preview.length,
  preview,
});

const ENTRIES: ArchiveEntry[] = [
  entry('2026-12-10_2324_a.json', '見た目の直しの確認', 'json', '{\n"icons": "よい"}'),
  entry('2026-12-10_2225_b.md', 'アーカイブの確認', 'markdown', '# アーカイブの確認\nこのタブは MCP で作りました'),
  entry('2026-12-10_1847_c.md', '2026年11月分 米国CPI', 'markdown', '# 2026年11月分 米国CPI\n公表日時は'),
];

beforeEach(() => {
  vi.clearAllMocks();
  api.listArchives.mockResolvedValue(ENTRIES);
});
afterEach(cleanup);

function open() {
  const onClose = vi.fn();
  const onRestore = vi.fn(async () => {});
  render(<ArchiveList onClose={onClose} onRestore={onRestore} />);
  return { onClose, onRestore };
}

const titles = () => screen.getAllByRole('option').map((o) => o.querySelector('.archive-title')?.textContent);

describe('ArchiveList (spec 02 D15)', () => {
  it('見出しの横に全部の件数を出す', async () => {
    open();
    expect(await screen.findByText('3 件')).toBeTruthy();
  });

  it('言語の札は「すべて」と、一覧にある言語だけ。押すとその言語に絞り、文字の絞り込みと重なる', async () => {
    open();
    const group = await screen.findByRole('group', { name: '種類' });
    await waitFor(() => expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['すべて', 'Markdown', 'JSON']));
    expect(within(group).getByRole('button', { name: 'すべて' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(group).getByRole('button', { name: 'Markdown' }));
    expect(within(group).getByRole('button', { name: 'Markdown' }).getAttribute('aria-pressed')).toBe('true');
    expect(titles()).toEqual(['アーカイブの確認', '2026年11月分 米国CPI']);

    fireEvent.change(screen.getByRole('textbox', { name: '絞り込み' }), { target: { value: 'CPI' } });
    expect(titles()).toEqual(['2026年11月分 米国CPI']);

    fireEvent.click(within(group).getByRole('button', { name: 'すべて' }));
    expect(titles()).toEqual(['2026年11月分 米国CPI']);
    fireEvent.change(screen.getByRole('textbox', { name: '絞り込み' }), { target: { value: '' } });
    expect(titles()).toHaveLength(3);
  });

  it('右上の Esc のボタンで閉じる。フォルダのボタンはアーカイブのフォルダを開く', async () => {
    const { onClose } = open();
    await screen.findByText('3 件');
    fireEvent.click(screen.getByRole('button', { name: 'アーカイブのフォルダを開く' }));
    expect(api.openArchiveFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '閉じる (Esc)' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('行は題の横に言語の札を出す', async () => {
    open();
    const first = (await screen.findAllByRole('option'))[0];
    expect(first.querySelector('.archive-lang')?.textContent).toBe('JSON');
  });
});
