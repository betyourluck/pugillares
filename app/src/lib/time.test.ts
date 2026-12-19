import { describe, expect, it } from 'vitest';
import { afterEach } from 'vitest';
import { burningIds, formatRemaining, nextIgnition, urgencyOf } from './time';
import { setLanguage } from '../i18n';
import { DURATIONS, expiresAt } from './types';

afterEach(() => setLanguage('ja'));

const S = 1000;
const M = 60 * S;
const H = 60 * M;

describe('formatRemaining (前身と同じ書式)', () => {
  it('24 時間未満は hh:mm:ss', () => {
    expect(formatRemaining(23 * H + 59 * M + 59 * S)).toBe('23:59:59');
    expect(formatRemaining(5 * S + 999)).toBe('00:00:05');
  });
  it('24 時間以上は日と時間', () => {
    expect(formatRemaining(24 * H)).toBe('1日 0時間');
    expect(formatRemaining(7 * 24 * H - 1)).toBe('6日 23時間');
  });
  it('0 以下は期限切れ', () => {
    expect(formatRemaining(0)).toBe('期限切れ');
    expect(formatRemaining(-5)).toBe('期限切れ');
  });
});

describe('urgencyOf (1 時間で黄・15 分で赤 — spec 01 D37 でタブの火とそろえた)', () => {
  it('境目', () => {
    expect(urgencyOf(H)).toBe('normal');
    expect(urgencyOf(H - 1)).toBe('warning');
    expect(urgencyOf(15 * M)).toBe('danger');
    expect(urgencyOf(15 * M + 1)).toBe('warning');
    expect(urgencyOf(12 * M)).toBe('danger');
    expect(urgencyOf(0)).toBe('danger');
  });
});

describe('タブの火 (spec 01 D37 — 期限まで 15 分以内)', () => {
  const now = 1_800_000_000_000;
  const n = (id: string, leftMs: number) => ({ id, created_at_ms: now - H + leftMs, duration_ms: H });

  it('burningIds: 15 分ちょうどから火がつく', () => {
    const notes = [n('a', 15 * M + 1), n('b', 15 * M), n('c', 1), n('d', 3 * H)];
    expect([...burningIds(notes, now)]).toEqual(['b', 'c']);
  });

  it('nextIgnition: まだ火のついていないタブのうち、いちばん早く火がつく時刻。無ければ null', () => {
    expect(nextIgnition([n('a', 20 * M), n('b', 16 * M), n('c', 5 * M)], now)).toBe(now + M);
    expect(nextIgnition([n('c', 5 * M)], now)).toBeNull();
    expect(nextIgnition([], now)).toBeNull();
  });
});

describe('固定で期限なし (spec 01 D38 の 2 回目)', () => {
  const now = 1_800_000_000_000;
  it('expiresAt: 期限なしは null、数え直した起点があればそこから', () => {
    expect(expiresAt({ created_at_ms: now, duration_ms: H })).toBe(now + H);
    expect(expiresAt({ created_at_ms: now, duration_ms: H, no_expiry: true })).toBeNull();
    expect(expiresAt({ created_at_ms: now, duration_ms: H, counted_from_ms: now + 5 * H })).toBe(now + 6 * H);
  });

  it('expiresAt: 宛先付きタブは読まれるまで作ってから 7 日、読まれたら読んだ時から (spec 07 D8)', () => {
    const unread = { to: 'cc', from: 'muse', state: 'deliverable' as const, state_changed_at_ms: now };
    expect(expiresAt({ created_at_ms: now, duration_ms: H, addressed: unread })).toBe(now + 7 * 24 * H);
    const read = { ...unread, state: 'read' as const, read_at_ms: now + 2 * H };
    expect(expiresAt({ created_at_ms: now, duration_ms: H, counted_from_ms: now + 2 * H, addressed: read })).toBe(now + 3 * H);
    expect(expiresAt({ created_at_ms: now, duration_ms: H, no_expiry: true, addressed: unread })).toBeNull();
  });
  it('期限なしのタブは火がつかず、火の時刻にもならない', () => {
    const forever = { id: 'p', created_at_ms: now - 2 * H, duration_ms: H, no_expiry: true };
    expect([...burningIds([forever], now)]).toEqual([]);
    expect(nextIgnition([forever], now)).toBeNull();
  });
});

describe('英語の表示 (spec 06 D3)', () => {
  it('残り時間と期限切れ', () => {
    setLanguage('en');
    expect(formatRemaining(24 * H)).toBe('1d 0h');
    expect(formatRemaining(7 * 24 * H - 1)).toBe('6d 23h');
    expect(formatRemaining(23 * H + 59 * M + 59 * S)).toBe('23:59:59');
    expect(formatRemaining(0)).toBe('Expired');
  });
  it('保持期間の名前は今の言語', () => {
    expect(DURATIONS.map((d) => d.label)).toEqual(['1時間', '6時間', '12時間', '24時間', '3日間', '7日間']);
    setLanguage('en');
    expect(DURATIONS.map((d) => d.label)).toEqual(['1 hour', '6 hours', '12 hours', '24 hours', '3 days', '7 days']);
  });
});
