// タブのメニュー (spec 01 D26)。タブを右クリックか長押しで出す。形は ContextMenu
import { platform } from '../lib/platform';
import { ContextMenu, type MenuItem } from './ContextMenu';

export type TabAction = 'close' | 'closeOthers' | 'closeRight' | 'closeAll' | 'archive' | 'reopen';

const MOD = platform === 'mac' ? '⌘' : 'Ctrl+';
const SHIFT_MOD = platform === 'mac' ? '⇧⌘' : 'Ctrl+Shift+';
const ARIA_MOD = platform === 'mac' ? 'Meta' : 'Control';

const GROUPS: readonly (readonly MenuItem<TabAction>[])[] = [
  [
    { action: 'close', label: '閉じる', keys: `${MOD}W`, aria: `${ARIA_MOD}+W` },
    { action: 'closeOthers', label: '他のタブを閉じる' },
    { action: 'closeRight', label: '右側を閉じる' },
    { action: 'closeAll', label: 'すべて閉じる' },
  ],
  [
    { action: 'archive', label: 'アーカイブにしまう', keys: `${MOD}S`, aria: `${ARIA_MOD}+S` },
    { action: 'reopen', label: '閉じたタブを開き直す', keys: `${SHIFT_MOD}T`, aria: `${ARIA_MOD}+Shift+T` },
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
  return <ContextMenu label="タブのメニュー" groups={GROUPS} {...props} />;
}
