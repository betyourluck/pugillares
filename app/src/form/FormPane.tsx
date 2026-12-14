// フォームのタブの右側 (spec 04 D1)。AI が ask_form で送った JSON Schema を rjsf で描き、完了で答えを Rust に渡す。
// 部品 (rjsf・cfworker) はフォームのタブを開いたときだけ読む (App から lazy) — 起動の道筋に足さない (spec 01 D9)
import { useState } from 'react';
// 入口 (@rjsf/core) は使わない ajv の検証部品 (getTestRegistry) まで読みにいくので、Form だけを直接読む
import Form from '@rjsf/core/lib/components/Form.js';
import { TranslatableString, englishStringTranslator, type RJSFSchema } from '@rjsf/utils';
import type { FormState } from '../lib/types';
import { Check, X } from 'lucide-react';
import { buttonTemplates } from './buttons';
import { validator } from './validator';
import { getLanguage, t } from '../i18n';

interface Props {
  form: FormState;
  onSubmit(answer: Record<string, unknown>): Promise<void>;
  onCancel(): Promise<void>;
}

/** 部品の決まり文句を日本語に (表示の言語が日本語のとき — spec 06)。訳の無いものは英語のまま */
const JA: Partial<Record<TranslatableString, string>> = {
  [TranslatableString.ArrayItemTitle]: '項目',
  [TranslatableString.EmptyArray]: 'まだありません。下の「＋」で足します。',
  [TranslatableString.YesLabel]: 'はい',
  [TranslatableString.NoLabel]: 'いいえ',
  [TranslatableString.AddButton]: '足す',
  [TranslatableString.AddItemButton]: '項目を足す',
  [TranslatableString.CopyButton]: '複製',
  [TranslatableString.MoveDownButton]: '下へ',
  [TranslatableString.MoveUpButton]: '上へ',
  [TranslatableString.RemoveButton]: '消す',
  [TranslatableString.ClearButton]: '空にする',
  [TranslatableString.OptionalObjectAdd]: '書く',
  [TranslatableString.OptionalObjectRemove]: '書かない',
  [TranslatableString.OptionalObjectEmptyMsg]: '(書いていません)',
  [TranslatableString.NewStringDefault]: '',
};
function translate(s: TranslatableString, params?: string[]): string {
  return (getLanguage() === 'ja' ? JA[s] : undefined) ?? englishStringTranslator(s, params);
}


export default function FormPane({ form, onSubmit, onCancel }: Props) {
  const [data, setData] = useState<Record<string, unknown> | undefined>(form.answer ?? undefined);
  const [busy, setBusy] = useState(false);
  const done = form.status !== 'pending';

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="preview form-pane">
      <h2 className="form-heading">{form.title}</h2>
      {done && <p className={`form-status ${form.status}`}>{form.status === 'submitted' ? t('form.submitted') : t('app.formCancelled')}</p>}
      <Form
        schema={form.schema as RJSFSchema}
        validator={validator}
        formData={data}
        disabled={done || busy}
        showErrorList={false}
        translateString={translate}
        templates={{ ButtonTemplates: buttonTemplates }}
        noHtml5Validate
        onChange={(e) => setData(e.formData as Record<string, unknown>)}
        onSubmit={(e) => void run(() => onSubmit((e.formData ?? {}) as Record<string, unknown>))}
      >
        {done ? (
          <></>
        ) : (
          <div className="form-actions">
            <button type="submit" className="btn btn-accent btn-labeled" disabled={busy}>
              <Check size={14} aria-hidden="true" />
              {t('form.done')}
            </button>
            <button type="button" className="btn btn-labeled" disabled={busy} onClick={() => void run(onCancel)}>
              <X size={14} aria-hidden="true" />
              {t('common.cancel')}
            </button>
          </div>
        )}
      </Form>
    </div>
  );
}
