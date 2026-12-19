// 確認の窓 (spec 05 D10・spec 07 D9) の焦点の決まり。窓を出したら「断る」に当て、窓の外へ出た焦点は「断る」へ戻す。
// 窓を前に出したとき・前の窓に答えた後のエディタへの戻し・Tab で、焦点が後ろのエディタへ抜けて字や Esc が窓に届かなかった (実機)
import { useEffect, type MouseEvent, type RefObject } from 'react';

export function useApprovalFocus(dialog: RefObject<HTMLElement | null>, deny: RefObject<HTMLElement | null>, key: unknown): void {
  useEffect(() => {
    deny.current?.focus();
    const back = (target: EventTarget | null) => {
      const d = dialog.current;
      if (d && !(target instanceof Node && d.contains(target))) deny.current?.focus();
    };
    const onFocusIn = (e: FocusEvent) => back(e.target);
    const onWindowFocus = () => back(document.activeElement);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [dialog, deny, key]);
}

/** 窓の外を押しても何もしない (断らない)。焦点も動かさず、押したことが後ろへ届かない (backdrop が受け止める) */
export function holdOutside(e: MouseEvent): void {
  if (e.target === e.currentTarget) e.preventDefault();
}
