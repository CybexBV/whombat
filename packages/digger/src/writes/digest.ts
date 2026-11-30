/**
 * Deterministic JSON canonicalization and SHA-256 input digesting for write records and repeat detection.
 */
import { createHash } from 'node:crypto';

/** Serializes JSON-compatible values with sorted object keys so equivalent inputs produce identical strings. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const val = obj[key];
    if (val === undefined) continue;
    pairs.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
  }
  return `{${pairs.join(',')}}`;
}

/** Returns a stable `sha256:<hex>` digest of a tool call's canonical input payload. */
export function digestToolInput(input: unknown): string {
  const hash = createHash('sha256').update(canonicalJson(input), 'utf8').digest('hex');
  return `sha256:${hash}`;
}
