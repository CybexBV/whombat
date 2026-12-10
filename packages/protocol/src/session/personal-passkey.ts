/**
 * Your passkey (4.20, session minor 25; Whombat docs/decisions/one-passkey.md): one passkey of the person's own whose RP
 * ID is the own-address zone, so it opens every Whombat they own or joined, at every address and in the apps. Each box
 * checks it itself: the RP ID's hash, user verification, and an origin that is one of its own addresses or the apps'.
 * Its user handle is the owner handle (`wo1:`, owner-passkey.ts) and its list of Whombats is the owner-signed record
 * control keeps, with unsigned hints of where each Whombat answers.
 *
 * - `personalPasskey.begin` (enrolled; ephemeral): this session's nonce, the RP ID, the box's PeerId and current host,
 *   and the user's names for a new credential.
 * - `personalPasskey.register`: a new credential made on this box (`personalPasskeyRegisterChallenge`), with its record.
 * - `personalPasskey.record`: the touch of a link (`personalPasskeyLinkChallenge`), whose record the box asks control
 *   for, so the device can open the owner key and add this Whombat to the list.
 * - `personalPasskey.link`: an existing credential linked here with the same touch. One touch can link several
 *   Whombats: the challenge lists every (Whombat, nonce) pair and the device's PeerId.
 * - Signing in: `boxPasskey.enroll` on a box's page (its `begin` names `personalRpId`) and `enroll.passkey` in the apps
 *   take a passkey of this RP ID like any other, with `passkeyEnrollChallenge`.
 */
import { canonicalJson, sha256Bytes } from '@whombat/core/audit';
import { z } from 'zod';
import { base64urlEncode } from '../bytes.js';
import { OWN_ADDRESS_ZONES, OwnAddressHost, ownAddressLabelOf, ownAddressOrigin } from '../own-address.js';
import { PeerIdString } from './common.js';
import { OwnerPasskeyRecord } from './owner-passkey.js';
import {
  PASSKEY_ANDROID_ORIGINS,
  PASSKEYS_PER_ACCOUNT_MAX,
  PasskeyCredentialId,
  PasskeyName,
  PasskeyNonce,
  PasskeyRpId,
  WebAuthnAuthenticationResponse,
  WebAuthnRegistrationResponse,
} from './passkeys.js';

/** The RP ID of your passkey on own-address pages: the own-address zone (`whombat.app`). */
export const PERSONAL_PASSKEY_RP_ID = OWN_ADDRESS_ZONES.prod;

/** The unified web entry point origin and its native passkey RP ID (docs/decisions/unified-app.md). */
export const HOSTED_APP_ORIGIN = 'https://app.whombat.com';
export const HOSTED_APP_RP_ID = 'app.whombat.com';

/**
 * Both personal passkey RP IDs a Whombat accepts: `app.whombat.com` (preferred for the unified web & phone entry point,
 * works natively in every browser) and `whombat.app` (kept for existing passkeys and direct `<name>.whombat.app` pages).
 */
export const PERSONAL_PASSKEY_RP_IDS = [HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID] as const;

/** Whether `rpId` is one of the cross-Whombat personal passkey RP IDs (`app.whombat.com` or `whombat.app`). */
export function isPersonalPasskeyRpId(rpId: string | null | undefined): boolean {
  return rpId === HOSTED_APP_RP_ID || rpId === PERSONAL_PASSKEY_RP_ID;
}

/**
 * The origin the iPhone app's passkey answers carry for `whombat.app`: iOS writes `https://<RP ID>`.
 */
export const PERSONAL_PASSKEY_IOS_ORIGIN = `https://${PERSONAL_PASSKEY_RP_ID}`;

/** The apps' origins for your passkey under `whombat.app`: the Android release app's signing key, and the iPhone app's. */
export const PERSONAL_PASSKEY_APP_ORIGINS = [
  ...PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
] as const;

/** How long a personal passkey ceremony may wait for the person's touch (`timeout`). */
export const PERSONAL_PASSKEY_TIMEOUT_MS = 120_000;

/** At most this many Whombats are linked by one touch. */
export const PERSONAL_PASSKEY_LINK_MAX = 32;

/** At most this many hints of where a Whombat answers go with a list (as many as the list names). */
export const PERSONAL_PASSKEY_PLACES_MAX = 128;

/**
 * Your passkey's RP ID on a page at `host`, or null where it can't be used:
 * - `app.whombat.com` uses its own RP ID natively in every browser;
 * - a box's own address (`<name>.whombat.app`) uses `whombat.app`.
 * Tailscale names, addresses on the local network and development hosts have none.
 */
export function personalPasskeyRpIdFor(host: string | null | undefined): string | null {
  if (!host) return null;
  const lower = host.toLowerCase();
  if (lower === HOSTED_APP_RP_ID) return HOSTED_APP_RP_ID;
  return ownAddressLabelOf(lower) === null ? null : PERSONAL_PASSKEY_RP_ID;
}

/**
 * The origins a box accepts for your passkey: its own addresses (`hosts`: the current one and one it is leaving),
 * the unified web entry point (`https://app.whombat.com`), and the phone apps'. Never another box's address.
 */
export function personalPasskeyOrigins(
  hosts: readonly string[],
  extraOrigins: readonly string[] = [],
): string[] {
  return [
    ...new Set([
      ...hosts.map(ownAddressOrigin),
      HOSTED_APP_ORIGIN,
      ...PERSONAL_PASSKEY_APP_ORIGINS,
      ...extraOrigins,
    ]),
  ];
}

export const PERSONAL_PASSKEY_REGISTER_PURPOSE = 'whombat-personal-passkey-register/1';
export const PERSONAL_PASSKEY_LINK_PURPOSE = 'whombat-personal-passkey-link/1';

/**
 * The challenge of a new personal passkey made on a box: `SHA-256(utf8(canonicalJson({purpose, nonce, appliance,
 * endpoint})))`, `nonce` the box's from `personalPasskey.begin`, `appliance` its PeerId, `endpoint` the device's.
 * Throws on malformed input.
 */
export function personalPasskeyRegisterChallenge(input: {
  nonce: string;
  appliance: string;
  endpoint: string;
}): Uint8Array {
  return sha256Bytes(
    canonicalJson({
      purpose: PERSONAL_PASSKEY_REGISTER_PURPOSE,
      nonce: PasskeyNonce.parse(input.nonce),
      appliance: PeerIdString.parse(input.appliance),
      endpoint: PeerIdString.parse(input.endpoint),
    }),
  );
}

export function personalPasskeyRegisterChallengeBase64url(input: {
  nonce: string;
  appliance: string;
  endpoint: string;
}): string {
  return base64urlEncode(personalPasskeyRegisterChallenge(input));
}

/** How long control takes a link touch for the list after the box made its nonce (and remembers it was used). */
export const PERSONAL_PASSKEY_TOUCH_FRESH_MS = 10 * 60_000;

/**
 * A `personalPasskey.begin` nonce: PK-03's form (32 bytes, lowercase hex), its first 8 bytes the box's clock in
 * milliseconds (big-endian) and the other 24 random, so control can tell a fresh link touch from an old one replayed.
 */
export function personalPasskeyNonce(nowMs: number, random: Uint8Array): string {
  if (random.length < 24 || !Number.isSafeInteger(nowMs) || nowMs < 0)
    throw new Error('personalPasskeyNonce');
  const time = nowMs.toString(16).padStart(16, '0');
  let rest = '';
  for (const b of random.subarray(0, 24)) rest += b.toString(16).padStart(2, '0');
  return PasskeyNonce.parse(time + rest);
}

/** The time in a `personalPasskeyNonce` (ms), or null when it isn't one. */
export function personalPasskeyNonceTime(nonce: string): number | null {
  if (!PasskeyNonce.safeParse(nonce).success) return null;
  const ms = Number.parseInt(nonce.slice(0, 16), 16);
  return Number.isSafeInteger(ms) ? ms : null;
}

/** One Whombat a link touch is for: its PeerId and the nonce its session gave (`personalPasskey.begin`). */
export const PersonalPasskeyLinkItem = z.strictObject({ appliance: PeerIdString, nonce: PasskeyNonce });
export type PersonalPasskeyLinkItem = z.infer<typeof PersonalPasskeyLinkItem>;

/** 1…`PERSONAL_PASSKEY_LINK_MAX` items, each Whombat once. */
export const PersonalPasskeyLinkItems = z
  .array(PersonalPasskeyLinkItem)
  .min(1)
  .max(PERSONAL_PASSKEY_LINK_MAX)
  .refine((items) => new Set(items.map((i) => i.appliance)).size === items.length, 'a Whombat twice');

/**
 * The challenge of one touch that links your passkey on every Whombat in `items` (sorted by PeerId, so the order the
 * device sends them in doesn't matter) for the device `endpoint`: `SHA-256(utf8(canonicalJson({purpose, items,
 * endpoint})))`. Throws on malformed input.
 */
export function personalPasskeyLinkChallenge(input: {
  items: readonly PersonalPasskeyLinkItem[];
  endpoint: string;
}): Uint8Array {
  const items = PersonalPasskeyLinkItems.parse(input.items)
    .map((i) => ({ appliance: i.appliance, nonce: i.nonce }))
    .sort((a, b) => (a.appliance < b.appliance ? -1 : a.appliance > b.appliance ? 1 : 0));
  return sha256Bytes(
    canonicalJson({
      purpose: PERSONAL_PASSKEY_LINK_PURPOSE,
      items,
      endpoint: PeerIdString.parse(input.endpoint),
    }),
  );
}

export function personalPasskeyLinkChallengeBase64url(input: {
  items: readonly PersonalPasskeyLinkItem[];
  endpoint: string;
}): string {
  return base64urlEncode(personalPasskeyLinkChallenge(input));
}

/**
 * Where one Whombat of the list answers: its own address. A hint only: the device pins the PeerId from the signed list,
 * so a wrong host can only fail.
 */
export const PersonalPasskeyPlace = z.strictObject({ appliance: PeerIdString, host: OwnAddressHost });
export type PersonalPasskeyPlace = z.infer<typeof PersonalPasskeyPlace>;
export const PersonalPasskeyPlaces = z.array(PersonalPasskeyPlace).max(PERSONAL_PASSKEY_PLACES_MAX);
export type PersonalPasskeyPlaces = z.infer<typeof PersonalPasskeyPlaces>;

/**
 * The list and where its Whombats answer, as control keeps them. `homeBoxes`: which boxes of the list are Whombat Home
 * boxes (control knows each box's kind from its Link), so the apps open them as Home boxes; absent from an older control,
 * when the apps go by the Home boxes they know themselves.
 */
export const PersonalPasskeyList = z.object({
  record: OwnerPasskeyRecord,
  places: PersonalPasskeyPlaces,
  homeBoxes: z.array(PeerIdString).max(PERSONAL_PASSKEY_PLACES_MAX).optional(),
});
export type PersonalPasskeyList = z.infer<typeof PersonalPasskeyList>;

/* Session ops -------------------------------------------------------------------------------------------------- */

/**
 * `personalPasskey.begin` (enrolled, an owner's or a member's session; ephemeral): a nonce this session keeps for
 * `PASSKEY_REGISTER_BEGIN_TTL_S` (a new begin replaces it), the RP ID, this box's PeerId and current own address, the
 * names a new credential gets (`name`: the person's email where the box knows a real one, else their name) and the
 * caller's credential ids to exclude. `own_address_unavailable` without an own address.
 */
export const PersonalPasskeyBeginInput = z.strictObject({
  /** Optional preferred RP ID (`app.whombat.com` or `whombat.app`), used when connecting over the relay. */
  rpId: PasskeyRpId.optional(),
});
export const PersonalPasskeyBeginOutput = z.object({
  nonce: PasskeyNonce,
  rpId: PasskeyRpId,
  appliance: PeerIdString,
  host: OwnAddressHost,
  user: z.object({ name: z.string().min(1).max(254) }),
  excludeCredentialIds: z.array(PasskeyCredentialId).max(PASSKEYS_PER_ACCOUNT_MAX),
  timeoutMs: z.number().int().min(1_000).max(600_000),
});
export type PersonalPasskeyBeginOutput = z.infer<typeof PersonalPasskeyBeginOutput>;

/**
 * `personalPasskey.register` (enrolled): a new personal passkey made here. The box checks the registration (RP ID,
 * origin, user verification, `personalPasskeyRegisterChallenge` with this session's nonce, itself and the session's
 * PeerId) and the record: signed by its own user handle, naming this credential and its public key, and this Whombat.
 * Then it keeps the credential for the caller's account and gives control the record (with `places`, to which it adds
 * its own address). Consumes the begin. Answers a `PasskeySummary` with `rpId`. Refusals as `passkey.register`.
 */
export const PersonalPasskeyRegisterInput = z.strictObject({
  nonce: PasskeyNonce,
  response: WebAuthnRegistrationResponse,
  record: OwnerPasskeyRecord,
  name: PasskeyName,
  places: PersonalPasskeyPlaces.optional(),
});

/**
 * `personalPasskey.record` (enrolled): the record of the passkey the person just touched for a link, from control. The
 * box checks the challenge (`personalPasskeyLinkChallenge` over `items`, with this session's nonce for itself and the
 * session's PeerId) and passes the touch to control, which checks it against the record it keeps. Doesn't consume the
 * begin. `record` is null when control has none (`places` empty): the device then links with the record it holds, if
 * any. `unavailable` while Whombat Link doesn't run or control can't be reached.
 */
export const PersonalPasskeyRecordInput = z.strictObject({
  nonce: PasskeyNonce,
  items: PersonalPasskeyLinkItems,
  response: WebAuthnAuthenticationResponse,
});
export const PersonalPasskeyRecordOutput = z.object({
  record: OwnerPasskeyRecord.nullable(),
  places: PersonalPasskeyPlaces,
});
export type PersonalPasskeyRecordOutput = z.infer<typeof PersonalPasskeyRecordOutput>;

/**
 * `personalPasskey.link` (enrolled): an existing personal passkey linked to the caller's account here. The box checks
 * the assertion (RP ID, origin, user verification, `personalPasskeyLinkChallenge` over `items` with this session's
 * nonce for itself), that its user handle is the record's, that the record is signed, names this Whombat and verifies
 * the assertion with its public key. Keeps the credential (another account's is `passkey_invalid`), gives control the
 * record and its places, and answers a `PasskeySummary`. Consumes the begin.
 */
export const PersonalPasskeyLinkInput = z.strictObject({
  nonce: PasskeyNonce,
  items: PersonalPasskeyLinkItems,
  response: WebAuthnAuthenticationResponse,
  record: OwnerPasskeyRecord,
  name: PasskeyName,
  places: PersonalPasskeyPlaces.optional(),
});

/**
 * `personalPasskey.retireLegacy` (enrolled, owner only, minor 128): removes the caller's older passkeys on this
 * Whombat once `keepCredentialId` is live under `app.whombat.com` and, whenever backups are configured, has a
 * verified backup key envelope on this box. Refuses with `backup_not_verified` (409) if backups aren't verified yet,
 * and `passkey_invalid` if `keepCredentialId` is missing or not an `app.whombat.com` personal passkey.
 */
export const PersonalPasskeyRetireLegacyInput = z.strictObject({
  keepCredentialId: PasskeyCredentialId,
});
export type PersonalPasskeyRetireLegacyInput = z.infer<typeof PersonalPasskeyRetireLegacyInput>;

export const RetiredLegacyPasskey = z.object({
  id: PasskeyCredentialId,
  rpId: PasskeyRpId.nullable(),
  name: PasskeyName,
});
export type RetiredLegacyPasskey = z.infer<typeof RetiredLegacyPasskey>;

export const PersonalPasskeyRetireLegacyOutput = z.object({
  removed: z.array(RetiredLegacyPasskey).max(PASSKEYS_PER_ACCOUNT_MAX),
});
export type PersonalPasskeyRetireLegacyOutput = z.infer<typeof PersonalPasskeyRetireLegacyOutput>;

/* The zone's own address (OPK-12) ----------------------------------------------------------------------------- */

/** `https://whombat.app/.well-known/assetlinks.json`: the Android app may use your passkey. */
export const PERSONAL_PASSKEY_ASSET_LINKS = Object.freeze([
  Object.freeze({
    relation: Object.freeze(['delegate_permission/common.get_login_creds']),
    target: Object.freeze({
      namespace: 'android_app' as const,
      package_name: 'com.whombat.mobile',
      sha256_cert_fingerprints: Object.freeze([
        '85:C4:44:97:C5:F5:0E:D1:DF:5E:A9:35:C9:E5:45:4C:06:7B:9E:1B:18:79:21:AB:F2:EA:25:CB:8F:60:66:D3',
      ]),
    }),
  }),
]);

/** `https://whombat.app/.well-known/apple-app-site-association`: the iPhone app may use your passkey; no links. */
export const PERSONAL_PASSKEY_APPLE_ASSOCIATION = Object.freeze({
  webcredentials: Object.freeze({ apps: Object.freeze(['4R8P9MTF9T.com.whombat.mobile']) }),
});

/**
 * `https://whombat.app/.well-known/webauthn` (related origins): the account site may use your passkey, to open a
 * backup's kit (one-passkey.md OPK-11). Boxes never accept its touches (OPK-02).
 */
export const PERSONAL_PASSKEY_RELATED_ORIGINS = Object.freeze({
  origins: Object.freeze(['https://app.whombat.com']),
});
