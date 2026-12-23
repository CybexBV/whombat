/**
 * Lock verification and login sealing for bringing Whombat connections along to Whombat Home.
 *
 * A Home box creates one short-lived X25519 key pair per connection draft and signs the lock (box identity, family,
 * home-network address, certificate fingerprint, public key, expiry) with its own Ed25519 identity key. Whombat
 * verifies that signature and seals each login with HPKE base mode (X25519, HKDF-SHA256, AES-128-GCM), binding the
 * lock's full text as additional authenticated data so neither the app carrying the response nor another box or draft
 * can open it.
 *
 * What an attacker with a stolen session can and cannot do:
 * - They cannot read any handed-over login: every login is sealed to the Home box's one-time X25519 key, whose private
 *   half never leaves that box's memory.
 * - They cannot forge a lock with their own X25519 key for the owner's Home box: every lock must carry a valid Ed25519
 *   signature from the public key embedded inside the ticket's Home box PeerId.
 * - They cannot redirect a login to a rogue server or man-in-the-middle address or certificate on the home network:
 *   Whombat verifies the connection's live address, fixed port and pinned certificate right before sealing, and binds
 *   them into both the signature check and the HPKE additional data.
 * - They cannot obtain any sealed login without a passkey touch — not even if the owner has no passkey on this Whombat,
 *   connects over plain HTTP, sends a made-up browser Origin, or only has a passkey under another relying party
 *   (`bring.begin` answers `passkey_required` and makes no ticket). The touch signs the exact ticket, caller session
 *   endpoint, Home box PeerId and connection list.
 * - They cannot extract logins for any other connection kind on the Whombat, nor Whombat's own Frigate admin password
 *   (Frigate only creates a separate read-only viewer account).
 * - What a stolen enrolled session can still do today: read `bring.candidates` (names, models, home-network IPv4
 *   addresses and pinned certificates of the six Home-compatible kinds, never any secret), and register a new passkey
 *   of its own via `passkey.register` or `personalPasskey.register` (which today accept any enrolled session with a
 *   fresh session nonce and valid WebAuthn creation response without requiring a touch from an existing passkey,
 *   recording a signed `passkey.registered` appliance event) and then touch that passkey for a box of its own.
 */
import { verifyEd25519Strict } from '@whombat/core/audit';
import { HpkeError, hpkeOpenBase, hpkeSealBase } from '@whombat/core/feedback/drop';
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
 * Checks every cryptographic and scope claim on a Home box's draft lock:
 * 1. The lock belongs to the Home box the owner approved in `bring.begin`.
 * 2. The lock's family matches the connection being handed over.
 * 3. The lock has not expired at `now`.
 * 4. The Ed25519 signature over `connectionLockText` verifies strictly under the public key inside `lock.box`.
 * 5. The lock carries a 32-byte X25519 public key.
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

  const lockText = connectionLockText(lock);
  if (!verifyEd25519Strict(signature, utf8Encode(lockText), boxPublicKey)) {
    return { ok: false, problem: 'lock' };
  }

  return { ok: true, publicKey, lockText };
}

/**
 * Checks that a lock's address and certificate match what the connection uses right now.
 * - The lock's address must be one of the connection's current resolved home-network IPv4 addresses.
 * - For non-TLS families (ESPHome nodes over TCP 6053), the lock must carry no certificate.
 * - For TLS families (UniFi Protect, Frigate), a pinned certificate on the Whombat must match exactly;
 *   when the Whombat pinned none because a public authority signed it, the lock must still carry a certificate
 *   (refusing any plain-HTTP downgrade) and the Home box's own certificate check stands.
 */
export function lockMatchesCurrentTarget(
  lock: Pick<ConnectionLock, 'address' | 'certificate'>,
  current: { addresses: readonly string[]; certificate: string | null; expectsTls: boolean },
): boolean {
  if (!current.addresses.includes(lock.address)) return false;
  if (!current.expectsTls) return lock.certificate === null;
  if (current.certificate !== null) return lock.certificate === current.certificate;
  return lock.certificate !== null;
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
