// spec 04 P0 (1): rjsf に eval なしの検証 (cfworker) をつないで、入れ子・オブジェクトの配列・oneOf・$ref・必須・pattern が描けて確かめられるか
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ErrorSchema, RJSFSchema } from '@rjsf/utils';
import type { FormState } from '../lib/types';
import FormPane from './FormPane';
import { validator } from './validator';

afterEach(cleanup);

const schemaDoc = {
  type: 'object',
  title: '出張の申請',
  required: ['name', 'email'],
  definitions: {
    trip: {
      type: 'object',
      required: ['city'],
      properties: { city: { type: 'string', title: '行き先' }, nights: { type: 'integer', title: '泊数', minimum: 1 } },
    },
  },
  properties: {
    name: { type: 'string', title: '名前', minLength: 2 },
    email: { type: 'string', title: 'メール', pattern: '^[^@]+@[^@]+$' },
    agree: { type: 'boolean', title: '規程を読んだ' },
    grade: { type: 'string', title: '等級', enum: ['A', 'B', 'C'] },
    trips: { type: 'array', title: '行程', items: { $ref: '#/definitions/trip' } },
    payment: {
      title: '支払い',
      oneOf: [
        { title: '立替', type: 'object', properties: { account: { type: 'string', title: '口座' } }, required: ['account'] },
        { title: '法人カード', type: 'object', properties: { card: { type: 'string', title: 'カード番号の下 4 桁', pattern: '^\\d{4}$' } } },
      ],
    },
  },
};

const schema = schemaDoc as unknown as RJSFSchema;

function pending(s: Record<string, unknown> = schemaDoc): FormState {
  return { title: '出張の申請', schema: s, status: 'pending' };
}

describe('validator (cfworker)', () => {
  it('必須・pattern・最小・$ref の中の必須を、欄の道に付けて返す', () => {
    const r = validator.validateFormData({ name: 'x', email: 'bad', trips: [{ nights: 0 }] }, schema);
    const byProp = Object.fromEntries(r.errors.map((e) => [e.property, e.message]));
    expect(byProp['.name']).toBe('2 文字以上で入力してください');
    expect(byProp['.email']).toBe('形式が合いません');
    expect(byProp['.trips.0.city']).toBe('入力してください');
    expect(byProp['.trips.0.nights']).toBe('1 以上にしてください');
    expect((r.errorSchema as ErrorSchema<{ name: string }>).name?.__errors).toEqual(['2 文字以上で入力してください']);
  });

  it('通る答えなら誤りは無い', () => {
    const r = validator.validateFormData({ name: '高橋', email: 'a@b', trips: [{ city: '大阪', nights: 2 }] }, schema);
    expect(r.errors).toEqual([]);
  });

  it('oneOf の選択肢を、一番上の定義を見ながら判定する (rjsf が選択肢を決めるのに使う)', () => {
    const root = schema as never;
    const card = schemaDoc.properties.payment.oneOf[1] as never;
    expect(validator.isValid(card, { card: '1234' }, root)).toBe(true);
    expect(validator.isValid(card, { card: '12' }, root)).toBe(false);
    const withRef = { type: 'array', items: { $ref: '#/definitions/trip' } } as never;
    expect(validator.isValid(withRef, [{ city: '大阪' }], root)).toBe(true);
    expect(validator.isValid(withRef, [{}], root)).toBe(false);
  });
});

describe('FormPane', () => {
  it('Schema から欄を描き、足りなければ欄の横に理由を出して送らない。直せば完了で答えを渡す', async () => {
    const onSubmit = vi.fn(async (_answer: Record<string, unknown>) => {});
    const { container } = render(<FormPane form={pending()} onSubmit={onSubmit} onCancel={vi.fn(async () => {})} />);
    expect(screen.getByLabelText(/名前/)).toBeTruthy();
    expect(screen.getByLabelText(/規程を読んだ/)).toBeTruthy();
    expect(container.querySelector('select')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '完了' }));
    expect(await screen.findAllByText('入力してください')).not.toHaveLength(0);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/名前/), { target: { value: '高橋' } });
    fireEvent.change(screen.getByLabelText(/メール/), { target: { value: 'k@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: '完了' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: '高橋', email: 'k@example.com' });
  });

  it('やめるで onCancel。送信済みは答えを見せるが直せず、完了は出ない', async () => {
    const onCancel = vi.fn(async () => {});
    render(<FormPane form={pending()} onSubmit={vi.fn(async () => {})} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    cleanup();

    render(
      <FormPane
        form={{ ...pending(), status: 'submitted', answer: { name: '高橋', email: 'a@b' } }}
        onSubmit={vi.fn(async () => {})}
        onCancel={vi.fn(async () => {})}
      />,
    );
    const name = screen.getByLabelText(/名前/) as HTMLInputElement;
    expect(name.value).toBe('高橋');
    expect(name.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: '完了' })).toBeNull();
    expect(screen.getByText(/送信済み/)).toBeTruthy();
  });

  it('ボタンはアイコン (SVG) で、名前は日本語のまま読める (spec 04 D7)', async () => {
    render(<FormPane form={pending()} onSubmit={vi.fn(async () => {})} onCancel={vi.fn(async () => {})} />);
    for (const name of ['完了', 'やめる']) {
      expect(screen.getByRole('button', { name }).querySelector('svg')).not.toBeNull();
    }
    const add = screen.getByRole('button', { name: '項目を足す' });
    expect(add.querySelector('svg')).not.toBeNull();
    fireEvent.click(add);
    const remove = await screen.findByRole('button', { name: '消す' });
    expect(remove.querySelector('svg')).not.toBeNull();
    expect(document.querySelector('.glyphicon')).toBeNull();
  });
});
