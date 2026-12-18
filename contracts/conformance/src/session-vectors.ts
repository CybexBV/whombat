/**
 * `vectors/session.json`: the session protocol's forward-compatibility cases (`session-cases.ts`) with the values
 * computed from them, the diagnostic bundles' digests, the pairing fingerprints and the passkey challenges.
 */
import { sha256Hex } from '@whombat/core/audit';
import {
  diagnosticBundleBytes,
  pairingFingerprint,
  passkeyEnrollChallengeBase64url,
  passkeyRegisterChallengeBase64url,
  passkeyRemoteHelpChallengeBase64url,
  passkeyUserHandleBase64url,
} from '@whombat/protocol';
import {
  DIAGNOSTIC_BUNDLES,
  PAIRING_FINGERPRINTS,
  PASSKEY_CHALLENGES,
  SESSION_VECTORS,
} from './session-cases.ts';

export function sessionVectors() {
  return {
    ...SESSION_VECTORS,
    diagnosticBundles: DIAGNOSTIC_BUNDLES.map((c) => ({
      ...c,
      ...(c.valid ? { sha256: sha256Hex(diagnosticBundleBytes(c.bundle)) } : {}),
    })),
    pairingFingerprints: PAIRING_FINGERPRINTS.map((peerId) => ({
      peerId,
      fingerprint: pairingFingerprint(peerId),
    })),
    passkeys: {
      userHandles: PASSKEY_CHALLENGES.userHandles.map((appliance) => ({
        appliance,
        userHandle: passkeyUserHandleBase64url(appliance),
      })),
      enroll: PASSKEY_CHALLENGES.enroll.map((c) => ({
        ...c,
        challenge: passkeyEnrollChallengeBase64url(c),
      })),
      register: PASSKEY_CHALLENGES.register.map((c) => ({
        ...c,
        challenge: passkeyRegisterChallengeBase64url(c),
      })),
      remoteHelp: PASSKEY_CHALLENGES.remoteHelp.map((c) => ({
        ...c,
        challenge: passkeyRemoteHelpChallengeBase64url(c),
      })),
    },
  };
}
