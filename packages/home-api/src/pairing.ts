/**
 * Pairing a Whombat with a Home box, by the six letters on the Home box's screen.
 *
 * A Home box that isn't paired shows six letters and announces itself on the home network (`HOME_BOX_MDNS`, state
 * `waiting`). An owner asks Whombat to pair and types the letters. Whombat opens Whombat's secure channel (Noise XX,
 * Ed25519 identities) to the Home box with the pairing prologue, and both run CPace with the letters as the password,
 * bound to both Noise keys and the handshake hash, exactly as Whombat's claim binds its letters. When both
 * confirmations check, each side keeps the other's key, and from then on each talks to the other only through the link
 * (`link.ts`) and to no other Whombat or Home box. Each attempt that doesn't end in `pair_done` counts as a wrong try
 * and the Home box shows new letters; so it does each five minutes. Five wrong tries in a row make it wait before it
 * shows letters again.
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

/** Noise prologues, so a pairing or a link can never be mistaken for a Whombat app's session or for each other. */
export const HOME_PAIR_PROLOGUE = 'whombat-home-pair/1';
export const HOME_LINK_PROLOGUE = 'whombat-home-link/1';

/** An Ed25519 identity as a libp2p peer id, as Whombat's secure channel writes them. */
export const PeerIdString = z.string().regex(/^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/);
export type PeerIdString = z.infer<typeof PeerIdString>;

/** A key's fingerprint as Whombat's secure channel writes it: `XXXXX-XXXXX-XXXXX-XXXXX-XXXXX`. */
export const Fingerprint = z.string().regex(/^[A-Z2-7]{5}(?:-[A-Z2-7]{5}){4}$/);
export type Fingerprint = z.infer<typeof Fingerprint>;

/** The part of a fingerprint the Settings page shows (`HB7QM 4XK2T PAQ3N`); the whole one is a tap away. */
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
/** A key confirmation tag (SHA-512), unpadded base64url. */
export const CpaceConfirm = B64U(64);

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

export const PairFrame = z.discriminatedUnion('t', [
  /** Whombat → Home box: its version and CPace share. */
  z.object({
    t: z.literal('pair_start'),
    api: HomeApiVersion,
    suite: z.literal(PAIR_CPACE_SUITE),
    share: CpaceShare,
  }),
  /** Home box → Whombat: its share and confirmation. */
  z.object({ t: z.literal('pair_share'), share: CpaceShare, confirm: CpaceConfirm }),
  /** Whombat → Home box: Whombat's confirmation. Whombat keeps the Home box's key once it sends this. */
  z.object({ t: z.literal('pair_confirm'), confirm: CpaceConfirm }),
  /** Home box → Whombat: it keeps Whombat's key now, shows its letters no more and stops announcing `waiting`. */
  z.object({ t: z.literal('pair_done'), homeBox: z.object({ version: Version, api: HomeApiVersion }) }),
  PairRefused,
]);
export type PairFrame = z.infer<typeof PairFrame>;
