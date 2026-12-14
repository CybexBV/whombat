/** Node-only audit experiments. No cache holds a verdict or a caller-provided signing identity. */
import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import {
  type ChainHead,
  type EventDraft,
  envelopeOf,
  nextChainPosition,
  verifyEvent,
} from '../../../packages/core/src/audit/chain.ts';
import { verifyBytes } from '../../../packages/core/src/audit/crypto.ts';
import type { EventEnvelope, SignedEvent } from '../../../packages/core/src/domain/audit.ts';
import { isStrongEd25519PublicKey } from '../../../packages/secure-channel/src/identity-guard.ts';
import { canonicalizeEnvelopeFast } from './audit-crypto-pure.ts';

export function hashEnvelopeServerFast(env: EventEnvelope): string {
  return createHash('sha256').update(canonicalizeEnvelopeFast(env)).digest('hex');
}

const pkcs8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const spki = Buffer.from('302a300506032b6570032100', 'hex');
interface Identity {
  keyObject: KeyObject;
  publicKeyHex: string;
}
interface Entry extends Identity {
  principalId: string;
  expires: number;
}
interface SignOptions {
  cache?: boolean;
  principalId?: string;
}

function identity(seed: string): Identity {
  if (typeof seed !== 'string' || !/^[0-9a-fA-F]{64}$/.test(seed))
    throw new TypeError('Expected a 32-byte Ed25519 seed');
  const der = Buffer.alloc(pkcs8.length + 32);
  pkcs8.copy(der);
  der.write(seed, pkcs8.length, 'hex');
  try {
    const keyObject = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const pub = createPublicKey(keyObject).export({ format: 'der', type: 'spki' });
    return { keyObject, publicKeyHex: pub.subarray(-32).toString('hex') };
  } finally {
    der.fill(0);
  }
}

export function createServerAuditSigner({ ttlMs = 60_000, now = () => performance.now() } = {}) {
  const keys = new Map<string, Entry>();
  function lookup(principalId: string, seed: string): Identity {
    const time = now();
    for (const [key, entry] of keys) {
      if (entry.expires > time) break;
      keys.delete(key);
    }
    const fingerprint = createHash('sha256').update(seed).digest('hex');
    const id = `${principalId}:${fingerprint}`;
    const known = keys.get(id);
    if (known) return known;
    const pair = identity(seed);
    if (keys.size >= 256) {
      const oldest = keys.keys().next().value;
      if (oldest !== undefined) keys.delete(oldest);
    }
    keys.set(id, { ...pair, principalId, expires: time + ttlMs });
    return pair;
  }
  return {
    get size() {
      return keys.size;
    },
    clear() {
      keys.clear();
    },
    invalidate(keyId: string) {
      for (const [id, entry] of keys) if (entry.principalId === keyId) keys.delete(id);
    },
    appendEvent(
      head: ChainHead | null,
      draft: EventDraft,
      secretKeyHex: string,
      opts: SignOptions = {},
    ): SignedEvent {
      const env = envelopeOf({ v: 1, ...draft, ...nextChainPosition(head) });
      const hash = hashEnvelopeServerFast(env);
      const pair =
        opts.cache === false ? identity(secretKeyHex) : lookup(opts.principalId ?? env.actorId, secretKeyHex);
      const sig = sign(null, Buffer.from(hash, 'hex'), pair.keyObject).toString('hex');
      return { ...env, hash, sig, signer: pair.publicKeyHex };
    },
  };
}

const serverSigner = createServerAuditSigner();
export function appendEventServerFast(
  head: ChainHead | null,
  draft: EventDraft,
  secretKeyHex: string,
  opts?: SignOptions,
): SignedEvent {
  return serverSigner.appendEvent(head, draft, secretKeyHex, opts);
}

const order = Buffer.from('edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010', 'hex');

function scalarInRange(signature: Buffer): boolean {
  for (let i = 31; i >= 0; i--) {
    const digit = signature.readUInt8(32 + i);
    const bound = order.readUInt8(i);
    if (digit !== bound) return digit < bound;
  }
  return false;
}

function canonical(point: Buffer): boolean {
  const high = point.readUInt8(31);
  const yHigh = high & 127;
  // y >= p or y = p-1 requires every middle byte to be 0xff.
  if (yHigh === 127) {
    for (let i = 30; i > 0; i--) if (point[i] !== 255) return true;
    const low = point.readUInt8(0);
    return low < 236 || (low === 236 && high === 127);
  }
  // y=1 is the other point whose x is zero and cannot carry a sign.
  if (high === 128 && point[0] === 1) {
    for (let i = 1; i < 31; i++) if (point[i] !== 0) return true;
    return false;
  }
  return true;
}

export function createServerAuditVerifier() {
  const keys = new Map<string, KeyObject>();
  function getKey(hex: string): KeyObject | undefined {
    const cached = keys.get(hex);
    if (cached) {
      keys.delete(hex);
      keys.set(hex, cached);
      return cached;
    }
    const bytes = Buffer.from(hex, 'hex');
    // The session guard checks the canonical encoding, curve membership and
    // all eight small-order points. Do this once per cached SPKI.
    if (!isStrongEd25519PublicKey(bytes)) return;
    const key = createPublicKey({ key: Buffer.concat([spki, bytes]), format: 'der', type: 'spki' });
    if (keys.size >= 1024) {
      const oldest = keys.keys().next().value;
      if (oldest !== undefined) keys.delete(oldest);
    }
    keys.set(hex, key);
    return key;
  }

  // A native negative may be a valid cofactored signature. Only the reference
  // implementation decides those cases. A malformed encoding is always final.
  function native(sig: string, message: Uint8Array, signer: string): boolean | undefined {
    if (
      typeof sig !== 'string' ||
      typeof signer !== 'string' ||
      !/^[0-9a-f]{128}$/.test(sig) ||
      !/^[0-9a-f]{64}$/.test(signer)
    )
      return false;
    const bytes = Buffer.from(sig, 'hex');
    if (!scalarInRange(bytes) || !canonical(bytes)) return false;
    try {
      const key = getKey(signer);
      if (!key) return false;
      if (verify(null, message, key, bytes)) return true;
    } catch {
      /* Let the strict implementation handle unsupported native inputs. */
    }
    return undefined;
  }

  return {
    get size() {
      return keys.size;
    },
    clear() {
      keys.clear();
    },
    verifySignature(sig: string, message: Uint8Array, publicKeyHex: string): boolean {
      return native(sig, message, publicKeyHex) ?? verifyBytes(sig, message, publicKeyHex);
    },
    verifyEvent(event: SignedEvent, actorKeys?: string | readonly string[]): ReturnType<typeof verifyEvent> {
      if (hashEnvelopeServerFast(event) !== event.hash) return { ok: false, reason: 'hash_mismatch' };
      if (actorKeys !== undefined) {
        const keys = typeof actorKeys === 'string' ? [actorKeys] : actorKeys;
        if (!keys.length) return { ok: false, reason: 'unknown_signer' };
        if (!keys.includes(event.signer)) return { ok: false, reason: 'signer_mismatch' };
      }
      const result = native(event.sig, Buffer.from(event.hash, 'hex'), event.signer);
      if (result === undefined) return verifyEvent(event, actorKeys);
      return result ? { ok: true } : { ok: false, reason: 'bad_signature' };
    },
  };
}
