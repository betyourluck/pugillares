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

/** 欄の横に出す文。よく使う決まりは日本語にし、ほかは cfworker の文のまま */
function message(e: OutputUnit): string {
  // cfworker の文は「今の値 … 限り」の順 (例: String is too short (1 < 2).)。限りは最後の数
  const n = e.error.match(/-?\d+(?:\.\d+)?/g)?.at(-1);
  switch (e.keyword) {
    case 'required':
      return '入力してください';
    case 'type':
      return '形が合いません';
    case 'minLength':
      return n ? `${n} 文字以上で入力してください` : '短すぎます';
    case 'maxLength':
      return n ? `${n} 文字以内で入力してください` : '長すぎます';
    case 'minimum':
      return n ? `${n} 以上にしてください` : '小さすぎます';
    case 'maximum':
      return n ? `${n} 以下にしてください` : '大きすぎます';
    case 'pattern':
      return '形式が合いません';
    case 'format':
      return '形式が合いません';
    case 'enum':
    case 'const':
      return '選択肢から選んでください';
    case 'minItems':
      return n ? `${n} 個以上にしてください` : '少なすぎます';
    case 'maxItems':
      return n ? `${n} 個以内にしてください` : '多すぎます';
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
