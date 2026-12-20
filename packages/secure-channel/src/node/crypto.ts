import crypto from 'node:crypto';
import type { ICryptoInterface } from '@libp2p/noise';
import { nodeCrypto } from '@libp2p/noise/crypto';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Uint8ArrayList } from 'uint8arraylist';

const PKCS8_X25519_PREFIX = Buffer.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);
const SPKI_X25519_PREFIX = Buffer.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
]);

function concatPrefix(prefix: Buffer, key: Uint8Array | Uint8ArrayList): Buffer {
  if (key instanceof Uint8Array) {
    return Buffer.concat([prefix, key], prefix.byteLength + key.byteLength);
  }
  const bytes = new Uint8ArrayList(prefix, key).subarray();
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Noise primitives for the Node appliance: OpenSSL (`node:crypto`) for ChaCha20-Poly1305 at every message size,
 * SHA-256, and X25519, with HKDF from `@noble/hashes`. Avoids `defaultCrypto` (which routes small AEAD frames to
 * `@chainsafe/as-chacha20poly1305`) and stays wire-identical to `pureJsCrypto`.
 */
export const nodeNoiseCrypto: ICryptoInterface = {
  hashSHA256: nodeCrypto.hashSHA256,

  getHKDF(ck, ikm) {
    const prk = extract(sha256, ikm, ck);
    const okm = expand(sha256, prk, undefined, 96);
    return [okm.subarray(0, 32), okm.subarray(32, 64), okm.subarray(64, 96)];
  },

  generateX25519KeyPair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519', {
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    });
    return {
      publicKey: publicKey.subarray(SPKI_X25519_PREFIX.length),
      privateKey: privateKey.subarray(PKCS8_X25519_PREFIX.length),
    };
  },

  generateX25519KeyPairFromSeed(seed) {
    const privateKey = crypto.createPrivateKey({
      key: Buffer.concat([PKCS8_X25519_PREFIX, seed], PKCS8_X25519_PREFIX.byteLength + seed.byteLength),
      type: 'pkcs8',
      format: 'der',
    });
    const publicKey = crypto
      .createPublicKey(privateKey)
      .export({ type: 'spki', format: 'der' })
      .subarray(SPKI_X25519_PREFIX.length);
    return { publicKey, privateKey: seed };
  },

  generateX25519SharedKey(privateKey, publicKey) {
    return crypto.diffieHellman({
      publicKey: crypto.createPublicKey({
        key: concatPrefix(SPKI_X25519_PREFIX, publicKey),
        type: 'spki',
        format: 'der',
      }),
      privateKey: crypto.createPrivateKey({
        key: concatPrefix(PKCS8_X25519_PREFIX, privateKey),
        type: 'pkcs8',
        format: 'der',
      }),
    });
  },

  chaCha20Poly1305Encrypt: nodeCrypto.chaCha20Poly1305Encrypt,
  chaCha20Poly1305Decrypt: nodeCrypto.chaCha20Poly1305Decrypt,
};
