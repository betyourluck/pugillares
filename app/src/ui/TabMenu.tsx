// タブのメニュー (spec 01 D26)。タブを右クリックか長押しで出す。形は ContextMenu
import { platform } from '../lib/platform';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { t } from '../i18n';

export type TabAction = 'close' | 'closeOthers' | 'closeRight' | 'closeAll' | 'archive' | 'reopen';

const MOD = platform === 'mac' ? '⌘' : 'Ctrl+';
const SHIFT_MOD = platform === 'mac' ? '⇧⌘' : 'Ctrl+Shift+';
const ARIA_MOD = platform === 'mac' ? 'Meta' : 'Control';

const GROUPS: readonly (readonly MenuItem<TabAction>[])[] = [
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
  /** 効かない項目 (灰色にする) */
  disabled: ReadonlySet<TabAction>;
  onAction(action: TabAction): void;
  onDismiss(): void;
}

export function TabMenu(props: Props) {
  return <ContextMenu label={t('tabMenu.label')} groups={GROUPS} {...props} />;
}
