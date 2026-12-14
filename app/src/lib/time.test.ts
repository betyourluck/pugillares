import { describe, expect, it } from 'vitest';
import { afterEach } from 'vitest';
import { formatRemaining, urgencyOf } from './time';
import { setLanguage } from '../i18n';
import { DURATIONS } from './types';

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

describe('urgencyOf (1 時間で黄・10 分で赤)', () => {
  it('境目', () => {
    expect(urgencyOf(H)).toBe('normal');
    expect(urgencyOf(H - 1)).toBe('warning');
    expect(urgencyOf(10 * M)).toBe('warning');
    expect(urgencyOf(10 * M - 1)).toBe('danger');
    expect(urgencyOf(0)).toBe('danger');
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
