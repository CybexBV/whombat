/**
 * Home API 2.30: each person's own consent to the local presence inputs bound to them (`presence.inputs`,
 * `presence.inputs.set`).
 *
 * The box's operator may bind a router, a door keypad or a tracker on the local network to one person, so it reports
 * home or away for them between their phone's own reports. From 2.30 such an input counts only after that person said
 * yes to it in their own app, and only while they share presence (`presence.ts`). Each person sees only the inputs bound
 * to them, by an opaque ref the Home box keys itself (`PresenceInputRef`), its kind, how it notices, how long a report
 * holds and the operator's name for it: never a topic, a path, a payload, a secret, an event id or anything of another
 * person's. Nobody, the owner included, reads or answers for anyone else's inputs.
 *
 * - **Consent and revoke.** A new input starts `pending` and counts for nothing. Saying yes (`given`) lets its next
 *   reports count; saying no (`revoked`) ends them at once, and when the person's presence rests on that input's last
 *   report they read `unknown` at once. Turning presence sharing off revokes every input; turning it on again leaves
 *   them revoked until the person says yes again.
 * - **One ref per binding.** The ref is keyed with the binding's person and its topic or webhook id, with a key of the
 *   box's own: an input moved to another person, or to another topic or id, is a new input and starts `pending`. A
 *   rotated webhook secret keeps the ref and the consent.
 * - **Stale guard.** A change names the `revision` the person saw; any change since (by the operator or by them on
 *   another device) answers `stale` and changes nothing. A ref that isn't one of theirs is `unknown_ref`, the same
 *   answer whether it was never there, was removed or is someone else's.
 * - **Never an empty home from missing data.** `pending`, `revoked`, an input past its `freshSeconds` and a silent one
 *   never count as away.
 *
 * Both calls are the person's own, in their own session; a linked Whombat's screen or assistant never asks them, and
 * below 2.30 they are unknown: an input then waits `pending` until its person's app can answer.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { HOME_INCIDENT_ALERTS_MINOR } from './incident-steps.js';
import { fitsHomePage } from './targets.js';

/** The minor of major 2 that brings consent to presence inputs. */
export const HOME_PRESENCE_INPUTS_MINOR = HOME_INCIDENT_ALERTS_MINOR;

/** The most inputs bound to one person; the Home box refuses an operator's file that binds more. */
export const PRESENCE_INPUTS_PER_PERSON_MAX = 8;
/** How long an input's report may hold, as the operator sets it. */
export const PRESENCE_INPUT_FRESH_MIN_SECONDS = 60;
export const PRESENCE_INPUT_FRESH_MAX_SECONDS = 43_200;

/** An input bound to a person, as the Home box names it to them: a keyed hash, never its topic, path or secret. */
export const PresenceInputRef = z.string().regex(/^pi_[A-Za-z0-9_-]{22}$/);
export type PresenceInputRef = z.infer<typeof PresenceInputRef>;

/** The person's own view of their inputs; it changes with every binding or consent change. */
export const PresenceInputsRevision = z.int().min(1).max(1_000_000_000);

/** How the input reports: an exact local MQTT topic, or a signed local webhook. */
export const PRESENCE_INPUT_KINDS = ['mqtt', 'webhook'] as const;
/** How it notices, as presence's `via` without `manual`, which only a person's own tap is. */
export const PRESENCE_INPUT_VIAS = ['wifi', 'geofence'] as const;
export const PRESENCE_INPUT_CONSENTS = ['pending', 'given', 'revoked'] as const;
export const PresenceInputConsent = z.enum(PRESENCE_INPUT_CONSENTS);
export type PresenceInputConsent = z.infer<typeof PresenceInputConsent>;

export const PresenceInputRow = z
  .strictObject({
    ref: PresenceInputRef,
    kind: z.enum(PRESENCE_INPUT_KINDS),
    via: z.enum(PRESENCE_INPUT_VIAS),
    /** The operator's name for it (`Front door keypad`), text to show; null when they gave none. */
    name: Name.nullable(),
    freshSeconds: z.int().min(PRESENCE_INPUT_FRESH_MIN_SECONDS).max(PRESENCE_INPUT_FRESH_MAX_SECONDS),
    consent: PresenceInputConsent,
    /** When the person last said yes or no; null while `pending`. */
    since: Timestamp.nullable(),
    /** Whether its reports count now: consent given while they share presence. */
    counts: z.boolean(),
  })
  .refine((r) => (r.consent === 'pending') === (r.since === null), 'pending until they answer')
  .refine((r) => !r.counts || r.consent === 'given', 'only a given consent counts');
export type PresenceInputRow = z.infer<typeof PresenceInputRow>;

const Inputs = {
  revision: PresenceInputsRevision,
  /** Whether the person shares presence; while not, no input counts. */
  sharing: z.boolean(),
  inputs: z.array(PresenceInputRow).max(PRESENCE_INPUTS_PER_PERSON_MAX),
};
const inputsHold = (o: { sharing: boolean; inputs: readonly PresenceInputRow[] }) =>
  new Set(o.inputs.map((r) => r.ref)).size === o.inputs.length &&
  o.inputs.every((r) => r.counts === (o.sharing && r.consent === 'given'));

export const PresenceInputsInput = z.strictObject({});

export const PresenceInputsOutput = z
  .strictObject(Inputs)
  .refine(inputsHold, 'each input once, counting only with consent while sharing')
  .refine(fitsHomePage);
export type PresenceInputsOutput = z.infer<typeof PresenceInputsOutput>;

/** Say yes (`consent: true`) or no to one of their own inputs, at the revision they saw. */
export const PresenceInputsSetInput = z.strictObject({
  revision: PresenceInputsRevision,
  ref: PresenceInputRef,
  consent: z.boolean(),
});
export type PresenceInputsSetInput = z.infer<typeof PresenceInputsSetInput>;

/**
 * Why nothing changed: something changed since the revision named (`stale`); no input of theirs has this ref
 * (`unknown_ref`); a yes while they don't share presence (`not_sharing`). `revision` is the one now.
 */
export const PRESENCE_INPUTS_REFUSALS = ['stale', 'unknown_ref', 'not_sharing'] as const;
export const PresenceInputsRefusal = z.enum(PRESENCE_INPUTS_REFUSALS);
export type PresenceInputsRefusal = z.infer<typeof PresenceInputsRefusal>;

export const PresenceInputsSetOutput = z.discriminatedUnion('status', [
  /** Their inputs after the change; the same revision when it changed nothing (a yes to a given input). */
  z
    .strictObject({ status: z.literal('inputs'), ...Inputs })
    .refine(inputsHold, 'each input once, counting only with consent while sharing')
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('refused'),
    why: PresenceInputsRefusal,
    revision: PresenceInputsRevision,
  }),
]);
export type PresenceInputsSetOutput = z.infer<typeof PresenceInputsSetOutput>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/** The caller's own inputs as the Home box holds them now. */
export interface PresenceInputsBox {
  readonly revision: number;
  readonly sharing: boolean;
  readonly inputs: readonly { readonly ref: string; readonly consent: PresenceInputConsent }[];
}

/**
 * What the Home box does with `presence.inputs.set`, checked in this order, nothing changed by a refusal:
 * 1. Another revision: `stale`.
 * 2. No input of theirs with this ref: `unknown_ref`.
 * 3. A yes while they don't share presence: `not_sharing`.
 * 4. Already as asked (`keep`, the revision stays), else `change` to `given` or `revoked`. A no always changes a
 *    `pending` input to `revoked`, so the person's answer is kept.
 */
export function presenceInputsSetCheck(
  input: PresenceInputsSetInput,
  box: PresenceInputsBox,
):
  | { readonly do: 'refuse'; readonly why: PresenceInputsRefusal }
  | { readonly do: 'keep' }
  | { readonly do: 'change'; readonly to: 'given' | 'revoked' } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  const row = box.inputs.find((r) => r.ref === input.ref);
  if (!row) return { do: 'refuse', why: 'unknown_ref' };
  if (input.consent && !box.sharing) return { do: 'refuse', why: 'not_sharing' };
  const to = input.consent ? 'given' : 'revoked';
  return row.consent === to ? { do: 'keep' } : { do: 'change', to };
}

/**
 * Whether a report from an input counts for its person now: only with their consent given, while they share presence.
 * Everything else (pending, revoked, not sharing, an input the box no longer binds) says nothing, never away.
 */
export function presenceInputCounts(
  row: { readonly consent: PresenceInputConsent } | null,
  sharing: boolean,
): boolean {
  return row !== null && sharing && row.consent === 'given';
}
