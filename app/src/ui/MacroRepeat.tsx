// キー操作のリピート再生 (spec 01 D23): 回数を聞く窓。秀丸のリピート再生のうち回数指定だけ
import { useEffect, useRef, useState } from 'react';
import { MAX_REPEAT } from '../editor/macro';
import { t } from '../i18n';

interface Props {
  onPlay(times: number): void;
  onCancel(): void;
}

export function MacroRepeat({ onPlay, onCancel }: Props) {
  const [value, setValue] = useState('10');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.select();
  }, []);
  const times = Number.parseInt(value, 10);
  const valid = Number.isFinite(times) && times >= 1 && times <= MAX_REPEAT;
  const submit = () => valid && onPlay(times);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        className="modal macro-repeat"
        role="dialog"
        aria-modal="true"
        aria-labelledby="macro-repeat-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      >
        <h2 id="macro-repeat-title">{t('macroRepeat.title')}</h2>
        <label className="macro-repeat-field">
          <span>{t('macroRepeat.times')}</span>
          <input
            ref={inputRef}
            type="number"
            min={1}
            max={MAX_REPEAT}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={t('macroRepeat.times')}
          />
          <span className="macro-repeat-note">{t('macroRepeat.note', { max: MAX_REPEAT })}</span>
        </label>
        <div className="modal-actions">
          <button className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={!valid}>
            {t('macroRepeat.play')}
          </button>
        </div>
      </div>
    </div>
  );
}
