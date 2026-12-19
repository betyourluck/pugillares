// 宛先付きタブ (spec 07) の画面の決まり。札の字と、確認の窓の列
import type { Addressed, DeliveryState, Note } from './types';

/** 利用者の名前 (spec 07 D11)。Rust の note::USER と同じ */
export const USER = 'user';

/** タブの札の字 (spec 07 D9 の画面の作り)。利用者が送ったものは →宛先、利用者宛ては 送り手→、AI どうしは 送り手→宛先 */
export function badgeText(a: Pick<Addressed, 'from' | 'to'>): string {
  if (a.from === USER) return `→${a.to}`;
  if (a.to === USER) return `${a.from}→`;
  return `${a.from}→${a.to}`;
}

/** 状態の記号。既読は ✓、返信ありは ↩ (承認待ち・却下は色で見せる) */
export function badgeMark(state: DeliveryState): string {
  return state === 'read' ? '✓' : state === 'replied' ? '↩' : '';
}

/** 確認の窓の列 (spec 07 D9): 承認待ちのタブそのもの、タブ列の順 */
export function approvalQueue(notes: readonly Note[]): Note[] {
  return notes.filter((n) => n.addressed?.state === 'pending_approval');
}
