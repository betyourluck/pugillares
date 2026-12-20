import { describe, expect, it } from 'vitest';
import { badgeMark, badgeText, isBlocked } from './addressed';
import type { Addressed } from './types';

const a = (from: string, to: string, state: Addressed['state'] = 'deliverable'): Addressed => ({ from, to, state, state_changed_at_ms: 0 });

describe('宛先付きタブの札 (spec 07 D9 の画面の作り)', () => {
  it('利用者が送ったものは →宛先、利用者宛ては 送り手→、AI どうしは 送り手→宛先', () => {
    expect(badgeText(a('user', 'cc'))).toBe('→cc');
    expect(badgeText(a('muse', 'user'))).toBe('muse→');
    expect(badgeText(a('muse', 'cc'))).toBe('muse→cc');
  });
  it('既読は ✓、返信ありは ↩、ほかは記号なし (色は state の class)', () => {
    expect(badgeMark(a('muse', 'cc', 'read'))).toBe('✓');
    expect(badgeMark(a('muse', 'cc', 'replied'))).toBe('↩');
    for (const s of ['pending_approval', 'deliverable', 'rejected'] as const) expect(badgeMark(a('muse', 'cc', s))).toBe('');
  });
  it('行き詰まった返信 (blocked) は返信のタブも元のタブも ⚠。done は今までの記号のまま (D24)', () => {
    expect(badgeMark({ ...a('cc', 'muse', 'read'), outcome: 'blocked' })).toBe('⚠');
    expect(badgeMark({ ...a('cc', 'muse', 'deliverable'), outcome: 'blocked' })).toBe('⚠');
    expect(badgeMark({ ...a('muse', 'cc', 'replied'), reply_outcome: 'blocked' })).toBe('⚠');
    expect(isBlocked({ ...a('muse', 'cc', 'replied'), reply_outcome: 'blocked' })).toBe(true);
    expect(badgeMark({ ...a('cc', 'muse', 'read'), outcome: 'done' })).toBe('✓');
    expect(badgeMark({ ...a('muse', 'cc', 'replied'), reply_outcome: 'done' })).toBe('↩');
    expect(isBlocked(a('muse', 'cc', 'replied'))).toBe(false);
  });
});
