// タブのメニュー (spec 01 D26)。タブを右クリックか長押しで出す。形は ContextMenu
import { platform } from '../lib/platform';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { t } from '../i18n';

export type TabAction = 'pin' | 'unpin' | 'hideFromAi' | 'showToAi' | 'close' | 'closeOthers' | 'closeRight' | 'closeAll' | 'archive' | 'reopen';

const MOD = platform === 'mac' ? '⌘' : 'Ctrl+';
const SHIFT_MOD = platform === 'mac' ? '⇧⌘' : 'Ctrl+Shift+';
const ARIA_MOD = platform === 'mac' ? 'Meta' : 'Control';

/** 頭は固定する・外す (spec 01 D36)。押したタブが固定しているかで入れ替わる */
const PIN: MenuItem<TabAction> = { action: 'pin', get label() { return t('tabMenu.pin'); } };
const UNPIN: MenuItem<TabAction> = { action: 'unpin', get label() { return t('tabMenu.unpin'); } };
/** その下に AI に読ませない・読ませる (spec 03 D10)。フォームのタブには出さない */
const HIDE: MenuItem<TabAction> = { action: 'hideFromAi', get label() { return t('tabMenu.hideFromAi'); } };
const SHOW: MenuItem<TabAction> = { action: 'showToAi', get label() { return t('tabMenu.showToAi'); } };

const REST: readonly (readonly MenuItem<TabAction>[])[] = [
  [
    { action: 'close', get label() { return t('tabMenu.close'); }, keys: `${MOD}W`, aria: `${ARIA_MOD}+W` },
    { action: 'closeOthers', get label() { return t('tabMenu.closeOthers'); } },
    { action: 'closeRight', get label() { return t('tabMenu.closeRight'); } },
    { action: 'closeAll', get label() { return t('tabMenu.closeAll'); } },
  ],
  [
    { action: 'archive', get label() { return t('tabMenu.archive'); }, keys: `${MOD}S`, aria: `${ARIA_MOD}+S` },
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
  /** 効かない項目 (灰色にする) */
  disabled: ReadonlySet<TabAction>;
  onAction(action: TabAction): void;
  onDismiss(): void;
}

export function TabMenu({ pinned, hiddenFromAi, ...props }: Props) {
  const head = [pinned ? UNPIN : PIN];
  if (hiddenFromAi !== null) head.push(hiddenFromAi ? SHOW : HIDE);
  return <ContextMenu label={t('tabMenu.label')} groups={[head, ...REST]} {...props} />;
}
