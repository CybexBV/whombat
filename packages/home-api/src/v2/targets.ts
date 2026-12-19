/**
 * Home API 2.13. Home resolves a stable target to its physical channels, never by list position. From 2.46 every
 * target Home controls is changed through it (`native-control.ts`): no policy to pick, the page's clock, `no_feedback`.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import {
  ActionPermission,
  DeviceId,
  deviceOfValue,
  Name,
  Reading,
  RoomId,
  Timestamp,
  ValueId,
} from '../common.js';
import { controlValueFits, NumberRange, RequestId } from '../control.js';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../sizes.js';
import { HomeWidgetRef, parseHomeWidgetRef } from '../widgets.js';

export const HOME_TARGETS_MINOR = 13;
/** The minor of major 2 that controls every target through Home's one engine (`native-control.ts`). */
export const HOME_NATIVE_CONTROL_MINOR = 46;
/** From 2.46, whether Home's calendar time is trusted now. Timers count on Home's own clock either way. */
export const TargetClock = z.enum(['trusted', 'untrusted']);
export type TargetClock = z.infer<typeof TargetClock>;
export const TargetId = z.string().regex(/^ht_[a-z2-7]{16}$/);
export type TargetId = z.infer<typeof TargetId>;
const Revision = z.int().nonnegative();

/** Reserve space for the answer envelope. Stop before the first row that won't fit and return next. */
export function fitsHomePage(page: unknown): boolean {
  return homeJsonBytes(page) <= HOME_MESSAGE_MAX_BYTES - 256;
}

export const SourceFreshness = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['fresh', 'stale', 'future']), at: Timestamp, validUntil: Timestamp }),
  z.strictObject({ state: z.enum(['missing', 'disabled', 'unknown']) }),
]);
export type SourceFreshness = z.infer<typeof SourceFreshness>;

export const TargetState = z.discriminatedUnion('basis', [
  z.strictObject({
    basis: z.enum(['measured', 'inferred']),
    reading: Reading,
    source: ValueId,
    freshness: SourceFreshness,
  }),
  z.strictObject({
    basis: z.literal('unknown'),
    why: z.enum(['missing', 'unsupported', 'unavailable', 'private']),
  }),
]);
export type TargetState = z.infer<typeof TargetState>;

const TargetKind = z.enum([
  'light',
  'blind',
  'climate',
  'charging',
  'plug',
  'ventilation',
  'sensor',
  'unknown',
]);
const Action = z.enum(['power', 'brightness', 'position', 'stop', 'setpoint', 'current', 'speed']);
const PercentRange = NumberRange.strict().refine((r) => r.unit === '%' && r.min >= 0 && r.max <= 100);
const Range = z.union([
  z.strictObject({ kind: z.literal('on') }),
  NumberRange.strict(),
  z.strictObject({ kind: z.literal('state'), states: z.tuple([z.literal('stop')]) }),
]);

/** Unknown functions can only be reported as unavailable. Never infer a control from a reading or a name. */
export const TargetCapability = z
  .strictObject({
    action: Action,
    value: ValueId,
    range: Range,
    permission: ActionPermission,
  })
  .refine((c) => {
    switch (c.action) {
      case 'power':
        return c.range.kind === 'on';
      case 'stop':
        return c.range.kind === 'state';
      case 'setpoint':
        return c.range.kind === 'number' && c.range.unit === '°C';
      case 'current':
        return c.range.kind === 'number' && c.range.unit === 'A' && c.range.min >= 0;
      default:
        return PercentRange.safeParse(c.range).success;
    }
  });
export type TargetCapability = z.infer<typeof TargetCapability>;
const actions: Record<z.infer<typeof TargetKind>, readonly TargetCapability['action'][]> = {
  light: ['power', 'brightness'],
  blind: ['position', 'stop'],
  climate: ['setpoint'],
  charging: ['current'],
  plug: ['power'],
  ventilation: ['speed'],
  sensor: [],
  unknown: [],
};

export const HoldEnd = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['timer', 'deadline', 'schedule']), at: Timestamp }),
  z.strictObject({ kind: z.enum(['session', 'unknown']) }),
]);
export type HoldEnd = z.infer<typeof HoldEnd>;
export const TargetHold = z
  .strictObject({
    origin: z.enum(['yours', 'another', 'wall', 'unknown', 'protection']),
    scope: z.enum(['target', 'rule', 'session']),
    end: HoldEnd,
    resume: z.boolean(),
    extend: z.boolean(),
  })
  .refine(
    (h) => (!h.extend || h.end.kind === 'timer') && (h.origin !== 'protection' || (!h.resume && !h.extend)),
  );
export type TargetHold = z.infer<typeof TargetHold>;

/** A transfer has no active automation writer until the previous one has stopped and the new one is verified. */
export const TargetHandover = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('active'), writer: z.enum(['home', 'external']) }),
  z.strictObject({
    state: z.enum(['paused', 'shadow', 'transferring', 'interrupted', 'unknown']),
    writer: z.null(),
  }),
]);
export type TargetHandover = z.infer<typeof TargetHandover>;

export const TargetProblem = z.enum([
  'unsupported',
  'not_allowed',
  'expired',
  'changed',
  'paused',
  'restore',
  'protection',
  'other_writer',
  'untrusted_clock',
  'waiting',
  'stale',
  'missing',
  'offline',
  'needs_plan',
  'confirmation_required',
]);
export type TargetProblem = z.infer<typeof TargetProblem>;
export const TargetReason = z.enum([
  'manual',
  'wall',
  'rule',
  'goal',
  'schedule',
  'safety',
  'hold',
  'unknown',
]);
export const TargetIntent = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('power'), value: z.boolean() }),
  z.strictObject({ action: z.literal('stop'), value: z.literal('stop') }),
  z.strictObject({ action: z.enum(['brightness', 'position', 'speed']), value: z.number().min(0).max(100) }),
  z.strictObject({ action: z.literal('setpoint'), value: z.number() }),
  z.strictObject({ action: z.literal('current'), value: z.number().nonnegative() }),
]);
export type TargetIntent = z.infer<typeof TargetIntent>;
/** From 2.46 `no_feedback`: sent to a device that never reports back; below 2.46 it reads `unknown`. */
const Feedback = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.enum(['pending', 'not_confirmed', 'failed', 'superseded', 'unknown', 'no_feedback']),
  }),
  z.strictObject({ status: z.literal('confirmed'), at: Timestamp, reading: Reading }),
]);

/** The chosen setting may differ from the request. A receipt is not a measurement. */
export const TargetDecision = z
  .strictObject({
    request: RequestId,
    at: Timestamp,
    requested: TargetIntent,
    reason: TargetReason,
    result: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('held'), problem: TargetProblem }),
      z.strictObject({
        kind: z.literal('chosen'),
        chosen: TargetIntent,
        channel: ValueId,
        feedback: Feedback,
      }),
    ]),
  })
  .refine(({ at, result }) => {
    if (result.kind === 'held' || result.feedback.status !== 'confirmed') return true;
    const { reading } = result.feedback;
    if (Date.parse(result.feedback.at) < Date.parse(at)) return false;
    const { action, value } = result.chosen;
    if (action === 'power') return reading.kind === 'on' && reading.on === value;
    if (action === 'stop') return reading.kind === 'state' && reading.state === 'stop' && value === 'stop';
    const unit = action === 'setpoint' ? '°C' : action === 'current' ? 'A' : '%';
    return reading.kind === 'number' && reading.unit === unit && reading.value === value;
  });
export type TargetDecision = z.infer<typeof TargetDecision>;

export const LogicalTarget = z
  .strictObject({
    target: TargetId,
    revision: Revision,
    room: RoomId.nullable(),
    name: Name,
    kind: TargetKind,
    device: DeviceId,
    // Home supplies the physical binding independently of permissions and past choices.
    channels: z.partialRecord(Action, ValueId),
    state: TargetState,
    /** From 2.46, Home offers explicit personal choices even without a current reading. Never infer a toggle. */
    manualWithoutState: z.literal(true).optional(),
    capabilities: z.array(TargetCapability).max(8),
    unavailable: TargetProblem.nullable(),
    handover: TargetHandover,
    hold: TargetHold.nullable(),
    decision: TargetDecision.nullable(),
    dependencies: z
      .array(z.strictObject({ source: ValueId, freshness: SourceFreshness, required: z.boolean() }))
      .max(32),
  })
  .refine((t) => {
    const allowed = actions[t.kind];
    const channels = Object.values(t.channels);
    if (new Set(channels).size !== channels.length || channels.some((v) => deviceOfValue(v) !== t.device))
      return false;
    if (Action.options.some((action) => t.channels[action] !== undefined && !allowed.includes(action)))
      return false;
    // A bulb with both channels reports power from its switch. Only a dimmer-only bulb uses its level.
    if (
      t.kind === 'light' &&
      channels.length &&
      t.state.basis !== 'unknown' &&
      t.state.source !== (t.channels.power ?? t.channels.brightness)
    )
      return false;
    const d = t.decision;
    if (d && !allowed.includes(d.requested.action)) return false;
    if (d?.result.kind === 'chosen' && t.channels[d.result.chosen.action] !== d.result.channel) return false;
    if (t.hold?.end.kind === 'timer' && (t.kind === 'climate' || t.kind === 'charging')) return false;
    if (t.capabilities.some((c) => t.channels[c.action] !== c.value)) return false;
    if (new Set(t.capabilities.map((c) => c.action)).size !== t.capabilities.length) return false;
    if (t.manualWithoutState) {
      // Only Home can offer this. A stale page or a reading that expires in the app cannot gain permission.
      const quiet =
        t.state.basis === 'unknown'
          ? t.state.why === 'missing'
          : t.state.freshness.state === 'stale' || t.state.freshness.state === 'future';
      return (
        quiet &&
        (t.kind === 'light' || t.kind === 'blind' || t.kind === 'plug') &&
        t.unavailable === null &&
        t.handover.writer === 'home' &&
        t.hold?.origin !== 'protection' &&
        !(d?.result.kind === 'chosen' && d.result.feedback.status === 'pending') &&
        !t.dependencies.some((source) => source.required) &&
        t.capabilities.some((c) => c.permission !== 'off')
      );
    }
    if (
      t.unavailable ||
      t.state.basis === 'unknown' ||
      t.state.freshness.state !== 'fresh' ||
      t.handover.writer !== 'home' ||
      t.kind === 'unknown' ||
      t.dependencies.some((d) => d.required && d.freshness.state !== 'fresh') ||
      t.hold?.origin === 'protection'
    )
      return t.capabilities.every((c) => c.permission === 'off') && !t.hold?.resume && !t.hold?.extend;
    return true;
  });
export type LogicalTarget = z.infer<typeof LogicalTarget>;
export const TargetsInput = z.strictObject({ room: RoomId.optional(), after: Cursor.optional() });
// Home derives these for this session. They never come from the person making a request.
export const TargetPermissions = z.strictObject({
  configure: z.boolean(),
  diagnose: z.boolean(),
  manageAccess: z.boolean(),
  pauseHome: z.boolean(),
  shareSelf: z.boolean(),
  /** Only for an asker from 2.13 to 2.45, to whom a box at 2.46 or later always says `pilot`. Gone from 2.46. */
  policy: z.enum(['existing', 'pilot']).optional(),
});
export type TargetPermissions = z.infer<typeof TargetPermissions>;
export const TargetsPage = z
  .strictObject({
    privacy: z.literal('personal'),
    permissions: TargetPermissions,
    at: Timestamp,
    expires: Timestamp,
    /** From 2.46, always: whether Home's calendar time is trusted. Left out below 2.46. */
    clock: TargetClock.optional(),
    targets: z.array(LogicalTarget).max(50),
    next: Cursor.nullable(),
  })
  .refine((p) => Date.parse(p.expires) > Date.parse(p.at))
  .refine((p) => {
    const ids = p.targets.map((t) => t.target);
    const channels = p.targets.flatMap((t) => Object.values(t.channels));
    return new Set(ids).size === ids.length && new Set(channels).size === channels.length;
  })
  .refine(fitsHomePage);
export type TargetsPage = z.infer<typeof TargetsPage>;

/** Fail closed on older boxes, unrecognised data and stale cached views. No automatic retry of a choice. */
export function targetView(minor: number, data: unknown, now: number) {
  if (!Number.isSafeInteger(minor) || minor < HOME_TARGETS_MINOR)
    return { view: 'legacy', controls: [] } as const;
  const page = TargetsPage.safeParse(data);
  if (
    !page.success ||
    !Number.isFinite(now) ||
    Date.parse(page.data.at) > now ||
    Date.parse(page.data.expires) <= now ||
    ((minor < HOME_NATIVE_CONTROL_MINOR || !page.data.clock) &&
      page.data.targets.some((t) => t.manualWithoutState))
  )
    return { view: 'unavailable', controls: [] } as const;
  return {
    view: 'targets',
    page: page.data,
    controls: page.data.targets.flatMap((t) => {
      if (!targetSourcesReady(t, now)) return [];
      return t.capabilities
        .filter((c) => c.permission !== 'off')
        .map((c) => ({ target: t.target, revision: t.revision, ...c }));
    }),
  } as const;
}

/** A screen gets only shown targets. No free text, actor, location, session key, device address or history. */
export const SharedTargetsInput = z.strictObject({
  ref: HomeWidgetRef.refine((ref) => {
    const view = parseHomeWidgetRef(ref)?.view;
    return view === 'room' || view === 'lights' || view === 'blinds';
  }),
  after: Cursor.optional(),
});
const SharedTarget = z
  .strictObject({
    target: TargetId,
    revision: Revision,
    kind: z.enum(['light', 'blind']),
    power: z.enum(['on', 'off', 'unknown']),
    percent: z.number().min(0).max(100).nullable(),
    basis: z.enum(['measured', 'inferred', 'unknown']),
    result: z.enum(['pending', 'confirmed', 'not_confirmed', 'held', 'unknown']),
    end: HoldEnd.nullable(),
    controls: z.array(z.enum(['power', 'brightness', 'position', 'stop'])).max(2),
  })
  .refine(
    (t) =>
      t.controls.every((c) => actions[t.kind].includes(c)) &&
      (t.basis !== 'unknown' || (t.power === 'unknown' && t.percent === null && t.controls.length === 0)) &&
      (t.result !== 'confirmed' || t.basis === 'measured') &&
      (t.kind !== 'blind' || t.power === 'unknown'),
  );
export const SharedTargetsPage = z
  .strictObject({
    privacy: z.literal('shared'),
    expires: Timestamp,
    targets: z.array(SharedTarget).max(50),
    next: Cursor.nullable(),
  })
  .refine(fitsHomePage);
export type SharedTargetsPage = z.infer<typeof SharedTargetsPage>;

const Duration = z.int().min(0).max(86400);
export const TargetRequest = z.strictObject({
  target: TargetId,
  revision: Revision,
  request: RequestId,
  proposal: RequestId.optional(),
  choice: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('set'), intent: TargetIntent, seconds: Duration.optional() }),
    z.strictObject({ kind: z.literal('resume') }),
    z.strictObject({ kind: z.literal('extend'), seconds: Duration.positive() }),
  ]),
});
export type TargetRequest = z.infer<typeof TargetRequest>;
function targetSourcesReady(t: LogicalTarget, now: number) {
  const fresh = (f: SourceFreshness) =>
    f.state === 'fresh' && Date.parse(f.at) <= now && now < Date.parse(f.validUntil);
  return (
    Number.isFinite(now) &&
    (t.manualWithoutState || (t.state.basis !== 'unknown' && fresh(t.state.freshness))) &&
    t.dependencies.every((d) => !d.required || fresh(d.freshness))
  );
}

/** A local preflight only. The controller checks again at review, acceptance and dispatch. */
export function targetRequestFits(
  t: LogicalTarget,
  request: TargetRequest,
  now: number,
  clock: TargetClock = 'trusted',
): boolean {
  if (!LogicalTarget.safeParse(t).success || !TargetRequest.safeParse(request).success) return false;
  if (!targetSourcesReady(t, now)) return false;
  if (t.target !== request.target || t.revision !== request.revision) return false;
  const choice = request.choice;
  if (choice.kind !== 'set') {
    const hold = t.hold;
    // While Home cannot judge the deadline, only an explicit Resume can end the pause.
    if (!hold) return false;
    if (clock === 'untrusted') return choice.kind === 'resume' && hold.resume;
    if (hold.end.kind === 'unknown' || ('at' in hold.end && Date.parse(hold.end.at) <= now)) return false;
    if (choice.kind === 'resume') return hold.resume;
    return (
      hold.extend &&
      hold.end.kind === 'timer' &&
      Date.parse(hold.end.at) + choice.seconds * 1000 <= now + 86400000
    );
  }
  if (choice.seconds !== undefined && t.kind !== 'light' && t.kind !== 'blind') return false;
  return t.capabilities.some(
    (c) =>
      c.action === choice.intent.action &&
      c.permission !== 'off' &&
      controlValueFits(c.range, choice.intent.value),
  );
}

const Refusal = z.strictObject({ status: z.literal('refused'), problem: TargetProblem });
/** Home binds the opaque review to the caller, choice, revision, effective duration and expiry. */
export const TargetReview = z.discriminatedUnion('status', [
  Refusal,
  z.strictObject({
    status: z.literal('review'),
    review: RequestId,
    request: TargetRequest,
    expires: Timestamp,
    current: HoldEnd.nullable(),
    proposed: HoldEnd.nullable(),
    confirm: z.boolean(),
  }),
]);
export type TargetReview = z.infer<typeof TargetReview>;
export const TargetChoiceInput = z.strictObject({
  review: RequestId,
  request: RequestId,
  confirmed: z.boolean(),
});
export const TargetChoiceResult = z
  .discriminatedUnion('status', [
    Refusal,
    z.strictObject({
      status: z.literal('accepted'),
      request: RequestId,
      target: TargetId,
      revision: Revision,
      decision: TargetDecision.nullable(),
      hold: TargetHold.nullable(),
    }),
  ])
  .refine((r) => r.status === 'refused' || !r.decision || r.request === r.decision.request);
export type TargetChoiceResult = z.infer<typeof TargetChoiceResult>;
