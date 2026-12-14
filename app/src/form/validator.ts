// rjsf の検証のつなぎ (spec 04 D2)。公式の @rjsf/validator-ajv8 は ajv が new Function でスキーマを組み立てるので、
// 製品の CSP (script-src 'self') では動かない。eval を使わない @cfworker/json-schema で rjsf の ValidatorType を作る。
import { Validator, type OutputUnit, type Schema } from '@cfworker/json-schema';
import {
  toErrorSchema,
  type ErrorTransformer,
  type RJSFSchema,
  type RJSFValidationError,
  type ValidationData,
  type ValidatorType,
} from '@rjsf/utils';
import { t } from '../i18n';

const DRAFT = '2020-12';

/** 部分のスキーマ (oneOf の選択肢など) の $ref が一番上の定義を指せるように、一番上の定義を写す */
function withRootDefs(schema: RJSFSchema, root: RJSFSchema | undefined): RJSFSchema {
  if (!root || schema === root || typeof schema !== 'object') return schema;
  const out: RJSFSchema = { ...schema };
  if (root.definitions) out.definitions = { ...root.definitions, ...schema.definitions };
  if (root.$defs) out.$defs = { ...root.$defs, ...schema.$defs };
  return out;
}

const cache = new WeakMap<object, Validator>();
function validatorFor(schema: RJSFSchema): Validator {
  let v = cache.get(schema);
  if (!v) {
    v = new Validator(schema as Schema, DRAFT, false);
    cache.set(schema, v);
  }
  return v;
}

/** cfworker は親 (properties など) と子の両方を誤りとして返す。子が無いものだけを残す */
function leaves(errors: OutputUnit[]): OutputUnit[] {
  return errors.filter((e) => !errors.some((o) => o !== e && o.keywordLocation.startsWith(`${e.keywordLocation}/`)));
}

/** "#/a/0/b" → ".a.0.b" (rjsf の property の形) */
function toProperty(instanceLocation: string): string {
  const parts = instanceLocation
    .replace(/^#/, '')
    .split('/')
    .filter(Boolean)
    .map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~'));
  return parts.map((p) => `.${p}`).join('');
}

/** 欄の横に出す文。よく使う決まりは表示の言語にし (spec 06)、ほかは cfworker の文 (英語) のまま */
function message(e: OutputUnit): string {
  // cfworker の文は「今の値 … 限り」の順 (例: String is too short (1 < 2).)。限りは最後の数
  const n = e.error.match(/-?\d+(?:\.\d+)?/g)?.at(-1);
  switch (e.keyword) {
    case 'required':
      return t('form.required');
    case 'type':
      return t('form.type');
    case 'minLength':
      return n ? t('form.minLength', { n }) : t('form.tooShort');
    case 'maxLength':
      return n ? t('form.maxLength', { n }) : t('form.tooLong');
    case 'minimum':
      return n ? t('form.minimum', { n }) : t('form.tooSmall');
    case 'maximum':
      return n ? t('form.maximum', { n }) : t('form.tooLarge');
    case 'pattern':
    case 'format':
      return t('form.format');
    case 'enum':
    case 'const':
      return t('form.enum');
    case 'minItems':
      return n ? t('form.minItems', { n }) : t('form.tooFew');
    case 'maxItems':
      return n ? t('form.maxItems', { n }) : t('form.tooMany');
    default:
      return e.error;
  }
}

function toRjsfErrors(errors: OutputUnit[]): RJSFValidationError[] {
  return leaves(errors).map((e) => {
    let property = toProperty(e.instanceLocation);
    // required は親のオブジェクトの誤りとして来る。欄の横に出すため、欠けた名前を道に足す
    if (e.keyword === 'required') {
      const missing = /"([^"]+)"/.exec(e.error)?.[1];
      if (missing) property = `${property}.${missing}`;
    }
    const text = message(e);
    return { name: e.keyword, property, message: text, stack: `${property} ${text}`.trim(), schemaPath: e.keywordLocation };
  });
}

export function createValidator<T = unknown>(): ValidatorType<T, RJSFSchema> {
  return {
    validateFormData(formData, schema, _customValidate, transformErrors?: ErrorTransformer<T>): ValidationData<T> {
      let errors = toRjsfErrors(validatorFor(schema).validate(formData ?? {}).errors);
      if (transformErrors) errors = transformErrors(errors);
      return { errors, errorSchema: toErrorSchema<T>(errors) };
    },
    isValid(schema, formData, rootSchema) {
      try {
        return validatorFor(withRootDefs(schema, rootSchema)).validate(formData).valid;
      } catch {
        return false;
      }
    },
    rawValidation<Result = unknown>(schema: RJSFSchema, formData?: T) {
      try {
        return { errors: validatorFor(schema).validate(formData).errors as Result[] };
      } catch (e) {
        return { validationError: e as Error };
      }
    },
  };
}

export const validator = createValidator();
