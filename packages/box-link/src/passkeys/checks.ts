/**
 * Pure WebAuthn passkey verification primitives shared between Whombat and Whombat Home, with no backup-key derivation
 * path and no database dependency. Every failed verification throws `PasskeyCheckError` carrying an internal reason for
 * server logs so callers can return a single refusal without leaking an oracle.
 */
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import {
  PASSKEY_ENROLL_FAILURES_PER_HOUR,
  PASSKEYS_PER_ACCOUNT_MAX,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
  type WebAuthnRequestOptions,
} from '@whombat/protocol/session';

/** Closed-set reason code for a WebAuthn passkey check failure (safe for structured logs). */
export type PasskeyCheckReason =
  | 'id_mismatch'
  | 'missing_user_handle'
  | 'user_handle_mismatch'
  | 'own_address_unavailable'
  | 'origin_mismatch'
  | 'rp_id_mismatch'
  | 'challenge_mismatch'
  | 'type_mismatch'
  | 'user_verification_failed'
  | 'user_presence_failed'
  | 'counter_replay'
  | 'signature_invalid'
  | 'attestation_invalid'
  | 'unsupported_algorithm'
  | 'record_invalid'
  | 'items_mismatch'
  | 'verification_failed';

/** Classifies a raw WebAuthn verification error into a stable, PII-free reason code. */
export function classifyWebAuthnError(err: unknown): PasskeyCheckReason {
  if (err instanceof PasskeyCheckError) return err.reason;
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  if (/unexpected .*origin|cross-origin|top origin/i.test(text)) return 'origin_mismatch';
  if (/unexpected rp id hash|\brp\s*id\b|\brpid\b/i.test(text)) return 'rp_id_mismatch';
  if (/unexpected .*challenge|challenge verifier/i.test(text)) return 'challenge_mismatch';
  if (/unexpected .*type/i.test(text)) return 'type_mismatch';
  if (/user verification/i.test(text)) return 'user_verification_failed';
  if (/user presence|user not present/i.test(text)) return 'user_presence_failed';
  if (/counter/i.test(text)) return 'counter_replay';
  if (/signature|not verified/i.test(text)) return 'signature_invalid';
  if (/attestation/i.test(text)) return 'attestation_invalid';
  if (/public key alg|pqc|unsupported .*alg/i.test(text)) return 'unsupported_algorithm';
  return 'verification_failed';
}

/** Thrown when a WebAuthn registration or assertion fails any check; the message is for logs, never an oracle. */
export class PasskeyCheckError extends Error {
  readonly reason: PasskeyCheckReason;

  constructor(message: string, reason: PasskeyCheckReason = 'verification_failed') {
    super(message);
    this.name = 'PasskeyCheckError';
    this.reason = reason;
  }
}

/** Encodes a raw byte challenge as unpadded base64url, or returns an already base64url string unchanged. */
export function normalizePasskeyChallenge(challenge: string | Uint8Array): string {
  return typeof challenge === 'string' ? challenge : Buffer.from(challenge).toString('base64url');
}

/**
 * Checks WebAuthn signature counter progression: authenticators that do not implement counters stay at 0; once a
 * counter is non-zero, every subsequent assertion must strictly advance it.
 */
export function passkeyCounterMoved(storedCounter: number, newCounter: number): boolean {
  return newCounter === 0 && storedCounter === 0 ? true : newCounter > storedCounter;
}

/** A stored credential's cryptographic fields needed to verify an assertion. */
export interface PasskeyCredentialRecord {
  readonly id: string;
  /** Raw COSE public key bytes, or base64url-encoded COSE public key. */
  readonly publicKey: Uint8Array | string;
  readonly counter: number;
  readonly transports?: readonly string[];
  readonly backupEligible?: boolean;
}

/** Verified output of a passkey registration (`webauthn.create`), with no backup-key derivation data. */
export interface VerifiedPasskeyRegistration {
  readonly credentialId: string;
  readonly publicKey: Uint8Array;
  readonly publicKeyBase64url: string;
  readonly counter: number;
  readonly transports: string[];
  readonly backupEligible: boolean;
  readonly backedUp: boolean;
  readonly rpId: string;
  readonly origin: string;
}

/** Verified output of a passkey assertion (`webauthn.get`), with no backup-key derivation data. */
export interface VerifiedPasskeyAssertion {
  readonly newCounter: number;
  readonly backupEligible: boolean;
  readonly backedUp: boolean;
  readonly synced: boolean;
  readonly rpId: string;
  readonly origin: string;
}

/**
 * Verifies a WebAuthn passkey registration (`navigator.credentials.create`) with user verification required, strict
 * `webauthn.create` type, matching credential ID, expected challenge, RP ID(s), and origin(s).
 */
export async function verifyPasskeyRegistration(input: {
  readonly response: WebAuthnRegistrationResponse;
  readonly expectedChallenge: string | Uint8Array;
  readonly expectedOrigin: string | readonly string[];
  readonly expectedRPID: string | readonly string[];
  readonly requireUserVerification?: boolean;
}): Promise<VerifiedPasskeyRegistration> {
  if (input.response.id !== input.response.rawId) {
    throw new PasskeyCheckError('id and rawId differ', 'id_mismatch');
  }
  const expectedOrigin =
    typeof input.expectedOrigin === 'string' ? input.expectedOrigin : [...input.expectedOrigin];
  const expectedRPID = typeof input.expectedRPID === 'string' ? input.expectedRPID : [...input.expectedRPID];
  if (Array.isArray(expectedOrigin) && expectedOrigin.length === 0) {
    throw new PasskeyCheckError('no allowed origins', 'own_address_unavailable');
  }
  let info: Awaited<ReturnType<typeof verifyRegistrationResponse>>['registrationInfo'];
  try {
    const verified = await verifyRegistrationResponse({
      response: input.response as RegistrationResponseJSON,
      expectedChallenge: normalizePasskeyChallenge(input.expectedChallenge),
      expectedOrigin,
      expectedRPID,
      expectedType: 'webauthn.create',
      requireUserVerification: input.requireUserVerification ?? true,
    });
    if (!verified.verified || verified.registrationInfo.credential.id !== input.response.id) {
      throw new PasskeyCheckError('not verified', 'verification_failed');
    }
    info = verified.registrationInfo;
  } catch (err) {
    if (err instanceof PasskeyCheckError) throw err;
    throw new PasskeyCheckError(`registration: ${String(err)}`, classifyWebAuthnError(err));
  }
  if (!info.rpID) {
    throw new PasskeyCheckError('missing rpId', 'rp_id_mismatch');
  }
  const publicKey = new Uint8Array(info.credential.publicKey);
  return {
    credentialId: info.credential.id,
    publicKey,
    publicKeyBase64url: Buffer.from(publicKey).toString('base64url'),
    counter: info.credential.counter,
    transports: [...(input.response.response.transports ?? info.credential.transports ?? [])],
    backupEligible: info.credentialDeviceType === 'multiDevice',
    backedUp: info.credentialBackedUp,
    rpId: info.rpID,
    origin: info.origin,
  };
}

/**
 * Verifies a WebAuthn passkey assertion (`navigator.credentials.get`) against a stored credential key with user
 * verification required, strict `webauthn.get` type, challenge, RP ID(s), origin(s), optional user handle check, and
 * monotonic signature counter check.
 */
export async function verifyPasskeyAssertion(input: {
  readonly response: WebAuthnAuthenticationResponse;
  readonly credential: PasskeyCredentialRecord;
  readonly expectedChallenge: string | Uint8Array | (() => string | Uint8Array);
  readonly expectedOrigin: string | readonly string[];
  readonly expectedRPID: string | readonly string[];
  /** When provided, requires `response.response.userHandle` to equal this exact value (or satisfy the predicate). */
  readonly checkUserHandle?: string | ((handle: string | undefined) => boolean);
  /** Optional extra check ensuring the verified `(rpId, origin)` pair is mutually allowed. */
  readonly checkRpOrigin?: (rpId: string, origin: string) => boolean;
  readonly requireUserVerification?: boolean;
}): Promise<VerifiedPasskeyAssertion> {
  if (input.response.id !== input.response.rawId || input.response.id !== input.credential.id) {
    throw new PasskeyCheckError('id and rawId differ', 'id_mismatch');
  }
  if (input.checkUserHandle !== undefined) {
    const handle = input.response.response.userHandle;
    const ok =
      typeof input.checkUserHandle === 'string'
        ? handle === input.checkUserHandle
        : input.checkUserHandle(handle);
    if (!ok) throw new PasskeyCheckError('another user handle', 'user_handle_mismatch');
  }
  const expectedOrigin =
    typeof input.expectedOrigin === 'string' ? input.expectedOrigin : [...input.expectedOrigin];
  const expectedRPID = typeof input.expectedRPID === 'string' ? input.expectedRPID : [...input.expectedRPID];
  if (Array.isArray(expectedOrigin) && expectedOrigin.length === 0) {
    throw new PasskeyCheckError('no allowed origins', 'own_address_unavailable');
  }
  const rawPublicKey =
    typeof input.credential.publicKey === 'string'
      ? new Uint8Array(Buffer.from(input.credential.publicKey, 'base64url'))
      : new Uint8Array(input.credential.publicKey);
  let info: Awaited<ReturnType<typeof verifyAuthenticationResponse>>['authenticationInfo'];
  try {
    const challenge =
      typeof input.expectedChallenge === 'function' ? input.expectedChallenge() : input.expectedChallenge;
    const result = await verifyAuthenticationResponse({
      response: input.response as AuthenticationResponseJSON,
      expectedChallenge: normalizePasskeyChallenge(challenge),
      expectedOrigin,
      expectedRPID,
      expectedType: 'webauthn.get',
      credential: {
        id: input.credential.id,
        publicKey: rawPublicKey,
        counter: input.credential.counter,
        ...(input.credential.transports ? { transports: [...input.credential.transports] as never } : {}),
      },
      requireUserVerification: input.requireUserVerification ?? true,
    });
    if (!result.verified) throw new PasskeyCheckError('not verified', 'signature_invalid');
    info = result.authenticationInfo;
  } catch (err) {
    if (err instanceof PasskeyCheckError) throw err;
    throw new PasskeyCheckError(`assertion: ${String(err)}`, classifyWebAuthnError(err));
  }
  if (!passkeyCounterMoved(input.credential.counter, info.newCounter)) {
    throw new PasskeyCheckError('counter did not advance', 'counter_replay');
  }
  if (input.checkRpOrigin && !input.checkRpOrigin(info.rpID, info.origin)) {
    throw new PasskeyCheckError('origin does not match rpId', 'origin_mismatch');
  }
  const backupEligible = info.credentialDeviceType === 'multiDevice';
  const backedUp = info.credentialBackedUp;
  return {
    newCounter: info.newCounter,
    backupEligible,
    backedUp,
    synced: Boolean(input.credential.backupEligible) || backupEligible || backedUp,
    rpId: info.rpID,
    origin: info.origin,
  };
}

/** Builds `WebAuthnRequestOptions` for a step-up confirmation ceremony. */
export function buildStepUpOptions(input: {
  readonly challenge: string;
  readonly rpId: string;
  readonly credentials: readonly { readonly id: string; readonly transports?: readonly string[] }[];
  readonly timeout: number;
}): WebAuthnRequestOptions | null {
  if (!input.credentials.length) return null;
  return {
    challenge: input.challenge,
    rpId: input.rpId,
    allowCredentials: input.credentials.slice(0, PASSKEYS_PER_ACCOUNT_MAX).map((c) => ({
      type: 'public-key' as const,
      id: c.id,
      ...(c.transports?.length ? { transports: c.transports.slice(0, 8) } : {}),
    })),
    userVerification: 'required',
    timeout: input.timeout,
  };
}

/** Per-peer sliding failure rate limiter for passkey sign-in attempts (in-memory, bounded). */
export class PasskeyFailureWindow {
  private readonly failures = new Map<string, number[]>();
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxPeers: number;
  private readonly now: () => number;

  constructor(
    options: {
      maxPerWindow?: number;
      windowMs?: number;
      maxPeers?: number;
      now?: () => number;
    } = {},
  ) {
    this.maxPerWindow = options.maxPerWindow ?? PASSKEY_ENROLL_FAILURES_PER_HOUR;
    this.windowMs = options.windowMs ?? 3_600_000;
    this.maxPeers = options.maxPeers ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  recent(peerId: string): number[] {
    const since = this.now() - this.windowMs;
    const recent = (this.failures.get(peerId) ?? []).filter((at) => at > since);
    if (recent.length) this.failures.set(peerId, recent);
    else this.failures.delete(peerId);
    return recent;
  }

  limited(peerId: string): boolean {
    return this.recent(peerId).length >= this.maxPerWindow;
  }

  record(peerId: string): void {
    const recent = this.recent(peerId);
    recent.push(this.now());
    if (this.failures.size > this.maxPeers) this.failures.clear();
    this.failures.set(peerId, recent);
  }
}
