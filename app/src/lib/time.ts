// 残り時間の表示 (前身 formatRemainingTime と同じ書式。英語は 1d 0h — spec 06 D3)
import { t } from '../i18n';
import { expiresAt, type Note } from './types';

export function formatRemaining(ms: number): string {
  if (ms <= 0) return t('time.expired');
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours >= 24) {
    return t('time.daysHours', { d: Math.floor(hours / 24), h: hours % 24 });
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

export type Urgency = 'normal' | 'warning' | 'danger';

const ONE_HOUR = 60 * 60 * 1000;
/** 期限までこれ以内のタブに火がつく (spec 01 D37 — 15 分、固定) */
export const FIRE_MS = 15 * 60 * 1000;

/** 残り 1 時間を切ったら黄 (前身と同じ)、15 分以内は赤 (タブの火とそろえる — spec 01 D37。前身は 10 分) */
export function urgencyOf(ms: number): Urgency {
  if (ms <= FIRE_MS) return 'danger';
  if (ms < ONE_HOUR) return 'warning';
  return 'normal';
}

type Timed = Pick<Note, 'id' | 'created_at_ms' | 'duration_ms' | 'no_expiry' | 'counted_from_ms' | 'addressed'>;

/** 火のついているタブ (期限まで FIRE_MS 以内)。期限なしには火がつかない (spec 01 D38)。消すかは決めない (決めるのは Rust — spec 01 D13) */
export function burningIds(notes: readonly Timed[], now: number): Set<string> {
  return new Set(
    notes
      .filter((n) => {
        const at = expiresAt(n);
        return at !== null && at - now <= FIRE_MS;
      })
      .map((n) => n.id),
  );
}

/** まだ火のついていないタブのうち、いちばん早く火がつく時刻。無ければ null */
export function nextIgnition(notes: readonly Timed[], now: number): number | null {
  let next: number | null = null;
  for (const n of notes) {
    const end = expiresAt(n);
    if (end === null) continue;
    const at = end - FIRE_MS;
    if (at > now && (next === null || at < next)) next = at;
  }
  return next;
}
