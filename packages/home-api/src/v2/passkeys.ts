/**
 * Your passkey on a Home box (2.5; Whombat docs/decisions/home.md): the person's one passkey, the same one that opens
 * their Whombats (RP ID `app.whombat.com` or `whombat.app`, user handle the owner handle `wo1:…`), opens their Home
 * boxes too. The Home box keeps its public key and checks every touch itself, so signing in works without the internet
 * and without Whombat's account service. Its calls are Whombat's own `personalPasskey.*`, with the same challenges
 * (`personalPasskeyRegisterChallenge`, `personalPasskeyLinkChallenge`) and the same owner-signed list, which names this
 * Home box among the person's Whombats:
 *
 * - `personalPasskey.begin`: this session's nonce for a link or a new passkey, the Home box's PeerId and own address.
 * - `personalPasskey.record`: the list of the passkey just touched for a link, which the Home box asks the account
 *   service for over its own Link (null without it: the device links with the list it keeps).
 * - `personalPasskey.link`: an existing passkey linked here with the same touch (one touch links Whombats and Home
 *   boxes alike); `personalPasskey.register`: a new passkey made here.
 * - Signing in a new phone or browser: `app_hello` carries the touch. With `passkeyNonce` its challenge is Whombat's
 *   `passkeyEnrollChallenge({nonce, endpoint})`, the endpoint the app's Whombat key, which the app shows it holds
 *   (`passkeyEndpoint`, its signature over this session), so the touch that signed in at the account opens
 *   every Whombat and Home box of the list; without it, `homePasskeyChallenge` with the Home box's own nonce, which
 *   needs nobody else (the home network, no internet).
 *
 * A passkey is one way in. The phones and browsers it let in are listed under it (`via`) and don't count towards
 * `HOME_WAYS_MAX`; at most `HOME_PASSKEY_DEVICES_MAX` of them per person.
 */
import { z } from 'zod';
import { Name } from '../common.js';
import { PeerIdString } from '../pairing.js';
import {
  HOME_PASSKEY_RP_IDS,
  PasskeyAssertion,
  PasskeyEndpoint,
  PasskeyRegistration,
} from './app-session.js';
import { OwnWayIn } from './people.js';
import { OwnLinkHost } from './tunnel.js';

/** The minor of major 2 that brings your passkey to the Home box. */
export const HOME_PASSKEY_MINOR = 5;

/** At most this many boxes one touch links (Whombat's `PERSONAL_PASSKEY_LINK_MAX`). */
export const HOME_PASSKEY_LINK_MAX = 32;

/** At most this many boxes a list names, and as many hints of where they answer (Whombat's own limits). */
export const HOME_PASSKEY_LIST_MAX = 128;

/** A nonce of Whombat's passkey ceremonies: 32 bytes, lowercase hex (`PasskeyNonce`). */
export const PersonalPasskeyNonce = z.string().regex(/^[0-9a-f]{64}$/);

export const PersonalPasskeyRpId = z.enum(HOME_PASSKEY_RP_IDS);

/** One box a link touch is for: its PeerId and the nonce its session gave (`personalPasskey.begin`). */
export const PersonalPasskeyItem = z.object({ appliance: PeerIdString, nonce: PersonalPasskeyNonce });
export const PersonalPasskeyItems = z
  .array(PersonalPasskeyItem)
  .min(1)
  .max(HOME_PASSKEY_LINK_MAX)
  .refine((items) => new Set(items.map((i) => i.appliance)).size === items.length, 'a box twice');

/**
 * The owner-signed list of the boxes a passkey opens (Whombat's `OwnerPasskeyRecord`, `whombat.owner-passkey/1`). The
 * Home box checks it in full with Whombat's own code; here it is only carried.
 */
export const PersonalPasskeyRecord = z
  .looseObject({ kind: z.literal('whombat.owner-passkey/1') })
  .refine((r) => JSON.stringify(r).length <= 16_384, 'too long');
export type PersonalPasskeyRecord = z.infer<typeof PersonalPasskeyRecord>;

/** Where one box of the list answers: its own address. A hint only; the device pins the PeerId from the list. */
export const PersonalPasskeyPlace = z.object({ appliance: PeerIdString, host: OwnLinkHost });
export const PersonalPasskeyPlaces = z.array(PersonalPasskeyPlace).max(HOME_PASSKEY_LIST_MAX);

/** `personalPasskey.begin`: the RP ID the device would rather use (it holds the passkey under it). */
export const PersonalPasskeyBeginInput = z.object({ rpId: PersonalPasskeyRpId.optional() });

/**
 * This session's nonce (Whombat's `personalPasskeyNonce`: the Home box's clock, then random) for five minutes, the RP
 * ID, the Home box's PeerId, its own address (null while its own Link has none: the apps' own passkey origins still
 * work), the name a new passkey gets and the person's passkeys already here.
 */
export const PersonalPasskeyBeginOutput = z.object({
  nonce: PersonalPasskeyNonce,
  rpId: PersonalPasskeyRpId,
  appliance: PeerIdString,
  host: OwnLinkHost.nullable(),
  user: z.object({ name: Name }),
  excludeCredentialIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,1364}$/)).max(16),
  timeoutMs: z.number().int().min(1_000).max(600_000),
});
export type PersonalPasskeyBeginOutput = z.infer<typeof PersonalPasskeyBeginOutput>;

/**
 * `personalPasskey.record`: the touch of a link, for its list. Doesn't use the begin up. `endpoint` when the touch
 * names the app's Whombat key, as one touch for Whombats and Home boxes together does.
 */
export const PersonalPasskeyRecordInput = z.object({
  nonce: PersonalPasskeyNonce,
  items: PersonalPasskeyItems,
  response: PasskeyAssertion,
  endpoint: PasskeyEndpoint.optional(),
});
/**
 * The list the account service keeps for that passkey, with where its boxes answer and which of them are Home boxes;
 * `record` null when it keeps none or can't be asked (the Home box's own Link off).
 */
export const PersonalPasskeyRecordOutput = z.object({
  record: PersonalPasskeyRecord.nullable(),
  places: PersonalPasskeyPlaces,
  homeBoxes: z.array(PeerIdString).max(HOME_PASSKEY_LIST_MAX).optional(),
});
export type PersonalPasskeyRecordOutput = z.infer<typeof PersonalPasskeyRecordOutput>;

/**
 * `personalPasskey.link`: an existing passkey linked to the caller here. The Home box checks the touch (RP ID, origin,
 * user verification, `personalPasskeyLinkChallenge` over `items` with this session's nonce for itself and this app's
 * PeerId, or `endpoint`'s once its proof checks), that its user handle is the list's, and that the list is signed,
 * names this Home box and holds this passkey's public key. Uses the begin up. Another person's passkey here is
 * `already_joined`.
 */
export const PersonalPasskeyLinkInput = z.object({
  nonce: PersonalPasskeyNonce,
  items: PersonalPasskeyItems,
  response: PasskeyAssertion,
  record: PersonalPasskeyRecord,
  name: Name,
  places: PersonalPasskeyPlaces.optional(),
  endpoint: PasskeyEndpoint.optional(),
});

/**
 * `personalPasskey.register`: a new passkey made here (`personalPasskeyRegisterChallenge` with this session's nonce,
 * the Home box's PeerId and this app's), with its list naming this Home box. Uses the begin up.
 */
export const PersonalPasskeyRegisterInput = z.object({
  nonce: PersonalPasskeyNonce,
  response: PasskeyRegistration,
  record: PersonalPasskeyRecord,
  name: Name,
  places: PersonalPasskeyPlaces.optional(),
});

/** What linking or making answers: the passkey as one of the caller's ways in. */
export const PersonalPasskeyWay = z.object({ way: OwnWayIn });
