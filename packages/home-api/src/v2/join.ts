/**
 * Joining a Home box: by the six letters on its screen at home, or by an owner's invite from anywhere.
 *
 * **The joiner is always the person's own app** (the phone app or the web app), with its own key: that key becomes the
 * person's first way in, so the app opens its sealed session (`app-session.ts`) the moment the join is done. An app that
 * came through a Whombat names that Whombat (`link`: the key its own session with that Whombat showed it), and the Home
 * box adds it as the same person's link in the same step. A Whombat never joins by itself: it only carries the app's
 * bytes (a `letters` tunnel, `tunnel.ts`), and once the app's join names it, it opens its link (`boxes.add`).
 *
 * The Home box always shows letters and announces itself on the home network (`HOME_BOX_MDNS_SERVICE`, state
 * `waiting`). Whoever proves the letters joins:
 *
 * - **The first** (no owner yet) claims the Home box and is its owner, with no one to ask.
 * - **Anyone after** waits for the owner's yes (`join_waiting`): the owner sees the join in People with the name the
 *   joiner gave and their key's short fingerprint, and says yes with a role (`joins.approve`) or no. Until then the
 *   joiner is nobody to the Home box.
 * - **Recovering** (`as: 'recover'`): the letters and the Home box's recovery code make the joiner its owner again,
 *   with a new way in; the owner's old ways in stay until they remove them.
 *
 * An invite (`join_invite`) adds a way in to a person already on the Home box, from anywhere: a new phone or browser
 * (the app's key), their Whombat at the office (`link`), or both. It carries no letters; the code is the secret, and
 * the joiner checks the Home box's key against the invite's before it sends it. The app may already be one of that
 * person's ways in; then only the link is new. So only a person's first way in is made at home.
 *
 * The channel is Whombat's secure channel (Noise XX, Ed25519) with 1.x's pairing prologue (`HOME_PAIR_PROLOGUE`), and
 * its first frame is 1.x's `pair_ready`: a 1.x Whombat reads the Home box's major in it and stops with “Whombat must
 * update”, and a 2.x joiner stops at a 1.x Home box's the same way. A 1.x `pair_start` gets 1.x's `pair_refused`
 * `unsupported_version`. Every frame after that is 2.x's own.
 *
 * The letters' proof is 1.x's (the claim's CPace with key confirmation, `PAIR_CPACE_SUITE`) with 2.x's channel
 * identifier and confirmation `info`, so a 1.x run can never pass as a 2.x one: `CI = lv_cat("whombat-home-join/2",
 * homeBoxPeerId, joinerPeerId)`, `sid` = the `pairId`, tags with `info` `whombat-home-join-confirm/2`, the joiner as the
 * claim's client. The joiner proves the letters first; the Home box proves them back only then, and the recovery code
 * goes only after that. `JOIN_RUN` in the examples is one whole recorded join.
 */
import { z } from 'zod';
import { Name, Timestamp, Version } from '../common.js';
import {
  BoxHandle,
  CpaceConfirm,
  CpaceShare,
  PAIR_CPACE_SUITE,
  PairId,
  PairLetters,
  PeerIdString,
} from '../pairing.js';
import { RecoveryCode } from '../setup.js';
import { HomeApiVersion, parseHomeApiVersion, WhoMustUpdate } from '../version.js';
import { HomeClaimSecret } from './open-route.js';
import { GivenRole, HomeRole, InviteCode, JoinId, LinkJobs, PersonId, WayInId } from './people.js';

export {
  formatLetters,
  HOME_BOX_MDNS_SERVICE,
  HOME_PAIR_PROLOGUE as HOME_LETTERS_PROLOGUE,
  normalizeLetters,
  PAIR_CPACE_SUITE,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_LETTERS_SECONDS,
  PAIR_TRIES_BEFORE_WAIT,
  PairId,
  PairLetters,
  pairWaitSeconds,
} from '../pairing.js';

export const HOME_JOIN_CI_TAG = 'whombat-home-join/2';
export const HOME_JOIN_CONFIRM_INFO = 'whombat-home-join-confirm/2';
/** The confirmation tags' role labels, the claim's: the joiner signs as `client`, the Home box as `appliance`. */
export const HOME_JOIN_ROLES = { joiner: 'client', homeBox: 'appliance' } as const;

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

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

/** CPace's inputs for one join; the same on both sides when they saw the same keys, letters and `pairId`. */
export function homeJoinCpaceInputs(join: {
  letters: PairLetters;
  homeBoxPeerId: PeerIdString;
  joinerPeerId: PeerIdString;
  pairId: PairId;
}): { prs: Uint8Array; ci: Uint8Array; sid: Uint8Array } {
  return {
    prs: ascii(PairLetters.parse(join.letters)),
    ci: lvCat(
      ascii(HOME_JOIN_CI_TAG),
      ascii(PeerIdString.parse(join.homeBoxPeerId)),
      ascii(PeerIdString.parse(join.joinerPeerId)),
    ),
    sid: ascii(PairId.parse(join.pairId)),
  };
}

/**
 * The TXT record a Home box announces on the home network: 1.x's, always `waiting` (it always shows letters), with
 * `claimed` once it has an owner. A 1.x Whombat reads it as 1.x's and learns the version when it tries.
 */
export const HomeBoxTxt = z.object({
  api: z.string().refine((text) => parseHomeApiVersion(text) !== null, 'not a Home API version'),
  state: z.literal('waiting'),
  box: BoxHandle,
  claimed: z.enum(['yes', 'no']),
});
export type HomeBoxTxt = z.infer<typeof HomeBoxTxt>;

/** The app that joins, its key the one it showed in the channel: the phone app or the web app. */
export const Joiner = z.object({
  kind: z.enum(['phone', 'browser']),
  /** The name of the way in (“Teo’s iPhone”, “Firefox on the laptop”). */
  device: Name,
});

/**
 * The Whombat the app came through, to add as the same person's link: its key as the app's own session with it showed,
 * and its name on the Home box.
 */
export const JoinLink = z.object({ key: PeerIdString, device: Name });

/** The link the join added: its way in and the jobs it starts with. */
export const JoinedLink = z.object({ way: WayInId, key: PeerIdString, jobs: LinkJobs });

/** The Home box as the joiner learns it once the letters are proved both ways. */
export const JoinedBox = z.object({ version: Version, api: HomeApiVersion, name: Name });

/**
 * What the joiner is now: the person, their role, the app's own way in, and the link it named (null without one). The
 * owner's first link starts with every job, any other with none (`CLAIM_JOBS`).
 */
export const JoinDone = z.object({
  t: z.literal('join_done'),
  person: PersonId,
  name: Name,
  role: HomeRole,
  way: WayInId,
  link: JoinedLink.nullable(),
});

/** Home box → joiner: no join, and why. Then it closes. */
export const JoinRefused = z.discriminatedUnion('reason', [
  z.object({ t: z.literal('join_refused'), reason: z.literal('wrong_letters') }),
  z.object({ t: z.literal('join_refused'), reason: z.literal('too_many_tries'), until: Timestamp }),
  /** This key is a way in already. */
  z.object({ t: z.literal('join_refused'), reason: z.literal('already_joined') }),
  /** The owner said no, or didn't answer by the join's `until`. */
  z.object({ t: z.literal('join_refused'), reason: z.literal('not_approved') }),
  z.object({
    t: z.literal('join_refused'),
    reason: z.literal('invite'),
    problem: z.enum(['unknown', 'expired', 'used', 'other_box']),
  }),
  z.object({
    t: z.literal('join_refused'),
    reason: z.literal('full'),
    what: z.enum(['people', 'ways', 'joins']),
  }),
  z.object({ t: z.literal('join_refused'), reason: z.literal('wrong_recovery_code') }),
]);
export type JoinRefused = z.infer<typeof JoinRefused>;

/**
 * 1.x's refusal on this channel, which a 1.x Whombat reads: what a 2.x Home box sends before it knows the joiner's
 * version (`too_many_tries`), and to a 1.x `pair_start` (`unsupported_version`).
 */
export const PairRefusedCompat = z.discriminatedUnion('reason', [
  z.object({ t: z.literal('pair_refused'), reason: z.literal('too_many_tries'), until: Timestamp }),
  z.object({
    t: z.literal('pair_refused'),
    reason: z.literal('unsupported_version'),
    api: HomeApiVersion,
    whoMustUpdate: WhoMustUpdate,
  }),
]);

/**
 * The letters channel's frames. In order, by the letters: `pair_ready`, `join_start`, `join_share`, `join_confirm`,
 * `join_proved`, then `join_done` (the first person), `join_waiting` and later `join_done` (anyone after, once the
 * owner says yes), or `join_recover` and `join_done` (getting the Home box back). By an invite: `pair_ready`,
 * `join_invite`, `join_done`. The Home box may answer any of the joiner's frames with `join_refused` and close.
 * `joinStep` checks the order.
 */
export const JoinFrame = z.discriminatedUnion('t', [
  /** Home box → joiner, first, as in 1.x: its version and this channel's `pairId`; `claimed` once it has an owner. */
  z.object({ t: z.literal('pair_ready'), api: HomeApiVersion, pairId: PairId, claimed: z.boolean() }),
  /** Joiner → Home box: its version, its CPace share (`Ya`), and who joins. */
  z.object({
    t: z.literal('join_start'),
    api: HomeApiVersion,
    suite: z.literal(PAIR_CPACE_SUITE),
    share: CpaceShare,
    as: z.enum(['join', 'recover']),
    /** The person's name as the joiner gives it; the owner may change it when they say yes. */
    name: Name,
    joiner: Joiner,
    link: JoinLink.nullable(),
    /** From 2.45: the unclaimed Home box's claim secret, carried inside Noise when claiming over the open route. */
    claim: HomeClaimSecret.optional(),
  }),
  /** Home box → joiner: its share (`Yb`). */
  z.object({ t: z.literal('join_share'), share: CpaceShare }),
  /** Joiner → Home box: the joiner's tag (`client`). */
  z.object({ t: z.literal('join_confirm'), confirm: CpaceConfirm }),
  /** Home box → joiner: its tag (`appliance`), and what it is. The joiner keeps the Home box's key once it checks. */
  z.object({ t: z.literal('join_proved'), confirm: CpaceConfirm, homeBox: JoinedBox }),
  /** Joiner → Home box, after `join_proved` and only `as: 'recover'`: the recovery code. */
  z.object({ t: z.literal('join_recover'), recoveryCode: RecoveryCode }),
  /** Home box → joiner: the letters were right; the owner is asked now. The channel may stay open until `until`. */
  z.object({ t: z.literal('join_waiting'), join: JoinId, until: Timestamp }),
  /** Joiner → Home box, after `pair_ready`, from anywhere: an owner's invite. */
  z.object({
    t: z.literal('join_invite'),
    api: HomeApiVersion,
    code: InviteCode,
    joiner: Joiner,
    link: JoinLink.nullable(),
    /** From 2.45: the unclaimed Home box's claim secret, carried inside Noise when claiming over the open route. */
    claim: HomeClaimSecret.optional(),
  }),
  JoinDone,
  JoinRefused,
  PairRefusedCompat,
]);
export type JoinFrame = z.infer<typeof JoinFrame>;

/** The joiner's yes from the owner: the role they give and the name the person goes by. */
export const JoinApproval = z.object({ join: JoinId, role: GivenRole, name: Name.optional() });

/* The order of the frames ------------------------------------------------------------------------------------------ */

export type JoinSide = 'home_box' | 'joiner';
export type JoinAt =
  | 'start'
  | 'ready'
  | 'started'
  | 'shared'
  | 'confirmed'
  | 'proved'
  | 'recovering'
  | 'waiting'
  | 'invited'
  | 'done'
  | 'refused';
export interface JoinState {
  at: JoinAt;
  as: 'join' | 'recover' | 'invite' | null;
  claimed: boolean;
}
export const JOIN_START: JoinState = { at: 'start', as: null, claimed: false };

/** A refusal the Home box may send at any step before the end. */
const isRefusal = (t: JoinFrame['t']) => t === 'join_refused' || t === 'pair_refused';

/**
 * The state after `frame` from `from`, or null when the frame is out of order: either side then closes. Both sides run
 * it on every frame they send and read. The first person may not wait (the Home box has no owner to ask) and may not
 * recover; nobody gets `join_done` straight after `join_proved` once the Home box has an owner, except by recovering.
 * A new person never joins as owner; an invite keeps its person's role, whatever it is, the owner's too.
 */
export function joinStep(state: JoinState, from: JoinSide, frame: JoinFrame): JoinState | null {
  const go = (at: JoinAt, extra: Partial<JoinState> = {}): JoinState => ({ ...state, ...extra, at });
  const t = frame.t;
  if (from === 'home_box') {
    if (isRefusal(t)) return state.at === 'done' || state.at === 'refused' ? null : go('refused');
    switch (state.at) {
      case 'start':
        return t === 'pair_ready' ? go('ready', { claimed: frame.claimed }) : null;
      case 'started':
        return t === 'join_share' ? go('shared') : null;
      case 'confirmed':
        return t === 'join_proved' ? go('proved') : null;
      case 'proved':
        if (state.as !== 'join') return null;
        if (t === 'join_done' && !state.claimed) return frame.role === 'owner' ? go('done') : null;
        if (t === 'join_waiting' && state.claimed) return go('waiting');
        return null;
      case 'recovering':
        return t === 'join_done' && frame.role === 'owner' ? go('done') : null;
      case 'waiting':
        return t === 'join_done' && frame.role !== 'owner' ? go('done') : null;
      case 'invited':
        // The invite is for someone already here, the owner included (their office Whombat, a new phone).
        return t === 'join_done' ? go('done') : null;
      default:
        return null;
    }
  }
  switch (state.at) {
    case 'ready':
      if (t === 'join_start') {
        if (frame.as === 'recover' && !state.claimed) return null;
        return go('started', { as: frame.as });
      }
      if (t === 'join_invite') return state.claimed ? go('invited', { as: 'invite' }) : null;
      return null;
    case 'shared':
      return t === 'join_confirm' ? go('confirmed') : null;
    case 'proved':
      return t === 'join_recover' && state.as === 'recover' ? go('recovering') : null;
    default:
      return null;
  }
}

/** What a joiner does with the Home box's first frame: go on, or stop and say who must update. */
export function readReady(
  frame: unknown,
  own: z.infer<typeof HomeApiVersion>,
): { ok: true; claimed: boolean; pairId: string } | { ok: false; whoMustUpdate: 'whombat' | 'home_box' } {
  const ready = z
    .object({
      t: z.literal('pair_ready'),
      api: HomeApiVersion,
      pairId: PairId,
      claimed: z.boolean().optional(),
    })
    .safeParse(frame);
  if (!ready.success) return { ok: false, whoMustUpdate: 'home_box' };
  if (ready.data.api.major !== own.major)
    return { ok: false, whoMustUpdate: own.major < ready.data.api.major ? 'whombat' : 'home_box' };
  return { ok: true, claimed: ready.data.claimed ?? false, pairId: ready.data.pairId };
}
