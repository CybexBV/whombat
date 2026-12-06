/**
 * Pairing a Whombat with a Home box, by the six letters on the Home box's screen.
 *
 * A Home box that isn't paired shows six letters and announces itself on the home network (`HOME_BOX_MDNS`, state
 * `waiting`). An owner asks Whombat to pair and types the letters. Whombat opens Whombat's secure channel (Noise XX,
 * Ed25519 identities) to the Home box with the pairing prologue, and both run the claim's CPace with key confirmation
 * (`@whombat/protocol/claim`), with the letters as the password, as the claim on a box's own page runs it:
 *
 * - Whombat is the initiator (the claim's client), the Home box the responder (the claim's appliance); `ADa` and `ADb`
 *   are empty.
 * - `PRS` = UTF-8 of the six letters; `CI` = `lv_cat("whombat-home-pair/1", homeBoxPeerId, whombatPeerId)`, both
 *   PeerIds as each side sees them in Noise; `sid` = UTF-8 of the `pairId` the Home box makes for this channel and sends
 *   first (`homePairCpaceInputs` builds all three).
 * - `k = HKDF-SHA512(salt none, ISK, info "whombat-home-pair-confirm/1", 64 bytes)`; Whombat's tag is
 *   `HMAC-SHA512(k, "client" ‖ transcript)`, the Home box's `HMAC-SHA512(k, "appliance" ‖ transcript)`, each cut to 32
 *   bytes and written as unpadded base64url (43 characters), with `transcript = lv_cat(Ya, "") ‖ lv_cat(Yb, "")`.
 *   `PAIR_VECTOR` in the examples is one whole run to check against.
 *
 * Whombat proves the letters first; the Home box proves them back only to a Whombat that did, so a wrong guess learns
 * nothing. Once both tags check, each side keeps the other's key, and from then on each talks to the other only through
 * the link (`link.ts`) and to no other Whombat or Home box. Each attempt that doesn't end in `pair_done` counts as a
 * wrong try and the Home box shows new letters; so it does each five minutes. Five wrong tries in a row make it wait
 * before it shows letters again.
 */
import { z } from 'zod';
import { Timestamp, Version } from './common.js';
import { HomeApiVersion, parseHomeApiVersion, WhoMustUpdate } from './version.js';

/** The claim's alphabet: capitals without I, L, O, S, U and Z, so nothing reads as a digit or another letter. */
export const PAIR_LETTERS_ALPHABET = 'ABCDEFGHJKMNPQRTVWXY';
export const PAIR_LETTERS_LENGTH = 6;
/** The letters change after this long, and after every wrong try. */
export const PAIR_LETTERS_SECONDS = 300;
/** Wrong tries in a row before the Home box waits, and how long it waits (doubling each time, up to an hour). */
export const PAIR_TRIES_BEFORE_WAIT = 5;
export const PAIR_WAIT_SECONDS = 60;
export const PAIR_WAIT_MAX_SECONDS = 3600;

/** How long the Home box waits after `rounds` times five wrong tries. */
export function pairWaitSeconds(rounds: number): number {
  if (rounds < 1) return 0;
  return Math.min(PAIR_WAIT_MAX_SECONDS, PAIR_WAIT_SECONDS * 2 ** (rounds - 1));
}

export const PairLetters = z
  .string()
  .regex(new RegExp(`^[${PAIR_LETTERS_ALPHABET}]{${PAIR_LETTERS_LENGTH}}$`));
export type PairLetters = z.infer<typeof PairLetters>;

/** The letters as typed (any case, spaces or hyphens between) read as the six letters, or null. */
export function normalizeLetters(typed: string): PairLetters | null {
  const letters = typed.toUpperCase().replace(/[\s-]/g, '');
  return PairLetters.safeParse(letters).success ? letters : null;
}

/** The letters as the Home box's screen and the pairing dialog show them: `KXQ MTR`. */
export function formatLetters(letters: PairLetters): string {
  return `${letters.slice(0, 3)} ${letters.slice(3)}`;
}

/** The password-authenticated key exchange's suite: the claim's. */
export const PAIR_CPACE_SUITE = 'CPACE-RISTR255-SHA512';
/** CPace's channel identifier starts with this; the key confirmation's HKDF `info`. */
export const HOME_PAIR_CI_TAG = 'whombat-home-pair/1';
export const HOME_PAIR_CONFIRM_INFO = 'whombat-home-pair-confirm/1';
/** The confirmation tags' role labels, the claim's: Whombat signs as `client`, the Home box as `appliance`. */
export const HOME_PAIR_ROLES = { whombat: 'client', homeBox: 'appliance' } as const;
/** Confirmation tags are HMAC-SHA512 cut to 32 bytes, as the claim's. */
export const PAIR_CONFIRM_TAG_BYTES = 32;

/** Noise prologues, so a pairing or a link can never be mistaken for a Whombat app's session or for each other. */
export const HOME_PAIR_PROLOGUE = 'whombat-home-pair/1';
export const HOME_LINK_PROLOGUE = 'whombat-home-link/1';

/** An Ed25519 identity as a libp2p peer id, as Whombat's secure channel writes them. */
export const PeerIdString = z.string().regex(/^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/);
export type PeerIdString = z.infer<typeof PeerIdString>;

/** A key's fingerprint as Whombat's secure channel writes it: `XXXXX-XXXXX-XXXXX-XXXXX-XXXXX`. */
export const Fingerprint = z.string().regex(/^[A-Z2-7]{5}(?:-[A-Z2-7]{5}){4}$/);
export type Fingerprint = z.infer<typeof Fingerprint>;

/** The part of a fingerprint the Settings page shows (`NHZRP 4ZBFM 2NR2L`); the whole one is a tap away. */
export function shortFingerprint(fingerprint: Fingerprint): string {
  return fingerprint.split('-').slice(0, 3).join(' ');
}

/** A Home box waiting on the network, named by the first eight characters of its key's fingerprint, lowercase. */
export const BoxHandle = z.string().regex(/^[a-z2-7]{8}$/);
export type BoxHandle = z.infer<typeof BoxHandle>;

/** How a Home box announces itself on the home network, and the TXT record it gives. */
export const HOME_BOX_MDNS_SERVICE = '_whombat-homebox._tcp';
export const HomeBoxTxt = z.object({
  /** The Home API version it speaks, `major.minor`. */
  api: z.string().refine((text) => parseHomeApiVersion(text) !== null, 'not a Home API version'),
  state: z.enum(['waiting', 'paired']),
  box: BoxHandle,
});
export type HomeBoxTxt = z.infer<typeof HomeBoxTxt>;

/* The pairing's messages, inside the pairing channel ------------------------------------------------------------ */

const B64U = (bytes: number) =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`));
/** A ristretto255 point (CPace's share), unpadded base64url. */
export const CpaceShare = B64U(32);
/** A key confirmation tag (HMAC-SHA512 cut to 32 bytes), unpadded base64url. */
export const CpaceConfirm = B64U(PAIR_CONFIRM_TAG_BYTES);
/** The Home box's fresh id for one pairing channel (16 random bytes, unpadded base64url): CPace's `sid`. */
export const PairId = B64U(16);
export type PairId = z.infer<typeof PairId>;

/** The bytes of text the schemas keep to ASCII (letters, peer ids, base64url), without `TextEncoder`. */
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** CPace's `lv_cat`: each part after its length as LEB128. */
function lvCat(...parts: Uint8Array[]): Uint8Array {
  const out: number[] = [];
  for (const part of parts) {
    let n = part.length;
    do {
      out.push(n < 128 ? n : (n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    } while (n !== 0);
    out.push(...part);
  }
  return Uint8Array.from(out);
}

/** What both sides feed CPace: the password, the channel identifier and the session id, as bytes. */
export interface HomePairCpaceInputs {
  prs: Uint8Array;
  ci: Uint8Array;
  sid: Uint8Array;
}

/** CPace's inputs for one pairing; the same on both sides when they saw the same keys, letters and `pairId`. */
export function homePairCpaceInputs(pairing: {
  letters: PairLetters;
  homeBoxPeerId: PeerIdString;
  whombatPeerId: PeerIdString;
  pairId: PairId;
}): HomePairCpaceInputs {
  return {
    prs: ascii(PairLetters.parse(pairing.letters)),
    ci: lvCat(
      ascii(HOME_PAIR_CI_TAG),
      ascii(PeerIdString.parse(pairing.homeBoxPeerId)),
      ascii(PeerIdString.parse(pairing.whombatPeerId)),
    ),
    sid: ascii(PairId.parse(pairing.pairId)),
  };
}

/** Home box → Whombat: no pairing, and why; each reason carries what Whombat needs to say it. Then it closes. */
export const PairRefused = z.discriminatedUnion('reason', [
  /** The letters didn't match; the Home box shows new ones now. */
  z.object({ t: z.literal('pair_refused'), reason: z.literal('wrong_letters') }),
  /** Too many wrong tries; the Home box shows letters again at `until`. */
  z.object({ t: z.literal('pair_refused'), reason: z.literal('too_many_tries'), until: Timestamp }),
  z.object({ t: z.literal('pair_refused'), reason: z.literal('already_paired') }),
  /** Whombat's `pair_start` named another major: the version the Home box speaks, and who must update. */
  z.object({
    t: z.literal('pair_refused'),
    reason: z.literal('unsupported_version'),
    api: HomeApiVersion,
    whoMustUpdate: WhoMustUpdate,
  }),
]);
export type PairRefused = z.infer<typeof PairRefused>;

/**
 * The pairing channel's frames, in order: `pair_ready`, `pair_start`, `pair_share`, `pair_confirm`, `pair_done`. The
 * Home box answers any of them with `pair_refused` instead and closes.
 */
export const PairFrame = z.discriminatedUnion('t', [
  /**
   * Home box → Whombat, first: the version it speaks and this channel's `pairId`. A Home box that is paired, or waits
   * after too many wrong tries, sends `pair_refused` instead.
   */
  z.object({ t: z.literal('pair_ready'), api: HomeApiVersion, pairId: PairId }),
  /** Whombat → Home box: its version and CPace share (`Ya`). */
  z.object({
    t: z.literal('pair_start'),
    api: HomeApiVersion,
    suite: z.literal(PAIR_CPACE_SUITE),
    share: CpaceShare,
  }),
  /** Home box → Whombat: its share (`Yb`). */
  z.object({ t: z.literal('pair_share'), share: CpaceShare }),
  /** Whombat → Home box: Whombat's tag (`client`). A wrong one is `pair_refused` `wrong_letters`. */
  z.object({ t: z.literal('pair_confirm'), confirm: CpaceConfirm }),
  /**
   * Home box → Whombat: its tag (`appliance`). It keeps Whombat's key now, shows its letters no more and stops
   * announcing `waiting`; Whombat keeps the Home box's key once this tag checks.
   */
  z.object({
    t: z.literal('pair_done'),
    confirm: CpaceConfirm,
    homeBox: z.object({ version: Version, api: HomeApiVersion }),
  }),
  PairRefused,
]);
export type PairFrame = z.infer<typeof PairFrame>;
