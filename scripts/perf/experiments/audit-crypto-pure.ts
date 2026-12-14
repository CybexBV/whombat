/** Portable canonical audit writer and signer. */
import { canonicalJson } from '../../../packages/core/src/audit/canonical.ts';
import {
  type ChainHead,
  ENVELOPE_KEYS,
  type EventDraft,
  envelopeOf,
  nextChainPosition,
} from '../../../packages/core/src/audit/chain.ts';
import { hexToBytes, publicKeyOf, sha256Hex, signBytes } from '../../../packages/core/src/audit/crypto.ts';
import type { EventEnvelope, SignedEvent } from '../../../packages/core/src/domain/audit.ts';

const fields = [...ENVELOPE_KEYS].sort().map((key) => ({ key, prefix: `${JSON.stringify(key)}:` }));
const invalid = new TypeError('not canonical JSON');

function quoted(text: string): string {
  // Unicode mode matches an unpaired code unit only, never half of a valid pair.
  if (/[\ud800-\udfff]/u.test(text)) throw invalid;
  return JSON.stringify(text);
}

function write(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return quoted(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw invalid;
      return String(value);
    case 'object': {
      if (Array.isArray(value)) {
        let json = '[';
        for (let i = 0; i < value.length; i++) {
          if (!(i in value)) throw invalid;
          if (i) json += ',';
          json += write(value[i]);
        }
        return `${json}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== null && proto !== Object.prototype) throw invalid;
      const obj = value as Record<string, unknown>;
      let json = '{';
      for (const key of Object.keys(obj).sort()) {
        const member = obj[key];
        if (member === undefined) continue;
        if (json.length !== 1) json += ',';
        json += `${quoted(key)}:${write(member)}`;
      }
      return `${json}}`;
    }
    default:
      throw invalid;
  }
}

export function canonicalizeEnvelopeFast(env: EventEnvelope): string {
  try {
    let json = '{';
    for (const { key, prefix } of fields) {
      const member = env[key];
      if (member === undefined) continue;
      if (json.length !== 1) json += ',';
      json += prefix + write(member);
    }
    return `${json}}`;
  } catch (error) {
    if (error !== invalid) throw error;
    // Compute a path only for diagnostics, using the reference writer.
    return canonicalJson(envelopeOf(env));
  }
}

export function hashEnvelopeFast(env: EventEnvelope): string {
  return sha256Hex(canonicalizeEnvelopeFast(env));
}

// Keep fingerprints instead of retaining the seeds. Only our own derivation populates this map.
const publicKeys = new Map<string, string>();
function signerOf(seed: string): string {
  const fingerprint = sha256Hex(seed);
  const known = publicKeys.get(fingerprint);
  if (known) return known;
  const key = publicKeyOf(seed);
  if (publicKeys.size >= 256) {
    const first = publicKeys.keys().next().value;
    if (first !== undefined) publicKeys.delete(first);
  }
  publicKeys.set(fingerprint, key);
  return key;
}

export function appendEventPureFast(
  head: ChainHead | null,
  draft: EventDraft,
  secretKeyHex: string,
): SignedEvent {
  const env = envelopeOf({ v: 1, ...draft, ...nextChainPosition(head) });
  const hash = hashEnvelopeFast(env);
  return { ...env, hash, sig: signBytes(hexToBytes(hash), secretKeyHex), signer: signerOf(secretKeyHex) };
}
