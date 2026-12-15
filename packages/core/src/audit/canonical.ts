/**
 * RFC 8785 JSON Canonicalization Scheme (JCS).
 *
 * - Object members sorted by UTF-16 code units (JavaScript's default string order), recursively.
 * - Numbers and strings serialised exactly like ECMAScript `JSON.stringify` (which JCS adopts);
 *   `-0` becomes `0`, NaN/Infinity are rejected.
 * - No whitespace.
 * - Lone surrogates are rejected (JCS requires valid Unicode).
 * - `undefined` object members are omitted (so optional fields may be absent or undefined);
 *   `undefined` anywhere else, functions, symbols, bigints, Dates and class instances are rejected.
 */

export class CanonicalJsonError extends TypeError {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(`${message} at ${path || '$'}`);
    this.name = 'CanonicalJsonError';
  }
}

type WellFormedString = string & { isWellFormed(): boolean };

const hasNativeIsWellFormed =
  typeof (String.prototype as unknown as { isWellFormed?: unknown }).isWellFormed === 'function';

const FAST_FAIL = {};

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

function isWellFormedString(s: string): boolean {
  return hasNativeIsWellFormed ? (s as WellFormedString).isWellFormed() : !hasLoneSurrogate(s);
}

function serializeString(s: string, path: string): string {
  if (!isWellFormedString(s)) throw new CanonicalJsonError('Lone surrogate in string', path);
  return JSON.stringify(s);
}

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function renderFast(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw FAST_FAIL;
      return String(value);
    case 'string':
      if (!isWellFormedString(value)) throw FAST_FAIL;
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        const len = value.length;
        if (len === 0) return '[]';
        if (len <= 8) {
          let text = '[';
          for (let i = 0; i < len; i++) {
            const item = value[i];
            if (item === undefined || !(i in value)) throw FAST_FAIL;
            text += (i > 0 ? ',' : '') + renderFast(item);
          }
          return `${text}]`;
        }
        // Join larger arrays into one flat string so V8 does not build deep ConsString trees.
        const items = new Array<string>(len);
        for (let i = 0; i < len; i++) {
          const item = value[i];
          if (item === undefined || !(i in value)) throw FAST_FAIL;
          items[i] = renderFast(item);
        }
        return `[${items.join(',')}]`;
      }
      if (!isPlainObject(value)) throw FAST_FAIL;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      const len = keys.length;
      if (len === 0) return '{}';
      if (len === 2) {
        const k0 = keys[0] as string;
        const k1 = keys[1] as string;
        if (k0 > k1) {
          keys[0] = k1;
          keys[1] = k0;
        }
      } else if (len > 2) {
        keys.sort();
      }
      if (len <= 8) {
        let text = '{';
        for (let i = 0; i < len; i++) {
          const key = keys[i] as string;
          const field = record[key];
          if (field === undefined) continue;
          if (!isWellFormedString(key)) throw FAST_FAIL;
          text += `${text.length > 1 ? ',' : ''}${JSON.stringify(key)}:${renderFast(field)}`;
        }
        return `${text}}`;
      }
      const members: string[] = [];
      for (let i = 0; i < len; i++) {
        const key = keys[i] as string;
        const field = record[key];
        if (field === undefined) continue;
        if (!isWellFormedString(key)) throw FAST_FAIL;
        members.push(`${JSON.stringify(key)}:${renderFast(field)}`);
      }
      return `{${members.join(',')}}`;
    }
    default:
      throw FAST_FAIL;
  }
}

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('Non-finite number', path);
      return JSON.stringify(value);
    case 'string':
      return serializeString(value, path);
    case 'object': {
      if (Array.isArray(value)) {
        // `map` skips holes in sparse arrays, which would print `[1,,2]` or make `[,]` equal `[]`,
        // so walk every index and treat a hole like `undefined`.
        const items: string[] = [];
        for (let i = 0; i < value.length; i++) {
          if (!(i in value) || value[i] === undefined) {
            throw new CanonicalJsonError('undefined in array', `${path}[${i}]`);
          }
          items.push(serialize(value[i], `${path}[${i}]`));
        }
        return `[${items.join(',')}]`;
      }
      if (!isPlainObject(value)) throw new CanonicalJsonError('Only plain objects are allowed', path);
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((k) => record[k] !== undefined)
        .sort();
      const members = keys.map((k) => `${serializeString(k, path)}:${serialize(record[k], `${path}.${k}`)}`);
      return `{${members.join(',')}}`;
    }
    default:
      throw new CanonicalJsonError(`Unsupported value of type ${typeof value}`, path);
  }
}

/**
 * Fast-path JCS serialization for a plain object restricted to pre-sorted well-formed keys and their
 * pre-quoted `"key":` prefixes. Returns `null` when callers should fall back to `canonicalJson` for
 * non-plain objects or exact `CanonicalJsonError` path reporting.
 */
export function canonicalJsonSortedFields(
  value: unknown,
  sortedKeys: readonly string[],
  keyPrefixes: readonly string[],
): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !isPlainObject(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  try {
    let text = '{';
    for (let i = 0; i < sortedKeys.length; i++) {
      const field = record[sortedKeys[i] as string];
      if (field === undefined) continue;
      text += (text.length > 1 ? ',' : '') + (keyPrefixes[i] as string) + renderFast(field);
    }
    return `${text}}`;
  } catch (err) {
    if (err === FAST_FAIL) return null;
    throw err;
  }
}

/** Canonical JSON text of a JSON-compatible value. */
export function canonicalJson(value: unknown): string {
  try {
    return renderFast(value);
  } catch (err) {
    if (err === FAST_FAIL) return serialize(value, '');
    throw err;
  }
}
