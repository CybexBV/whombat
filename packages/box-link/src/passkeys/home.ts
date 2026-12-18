/**
 * Home box passkey verification (`me.passkey.add` and `app_hello.passkey`), using the same WebAuthn verifier as
 * Whombat without any backup-key derivation path (Home box backups are sealed with its recovery code instead of a
 * passkey PRF backup key).
 */
import {
  isPersonalPasskeyRpId,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
} from '@whombat/protocol/session';
import {
  PasskeyCheckError,
  type VerifiedPasskeyAssertion,
  type VerifiedPasskeyRegistration,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from './checks';
import { homePasskeyOrigins } from './origins';

/** A passkey stored on a Home box (matches `@whombat/home-people`'s `PasskeyKey` shape). */
export interface HomeStoredPasskey {
  readonly credentialId: string;
  readonly rpId: string;
  /** Base64url-encoded COSE public key, or raw COSE bytes. */
  readonly publicKey: string | Uint8Array;
  readonly signCount: number;
  readonly transports?: readonly string[];
  readonly backupEligible?: boolean;
}

/**
 * Verifies a WebAuthn passkey registration for a Home box (`me.passkey.add`), accepting `app.whombat.com` and
 * `whombat.app` with their strictly matching origins and user verification. Returns the credential fields to store,
 * with no backup-key derivation path.
 */
export async function verifyHomePasskeyRegistration(input: {
  readonly response: WebAuthnRegistrationResponse;
  readonly expectedChallenge: string | Uint8Array;
  readonly rpId: string;
  readonly ownHosts?: readonly string[];
  readonly hostedOrigins?: readonly string[];
  readonly appsOnly?: boolean;
  readonly requireUserVerification?: boolean;
}): Promise<VerifiedPasskeyRegistration> {
  if (!isPersonalPasskeyRpId(input.rpId)) {
    throw new PasskeyCheckError('unsupported rpId for home box', 'rp_id_mismatch');
  }
  const origins = homePasskeyOrigins({
    rpId: input.rpId,
    ...(input.ownHosts ? { ownHosts: input.ownHosts } : {}),
    ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
    ...(input.appsOnly !== undefined ? { appsOnly: input.appsOnly } : {}),
  });
  return verifyPasskeyRegistration({
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: origins,
    expectedRPID: input.rpId,
    ...(input.requireUserVerification !== undefined
      ? { requireUserVerification: input.requireUserVerification }
      : {}),
  });
}

/**
 * Verifies a WebAuthn passkey assertion for a Home box (`app_hello.passkey`) against a stored passkey record and the
 * session challenge (e.g. `homePasskeyChallenge`), enforcing RP ID, origin pairing, user verification, optional user
 * handle matching, and monotonic counter progression. No backup-key derivation path is involved.
 */
export async function verifyHomePasskeyAssertion(input: {
  readonly response: WebAuthnAuthenticationResponse;
  readonly stored: HomeStoredPasskey;
  readonly expectedChallenge: string | Uint8Array;
  /** When set (e.g. the person's `passkeyUser` handle), requires the authenticator's `userHandle` to match it. */
  readonly expectedUserHandle?: string;
  readonly ownHosts?: readonly string[];
  readonly hostedOrigins?: readonly string[];
  readonly appsOnly?: boolean;
  readonly requireUserVerification?: boolean;
}): Promise<VerifiedPasskeyAssertion> {
  if (!isPersonalPasskeyRpId(input.stored.rpId)) {
    throw new PasskeyCheckError('unsupported rpId for home box', 'rp_id_mismatch');
  }
  const origins = homePasskeyOrigins({
    rpId: input.stored.rpId,
    ...(input.ownHosts ? { ownHosts: input.ownHosts } : {}),
    ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
    ...(input.appsOnly !== undefined ? { appsOnly: input.appsOnly } : {}),
  });
  return verifyPasskeyAssertion({
    response: input.response,
    credential: {
      id: input.stored.credentialId,
      publicKey: input.stored.publicKey,
      counter: input.stored.signCount,
      ...(input.stored.transports ? { transports: input.stored.transports } : {}),
      ...(input.stored.backupEligible !== undefined ? { backupEligible: input.stored.backupEligible } : {}),
    },
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: origins,
    expectedRPID: input.stored.rpId,
    ...(input.expectedUserHandle !== undefined ? { checkUserHandle: input.expectedUserHandle } : {}),
    ...(input.requireUserVerification !== undefined
      ? { requireUserVerification: input.requireUserVerification }
      : {}),
  });
}
