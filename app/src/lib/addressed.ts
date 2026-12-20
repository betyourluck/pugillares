// 宛先付きタブ (spec 07) の画面の決まり。札の字と、確認の窓の列
import type { Addressed, Note } from './types';

/** 利用者の名前 (spec 07 D11)。Rust の note::USER と同じ */
export const USER = 'user';

/** タブの札の字 (spec 07 D9 の画面の作り)。利用者が送ったものは →宛先、利用者宛ては 送り手→、AI どうしは 送り手→宛先 */
export function badgeText(a: Pick<Addressed, 'from' | 'to'>): string {
  if (a.from === USER) return `→${a.to}`;
  if (a.to === USER) return `${a.from}→`;
  return `${a.from}→${a.to}`;
}

/** 行き詰まった返信か (spec 07 D24): 返信のタブ自身が blocked か、返信ありの元のタブで最新の返信が blocked */
export function isBlocked(a: Pick<Addressed, 'state' | 'outcome' | 'reply_outcome'>): boolean {
  return a.outcome === 'blocked' || (a.state === 'replied' && a.reply_outcome === 'blocked');
}

/** 状態の記号。行き詰まりは ⚠ (D24)、既読は ✓、返信ありは ↩ (承認待ち・却下は色で見せる) */
export function badgeMark(a: Pick<Addressed, 'state' | 'outcome' | 'reply_outcome'>): string {
  if (isBlocked(a)) return '⚠';
  return a.state === 'read' ? '✓' : a.state === 'replied' ? '↩' : '';
}

/** ID を消す前に数えるタブ (spec 07 D7)。未読・既読と返信あり・却下 (宛先がその ID)、その ID が送ったもの */
export interface AgentTabs {
  unread: number;
  done: number;
  sent: number;
}

export function agentTabs(notes: readonly Note[], id: string): AgentTabs {
  const t = { unread: 0, done: 0, sent: 0 };
  for (const n of notes) {
    const a = n.addressed;
    if (!a) continue;
    if (a.from === id) t.sent += 1;
    else if (a.to === id) {
      if (a.state === 'pending_approval' || a.state === 'deliverable') t.unread += 1;
      else t.done += 1;
    }
  }
  return t;
}

/** 確認の窓の列 (spec 07 D9): 承認待ちのタブそのもの、タブ列の順 */
export function approvalQueue(notes: readonly Note[]): Note[] {
  return notes.filter((n) => n.addressed?.state === 'pending_approval');
}
