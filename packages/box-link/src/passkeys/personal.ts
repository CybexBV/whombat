/**
 * Cross-box personal passkey verification checks (`app.whombat.com` and `whombat.app`): registration, linking,
 * assertion, owner-signed directory verification, and link-touch validation. Pure verification with no database or
 * backup-key derivation path.
 */
import {
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  PERSONAL_PASSKEY_RP_IDS,
  type PersonalPasskeyLinkItem,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  verifyOwnerPasskey,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
} from '@whombat/protocol/session';
import {
  PasskeyCheckError,
  type PasskeyCredentialRecord,
  type VerifiedPasskeyAssertion,
  type VerifiedPasskeyRegistration,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from './checks';
import { allPersonalPasskeyOrigins, personalPasskeyOriginsFor } from './origins';

const sameKey = (encoded: string, key: Uint8Array) =>
  Buffer.from(encoded, 'base64url').equals(Buffer.from(key));

/** Whether a passkey's RP ID is one of the cross-box personal passkey RP IDs (`app.whombat.com` or `whombat.app`). */
export function isPersonalPasskeyRecord(row: { readonly rpId: string | null | undefined }): boolean {
  return isPersonalPasskeyRpId(row.rpId);
}

/**
 * Verifies an owner-signed passkey directory record against its self-certifying owner handle, attested credential ID,
 * COSE public key, and target box PeerId. Throws `PasskeyCheckError` on any mismatch.
 */
export function verifyPersonalPasskeyRecord(input: {
  readonly record: OwnerPasskeyRecord;
  readonly expectedHandle: string;
  readonly credentialId: string;
  readonly publicKey?: Uint8Array;
  readonly appliancePeerId: string;
}): OwnerPasskeyRecord {
  const verified = verifyOwnerPasskey(input.record, input.expectedHandle);
  if (!verified) throw new PasskeyCheckError('not signed by its owner handle', 'record_invalid');
  if (verified.credentialId !== input.credentialId)
    throw new PasskeyCheckError('names another credential', 'record_invalid');
  if (input.publicKey && !sameKey(verified.publicKey, input.publicKey)) {
    throw new PasskeyCheckError('names another public key', 'record_invalid');
  }
  if (!verified.appliances.includes(input.appliancePeerId)) {
    throw new PasskeyCheckError('doesn’t name this Whombat', 'record_invalid');
  }
  return verified;
}

/** Verifies a personal passkey registration and its owner-signed list. */
export async function verifyPersonalPasskeyRegistration(input: {
  readonly response: WebAuthnRegistrationResponse;
  readonly record: OwnerPasskeyRecord;
  readonly nonce: string;
  readonly rpId: string;
  readonly appliancePeerId: string;
  readonly endpointPeerId: string;
  readonly hosts: readonly string[];
  readonly hostedOrigins?: readonly string[];
}): Promise<{ readonly registration: VerifiedPasskeyRegistration; readonly record: OwnerPasskeyRecord }> {
  const expectedOrigins = personalPasskeyOriginsFor({
    rpId: input.rpId,
    hosts: input.hosts,
    ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
  });
  if (!expectedOrigins.length) throw new PasskeyCheckError('no own address', 'own_address_unavailable');
  const registration = await verifyPasskeyRegistration({
    response: input.response,
    expectedChallenge: personalPasskeyRegisterChallengeBase64url({
      nonce: input.nonce,
      appliance: input.appliancePeerId,
      endpoint: input.endpointPeerId,
    }),
    expectedOrigin: expectedOrigins,
    expectedRPID: input.rpId,
  });
  if (!registration.rpId || registration.rpId !== input.rpId) {
    throw new PasskeyCheckError('missing or mismatched rpId', 'rp_id_mismatch');
  }
  const rpOrigins = personalPasskeyOriginsFor({
    rpId: registration.rpId,
    hosts: input.hosts,
    ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
  });
  if (!isPersonalPasskeyRpId(registration.rpId) || !rpOrigins.includes(registration.origin)) {
    throw new PasskeyCheckError('origin does not match rpId', 'origin_mismatch');
  }
  const record = verifyPersonalPasskeyRecord({
    record: input.record,
    expectedHandle: input.record.userHandle,
    credentialId: registration.credentialId,
    publicKey: registration.publicKey,
    appliancePeerId: input.appliancePeerId,
  });
  return { registration, record };
}

/** Verifies an assertion made with a personal passkey (`app.whombat.com` or `whombat.app`). */
export async function verifyPersonalPasskeyAssertion(input: {
  readonly response: WebAuthnAuthenticationResponse;
  readonly credential: PasskeyCredentialRecord & {
    readonly rpId: string | null;
    readonly userHandle: string | null;
    readonly ownerHandle: string | null;
  };
  readonly challenge: string | Uint8Array | (() => string | Uint8Array);
  readonly hosts: readonly string[];
  readonly hostedOrigins?: readonly string[];
  readonly appsOnly?: boolean;
  readonly allowHostedAppOrigin?: boolean;
}): Promise<VerifiedPasskeyAssertion> {
  if (!isPersonalPasskeyRpId(input.credential.rpId) || !input.credential.rpId) {
    throw new PasskeyCheckError('not your passkey here', 'rp_id_mismatch');
  }
  const rpId = input.credential.rpId;
  const origins = personalPasskeyOriginsFor({
    rpId,
    hosts: input.hosts,
    ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
    appsOnly: input.appsOnly === true,
    allowHostedAppOrigin: input.allowHostedAppOrigin === true,
  });
  if (!origins.length) throw new PasskeyCheckError('no own address', 'own_address_unavailable');
  return verifyPasskeyAssertion({
    response: input.response,
    credential: input.credential,
    expectedChallenge: input.challenge,
    expectedOrigin: origins,
    expectedRPID: rpId,
    checkUserHandle: (handle) =>
      Boolean(
        handle &&
          input.credential.userHandle &&
          handle === input.credential.userHandle &&
          input.credential.ownerHandle === input.credential.userHandle,
      ),
  });
}

/** Checks that a `personalPasskey.record` touch matches this box's link challenge and allowed origins. */
export function isPersonalPasskeyLinkTouch(input: {
  readonly items: readonly PersonalPasskeyLinkItem[];
  readonly endpointPeerId: string;
  readonly response: WebAuthnAuthenticationResponse;
  readonly hosts: readonly string[];
  readonly hostedOrigins?: readonly string[];
}): boolean {
  try {
    if (input.response.id !== input.response.rawId) return false;
    const origins = allPersonalPasskeyOrigins(input.hosts, input.hostedOrigins);
    const client = JSON.parse(
      Buffer.from(input.response.response.clientDataJSON, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    return (
      client.type === 'webauthn.get' &&
      client.challenge ===
        personalPasskeyLinkChallengeBase64url({ items: input.items, endpoint: input.endpointPeerId }) &&
      typeof client.origin === 'string' &&
      origins.includes(client.origin)
    );
  } catch {
    return false;
  }
}

/** Verifies a personal passkey link assertion (`personalPasskey.link`) across both personal RP IDs. */
export async function verifyPersonalPasskeyLink(input: {
  readonly response: WebAuthnAuthenticationResponse;
  readonly record: OwnerPasskeyRecord;
  readonly items: readonly PersonalPasskeyLinkItem[];
  readonly nonce: string;
  readonly appliancePeerId: string;
  readonly endpointPeerId: string;
  readonly knownCounter?: number;
  readonly hosts: readonly string[];
  readonly hostedOrigins?: readonly string[];
}): Promise<{ readonly assertion: VerifiedPasskeyAssertion; readonly record: OwnerPasskeyRecord }> {
  const origins = allPersonalPasskeyOrigins(input.hosts, input.hostedOrigins);
  if (!origins.length) throw new PasskeyCheckError('no own address', 'own_address_unavailable');
  const namesThisBox = input.items.some(
    (i) => i.appliance === input.appliancePeerId && i.nonce === input.nonce,
  );
  if (!namesThisBox) throw new PasskeyCheckError('items do not name this box', 'items_mismatch');
  const handle = input.response.response.userHandle;
  if (!handle) throw new PasskeyCheckError('no user handle', 'missing_user_handle');
  if (input.response.id !== input.response.rawId)
    throw new PasskeyCheckError('id and rawId differ', 'id_mismatch');
  const record = verifyPersonalPasskeyRecord({
    record: input.record,
    expectedHandle: handle,
    credentialId: input.response.id,
    appliancePeerId: input.appliancePeerId,
  });
  const assertion = await verifyPasskeyAssertion({
    response: input.response,
    credential: {
      id: record.credentialId,
      publicKey: record.publicKey,
      counter: input.knownCounter ?? 0,
    },
    expectedChallenge: personalPasskeyLinkChallengeBase64url({
      items: input.items,
      endpoint: input.endpointPeerId,
    }),
    expectedOrigin: origins,
    expectedRPID: [...PERSONAL_PASSKEY_RP_IDS],
    checkRpOrigin: (rpId, origin) =>
      isPersonalPasskeyRpId(rpId) &&
      personalPasskeyOriginsFor({
        rpId,
        hosts: input.hosts,
        ...(input.hostedOrigins ? { hostedOrigins: input.hostedOrigins } : {}),
      }).includes(origin),
  });
  return { assertion, record };
}
