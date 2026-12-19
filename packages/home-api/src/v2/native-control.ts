/**
 * Home API 2.46: one way to control the home (docs/contracts/home-targets.md, “Native control”). Every write a person
 * makes by hand goes through the Home box's one engine, the same that runs routines, so a resident's choice, a wall
 * switch's or equipment protection can't be undone by a tap somewhere else in the app.
 *
 * - `targets.review` and `targets.choose` are how a person changes a target. From 2.46 Home offers them for every
 *   target it controls (a light, a blind, a plug, …), in every room. `permissions.policy` is gone: there is no other
 *   path to pick. An asker below 2.46 still reads `policy`, always `pilot` (`targetsPageForMinor`).
 * - `control` stays for every value. On a value a target names (its `channels`), Home handles it as that target's
 *   `set` (the review and the choice, unconfirmed, under the control's request id), so it answers as before when Home
 *   would ask nothing. `confirmation_required` applies when the change would replace another person's choice,
 *   a wall choice or one of unknown origin, and on every Ask me action on a direct light, blind or plug.
 *   When Home needs confirmation or can't act now (`protection`, `other_writer`, `waiting`, `changed`, `stale`),
 *   it sends nothing and answers `held` (`HeldError`) with the target, its revision and the
 *   control as a target intent, so the app can ask Home's review and let the person confirm. Below 2.46 `held` reads
 *   as `unsupported_version` (`errorForMinor`): an older app changes nothing. Other Ask me connector settings require a person's explicit confirmation
 *   of the exact control (`ConfirmControlError`). That confirmation grants no right to replace another choice.
 * - Group actions and scenes (`lights.off`, `scenes.apply`, a dashboard's “All off”) keep their calls and answers. The
 *   engine leaves out a target whose hold they would replace; `lights.results` says `held` for it.
 * - Home's calendar clock may be untrusted (no network after a restart). Manual control still works: timers run on
 *   Home's own clock, which keeps counting. A page says which it is (`TargetsPage.clock`); while `untrusted`, the app
 *   shows an end as the time left from Home's own time, never as a time of day. Below 2.46 the box leaves `clock` out
 *   and says a timed end isn't known.
 * - A device that can't report back (no feedback channel) ends its decision `no_feedback`: sent, never confirmed, the
 *   state stays unknown without a reading. Below 2.46 the feedback reads `unknown`.
 */
import { z } from 'zod';
import { Name, Timestamp, ValueId } from '../common.js';
import { ControlInput, ControlValue, controlValueFits, RequestId, ValueRange } from '../control.js';
import {
  HOME_NATIVE_CONTROL_MINOR,
  type HoldEnd,
  type LogicalTarget,
  type TargetChoiceResult,
  TargetClock,
  type TargetDecision,
  TargetId,
  TargetIntent,
  TargetProblem,
  type TargetsPage,
} from './targets.js';

export { HOME_NATIVE_CONTROL_MINOR };

/**
 * Why a `control` on a target's value sent nothing (from 2.46). `confirmation_required`: ask `targets.review` with
 * `{target, revision, choice: {kind: 'set', intent}}`, show its ends and send `targets.choose` only after the person
 * confirms. Any other problem: nothing to confirm now; read the target again. `name` is the target's, for the review;
 * `at` is Home's time when it answered and `clock` whether that time is trusted, so the review's ends read right without
 * the phone's clock.
 */
export const HeldError = z.object({
  code: z.literal('held'),
  value: ValueId,
  request: RequestId,
  target: TargetId,
  revision: z.int().nonnegative(),
  name: Name,
  intent: TargetIntent,
  at: Timestamp,
  clock: TargetClock,
  // Paused and restore answer `paused`, an offline device `unreachable`, a value nobody may set `not_controllable`.
  problem: TargetProblem.exclude([
    'paused',
    'restore',
    'not_allowed',
    'unsupported',
    'offline',
    'missing',
    'expired',
    'untrusted_clock',
  ]),
});
export type HeldError = z.infer<typeof HeldError>;

/** Whether a `held` answer can be reviewed and confirmed by the person. */
export function heldNeedsReview(error: Pick<HeldError, 'problem'>): boolean {
  return error.problem === 'confirmation_required';
}

/** The review a `held` answer asks for: the same set, a fresh request id. */
export function heldReviewRequest(error: HeldError, request: string) {
  return {
    target: error.target,
    revision: error.revision,
    request,
    choice: { kind: 'set' as const, intent: error.intent },
  };
}

/**
 * A personal Ask me connector setting outside the direct target actions. The original control sent nothing.
 * Only after the person checks the exact setting, send `control` once with `nextRequest` and `connectorReview`.
 * The engine binds the ticket to this person, channel, command, request and current grant. It cannot replace a hold.
 */
export const ConfirmControlError = z
  .strictObject({
    code: z.literal('confirm_control'),
    value: ValueId,
    request: RequestId,
    name: Name,
    setting: Name,
    range: ValueRange,
    set: ControlValue,
    at: Timestamp,
    expires: Timestamp,
    review: z.uuid(),
    nextRequest: RequestId,
  })
  .refine((r) => {
    const duration = Date.parse(r.expires) - Date.parse(r.at);
    return (
      r.request !== r.nextRequest && duration > 0 && duration <= 30_000 && controlValueFits(r.range, r.set)
    );
  });
export type ConfirmControlError = z.infer<typeof ConfirmControlError>;

/** Only API 2.46 and up. The original 1.x input stays strict. */
export const NativeControlInput = ControlInput.extend({ connectorReview: z.uuid().optional() });
export type NativeControlInput = z.infer<typeof NativeControlInput>;

/** The confirmed control, only for the exact setting the person picked. Confirmation itself is never automatic. */
export function confirmControlInput(
  answer: ConfirmControlError,
  sent: { value: string; request: string; set: ControlValue },
): NativeControlInput | null {
  if (answer.value !== sent.value || answer.request !== sent.request) return null;
  const a = answer.set;
  const b = sent.set;
  if (typeof a === 'object' && typeof b === 'object') {
    if (a.hue !== b.hue || a.saturation !== b.saturation) return null;
  } else if (a !== b) return null;
  const dot = answer.value.indexOf('.');
  return {
    device: answer.value.slice(0, dot),
    control: answer.value.slice(dot + 1),
    value: answer.set,
    request: answer.nextRequest,
    connectorReview: answer.review,
  };
}

/* For an older asker ---------------------------------------------------------------------------------------------- */

function decisionForMinor(decision: TargetDecision | null, minor: number): TargetDecision | null {
  if (minor >= HOME_NATIVE_CONTROL_MINOR || decision?.result.kind !== 'chosen') return decision;
  if (decision.result.feedback.status !== 'no_feedback') return decision;
  return { ...decision, result: { ...decision.result, feedback: { status: 'unknown' } } };
}

/** A timed end in Home's own clock reads as a time of day below 2.46: while that clock is untrusted, say not known. */
function endForMinor(end: HoldEnd, untrusted: boolean): HoldEnd {
  return untrusted && 'at' in end ? { kind: 'unknown' } : end;
}

function targetForMinor(t: LogicalTarget, minor: number, untrusted: boolean): LogicalTarget {
  const decision = decisionForMinor(t.decision, minor);
  const hold =
    t.hold && untrusted && 'at' in t.hold.end
      ? { ...t.hold, end: endForMinor(t.hold.end, true), extend: false }
      : t.hold;
  if (t.manualWithoutState) {
    // Older apps need a current state to offer an action. Keep the actual reading and every hold visible.
    const { manualWithoutState: _manual, ...row } = t;
    return {
      ...row,
      unavailable:
        t.state.basis === 'unknown'
          ? 'missing'
          : t.state.freshness.state === 'future'
            ? 'untrusted_clock'
            : 'stale',
      capabilities: t.capabilities.map((c) => ({ ...c, permission: 'off' })),
      hold: hold && { ...hold, resume: false, extend: false },
      decision,
    };
  }
  return decision === t.decision && hold === t.hold ? t : { ...t, decision, hold };
}

/**
 * A `targets` page as an asker at `minor` of major 2 may read it. From 2.46: no `policy`. Below: `policy` is `pilot`
 * (one engine, nothing else to pick), no `clock`, `no_feedback` reads `unknown`, and while Home's clock is untrusted a
 * timed end reads not known and can't be extended.
 */
export function targetsPageForMinor(page: TargetsPage, minor: number): TargetsPage {
  const { policy: _policy, ...permissions } = page.permissions;
  if (minor >= HOME_NATIVE_CONTROL_MINOR) return { ...page, permissions };
  const { clock, ...rest } = page;
  const untrusted = clock === 'untrusted';
  return {
    ...rest,
    permissions: { ...permissions, policy: 'pilot' },
    targets: rest.targets.map((t) => targetForMinor(t, minor, untrusted)),
  };
}

/** A `targets.choose` answer as an asker at `minor` of major 2 may read it: below 2.46 `no_feedback` reads `unknown`. */
export function targetChoiceForMinor(result: TargetChoiceResult, minor: number): TargetChoiceResult {
  if (result.status !== 'accepted') return result;
  const decision = decisionForMinor(result.decision, minor);
  return decision === result.decision ? result : { ...result, decision };
}
