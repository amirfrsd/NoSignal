import { badRequest } from './errors.ts';

export interface Field {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
  min?: number;
  /** Longest string, largest number, or most items. */
  max?: number;
  oneOf?: readonly unknown[];
  pattern?: RegExp;
  /** Shown when `pattern` doesn't match. */
  hint?: string;
}
export type Shape = Record<string, Field>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks untrusted JSON. Unknown fields are refused so typos surface instead of being ignored. */
export function validate<T>(input: unknown, shape: Shape, what = 'body'): T {
  if (!isObject(input)) throw badRequest(`Expected ${what} to be a JSON object.`);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(shape, key)) throw badRequest(`Unknown field "${key.slice(0, 50)}".`);
  }
  for (const [key, field] of Object.entries(shape)) {
    const value = input[key];
    if (value === undefined || value === null) {
      if (field.required) throw badRequest(`"${key}" is required.`);
      continue;
    }
    const ok =
      field.type === 'integer' ? Number.isSafeInteger(value)
      : field.type === 'number' ? Number.isFinite(value)
      : field.type === 'array' ? Array.isArray(value)
      : field.type === 'object' ? isObject(value)
      : typeof value === field.type;
    if (!ok) throw badRequest(`"${key}" must be ${/^[aeio]/.test(field.type) ? 'an' : 'a'} ${field.type}.`);
    if (field.oneOf && !field.oneOf.includes(value)) throw badRequest(`"${key}" must be one of: ${field.oneOf.join(', ')}.`);
    if (typeof value === 'string') {
      if (field.required && !value.trim()) throw badRequest(`"${key}" is required.`);
      if (field.max !== undefined && value.length > field.max) throw badRequest(`"${key}" can be at most ${field.max} characters.`);
      if (field.min !== undefined && value.length < field.min) throw badRequest(`"${key}" must be at least ${field.min} characters.`);
      if (field.pattern && !field.pattern.test(value)) throw badRequest(field.hint ?? `"${key}" is not valid.`);
    } else if (typeof value === 'number') {
      if (field.min !== undefined && value < field.min) throw badRequest(`"${key}" must be at least ${field.min}.`);
      if (field.max !== undefined && value > field.max) throw badRequest(`"${key}" can be at most ${field.max}.`);
    } else if (Array.isArray(value) && field.max !== undefined && value.length > field.max) {
      throw badRequest(`"${key}" can have at most ${field.max} items.`);
    }
    out[key] = value;
  }
  return out as T;
}
