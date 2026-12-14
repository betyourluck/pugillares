// エディタのメニュー (spec 01 D33)。エディタを右クリックで出す。SQL のタブだけ「SQL を整形」が増える。形は ContextMenu
import { platform } from '../lib/platform';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { t } from '../i18n';

export type EditorAction = 'cut' | 'copy' | 'paste' | 'selectAll' | 'formatSql';

const MOD = platform === 'mac' ? '⌘' : 'Ctrl+';
const ARIA_MOD = platform === 'mac' ? 'Meta' : 'Control';
const FORMAT_KEYS = platform === 'mac' ? '⇧⌥F' : 'Shift+Alt+F';

const EDIT: readonly MenuItem<EditorAction>[] = [
  { action: 'cut', get label() { return t('editorMenu.cut'); }, keys: `${MOD}X`, aria: `${ARIA_MOD}+X` },
  { action: 'copy', get label() { return t('editorMenu.copy'); }, keys: `${MOD}C`, aria: `${ARIA_MOD}+C` },
  { action: 'paste', get label() { return t('editorMenu.paste'); }, keys: `${MOD}V`, aria: `${ARIA_MOD}+V` },
  { action: 'selectAll', get label() { return t('editorMenu.selectAll'); }, keys: `${MOD}A`, aria: `${ARIA_MOD}+A` },
];
const SQL: readonly MenuItem<EditorAction>[] = [{ action: 'formatSql', get label() { return t('editorMenu.formatSql'); }, keys: FORMAT_KEYS, aria: 'Shift+Alt+F' }];

/** 右クリックした時のエディタの様子 */
export interface EditorMenuState {
  /** 選んでいる所があるか */
  selection: boolean;
  /** 読むだけ (フォームのタブ) */
  readOnly: boolean;
  sql: boolean;
}

interface Props {
  x: number;
  y: number;
  state: EditorMenuState;
  onAction(action: EditorAction): void;
  onDismiss(): void;
}

export function EditorMenu({ state, ...rest }: Props) {
  const groups = state.sql ? [EDIT, SQL] : [EDIT];
  const disabled = new Set<EditorAction>();
  if (!state.selection) disabled.add('cut').add('copy');
  if (state.readOnly) disabled.add('cut').add('paste').add('formatSql');
  return <ContextMenu label={t('editorMenu.label')} groups={groups} disabled={disabled} {...rest} />;
}
