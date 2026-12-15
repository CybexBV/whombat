/**
 * Server-only Node OpenSSL (`node:crypto`) RFC 8032 Ed25519 signing and SHA-256 hashing for audit
 * records. Deterministic Ed25519 signing produces byte-identical hashes, public keys and signatures
 * to `@whombat/core/audit`'s pure-JS implementation; key custody and verification remain unchanged.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign as nodeSign } from 'node:crypto';
import {
  type ChainHead,
  canonicalEnvelope,
  type EventDraft,
  type EventEnvelope,
  envelopeOf,
  nextChainPosition,
  type SignedEvent,
  signBytes,
  signEnvelope,
} from '@whombat/core';

/** RFC 8410 PKCS#8 DER prefix wrapping a raw 32-byte Ed25519 seed. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const HEX_32_BYTES_RE = /^[0-9a-fA-F]{64}$/;
const MAX_CACHED_SIGNERS = 64;

interface NativeSigner {
  privateKey: KeyObject;
  publicKey: string;
}

const signerCache = new Map<string, NativeSigner>();

function getNativeSigner(secretKeyHex: string): NativeSigner | null {
  const cached = signerCache.get(secretKeyHex);
  if (cached) {
    if (signerCache.size > 1) {
      signerCache.delete(secretKeyHex);
      signerCache.set(secretKeyHex, cached);
    }
    return cached;
  }
  if (!HEX_32_BYTES_RE.test(secretKeyHex)) return null;
  const seed = Buffer.from(secretKeyHex, 'hex');
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const signer: NativeSigner = {
    privateKey,
    publicKey: spki.subarray(spki.length - 32).toString('hex'),
  };
  if (signerCache.size >= MAX_CACHED_SIGNERS) {
    const oldest = signerCache.keys().next().value;
    if (oldest !== undefined) signerCache.delete(oldest);
  }
  signerCache.set(secretKeyHex, signer);
  return signer;
}

/** Clears cached OpenSSL signing key objects (tests). */
export function clearNativeSignerCache(): void {
  signerCache.clear();
}

/** Number of cached OpenSSL signing key objects (tests). */
export function nativeSignerCacheSize(): number {
  return signerCache.size;
}

/** Native OpenSSL RFC 8032 Ed25519 signature (64 bytes, lowercase hex) over `message`. */
export function signBytesNative(message: Uint8Array, secretKeyHex: string): string {
  const signer = getNativeSigner(secretKeyHex);
  if (!signer) return signBytes(message, secretKeyHex);
  return nodeSign(null, message, signer.privateKey).toString('hex');
}

/** Native OpenSSL SHA-256 digest (raw 32 bytes) of the canonical audit envelope. */
export function hashEnvelopeNative(envelope: EventEnvelope | SignedEvent): Buffer {
  return createHash('sha256').update(canonicalEnvelope(envelope), 'utf8').digest();
}

/** Signs an audit envelope using OpenSSL Ed25519 and SHA-256, byte-identical to `signEnvelope`. */
export function signEnvelopeNative(envelope: EventEnvelope, secretKeyHex: string): SignedEvent {
  const clean = envelopeOf(envelope);
  const digest = hashEnvelopeNative(clean);
  const signer = getNativeSigner(secretKeyHex);
  if (!signer) return signEnvelope(clean, secretKeyHex);
  return {
    ...clean,
    hash: digest.toString('hex'),
    sig: nodeSign(null, digest, signer.privateKey).toString('hex'),
    signer: signer.publicKey,
  };
}

/** Places a draft after `head` and signs it with OpenSSL Ed25519, byte-identical to `appendEvent`. */
export function appendEventNative(
  head: ChainHead | null,
  draft: EventDraft,
  secretKeyHex: string,
): SignedEvent {
  const envelope: EventEnvelope = { v: 1, ...draft, ...nextChainPosition(head) };
  return signEnvelopeNative(envelope, secretKeyHex);
}
