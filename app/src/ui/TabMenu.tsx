// タブのメニュー (spec 01 D26)。タブを右クリックか長押しで出す。形は ContextMenu
import { platform } from '../lib/platform';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { t } from '../i18n';
import type { CtrlSAction } from '../lib/prefs';

export type TabAction = 'pin' | 'unpin' | 'hideFromAi' | 'showToAi' | 'close' | 'closeOthers' | 'closeRight' | 'closeAll' | 'archive' | 'export' | 'sendTo' | 'copy' | 'reopen';

const MOD = platform === 'mac' ? '⌘' : 'Ctrl+';
const SHIFT_MOD = platform === 'mac' ? '⇧⌘' : 'Ctrl+Shift+';
const ARIA_MOD = platform === 'mac' ? 'Meta' : 'Control';
const CTRL_S = { keys: `${MOD}S`, aria: `${ARIA_MOD}+S` };

/** 頭は固定する・外す (spec 01 D36)。押したタブが固定しているかで入れ替わる */
const PIN: MenuItem<TabAction> = { action: 'pin', get label() { return t('tabMenu.pin'); } };
const UNPIN: MenuItem<TabAction> = { action: 'unpin', get label() { return t('tabMenu.unpin'); } };
/** その下に AI に読ませない・読ませる (spec 03 D10)。フォームのタブには出さない */
const HIDE: MenuItem<TabAction> = { action: 'hideFromAi', get label() { return t('tabMenu.hideFromAi'); } };
const SHOW: MenuItem<TabAction> = { action: 'showToAi', get label() { return t('tabMenu.showToAi'); } };

/** 宛先付きタブにだけ出す: 編集できる写しを開く (spec 07 D25 — 元のタブは凍結のまま) */
const COPY: MenuItem<TabAction> = { action: 'copy', get label() { return t('tabMenu.copy'); } };

/** Ctrl+S の印は、設定で選んだ側 (アーカイブか書き出し — spec 01 D38 の 3 回目) にだけ付ける */
const rest = (ctrlS: CtrlSAction, addressed: boolean): readonly (readonly MenuItem<TabAction>[])[] => [
  [
    { action: 'close', get label() { return t('tabMenu.close'); }, keys: `${MOD}W`, aria: `${ARIA_MOD}+W` },
    { action: 'closeOthers', get label() { return t('tabMenu.closeOthers'); } },
    { action: 'closeRight', get label() { return t('tabMenu.closeRight'); } },
    { action: 'closeAll', get label() { return t('tabMenu.closeAll'); } },
  ],
  [
    { action: 'archive', get label() { return t('tabMenu.archive'); }, ...(ctrlS === 'archive' ? CTRL_S : {}) },
    { action: 'export', get label() { return t('tabMenu.export'); }, ...(ctrlS === 'export' ? CTRL_S : {}) },
    // 写しを宛先付きタブにして AI へ (spec 07 D11 の 1)
    { action: 'sendTo', get label() { return t('tabMenu.sendTo'); } },
    ...(addressed ? [COPY] : []),
    { action: 'reopen', get label() { return t('tabMenu.reopen'); }, keys: `${SHIFT_MOD}T`, aria: `${ARIA_MOD}+Shift+T` },
  ],
];

interface Props {
  x: number;
  y: number;
  /** 押したタブが固定しているか */
  pinned: boolean;
  /** 押したタブを AI に読ませないか。null ならその項目を出さない (フォームのタブ) */
  hiddenFromAi: boolean | null;
  /** 押したタブが宛先付きか。そうなら「編集できる写しを開く」を出す */
  addressed: boolean;
  /** Ctrl+S の動き。メニューのキーの印をその側に付ける */
  ctrlS: CtrlSAction;
  /** 効かない項目 (灰色にする) */
  disabled: ReadonlySet<TabAction>;
  onAction(action: TabAction): void;
  onDismiss(): void;
}

export function TabMenu({ pinned, hiddenFromAi, addressed, ctrlS, ...props }: Props) {
  const head = [pinned ? UNPIN : PIN];
  if (hiddenFromAi !== null) head.push(hiddenFromAi ? SHOW : HIDE);
  return <ContextMenu label={t('tabMenu.label')} groups={[head, ...rest(ctrlS, addressed)]} {...props} />;
}
