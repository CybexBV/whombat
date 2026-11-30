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
/**
 * UTF-8 JSON of `{credentialId, response, items, endpoint}`, base64url: a `WebAuthnAuthenticationResponse` of the
 * passkey made for `personalPasskeyLinkChallenge({items, endpoint})`, the items naming the asking box.
 */
export const PasskeyTouchPayload = payload;

export const PASSKEY_DEVICE_OPS = {
  /**
   * The newest list of a personal passkey (4.19). Control keeps it when its revision is newer than the one it has (and
   * not far beyond it) and the owner key in its user handle signed it; the same revision again answers the same. The
   * list must name this box, which control then counts among the list's senders; the list belongs to no account
   * (`byPerson`, whether the box's own person made it here, is only recorded). Places are control's own. Refusals: `stale` (409, an older revision),
   * `invalid` (400, a list that doesn't verify or jumps too far).
   */
  'passkey.record.put': {
    body: z.strictObject({ list: PasskeyListPayload, byPerson: z.boolean() }),
    response: z.object({ revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }),
  },
  /**
   * The list of the passkey the person just touched to link this box (4.19). Control checks the touch against the
   * public key and owner handle it keeps for that credential: the signature over the link challenge of the payload's
   * items (which name this box) and endpoint, the RP ID's hash, user verification, an origin of this box's own
   * addresses or the apps', and that it hasn't seen that challenge before. `list` is null when control has none, and
   * for any touch that fails, alike.
   */
  'passkey.record.get': {
    body: z.strictObject({ touch: PasskeyTouchPayload }),
    response: z.object({ list: PasskeyListPayload.nullable() }),
  },
} as const;
