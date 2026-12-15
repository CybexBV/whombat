/**
 * Frozen pre-optimization baseline for Path 06 (canonical JSON and audit signing).
 *
 * Mirrors `packages/core/src/audit/canonical.ts` and `packages/core/src/audit/chain.ts`
 * immediately before integrating the Path 06 speedups so before/after benchmarks and
 * differential equivalence tests compare directly against the prior production code.
 */
import { CanonicalJsonError } from '../../../packages/core/src/audit/canonical.ts';
import {
  type ChainHead,
  ENVELOPE_KEYS,
  type EventDraft,
  nextChainPosition,
} from '../../../packages/core/src/audit/chain.ts';
import { hexToBytes, publicKeyOf, sha256Hex, signBytes } from '../../../packages/core/src/audit/crypto.ts';
import type { EventEnvelope, SignedEvent } from '../../../packages/core/src/domain/audit.ts';

function hasLoneSurrogateBaseline(s: string): boolean {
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

function serializeStringBaseline(s: string, path: string): string {
  if (hasLoneSurrogateBaseline(s)) throw new CanonicalJsonError('Lone surrogate in string', path);
  return JSON.stringify(s);
}

function isPlainObjectBaseline(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function serializeBaseline(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('Non-finite number', path);
      return JSON.stringify(value);
    case 'string':
      return serializeStringBaseline(value, path);
    case 'object': {
      if (Array.isArray(value)) {
        const items: string[] = [];
        for (let i = 0; i < value.length; i++) {
          if (!(i in value) || value[i] === undefined) {
            throw new CanonicalJsonError('undefined in array', `${path}[${i}]`);
          }
          items.push(serializeBaseline(value[i], `${path}[${i}]`));
        }
        return `[${items.join(',')}]`;
      }
      if (!isPlainObjectBaseline(value)) throw new CanonicalJsonError('Only plain objects are allowed', path);
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((k) => record[k] !== undefined)
        .sort();
      const members = keys.map(
        (k) => `${serializeStringBaseline(k, path)}:${serializeBaseline(record[k], `${path}.${k}`)}`,
      );
      return `{${members.join(',')}}`;
    }
    default:
      throw new CanonicalJsonError(`Unsupported value of type ${typeof value}`, path);
  }
}

export function canonicalJsonBaseline(value: unknown): string {
  return serializeBaseline(value, '');
}

export function envelopeOfBaseline(event: EventEnvelope | SignedEvent): EventEnvelope {
  const out: Record<string, unknown> = {};
  const source = event as unknown as Record<string, unknown>;
  for (const key of ENVELOPE_KEYS) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out as EventEnvelope;
}

export function hashEnvelopeBaseline(envelope: EventEnvelope): string {
  return sha256Hex(canonicalJsonBaseline(envelopeOfBaseline(envelope)));
}

export function signEnvelopeBaseline(envelope: EventEnvelope, secretKeyHex: string): SignedEvent {
  const clean = envelopeOfBaseline(envelope);
  const hash = hashEnvelopeBaseline(clean);
  return {
    ...clean,
    hash,
    sig: signBytes(hexToBytes(hash), secretKeyHex),
    signer: publicKeyOf(secretKeyHex),
  };
}

export function appendEventBaseline(
  head: ChainHead | null,
  draft: EventDraft,
  secretKeyHex: string,
): SignedEvent {
  const envelope: EventEnvelope = { v: 1, ...draft, ...nextChainPosition(head) };
  return signEnvelopeBaseline(envelope, secretKeyHex);
}
