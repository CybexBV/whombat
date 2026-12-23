/**
 * Home API 2.47: the assistant each owner and admin chose for this home, kept by the Home box (`assistant.choice`). The
 * choice follows the person from their phone to the website and back, the phone's hand-off to the website included:
 * every app reads the same answer, and a change made on one is what the others check before they share anything.
 *
 * - **What is kept.** One choice per person, their own: nothing chosen (`unset`), “Skip for now” (`skipped`), no
 *   assistant for this home (`off`), or one of their own Whombats (`chosen`) with what its assistant may do (`rights`).
 *   A chosen Whombat is pinned by ids and names only (`AssistantPin`): its device id on the person's account, its
 *   PeerId, the person's account there and the assistant's principal in their private Chat. Never a key, token,
 *   sign-in, address, question or reading, and never anything of another person.
 * - **Rights.** `read` lets a question carry what Home reads, `suggest` lets the assistant draft an automation Home saves
 *   switched off, `control` lets it suggest a setting. Each needs the one before it; an input that breaks that is
 *   refused. They only narrow what Home already lets the person do: Home still checks and the person still confirms.
 * - **Revisions.** Every write makes a new `revision`, a random 128 bits in lower-case hex; nothing written yet reads
 *   `unset` with `revision: null`. `set` names the revision the app read: the Home box writes only when it is still the
 *   one it holds, else it answers `stale` with what it holds now and changes nothing, so a choice made on another device
 *   is never written over unseen. A `stale` answer that holds the very choice sent is an earlier try of the same write
 *   whose answer was lost (`assistantChoiceSettled`). The Home box sets each choice's `at` itself.
 * - **Checked when used.** An app reads the choice again from the Home box right before it shares something with the
 *   assistant, shows a suggestion for review, or applies a confirmed one; a choice it can't read allows nothing. A
 *   change tells the person's own other sessions at 2.47 or newer with the live message `changed` `you`.
 * - **Kept and dropped.** Written before it is answered (a failed write is `busy` and changes nothing); a person writes
 *   at most `ASSISTANT_CHOICE_WRITES_PER_HOUR` times an hour (then `busy`). A person who leaves, is removed or stops
 *   being an owner or admin loses theirs, and resetting or unpairing the Home box drops them all. What the Home box can't
 *   read back reads `off` with `at: null` for each owner and admin until they choose again: never `unset`, which would
 *   let Ask go anywhere.
 *
 * Owners and admins read and set their own, in their own sealed app session on any route. Never a member's (their apps
 * keep the choice on the device, as below 2.47), never a linked Whombat's screen or assistant, and never the box's root
 * socket. Below 2.47 the call is unknown and each app keeps the choice on its own device (`assistantChoiceWhere`).
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import { PeerIdString } from '../pairing.js';
import type { HomeCallSpec } from './call-spec.js';
import { WhombatConnectionId } from './migration.js';
import type { HomeRole } from './people.js';

/** The minor of major 2 that brings the assistant choice the Home box keeps. */
export const HOME_ASSISTANT_CHOICE_MINOR = 47;

/** The writes one person may make in an hour; past it the Home box answers `busy`. */
export const ASSISTANT_CHOICE_WRITES_PER_HOUR = 60;
/** The longest name of a Whombat or its assistant the Home box keeps. */
export const ASSISTANT_CHOICE_NAME_MAX = 80;

/** The roles whose choice the Home box keeps; a member's stays on their device. */
export const ASSISTANT_CHOICE_ROLES = ['owner', 'admin'] as const satisfies readonly HomeRole[];

/**
 * Where an app keeps the person's choice: on the Home box (`home`) from 2.47 for an owner or admin, else on its own
 * device (`device`), as before.
 */
export function assistantChoiceWhere(minor: number, role: HomeRole): 'home' | 'device' {
  if (!Number.isSafeInteger(minor) || minor < HOME_ASSISTANT_CHOICE_MINOR) return 'device';
  return (ASSISTANT_CHOICE_ROLES as readonly HomeRole[]).includes(role) ? 'home' : 'device';
}

/* Words ------------------------------------------------------------------------------------------------------------- */

/** What the Home box holds now: 128 random bits in lower-case hex, new at every write. */
export const AssistantChoiceRevision = z.string().regex(/^[0-9a-f]{32}$/);
export type AssistantChoiceRevision = z.infer<typeof AssistantChoiceRevision>;

/** A Whombat's device id on the person's account. */
export const AssistantDeviceRef = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** The person's account on that Whombat. */
export const AssistantAccountRef = z.string().regex(/^acc_[A-Za-z0-9_-]{1,64}$/);
/** The assistant's principal in the person's private Chat there. */
export const AssistantPrincipalRef = z.string().regex(/^prn_[A-Za-z0-9_-]{1,64}$/);

/** A name as the person knows it: one line, without spaces at either end. */
export const AssistantChoiceName = z
  .string()
  .min(1)
  .max(ASSISTANT_CHOICE_NAME_MAX)
  .regex(/^[^\s\p{Cc}](?:[^\p{Cc}\p{Zl}\p{Zp}]*[^\s\p{Cc}])?$/u, 'one line, trimmed');

/** The Whombat a person picked, as its own session said when they picked it: ids and names, nothing else. */
export const AssistantPin = z.strictObject({
  device: AssistantDeviceRef,
  appliance: PeerIdString,
  account: AssistantAccountRef,
  assistant: AssistantPrincipalRef,
  name: AssistantChoiceName,
  assistantName: AssistantChoiceName.nullable(),
});
export type AssistantPin = z.infer<typeof AssistantPin>;

export const ASSISTANT_RIGHTS = ['read', 'suggest', 'control'] as const;
/** What the assistant may do in this home, each right needing the one before it. */
export const AssistantRights = z
  .strictObject({ read: z.boolean(), suggest: z.boolean(), control: z.boolean() })
  .refine((r) => (!r.suggest || r.read) && (!r.control || r.suggest), 'each right needs the one before it');
export type AssistantRights = z.infer<typeof AssistantRights>;

/** The most of a Whombat's connections one choice remembers. */
export const ASSISTANT_BRING_MAX = 64;
/**
 * From 2.62: whether what this Whombat is connected to comes along to Home (`bring-along.ts`), as well as later. `handled` are
 * the connections that came, that the person left behind or that they removed here: none of them comes again by itself.
 * Ids only. Left out by an app: the Home box keeps what it had for the same Whombat, and none for another.
 */
export const AssistantBring = z.strictObject({
  on: z.boolean(),
  handled: z
    .array(WhombatConnectionId)
    .max(ASSISTANT_BRING_MAX)
    .refine((all) => new Set(all).size === all.length, 'each once'),
});
export type AssistantBring = z.infer<typeof AssistantBring>;

/** A choice as an app sends it. */
export const AssistantChoiceSet = z.discriminatedUnion('kind', [
  /** Nothing chosen: Ask lets the person pick a Whombat for every question, as it always did. */
  z.strictObject({ kind: z.literal('unset') }),
  /** “Skip for now”: the same as `unset`, without offering setup again. */
  z.strictObject({ kind: z.literal('skipped') }),
  /** No assistant for this home: no Ask until the person chooses again. */
  z.strictObject({ kind: z.literal('off') }),
  /** This Whombat, with these rights. */
  z.strictObject({
    kind: z.literal('chosen'),
    pin: AssistantPin,
    rights: AssistantRights,
    bring: AssistantBring.optional(),
  }),
]);
export type AssistantChoiceSet = z.infer<typeof AssistantChoiceSet>;

/** A choice as the Home box keeps it, with when it was made (`at`; null on `off` read back from what it couldn't read). */
export const AssistantChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unset') }),
  z.strictObject({ kind: z.literal('skipped'), at: Timestamp }),
  z.strictObject({ kind: z.literal('off'), at: Timestamp.nullable() }),
  z.strictObject({
    kind: z.literal('chosen'),
    pin: AssistantPin,
    rights: AssistantRights,
    bring: AssistantBring.optional(),
    at: Timestamp,
  }),
]);
export type AssistantChoice = z.infer<typeof AssistantChoice>;

/* `assistant.choice` ----------------------------------------------------------------------------------------------- */

export const AssistantChoiceInput = z.discriminatedUnion('action', [
  /** The person's own choice. */
  z.strictObject({ action: z.literal('read') }),
  /** Replace it, if the Home box still holds `revision` (null: nothing written yet). */
  z.strictObject({
    action: z.literal('set'),
    revision: AssistantChoiceRevision.nullable(),
    choice: AssistantChoiceSet,
  }),
]);
export type AssistantChoiceInput = z.infer<typeof AssistantChoiceInput>;
export type AssistantChoiceSetInput = Extract<AssistantChoiceInput, { action: 'set' }>;

const answer = <S extends 'choice' | 'stale'>(status: S) =>
  z
    .strictObject({
      status: z.literal(status),
      /** What the Home box holds now; null when nothing was ever written for the person. */
      revision: AssistantChoiceRevision.nullable(),
      choice: AssistantChoice,
    })
    .refine((a) => a.revision !== null || a.choice.kind === 'unset', 'a revision for anything written');

export const AssistantChoiceOutput = z.discriminatedUnion('status', [
  /** The choice now: read, or just written. */
  answer('choice'),
  /** Not written: the Home box holds another revision, which is this one. */
  answer('stale'),
]);
export type AssistantChoiceOutput = z.infer<typeof AssistantChoiceOutput>;

/**
 * Whether `output` is an answer the Home box may give to `input`: the choice to a read; to a `set`, the choice sent
 * under a new revision, or `stale` with a revision other than the one named. An app reads nothing from any other.
 */
export function assistantChoiceAnswers(input: AssistantChoiceInput, output: AssistantChoiceOutput): boolean {
  if (input.action === 'read') return output.status === 'choice';
  if (output.status === 'stale') return output.revision !== input.revision;
  return (
    output.revision !== null &&
    output.revision !== input.revision &&
    sameAssistantChoice(input.choice, output.choice)
  );
}

/* The Home box's check and what it keeps ---------------------------------------------------------------------------- */

/** A `set`, checked against the revision the Home box holds now: written only when the app saw that one. */
export function assistantChoiceSetCheck(
  input: Pick<AssistantChoiceSetInput, 'revision'>,
  held: AssistantChoiceRevision | null,
): 'write' | 'stale' {
  return input.revision === held ? 'write' : 'stale';
}

/** What the Home box keeps of a choice it writes at `at`. */
export function assistantChoiceKept(choice: AssistantChoiceSet, at: Timestamp): AssistantChoice {
  switch (choice.kind) {
    case 'unset':
      return { kind: 'unset' };
    case 'skipped':
      return { kind: 'skipped', at };
    case 'off':
      return { kind: 'off', at };
    case 'chosen':
      return {
        kind: 'chosen',
        pin: { ...choice.pin },
        rights: { ...choice.rights },
        ...(choice.bring && { bring: { on: choice.bring.on, handled: [...choice.bring.handled] } }),
        at,
      };
  }
}

/**
 * `sent` as the Home box writes it over `held` (2.62): an app that leaves `bring` out, an older one among them, doesn't lose
 * what the box holds for the same Whombat and account.
 */
export function assistantChoiceWithBring(
  sent: AssistantChoiceSet,
  held: AssistantChoice,
): AssistantChoiceSet {
  if (sent.kind !== 'chosen' || sent.bring || held.kind !== 'chosen' || !held.bring) return sent;
  const same = sent.pin.appliance === held.pin.appliance && sent.pin.account === held.pin.account;
  return same ? { ...sent, bring: held.bring } : sent;
}

/** The same choice, whenever it was made. A `bring` that only one side names is no difference: the box fills it in. */
export function sameAssistantChoice(
  a: AssistantChoice | AssistantChoiceSet,
  b: AssistantChoice | AssistantChoiceSet,
) {
  if (a.kind !== b.kind) return false;
  if (a.kind !== 'chosen' || b.kind !== 'chosen') return true;
  const p = a.pin;
  const q = b.pin;
  return (
    p.device === q.device &&
    p.appliance === q.appliance &&
    p.account === q.account &&
    p.assistant === q.assistant &&
    p.name === q.name &&
    p.assistantName === q.assistantName &&
    a.rights.read === b.rights.read &&
    a.rights.suggest === b.rights.suggest &&
    a.rights.control === b.rights.control &&
    sameBring(a.bring, b.bring)
  );
}

/**
 * Whether the Home box holds what `sent` asked for after this answer: written now (`choice`), or by an earlier try of
 * the same write whose answer was lost (`stale` with the same choice).
 */
export function assistantChoiceSettled(
  sent: AssistantChoiceSetInput,
  output: AssistantChoiceOutput,
): boolean {
  return sameAssistantChoice(sent.choice, output.choice);
}

function sameBring(a: AssistantBring | undefined, b: AssistantBring | undefined): boolean {
  if (!a || !b) return true;
  return (
    a.on === b.on && a.handled.length === b.handled.length && a.handled.every((c) => b.handled.includes(c))
  );
}

/* The call -------------------------------------------------------------------------------------------------------- */

export const ASSISTANT_CHOICE_CALL_NAMES = ['assistant.choice'] as const;
export type AssistantChoiceCallName = (typeof ASSISTANT_CHOICE_CALL_NAMES)[number];

/** For `HOME_CALLS`: an owner's or admin's own, in their sealed app session; never a screen's or an assistant's. */
export const ASSISTANT_CHOICE_CALL_SPECS = {
  'assistant.choice': {
    input: AssistantChoiceInput,
    output: AssistantChoiceOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'admin' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'people' as HomeCallSpec['changes'],
    since: HOME_ASSISTANT_CHOICE_MINOR,
  },
} as const satisfies Record<AssistantChoiceCallName, HomeCallSpec>;
