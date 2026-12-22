/**
 * Home API 2.55: gates, garage doors and locks (`access`, `access.act`, `access.history`), whatever drives them: a
 * button's pulse, separate buttons, a switch, a motor with a position, a lock's own radio or a door release. How one is
 * put together, tested and shared out is the owner's (`access-setup.ts`).
 *
 * - **A device like any other, with one way in.** It shows in `devices`, `room` and `device` with kind `gate`, `garage`
 *   or `lock` and its state as `main`. None of its values is ever `writable`: a person asks only `access.act`. The
 *   relay, motor or lock behind it is taken by it: `control`, rules, scenes, groups, voice and the alarm can't write it.
 * - **Honest states.** `closed` and `locked` come only from a contact, a measured position or the lock's own report,
 *   read since the last loss of that device. Without one the state is `unknown`, whatever was last asked.
 * - **Opening is a personal right.** `open`, `press` and `unlock` need a right the owner gave this person for this one
 *   (`access.rights.set`), at home or from anywhere, for good or until a day. No role implies it. Closing, stopping and
 *   locking are looser. Who doesn't stand there (an automation, Home itself, a person who is away) closes only while the
 *   safety sensor said "clear" itself a moment ago. One button without a contact at its open end has no close: each press
 *   there is an opening. Persons only: no assistant, voice, alert answer or presence asks this call, and the box's root
 *   socket answers only `access` (`ACCESS_SUPPORT_CALLS`). A linked Whombat's screen uses `control` (`widgets.ts`).
 * - **Asked once, sent once.** The same request id answers the first result and sends nothing. After `uncertain` Home
 *   never sends again by itself, and refuses the next opening (`waiting`) until it has heard from the contacts.
 * - **Confirmation.** `confirm` sent nothing. The app shows what will happen with `warnings`, and only the person's yes
 *   sends the same action again with `request: next` and `review`, within 30 seconds, in the same session and on the same
 *   route. When the warnings changed meanwhile it is `changed`: ask again and show the new ones.
 *
 * Refusals are answers with fixed words, so 2.55 adds no error code. Below 2.55 the calls are `unknown_call`.
 */
import { z } from 'zod';
import {
  ACCESS_DOOR_STATES,
  ACCESS_LOCK_STATES,
  AccessAction,
  AccessKind,
  AccessState,
  accessOpens,
  HOME_ACCESS_MINOR,
} from '../access-words.js';
import { Cursor } from '../calls.js';
import { DeviceId, Name, Percent, RoomId, RuleId, Timestamp } from '../common.js';
import { RequestId } from '../control.js';
import { ACCESS_SETUP_CALL_SPECS, accessOwnerRoute } from './access-setup.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { fitsHomePage } from './targets.js';

export * from '../access-words.js';

/** The most gates, garage doors and locks one Home box keeps. */
export const ACCESS_POINTS_MAX = 24;
/** A confirmation holds this long, on both of Home's clocks. */
export const ACCESS_REVIEW_SECONDS = 30;

/* Why not -------------------------------------------------------------------------------------------------------- */

/**
 * Why an action isn't possible now. Nothing was sent for any of these.
 * - `paused`: control is paused for the whole home. `not_released`: this version of Home doesn't drive this kind yet.
 * - `not_ready`: its test isn't done, or something behind it changed since. `unreachable`: what drives it doesn't answer.
 * - `no_right`: the owner didn't give this person that right. `right_ended`: it ended (its day, their role, a restore).
 * - `away`: only from the home network. `locked_out`: refused too often in a short time. `armed`: the alarm is on.
 * - `clock`: Home doesn't know the time, and this right or schedule ends. `too_many`: asked too often in a minute.
 * - `already`: it is so already. `moving`: it moves, wait or stop it. `waiting`: an earlier send may still act.
 * - `changed`: it is no longer in the state the person saw. `unknown_state`: Home can't tell its state, and this caller
 *   can't confirm. `obstructed`: something is in the way. `beam_silent`: no safety sensor said a moment ago that the way is
 *   clear, and this asker doesn't stand there.
 * - `door_open`: locking a door that stands open. `unlock_first`, `not_here`: a screen, as for `control`.
 * - `review_ended`: the confirmation was too late, used, or for something that changed.
 */
export const ACCESS_WHY = [
  'paused',
  'not_released',
  'not_ready',
  'unreachable',
  'no_right',
  'right_ended',
  'away',
  'locked_out',
  'armed',
  'clock',
  'too_many',
  'already',
  'moving',
  'waiting',
  'changed',
  'unknown_state',
  'obstructed',
  'beam_silent',
  'door_open',
  'unlock_first',
  'not_here',
  'review_ended',
] as const;
export const AccessWhy = z.enum(ACCESS_WHY);
export type AccessWhy = z.infer<typeof AccessWhy>;

/**
 * What a confirmation has to say. `opens`: it lets people in. `away`: the person isn't at home. `unknown_state`: Home
 * can't tell whether it is open. `either_way`: one press may open, stop or close it. `no_beam`: Home has no safety
 * sensor for it, so look first. `door_open`: the lock's door stands open.
 */
export const ACCESS_WARNINGS = [
  'opens',
  'away',
  'unknown_state',
  'either_way',
  'no_beam',
  'door_open',
] as const;
export const AccessWarning = z.enum(ACCESS_WARNINGS);
export type AccessWarning = z.infer<typeof AccessWarning>;

/* Who and what happened ------------------------------------------------------------------------------------------ */

/**
 * Who did it. A member hears `someone` for another person; the owner and admins hear the name. `by_hand`: outside Home,
 * by a key, a remote control or a button on the wall.
 */
export const AccessBy = z.discriminatedUnion('who', [
  z.strictObject({ who: z.literal('you') }),
  z.strictObject({ who: z.literal('person'), name: Name }),
  z.strictObject({ who: z.literal('someone') }),
  z.strictObject({ who: z.literal('screen'), name: Name.nullable() }),
  z.strictObject({ who: z.literal('rule'), rule: RuleId, name: Name }),
  z.strictObject({ who: z.literal('auto_close') }),
  z.strictObject({ who: z.literal('by_hand') }),
]);
export type AccessBy = z.infer<typeof AccessBy>;

/** How a lock says it was worked, where it reports that. */
export const ACCESS_HOW = [
  'key',
  'keypad',
  'fob',
  'finger',
  'button',
  'schedule',
  'auto_lock',
  'remote',
] as const;
export const AccessHow = z.enum(ACCESS_HOW);

export const ACCESS_HAPPENED = [
  'opened',
  'closed',
  'stopped',
  'pressed',
  'locked',
  'unlocked',
  'jammed',
  'left_open',
  'did_not_open',
  'did_not_close',
  'refused',
] as const;
export const AccessHappened = z.enum(ACCESS_HAPPENED);
export type AccessHappened = z.infer<typeof AccessHappened>;

/** One line of its history. `refused` (someone without the right tried) only the owner hears. */
export const AccessEvent = z
  .strictObject({
    at: Timestamp,
    what: AccessHappened,
    /** Null for what nobody did: left open, did not close. */
    by: AccessBy.nullable(),
    /** Asked from outside the home network. */
    away: z.boolean(),
    how: AccessHow.nullable(),
    why: AccessWhy.nullable(),
  })
  .refine((e) => (e.what === 'refused') === (e.why !== null), 'why only for a refusal');
export type AccessEvent = z.infer<typeof AccessEvent>;

/* A gate, garage door or lock ------------------------------------------------------------------------------------ */

/** One thing this person may ask of it, in the order to draw them. */
export const AccessOffer = z
  .strictObject({
    action: AccessAction,
    /** Home will answer `confirm` first. */
    confirm: z.boolean(),
    /** Why it can't be asked now; null when it can. */
    blocked: AccessWhy.nullable(),
  })
  .refine((o) => o.blocked === null || !o.confirm, 'a blocked action asks nothing');
export type AccessOffer = z.infer<typeof AccessOffer>;

/**
 * What is wrong with it, the worst first. `contacts_disagree`: its contacts say open and closed at once. `still_on`:
 * the button's relay didn't let go. `did_not_close`, `did_not_open`: asked, and its contact never said so.
 */
export const ACCESS_PROBLEMS = [
  'contacts_disagree',
  'still_on',
  'jammed',
  'no_report',
  'did_not_close',
  'did_not_open',
] as const;
export const AccessProblem = z.enum(ACCESS_PROBLEMS);
export type AccessProblem = z.infer<typeof AccessProblem>;

export const AccessPoint = z
  .strictObject({
    device: DeviceId,
    name: Name,
    room: RoomId.nullable(),
    roomName: Name.nullable(),
    kind: AccessKind,
    state: AccessState,
    /** Since when it is in that state; null while unknown. */
    since: Timestamp.nullable(),
    /** What the state rests on. `none`: nothing tells Home, so the state stays unknown. */
    basis: z.enum(['contact', 'position', 'lock', 'none']),
    /** How far it is open, where its motor measures that: 0 closed, 100 open. */
    openPercent: Percent.nullable(),
    /** A lock's own door contact; null without one. */
    door: z.enum(['open', 'closed', 'unknown']).nullable(),
    /** The safety sensor in the opening; null without one. */
    beam: z.enum(['clear', 'blocked', 'silent']).nullable(),
    battery: Percent.nullable(),
    problem: AccessProblem.nullable(),
    /** While it moves because Home asked: who asked, and when it should be there. */
    moving: z.strictObject({ action: AccessAction, by: AccessBy, until: Timestamp }).nullable(),
    /** The last time it opened, closed, locked or unlocked, and who did it. */
    last: AccessEvent.nullable(),
    /** When Home closes it by itself; null when it won't. */
    closesAt: Timestamp.nullable(),
    /** False: a rehearsal. Every check runs and nothing is sent (`rehearsed`). */
    live: z.boolean(),
    /** Its guided test is done and still counts. A rehearsal doesn't wait for it. */
    ready: z.boolean(),
    actions: z.array(AccessOffer).max(4),
  })
  .refine(
    (p) => (p.kind === 'lock' ? ACCESS_LOCK_STATES : ACCESS_DOOR_STATES).some((s) => s === p.state),
    'a state of its kind',
  )
  .refine((p) => p.state === 'unknown' || p.basis !== 'none', 'a state needs something that tells it')
  .refine((p) => (p.since === null) === (p.state === 'unknown'), 'since when, unless unknown')
  .refine((p) => p.door === null || p.kind === 'lock', 'a door contact beside a lock')
  .refine(
    (p) =>
      new Set(p.actions.map((a) => a.action)).size === p.actions.length &&
      p.actions.every((a) => (a.action === 'lock' || a.action === 'unlock') === (p.kind === 'lock')),
    'its own actions, each once',
  );
export type AccessPoint = z.infer<typeof AccessPoint>;

/* `access` ------------------------------------------------------------------------------------------------------- */

export const AccessInput = z.strictObject({ device: DeviceId.optional() });
export type AccessInput = z.infer<typeof AccessInput>;

export const AccessOutput = z
  .strictObject({
    /** Home's time, and whether its calendar can be trusted: while not, show a time as time left. */
    at: Timestamp,
    clock: z.enum(['trusted', 'untrusted']),
    /** Every one of them, or the one asked for, by room and name. */
    points: z.array(AccessPoint).max(ACCESS_POINTS_MAX),
    /** Whether this person may set them up, by this route (`access.setup`). */
    setup: z.boolean(),
  })
  .refine(fitsHomePage);
export type AccessOutput = z.infer<typeof AccessOutput>;

/* `access.act` --------------------------------------------------------------------------------------------------- */

export const AccessActInput = z.strictObject({
  device: DeviceId,
  action: AccessAction,
  /** The state the person saw when they pressed. An opening is refused (`changed`) when it differs now. */
  seen: AccessState,
  /** The app makes one per press, and sends the same one again only after a lost answer. */
  request: RequestId,
  /** With the person's yes to a `confirm`: its `review`, and its `next` as `request`. */
  review: z.uuid().optional(),
});
export type AccessActInput = z.infer<typeof AccessActInput>;

const answered = { request: RequestId, point: AccessPoint };
export const AccessActOutput = z.discriminatedUnion('status', [
  /**
   * It was sent. `confirmed`: its contact or the lock says it is done. `moving`: on its way; `access` and the live
   * values tell the rest. `no_report`: nothing will tell Home how it ended.
   */
  z.strictObject({
    status: z.literal('sent'),
    ...answered,
    outcome: z.enum(['confirmed', 'moving', 'no_report']),
    at: Timestamp,
    /** This request was answered before; nothing was sent this time. */
    again: z.boolean(),
  }),
  /** Every check passed and nothing was sent: a rehearsal (`live: false`). */
  z.strictObject({ status: z.literal('rehearsed'), ...answered }),
  /** Nothing was sent. Ask the person, then send the same action with `request: next` and this `review`. */
  z.strictObject({
    status: z.literal('confirm'),
    ...answered,
    review: z.uuid(),
    next: RequestId,
    at: Timestamp,
    expires: Timestamp,
    warnings: z
      .array(AccessWarning)
      .min(1)
      .max(ACCESS_WARNINGS.length)
      .refine((w) => new Set(w).size === w.length, 'each once'),
  }),
  /** Nothing was sent. `until`: when it is worth asking again, where Home knows. */
  z.strictObject({
    status: z.literal('refused'),
    ...answered,
    why: AccessWhy,
    until: Timestamp.nullable(),
  }),
  /** It may have acted: the answer of what drives it was lost. Home never sends it again by itself. */
  z.strictObject({ status: z.literal('uncertain'), ...answered, at: Timestamp }),
]);
export type AccessActOutput = z.infer<typeof AccessActOutput>;

/** The confirmed press, only for exactly the action the person was asked about. */
export function accessConfirmed(
  answer: Extract<AccessActOutput, { status: 'confirm' }>,
  asked: AccessActInput,
): AccessActInput | null {
  if (answer.request !== asked.request || answer.point.device !== asked.device || asked.review) return null;
  return { ...asked, seen: answer.point.state, request: answer.next, review: answer.review };
}

/* `access.history` ----------------------------------------------------------------------------------------------- */

export const ACCESS_HISTORY_PAGE = 50;
/** Kept this long, and at most `ACCESS_HISTORY_MAX` lines for each. */
export const ACCESS_HISTORY_DAYS = 90;
export const ACCESS_HISTORY_MAX = 2_000;
export const AccessHistoryInput = z.strictObject({ device: DeviceId, after: Cursor.optional() });
export type AccessHistoryInput = z.infer<typeof AccessHistoryInput>;
export const AccessHistoryOutput = z
  .strictObject({
    device: DeviceId,
    /** Newest first. */
    events: z.array(AccessEvent).max(ACCESS_HISTORY_PAGE),
    next: Cursor.nullable(),
  })
  .refine(fitsHomePage);
export type AccessHistoryOutput = z.infer<typeof AccessHistoryOutput>;

/* What an app offers --------------------------------------------------------------------------------------------- */

/** An answer older than this offers no opening: the app reads again first. */
export const ACCESS_FRESH_SECONDS = 30;

/**
 * The actions an app may offer from an answer it holds: none that opens once the answer is old. `elapsedMs` is the time
 * since the answer arrived, on the device's own steady clock.
 */
export function accessOffers(point: AccessPoint, elapsedMs: number): readonly AccessOffer[] {
  if (Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= ACCESS_FRESH_SECONDS * 1000)
    return point.actions;
  return point.actions.filter((a) => !accessOpens(a.action));
}

/** What the root socket answers for support: reading, never who came or went, a right, a setup or a press. */
export const ACCESS_SUPPORT_CALLS = ['access'] as const;
export { accessOwnerRoute };

/** Everyone in the household reads them and asks what their own rights allow. The rest is the owner's. */
export const ACCESS_CALL_SPECS = {
  access: { ...read(AccessInput, AccessOutput), since: HOME_ACCESS_MINOR },
  'access.act': {
    ...read(AccessActInput, AccessActOutput),
    changes: 'devices',
    since: HOME_ACCESS_MINOR,
  },
  'access.history': { ...read(AccessHistoryInput, AccessHistoryOutput), since: HOME_ACCESS_MINOR },
  ...ACCESS_SETUP_CALL_SPECS,
} as const satisfies Record<string, HomeCallSpec>;
