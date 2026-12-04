// Noise_NNpsk0_25519_ChaChaPoly_SHA256 handshake and transport cipher using Node's built-in `node:crypto`.
// Follows the Noise Protocol Framework Revision 34 and ESPHome's NoiseAPIInit prologue specification.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
} from 'node:crypto';

export const NOISE_PROTOCOL_NAME = 'Noise_NNpsk0_25519_ChaChaPoly_SHA256';
export const ESPHOME_NOISE_PROLOGUE = new Uint8Array(Buffer.from('NoiseAPIInit\x00\x00', 'ascii'));

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_NONCE = 0xffffffffffffffffn;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

/** Well-known 32-byte all-zeros Noise PSK used by unprovisioned ESPHome nodes (`api_provisioning=zero-psk`). */
export const ZERO_NOISE_PSK = Buffer.alloc(KEY_LENGTH, 0).toString('base64');

// RFC 8410 DER prefixes for raw 32-byte X25519 keys.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export interface X25519KeyPair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

export class NoiseError extends Error {
  readonly reason: 'invalid_key' | 'mac_failure' | 'bad_message' | 'nonce_overflow' | 'bad_state';

  constructor(
    reason: 'invalid_key' | 'mac_failure' | 'bad_message' | 'nonce_overflow' | 'bad_state',
    message: string,
  ) {
    super(message);
    this.reason = reason;
    this.name = 'NoiseError';
  }
}

/** Validates and decodes an ESPHome 32-byte base64 pre-shared encryption key. */
export function decodeNoisePsk(base64Key: string): Uint8Array | null {
  const trimmed = base64Key.trim();
  if (!trimmed || !BASE64_RE.test(trimmed)) return null;
  const raw = Buffer.from(trimmed, 'base64');
  if (raw.length !== KEY_LENGTH) return null;
  return new Uint8Array(raw);
}

export function isValidNoisePsk(base64Key: string): boolean {
  return decodeNoisePsk(base64Key) !== null;
}

/** True when `base64Key` decodes to the 32-byte all-zeros provisioning PSK. */
export function isZeroNoisePsk(base64Key: string): boolean {
  const bytes = decodeNoisePsk(base64Key);
  if (!bytes) return false;
  for (const byte of bytes) {
    if (byte !== 0) return false;
  }
  return true;
}

export function generateX25519KeyPair(): X25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  return {
    publicKey: new Uint8Array(spki.subarray(spki.length - KEY_LENGTH)),
    privateKey: new Uint8Array(pkcs8.subarray(pkcs8.length - KEY_LENGTH)),
  };
}

function x25519Dh(privateKeyRaw: Uint8Array, publicKeyRaw: Uint8Array): Uint8Array {
  if (privateKeyRaw.length !== KEY_LENGTH || publicKeyRaw.length !== KEY_LENGTH) {
    throw new NoiseError('bad_message', 'X25519 keys must be 32 bytes');
  }
  const priv = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, privateKeyRaw]),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, publicKeyRaw]),
    format: 'der',
    type: 'spki',
  });
  const secret = diffieHellman({ privateKey: priv, publicKey: pub });
  // Reject all-zero shared secrets from low-order Curve25519 points.
  let nonZero = 0;
  for (const byte of secret) {
    nonZero |= byte;
  }
  if (nonZero === 0) {
    throw new NoiseError('mac_failure', 'Rejected low-order X25519 public key');
  }
  return new Uint8Array(secret);
}

function sha256(...parts: readonly Uint8Array[]): Uint8Array {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(part);
  }
  return new Uint8Array(hash.digest());
}

function hmacSha256(key: Uint8Array, ...parts: readonly Uint8Array[]): Uint8Array {
  const hmac = createHmac('sha256', key);
  for (const part of parts) {
    hmac.update(part);
  }
  return new Uint8Array(hmac.digest());
}

function hkdf2(chainingKey: Uint8Array, ikm: Uint8Array): [Uint8Array, Uint8Array] {
  const tempKey = hmacSha256(chainingKey, ikm);
  const out1 = hmacSha256(tempKey, new Uint8Array([0x01]));
  const out2 = hmacSha256(tempKey, out1, new Uint8Array([0x02]));
  return [out1, out2];
}

function hkdf3(chainingKey: Uint8Array, ikm: Uint8Array): [Uint8Array, Uint8Array, Uint8Array] {
  const tempKey = hmacSha256(chainingKey, ikm);
  const out1 = hmacSha256(tempKey, new Uint8Array([0x01]));
  const out2 = hmacSha256(tempKey, out1, new Uint8Array([0x02]));
  const out3 = hmacSha256(tempKey, out2, new Uint8Array([0x03]));
  return [out1, out2, out3];
}

function buildNonce(n: bigint): Uint8Array {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, n, true);
  return nonce;
}

export class NoiseCipherState {
  private key: Uint8Array | null = null;
  private nonce = 0n;

  constructor(key?: Uint8Array) {
    if (key) {
      this.initializeKey(key);
    }
  }

  get hasKey(): boolean {
    return this.key !== null;
  }

  initializeKey(key: Uint8Array): void {
    if (key.length !== KEY_LENGTH) {
      throw new NoiseError('invalid_key', 'Cipher key must be 32 bytes');
    }
    this.key = new Uint8Array(key);
    this.nonce = 0n;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (!this.key) return new Uint8Array(plaintext);
    if (this.nonce >= MAX_NONCE) {
      throw new NoiseError('nonce_overflow', 'Noise cipher nonce exhausted');
    }
    const cipher = createCipheriv('chacha20-poly1305', this.key, buildNonce(this.nonce), {
      authTagLength: AUTH_TAG_LENGTH,
    });
    cipher.setAAD(ad, { plaintextLength: plaintext.length });
    const ct = cipher.update(plaintext);
    const fin = cipher.final();
    const tag = cipher.getAuthTag();
    this.nonce += 1n;
    const out = new Uint8Array(ct.length + fin.length + tag.length);
    out.set(ct, 0);
    out.set(fin, ct.length);
    out.set(tag, ct.length + fin.length);
    return out;
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (!this.key) return new Uint8Array(ciphertext);
    if (this.nonce >= MAX_NONCE) {
      throw new NoiseError('nonce_overflow', 'Noise cipher nonce exhausted');
    }
    if (ciphertext.length < AUTH_TAG_LENGTH) {
      throw new NoiseError('mac_failure', 'Ciphertext shorter than authentication tag');
    }
    const body = ciphertext.subarray(0, ciphertext.length - AUTH_TAG_LENGTH);
    const tag = ciphertext.subarray(ciphertext.length - AUTH_TAG_LENGTH);
    const decipher = createDecipheriv('chacha20-poly1305', this.key, buildNonce(this.nonce), {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAAD(ad, { plaintextLength: body.length });
    decipher.setAuthTag(tag);
    try {
      const pt = decipher.update(body);
      const fin = decipher.final();
      this.nonce += 1n;
      const out = new Uint8Array(pt.length + fin.length);
      out.set(pt, 0);
      out.set(fin, pt.length);
      return out;
    } catch {
      // Per Noise spec, nonce must not advance when authentication fails.
      throw new NoiseError('mac_failure', 'Noise MAC verification failed');
    }
  }
}

class NoiseSymmetricState {
  private readonly cipher = new NoiseCipherState();
  private ck: Uint8Array;
  private h: Uint8Array;

  constructor(protocolName: string) {
    const nameBytes = new Uint8Array(Buffer.from(protocolName, 'ascii'));
    if (nameBytes.length <= 32) {
      const padded = new Uint8Array(32);
      padded.set(nameBytes);
      this.h = padded;
    } else {
      this.h = sha256(nameBytes);
    }
    this.ck = new Uint8Array(this.h);
  }

  mixHash(data: Uint8Array): void {
    this.h = sha256(this.h, data);
  }

  mixKey(ikm: Uint8Array): void {
    const [nextCk, tempK] = hkdf2(this.ck, ikm);
    this.ck = nextCk;
    this.cipher.initializeKey(tempK);
  }

  mixKeyAndHash(ikm: Uint8Array): void {
    const [nextCk, tempH, tempK] = hkdf3(this.ck, ikm);
    this.ck = nextCk;
    this.mixHash(tempH);
    this.cipher.initializeKey(tempK);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ct = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ct);
    return ct;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const pt = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return pt;
  }

  split(): [NoiseCipherState, NoiseCipherState] {
    const [k1, k2] = hkdf2(this.ck, new Uint8Array(0));
    return [new NoiseCipherState(k1), new NoiseCipherState(k2)];
  }
}

export interface NoiseSessionCiphers {
  encryptor: NoiseCipherState;
  decryptor: NoiseCipherState;
}

/** Client-side Noise_NNpsk0_25519_ChaChaPoly_SHA256 initiator for ESPHome native API connections. */
export class NoiseInitiator {
  private readonly symmetric: NoiseSymmetricState;
  private readonly psk: Uint8Array;
  private readonly ephemeralFactory: () => X25519KeyPair;
  private localEphemeral: X25519KeyPair | null = null;
  private step: 'write1' | 'read2' | 'done' = 'write1';

  constructor(
    psk: Uint8Array,
    prologue: Uint8Array = ESPHOME_NOISE_PROLOGUE,
    ephemeralFactory: () => X25519KeyPair = generateX25519KeyPair,
  ) {
    if (psk.length !== KEY_LENGTH) {
      throw new NoiseError('invalid_key', 'Pre-shared key must be 32 bytes');
    }
    this.psk = new Uint8Array(psk);
    this.ephemeralFactory = ephemeralFactory;
    this.symmetric = new NoiseSymmetricState(NOISE_PROTOCOL_NAME);
    this.symmetric.mixHash(prologue);
  }

  /** Produces handshake message 1 (`-> psk, e`). */
  writeMessage1(payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    if (this.step !== 'write1') {
      throw new NoiseError('bad_state', 'Handshake message 1 already written');
    }
    this.symmetric.mixKeyAndHash(this.psk);
    const e = this.ephemeralFactory();
    this.localEphemeral = e;
    this.symmetric.mixHash(e.publicKey);
    // PSK handshakes mix the ephemeral public key into the chaining key too.
    this.symmetric.mixKey(e.publicKey);
    const encPayload = this.symmetric.encryptAndHash(payload);
    this.step = 'read2';
    const out = new Uint8Array(e.publicKey.length + encPayload.length);
    out.set(e.publicKey, 0);
    out.set(encPayload, e.publicKey.length);
    return out;
  }

  /** Consumes handshake message 2 (`<- e, ee`) and returns its decrypted payload. */
  readMessage2(message: Uint8Array): Uint8Array {
    if (this.step !== 'read2' || !this.localEphemeral) {
      throw new NoiseError('bad_state', 'Not expecting handshake message 2');
    }
    if (message.length < KEY_LENGTH + AUTH_TAG_LENGTH) {
      throw new NoiseError('bad_message', 'Handshake message 2 too short');
    }
    const remoteEphemeral = message.subarray(0, KEY_LENGTH);
    const ciphertext = message.subarray(KEY_LENGTH);
    this.symmetric.mixHash(remoteEphemeral);
    this.symmetric.mixKey(remoteEphemeral);
    const shared = x25519Dh(this.localEphemeral.privateKey, remoteEphemeral);
    this.symmetric.mixKey(shared);
    const payload = this.symmetric.decryptAndHash(ciphertext);
    this.step = 'done';
    return payload;
  }

  split(): NoiseSessionCiphers {
    if (this.step !== 'done') {
      throw new NoiseError('bad_state', 'Cannot split before handshake completes');
    }
    const [encryptor, decryptor] = this.symmetric.split();
    return { encryptor, decryptor };
  }
}

/** Server-side Noise_NNpsk0_25519_ChaChaPoly_SHA256 responder (used for tests and verification). */
export class NoiseResponder {
  private readonly symmetric: NoiseSymmetricState;
  private readonly psk: Uint8Array;
  private readonly ephemeralFactory: () => X25519KeyPair;
  private remoteEphemeral: Uint8Array | null = null;
  private step: 'read1' | 'write2' | 'done' = 'read1';

  constructor(
    psk: Uint8Array,
    prologue: Uint8Array = ESPHOME_NOISE_PROLOGUE,
    ephemeralFactory: () => X25519KeyPair = generateX25519KeyPair,
  ) {
    if (psk.length !== KEY_LENGTH) {
      throw new NoiseError('invalid_key', 'Pre-shared key must be 32 bytes');
    }
    this.psk = new Uint8Array(psk);
    this.ephemeralFactory = ephemeralFactory;
    this.symmetric = new NoiseSymmetricState(NOISE_PROTOCOL_NAME);
    this.symmetric.mixHash(prologue);
  }

  readMessage1(message: Uint8Array): Uint8Array {
    if (this.step !== 'read1') {
      throw new NoiseError('bad_state', 'Not expecting handshake message 1');
    }
    if (message.length < KEY_LENGTH + AUTH_TAG_LENGTH) {
      throw new NoiseError('bad_message', 'Handshake message 1 too short');
    }
    this.symmetric.mixKeyAndHash(this.psk);
    const re = message.subarray(0, KEY_LENGTH);
    const ciphertext = message.subarray(KEY_LENGTH);
    this.remoteEphemeral = new Uint8Array(re);
    this.symmetric.mixHash(re);
    this.symmetric.mixKey(re);
    const payload = this.symmetric.decryptAndHash(ciphertext);
    this.step = 'write2';
    return payload;
  }

  writeMessage2(payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    if (this.step !== 'write2' || !this.remoteEphemeral) {
      throw new NoiseError('bad_state', 'Not ready for handshake message 2');
    }
    const e = this.ephemeralFactory();
    this.symmetric.mixHash(e.publicKey);
    this.symmetric.mixKey(e.publicKey);
    const shared = x25519Dh(e.privateKey, this.remoteEphemeral);
    this.symmetric.mixKey(shared);
    const encPayload = this.symmetric.encryptAndHash(payload);
    this.step = 'done';
    const out = new Uint8Array(e.publicKey.length + encPayload.length);
    out.set(e.publicKey, 0);
    out.set(encPayload, e.publicKey.length);
    return out;
  }

  split(): NoiseSessionCiphers {
    if (this.step !== 'done') {
      throw new NoiseError('bad_state', 'Cannot split before handshake completes');
    }
    const [decryptor, encryptor] = this.symmetric.split();
    return { encryptor, decryptor };
  }
}
