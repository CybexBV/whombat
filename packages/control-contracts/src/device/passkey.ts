/**
 * Your passkey's list through a box (4.19; Whombat docs/decisions/one-passkey.md OPK-06, OPK-07): the page at a box's
 * own address has no account session, so the box carries the owner-signed list of the passkey to control and fetches
 * it back. The list and the touch travel as base64url JSON (`PasskeyListPayload`, `PasskeyTouchPayload`), checked on
 * both ends with the protocol's shapes (`PersonalPasskeyList`, `WebAuthnAuthenticationResponse`), so the manager
 * forwards them without reading them. Cross-language.
 */
import { z } from 'zod';

/** The largest payload: a list of 128 Whombats with their places, well inside a device request's 64 KiB. */
export const PASSKEY_PAYLOAD_MAX_BYTES = 40_960;

const payload = z
  .string()
  .min(2)
  .max(Math.ceil((PASSKEY_PAYLOAD_MAX_BYTES * 4) / 3))
  .regex(/^[A-Za-z0-9_-]+$/);

/** UTF-8 JSON of a `PersonalPasskeyList` (`{record, places}`), base64url without padding. */
export const PasskeyListPayload = payload;
/** UTF-8 JSON of `{credentialId, response}` (a `WebAuthnAuthenticationResponse` of the passkey), base64url. */
export const PasskeyTouchPayload = payload;

export const PASSKEY_DEVICE_OPS = {
  /**
   * The newest list of a personal passkey (4.19). Control keeps it when its revision is newer than the one it has and
   * the owner key in its user handle signed it; the same revision again answers the same. A list control doesn't know
   * yet is kept only when `byPerson` (the box's own person made it here) and the box is linked to an account: it then
   * belongs to that account. Control adds this box's own address to the places. Refusals: `stale` (409, an older
   * revision), `invalid` (400, a list that doesn't verify), `no_account` (409, a new list it can't place).
   */
  'passkey.record.put': {
    body: z.strictObject({ list: PasskeyListPayload, byPerson: z.boolean() }),
    response: z.object({ revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
  },
  /**
   * The list of the passkey the person just touched on this box's page (4.19). Control checks the touch against the
   * public key it keeps for that credential: the signature, the RP ID's hash, user verification and that the origin is
   * one of this box's own addresses (the box checked the challenge). `list` is null when control has none.
   */
  'passkey.record.get': {
    body: z.strictObject({ touch: PasskeyTouchPayload }),
    response: z.object({ list: PasskeyListPayload.nullable() }),
  },
} as const;
