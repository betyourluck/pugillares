// フォームの配列のボタンをアイコンにする (spec 04 D7)。rjsf の素の部品は glyphicon の字形を前提にしていて、字形が無いと空のボタンになる。
// 絵は lucide-react。使う絵だけがフォームの束 (開くときに読む) に入る
import type { ComponentType } from 'react';
import { ArrowDown, ArrowUp, Copy, Eraser, Plus, X, type LucideProps } from 'lucide-react';
import { TranslatableString, type IconButtonProps } from '@rjsf/utils';

function iconButton(Icon: ComponentType<LucideProps>, label: TranslatableString, extra = '') {
  return function IconButton({ id, className, onClick, disabled, registry, style }: IconButtonProps) {
    const name = registry.translateString(label);
    return (
      <button
        type="button"
        id={id}
        className={`btn btn-icon ${extra} ${className ?? ''}`}
        title={name}
        aria-label={name}
        onClick={onClick}
        disabled={disabled}
        style={style}
      >
        <Icon size={14} aria-hidden="true" />
      </button>
    );
  };
}

export const buttonTemplates = {
  AddButton: iconButton(Plus, TranslatableString.AddItemButton, 'btn-add'),
  RemoveButton: iconButton(X, TranslatableString.RemoveButton, 'btn-danger'),
  MoveUpButton: iconButton(ArrowUp, TranslatableString.MoveUpButton),
  MoveDownButton: iconButton(ArrowDown, TranslatableString.MoveDownButton),
  CopyButton: iconButton(Copy, TranslatableString.CopyButton),
  ClearButton: iconButton(Eraser, TranslatableString.ClearButton),
};
