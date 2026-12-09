// 残り時間の表示 (前身 formatRemainingTime と同じ書式)

export function formatRemaining(ms: number): string {
  if (ms <= 0) return '期限切れ';
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours >= 24) {
    return `${Math.floor(hours / 24)}日 ${hours % 24}時間`;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

export type Urgency = 'normal' | 'warning' | 'danger';

const ONE_HOUR = 60 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;

/** 残り 1 時間を切ったら黄、10 分を切ったら赤 (前身と同じ) */
export function urgencyOf(ms: number): Urgency {
  if (ms < TEN_MINUTES) return 'danger';
  if (ms < ONE_HOUR) return 'warning';
  return 'normal';
}
