/**
 * Lock verification and login sealing for bringing Whombat connections along to Whombat Home.
 *
 * A Home box creates one short-lived X25519 key pair per connection draft and signs the lock (box identity, family,
 * home-network address, certificate fingerprint, public key, expiry) with its own Ed25519 identity key. Whombat
 * verifies that signature and seals each login with HPKE base mode (X25519, HKDF-SHA256, AES-128-GCM), binding the
 * lock's full text as additional authenticated data so neither the app carrying the response nor another box or draft
 * can open it.
 *
 * Security properties and the facts they rely on:
 * - Confidentiality to one Home draft: every login is HPKE-sealed to the draft's one-time X25519 public key, whose
 *   private half stays in that Home box's memory.
 * - Box identity binding: every lock must carry a strict Ed25519 signature by the public key inside the ticket's Home
 *   box PeerId, and a valid non-low-order X25519 public key (checked before any service is contacted).
 * - Live target and certificate binding: for TLS families, Whombat connects directly to the lock's exact resolved
 *   address over a fresh non-resumed TLS socket (verifying the stored pin or public authority and hostname) and seals
 *   only when that socket's leaf certificate matches `lock.certificate` and the stored connection still has its
 *   original `callTarget`. For ESPHome, Whombat matches the device's live IPv4 and requires `lock.certificate === null`.
 * - Scope and least privilege: only the supported catalog kinds are read; Frigate creates a dedicated read-only viewer
 *   account rather than handing over Whombat's admin password.
 */
import { verifyEd25519Strict } from '@whombat/core/audit';
import { HpkeError, hpkeOpenBase, hpkeSealBase, hpkeSetupBaseS } from '@whombat/core/feedback/drop';
import {
  type ConnectionFamily,
  type ConnectionLock,
  connectionLockText,
  SEALED_LOGIN_INFO,
  SealedLogin,
  TypedLogin,
} from '@whombat/home-api/v2';
import {
  base64urlDecode,
  base64urlEncode,
  ed25519PublicKeyFromPeerId,
  utf8Decode,
  utf8Encode,
} from '@whombat/protocol';

const SEALED_INFO_BYTES = utf8Encode(SEALED_LOGIN_INFO);
/** Fixed non-secret 32-byte seed used solely to validate that a lock's X25519 key is not a low-order point. */
const LOCK_KEY_CHECK_IKM = new Uint8Array(32).fill(0x11);

/** Thrown when the lock's X25519 public key is malformed or rejected by X25519 (such as a low-order point). */
export class InvalidLockKeyError extends Error {
  constructor(message = 'invalid lock key') {
    super(message);
    this.name = 'InvalidLockKeyError';
  }
}

/** Decodes strict unpadded base64url of an exact byte length, or returns null. */
function decodeFixedBase64url(text: string, expectedLength: number): Uint8Array | null {
  try {
    const bytes = base64urlDecode(text);
    return bytes.length === expectedLength ? bytes : null;
  } catch {
    return null;
  }
}

export type VerifiedLock =
  | { ok: true; publicKey: Uint8Array; lockText: string }
  | { ok: false; problem: 'lock' };

/**
 * Checks every cryptographic and scope claim on a Home box's draft lock before any remote service is contacted:
 * 1. The lock belongs to the Home box the owner approved in `bring.begin`.
 * 2. The lock's family matches the connection being handed over.
 * 3. The lock has not expired at `now`.
 * 4. The Ed25519 signature over `connectionLockText` verifies strictly under the public key inside `lock.box`.
 * 5. The lock carries a valid 32-byte X25519 public key (rejecting all-zero and every low-order point, including
 *    points with the top bit set).
 */
export function verifyConnectionLock(
  lock: ConnectionLock,
  expected: { box: string; family: ConnectionFamily; now: Date },
): VerifiedLock {
  if (lock.box !== expected.box) return { ok: false, problem: 'lock' };
  if (lock.family !== expected.family) return { ok: false, problem: 'lock' };

  const untilMs = Date.parse(lock.until);
  if (!Number.isFinite(untilMs) || untilMs <= expected.now.getTime()) return { ok: false, problem: 'lock' };

  const boxPublicKey = ed25519PublicKeyFromPeerId(lock.box);
  if (!boxPublicKey) return { ok: false, problem: 'lock' };

  const signature = decodeFixedBase64url(lock.signature, 64);
  if (!signature) return { ok: false, problem: 'lock' };

  const publicKey = decodeFixedBase64url(lock.key, 32);
  if (!publicKey || publicKey.every((b) => b === 0)) return { ok: false, problem: 'lock' };

  // Validate the X25519 point up front using the same DH check HPKE uses, so low-order keys (with or without bit 255)
  // are rejected before any remote request or Frigate user creation runs.
  try {
    hpkeSetupBaseS(publicKey, SEALED_INFO_BYTES, LOCK_KEY_CHECK_IKM);
  } catch (err) {
    if (err instanceof HpkeError) return { ok: false, problem: 'lock' };
    throw err;
  }

  const lockText = connectionLockText(lock);
  if (!verifyEd25519Strict(signature, utf8Encode(lockText), boxPublicKey)) {
    return { ok: false, problem: 'lock' };
  }

  return { ok: true, publicKey, lockText };
}

/**
 * Pre-flight target check before contacting a service:
 * - The lock's address must be one of the connection's current resolved home-network IPv4 addresses.
 * - For non-TLS families (ESPHome nodes over TCP 6053), the lock must carry no certificate.
 * - For TLS families (UniFi Protect, Frigate), the lock must carry a certificate, and if Whombat pinned a certificate
 *   it must match that pin before any request goes out. The live TLS socket's actual leaf certificate is still checked
 *   again via `lockMatchesVerifiedTlsSocket` before anything is sealed.
 */
export function lockMatchesCurrentTarget(
  lock: Pick<ConnectionLock, 'address' | 'certificate'>,
  current: { addresses: readonly string[]; certificate: string | null; expectsTls: boolean },
): boolean {
  if (!current.addresses.includes(lock.address)) return false;
  if (!current.expectsTls) return lock.certificate === null;
  if (lock.certificate === null) return false;
  if (current.certificate !== null) return lock.certificate === current.certificate;
  return true;
}

/**
 * Post-handshake check for TLS families: the response must have come over a fresh TLS socket connected directly to
 * `lock.address` whose verified leaf certificate matches `lock.certificate` (and the stored pin when present).
 */
export function lockMatchesVerifiedTlsSocket(
  lock: Pick<ConnectionLock, 'address' | 'certificate'>,
  verified: {
    peerAddress: string | undefined;
    peerCertSha256: string | undefined;
    pinnedCertificate: string | null;
  },
): boolean {
  if (lock.certificate === null) return false;
  if (verified.peerAddress !== lock.address) return false;
  if (!verified.peerCertSha256) return false;
  if (verified.pinnedCertificate !== null && verified.peerCertSha256 !== verified.pinnedCertificate) {
    return false;
  }
  return verified.peerCertSha256 === lock.certificate;
}

/**
 * Seals one plain login to a verified draft lock using HPKE base mode (X25519, HKDF-SHA256, AES-128-GCM),
 * with `SEALED_LOGIN_INFO` as info and `connectionLockText` as additional authenticated data.
 * `ikmE` fixes the ephemeral key for deterministic test vectors only.
 */
export async function sealLoginForLock(
  lock: ConnectionLock,
  login: TypedLogin,
  ikmE?: Uint8Array,
): Promise<SealedLogin> {
  const parsedLogin = TypedLogin.parse(login);
  const publicKey = decodeFixedBase64url(lock.key, 32);
  if (!publicKey) throw new InvalidLockKeyError();
  const aad = utf8Encode(connectionLockText(lock));
  const plaintext = utf8Encode(JSON.stringify(parsedLogin));
  let enc: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    ({ enc, ciphertext } = await hpkeSealBase(publicKey, SEALED_INFO_BYTES, aad, plaintext, ikmE));
  } catch (err) {
    if (err instanceof HpkeError && err.code === 'invalid_key') throw new InvalidLockKeyError(err.message);
    throw err;
  }
  return SealedLogin.parse({
    kind: 'sealed',
    lock: lock.lock,
    enc: base64urlEncode(enc),
    sealed: base64urlEncode(ciphertext),
  });
}

/** Opens a sealed login with the lock's X25519 private key (used to test parity with the Home box). */
export async function openSealedLogin(
  lock: ConnectionLock,
  sealed: SealedLogin,
  lockPrivateKey: Uint8Array,
): Promise<TypedLogin> {
  if (sealed.lock !== lock.lock) throw new HpkeError('open_failed', 'lock id mismatch');
  const enc = decodeFixedBase64url(sealed.enc, 32);
  if (!enc) throw new HpkeError('open_failed', 'bad enc');
  const ciphertext = base64urlDecode(sealed.sealed);
  const aad = utf8Encode(connectionLockText(lock));
  const plaintext = await hpkeOpenBase(enc, lockPrivateKey, SEALED_INFO_BYTES, aad, ciphertext);
  return TypedLogin.parse(JSON.parse(utf8Decode(plaintext)));
}
