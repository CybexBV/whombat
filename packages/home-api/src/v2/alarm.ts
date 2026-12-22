/**
 * Home API 2.34: the local alarm and its locks and gates, disconnected (`alarm`, `alarm.arm`, `alarm.disarm`,
 * `alarm.acknowledge`, `alarm.reset`, `alarm.access.release`, `alarm.access.secure`, and the owner's setup calls in
 * `alarm-setup.ts`). The words and the setup are in `alarm-model.ts`.
 *
 * - **Status for everyone on the box, by role.** `alarm` answers each partition's phase, mode, delays and bypasses,
 *   what keeps it from arming, the zones, sirens, locks and gates by id and name, the latched incidents (never who
 *   acknowledged them) and lockouts. Each person also hears their own grants (`you`) and what needs doing
 *   (`needed`), marked where they can do it themselves. Only the owner hears what stands between the alarm and driving
 *   equipment (`gaps`). `alarmStatusFor` makes each person's copy from one view, field by field.
 * - **Every power is its own grant.** Arming a partition, disarming it (which also lets a person bypass its zones when
 *   arming and acknowledge its incidents), and releasing each lock or gate are separate grants to named people in the
 *   setup. No role implies one. Resetting a partition also needs an owner or admin; securing a lock or gate any person.
 *   Disarming and releasing come only from the home network unless the partition or access point allows a remote
 *   route, and three refused attempts in ten minutes lock that target for five.
 * - **Persons only.** A linked Whombat's screen and assistant ask none of these calls. No call takes an alert, an
 *   answer to one or a role: an answer to an alarm incident acknowledges the notification and nothing else, and a
 *   grant comes only from the owner's setup. The box's root socket answers only `alarm` (`ALARM_SUPPORT_CALLS`), so
 *   support reads the alarm and never operates or sets it up.
 * - **Revision guards.** Every request names the revision `alarm` answered; when the alarm moved since, it is refused
 *   (`stale`) and the app reads again before the person asks again. Nothing is retried by itself.
 * - **Shadow only.** The alarm's outputs are disconnected in 2.34 (`outputs: 'disconnected'`). Arming, disarming,
 *   acknowledging and resetting change the alarm's own state, in `shadow`, as a rehearsal; a siren is told nothing. A
 *   release or secure that passes every check is recorded and `withheld`: no lock or gate moves.
 *
 * Refusals are answers of the calls with fixed words, so 2.34 adds no error code and no live message. Below 2.34 the
 * calls are `unknown_call`.
 */
import { z } from 'zod';
import { DeviceId, Timestamp } from '../common.js';
import { AlarmProof } from './alarm-live.js';
import {
  ALARM_ACCESS_MAX,
  ALARM_DOORS_MAX,
  ALARM_FIT_WHYS,
  ALARM_GRANTS_MAX,
  ALARM_LATCH_KINDS,
  ALARM_MODES,
  ALARM_PARTITIONS_MAX,
  ALARM_SIRENS_MAX,
  ALARM_ZONES_MAX,
  AlarmAccessKind,
  AlarmDigest,
  AlarmFit,
  AlarmFitWhy,
  AlarmItemId,
  AlarmItemRef,
  AlarmLatchKind,
  AlarmMode,
  AlarmName,
  type AlarmPersonGrant,
  AlarmPhase,
  AlarmRevision,
  AlarmRuns,
  AlarmSetupRevision,
  AlarmZoneType,
  HOME_ALARM_MINOR,
} from './alarm-model.js';
import {
  AlarmGrantSet,
  AlarmOperationInput,
  AlarmOperationOutput,
  AlarmSetupInput,
  AlarmSetupOutput,
  AlarmSetupPreviewInput,
  AlarmSetupPreviewOutput,
  AlarmSetupSaveInput,
  AlarmSetupSaveOutput,
  alarmSetupRouteAllowed,
} from './alarm-setup.js';
import type { HomeCallSpec } from './calls.js';
import { type HomeRole, PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const ids = (max: number) => z.array(AlarmItemId).max(max).refine(unique, 'each once');
const LATCHES_MAX = ALARM_PARTITIONS_MAX * ALARM_LATCH_KINDS.length;

/** How long an `alarm` answer counts as current for offering a person's controls. */
export const ALARM_STATUS_FRESH_SECONDS = 30;

/* `alarm` -------------------------------------------------------------------------------------------------------- */

/**
 * What keeps a partition from arming now, item by item, in all its modes: a zone open, stale (lost, quiet beyond its
 * supervision, or not confirmed since a restart), unknown, or tampered; a lock or gate that must be secured to arm and
 * isn't, or whose feedback isn't fresh. `tamper` says the zone's tamper input reads tampered, which a bypass never lifts.
 */
export const AlarmBlocker = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('zone'),
      id: AlarmItemId,
      problem: z.enum(['open', 'stale', 'unknown', 'tamper']),
      tamper: z.boolean(),
    })
    .refine((b) => b.problem !== 'tamper' || b.tamper, 'tampered'),
  z.strictObject({ kind: z.literal('access'), id: AlarmItemId, problem: z.enum(['stale', 'not_secured']) }),
  /* From 2.59: a lock or gate of the home, by its device; and, while live, the home itself. */
  z.strictObject({ kind: z.literal('door'), id: DeviceId, problem: z.enum(['stale', 'not_secured']) }),
  z.strictObject({ kind: z.literal('home'), id: z.enum(['paused', 'clock']), problem: z.literal('home') }),
]);
export type AlarmBlocker = z.infer<typeof AlarmBlocker>;

export const AlarmPartitionRow = z
  .strictObject({
    id: AlarmItemId,
    name: AlarmName,
    modes: z.array(AlarmMode).min(1).max(ALARM_MODES.length).refine(unique, 'each mode once'),
    phase: AlarmPhase,
    /** The mode armed, being armed or triggered in; null when disarmed, in fault, or set off by a 24-hour zone. */
    mode: AlarmMode.nullable(),
    since: Timestamp,
    /** When the exit or entry delay ends. */
    deadline: Timestamp.nullable(),
    /** When the triggered period ends. */
    sirenUntil: Timestamp.nullable(),
    /** Whether the triggered period would sound the sirens; they are told nothing while disconnected. */
    audible: z.boolean(),
    bypassed: ids(ALARM_ZONES_MAX),
    maxBypass: z.int().min(0).max(ALARM_ZONES_MAX),
    remoteDisarm: z.boolean(),
    /** From 2.59: what the asker needs to disarm it here and now, besides the right. */
    proof: z.enum(['none', 'passkey', 'code']).optional(),
    panic: z.enum(['off', 'silent', 'audible']).optional(),
    blocking: z.array(AlarmBlocker).max(ALARM_ZONES_MAX + ALARM_ACCESS_MAX + ALARM_DOORS_MAX + 2),
    /** From 2.59: codes on the asking device don't work until then, after wrong ones. Before it: disarming here is locked. */
    lockedUntil: Timestamp.nullable(),
  })
  .refine(
    (p) => (p.deadline !== null) === (p.phase === 'exit' || p.phase === 'entry'),
    'a deadline in a delay',
  )
  .refine((p) => (p.sirenUntil !== null) === (p.phase === 'triggered'), 'a siren time when triggered')
  .refine((p) => !p.audible || p.phase === 'triggered', 'audible when triggered')
  .refine(
    (p) =>
      p.phase === 'triggered' ||
      (p.mode !== null) === (p.phase === 'exit' || p.phase === 'armed' || p.phase === 'entry'),
    'a mode while armed',
  )
  .refine((p) => p.mode === null || p.modes.includes(p.mode), 'one of its modes')
  .refine(
    (p) => p.bypassed.length === 0 || !(p.phase === 'disarmed' || p.phase === 'fault'),
    'bypassed while armed',
  )
  .refine((p) => unique(p.blocking.map((b) => `${b.kind}:${b.id}`)), 'each item once');
export type AlarmPartitionRow = z.infer<typeof AlarmPartitionRow>;

export const AlarmZoneRow = z.strictObject({
  id: AlarmItemId,
  name: AlarmName,
  partition: AlarmItemId,
  type: AlarmZoneType,
  modes: z.array(AlarmMode).max(ALARM_MODES.length).refine(unique, 'each mode once'),
  bypassable: z.boolean(),
  /* From 2.59. */
  now: z.enum(['clear', 'active', 'unknown']).optional(),
  heard: Timestamp.nullable().optional(),
  /**
   * False after a restart of the Home box until the sensor reports: it is watched, but nobody knows how it stood
   * meanwhile. A person may arm with it (`alarm.arm`'s `unconfirmed`).
   */
  confirmed: z.boolean().optional(),
  battery: z.enum(['ok', 'low', 'unknown']).optional(),
  fit: AlarmFit.optional(),
  fitWhy: z.array(AlarmFitWhy).max(ALARM_FIT_WHYS.length).refine(unique, 'each once').optional(),
});
export type AlarmZoneRow = z.infer<typeof AlarmZoneRow>;

export const AlarmSirenRow = z.strictObject({
  id: AlarmItemId,
  name: AlarmName,
  partitions: ids(ALARM_PARTITIONS_MAX).min(1),
  /** What the alarm tells it now; nothing reaches it while the outputs are disconnected. */
  told: z.boolean(),
});
export type AlarmSirenRow = z.infer<typeof AlarmSirenRow>;

export const AlarmAccessRow = z.strictObject({
  id: AlarmItemId,
  name: AlarmName,
  kind: AlarmAccessKind,
  partition: AlarmItemId.nullable(),
  armRequiresSecured: z.boolean(),
  remoteRelease: z.boolean(),
  /** Its feedback now: `unknown` when not fresh. */
  secured: z.enum(['secured', 'not_secured', 'unknown']),
  lockedUntil: Timestamp.nullable(),
});
export type AlarmAccessRow = z.infer<typeof AlarmAccessRow>;

/** One latched incident: it stays until a person acknowledges it and an owner or admin resets it. Never who did. */
export const AlarmLatchRow = z.strictObject({
  id: z.int().min(1),
  partition: AlarmItemId,
  kind: AlarmLatchKind,
  items: z.array(AlarmItemRef).max(64),
  openedAt: Timestamp,
  updatedAt: Timestamp,
  count: z.int().min(1),
  acknowledgedAt: Timestamp.nullable(),
  /** From 2.59: what set it off, when that is not a zone opening. */
  cause: z.enum(['panic', 'exit_error', 'sensor_lost', 'radio_lost', 'home_off', 'other_writer']).optional(),
});
export type AlarmLatchRow = z.infer<typeof AlarmLatchRow>;

/**
 * Something that needs doing, with whether the asker can do it (`you`). An incident to acknowledge (a person who may
 * disarm the partition) and to reset after (an owner or admin who may disarm it), a partition in fault (an owner or
 * admin who may disarm it disarms it). The owner alone also hears: set up again (the saved setup can't be read),
 * rehearse in shadow (the alarm is off), the walk test's zones left (in shadow), and grants that name people no longer
 * on the box.
 */
export const AlarmNeed = z.discriminatedUnion('need', [
  z.strictObject({
    need: z.literal('acknowledge'),
    partition: AlarmItemId,
    latches: z.array(z.int().min(1)).min(1).max(ALARM_LATCH_KINDS.length),
    you: z.boolean(),
  }),
  z.strictObject({
    need: z.literal('reset'),
    partition: AlarmItemId,
    latches: z.array(z.int().min(1)).min(1).max(ALARM_LATCH_KINDS.length),
    you: z.boolean(),
  }),
  z.strictObject({ need: z.literal('fault'), partition: AlarmItemId, you: z.boolean() }),
  z.strictObject({ need: z.literal('setup') }),
  z.strictObject({ need: z.literal('shadow') }),
  z.strictObject({ need: z.literal('walk_test'), zones: ids(ALARM_ZONES_MAX).min(1) }),
  z.strictObject({
    need: z.literal('review_grants'),
    people: z.array(PersonId).min(1).max(ALARM_GRANTS_MAX).refine(unique, 'each once'),
  }),
  /*
   * From 2.59: the steps before it can be live (the owner), a phone nobody can be warned on, and an own code. `left` is
   * the length of `alarmStepsLeft`: neither counts the release or the owner's own approval.
   */
  z.strictObject({ need: z.literal('steps'), left: z.int().min(1).max(6) }),
  z.strictObject({ need: z.literal('reach') }),
  z.strictObject({ need: z.literal('code') }),
]);
export type AlarmNeed = z.infer<typeof AlarmNeed>;

/**
 * What stands between this setup and driving equipment, for the owner: the transfer gate's missing items, bound to the
 * setup's digest and the Home box's alarm engine, the zones the shadow walk test hasn't seen both ways, and grants that
 * name people no longer on the box. In 2.34 the release never clears live outputs and they stay disconnected, so both
 * are always missing.
 */
export const ALARM_TRANSFER_GAPS = [
  'security_review',
  'handback_rehearsal',
  'walk_test',
  'owner_enable',
  'release_not_cleared',
  'outputs_disconnected',
  /* From 2.59. */
  'setup_check',
  'alert_test',
  'siren_test',
] as const;
export const AlarmGaps = z
  .strictObject({
    digest: AlarmDigest,
    engine: z.string().regex(/^local-alarm\/[1-9]\d{0,3}$/),
    missing: z.array(z.enum(ALARM_TRANSFER_GAPS)).max(ALARM_TRANSFER_GAPS.length).refine(unique, 'each once'),
    walkTestPending: ids(ALARM_ZONES_MAX),
    peopleGone: z.array(PersonId).max(ALARM_GRANTS_MAX).refine(unique, 'each once'),
  })
  .refine((g) => g.walkTestPending.length > 0 === g.missing.includes('walk_test'), 'the walk test’s zones');
export type AlarmGaps = z.infer<typeof AlarmGaps>;

export const ALARM_FAULTS = [
  'config_unreadable',
  'state_unreadable',
  'state_missing',
  'state_mismatch',
] as const;

export const AlarmInput = z.strictObject({});
export type AlarmInput = z.infer<typeof AlarmInput>;

const AlarmViewShape = z.strictObject({
  status: z.literal('alarm'),
  revision: AlarmRevision,
  setupRevision: AlarmSetupRevision,
  operation: AlarmRuns,
  /** `connected` only while live: sirens sound and people are alerted. */
  outputs: z.enum(['disconnected', 'connected']),
  /** Why the alarm started in fault: it watches silently until a person who may disarm takes it out. */
  fault: z.enum(ALARM_FAULTS).nullable(),
  /** Another Core took the alarm over; this one answers nothing else. */
  fenced: z.boolean(),
  checked: Timestamp,
  partitions: z.array(AlarmPartitionRow).max(ALARM_PARTITIONS_MAX),
  zones: z.array(AlarmZoneRow).max(ALARM_ZONES_MAX),
  sirens: z.array(AlarmSirenRow).max(ALARM_SIRENS_MAX),
  access: z.array(AlarmAccessRow).max(ALARM_ACCESS_MAX),
  latches: z.array(AlarmLatchRow).max(LATCHES_MAX),
  you: AlarmGrantSet,
  needed: z.array(AlarmNeed).max(32),
  gaps: AlarmGaps.nullable(),
  /** From 2.59: whether the asker has a code of their own, and whether they ask from a shared device. */
  mine: z.strictObject({ code: z.boolean(), shared: z.boolean() }).optional(),
  /** From 2.59: whether an alert would leave the box now, and how many of the people it is for would get it. */
  reach: z.strictObject({ link: z.boolean(), people: z.int().min(0), of: z.int().min(0) }).optional(),
});

const AlarmView = AlarmViewShape.refine(
  (s) => (s.partitions.length === 0) === (s.fault === 'config_unreadable'),
  'partitions unless the setup is unreadable',
)
  .refine((s) => (s.setupRevision === 0) === (s.partitions.length === 0), 'a setup with its revision')
  .refine((s) => (s.outputs === 'connected') === (s.operation === 'live'), 'connected only when live')
  .refine((s) => alarmViewProblems(s).length === 0, 'every reference names a part of the alarm')
  .refine(fitsHomePage);

export const AlarmStatusOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('none') }),
  AlarmView,
]);
export type AlarmStatusOutput = z.infer<typeof AlarmStatusOutput>;
export type AlarmStatus = Extract<AlarmStatusOutput, { status: 'alarm' }>;

/** Where a view names a part it doesn't hold, by path; empty when every reference holds. */
export function alarmViewProblems(s: Omit<z.infer<typeof AlarmViewShape>, 'needed' | 'gaps'>): string[] {
  const problems: string[] = [];
  const parts = new Set(s.partitions.map((p) => p.id));
  const zones = new Map(s.zones.map((z) => [z.id, z]));
  const access = new Set(s.access.map((a) => a.id));
  const sirens = new Set(s.sirens.map((r) => r.id));
  const all = [...parts, ...zones.keys(), ...access, ...sirens];
  if (!unique(all)) problems.push('ids');
  s.zones.forEach((z, i) => {
    if (!parts.has(z.partition)) problems.push(`zones.${i}.partition`);
  });
  s.sirens.forEach((r, i) => {
    if (!r.partitions.every((p) => parts.has(p))) problems.push(`sirens.${i}.partitions`);
  });
  s.access.forEach((a, i) => {
    if (a.partition !== null && !parts.has(a.partition)) problems.push(`access.${i}.partition`);
  });
  s.partitions.forEach((p, i) => {
    if (!p.bypassed.every((z) => zones.get(z)?.partition === p.id)) problems.push(`partitions.${i}.bypassed`);
    p.blocking.forEach((b, j) => {
      // A door is the home's own lock or gate, and `home` the home itself: neither is a part listed here.
      const known =
        b.kind === 'zone'
          ? zones.get(b.id)?.partition === p.id
          : b.kind === 'access'
            ? access.has(b.id)
            : true;
      if (!known) problems.push(`partitions.${i}.blocking.${j}`);
    });
  });
  const has = {
    partition: parts,
    zone: new Set(zones.keys()),
    siren: sirens,
    access,
    sounder: new Set<string>(),
  };
  s.latches.forEach((l, i) => {
    if (!parts.has(l.partition)) problems.push(`latches.${i}.partition`);
    if (!l.items.every((r) => has[r.kind].has(r.id))) problems.push(`latches.${i}.items`);
  });
  if (!unique(s.latches.map((l) => l.id))) problems.push('latches');
  if (!unique(s.latches.map((l) => `${l.partition}:${l.kind}`))) problems.push('latches');
  for (const key of ['arm', 'disarm'] as const)
    if (!s.you[key].every((p) => parts.has(p))) problems.push(`you.${key}`);
  if (!s.you.access.every((a) => access.has(a))) problems.push('you.access');
  return problems;
}

/* The person's requests ------------------------------------------------------------------------------------------ */

export const AlarmArmInput = z.strictObject({
  revision: AlarmRevision,
  partition: AlarmItemId,
  mode: AlarmMode,
  /**
   * Zones to leave out for this armed period. It needs what disarming needs: the disarm grant, the home network unless
   * the partition allows it from elsewhere (`remoteDisarm`), and `proof`. It never lifts tamper.
   */
  bypass: ids(ALARM_ZONES_MAX),
  /** From 2.59: zones not heard since the Home box restarted that the person looked at themselves. They stay watched. */
  unconfirmed: ids(ALARM_ZONES_MAX).optional(),
  /** From 2.59: with a `bypass`, what the partition's `proof` asks for: a touch, or the person's own code. */
  proof: AlarmProof.optional(),
});
export type AlarmArmInput = z.infer<typeof AlarmArmInput>;

/** Disarm. While it counts down or sounds, a moved `revision` never makes this `stale`: a person at the door is not late. */
export const AlarmDisarmInput = z.strictObject({
  revision: AlarmRevision,
  partition: AlarmItemId,
  /** From 2.59: where the partition's `proof` asks for it. */
  proof: AlarmProof.optional(),
});
export type AlarmDisarmInput = z.infer<typeof AlarmDisarmInput>;

/** Acknowledge or reset one partition. */
export const AlarmPartitionInput = z.strictObject({
  revision: AlarmRevision,
  partition: AlarmItemId,
  /** From 2.59: on a shared device, the person's own code (`mine.shared`); refused with `code_needed` without it. */
  proof: AlarmProof.optional(),
});
export type AlarmPartitionInput = z.infer<typeof AlarmPartitionInput>;

/** Release or secure one lock or gate. */
export const AlarmAccessInput = z.strictObject({
  revision: AlarmRevision,
  access: AlarmItemId,
  /**
   * From 2.59: to release on a shared device, the person's own code (`mine.shared`); refused with `code_needed` without
   * it. Securing needs none.
   */
  proof: AlarmProof.optional(),
});
export type AlarmAccessInput = z.infer<typeof AlarmAccessInput>;

/**
 * Why a request changed nothing:
 * - `stale`: the alarm moved since the revision named.
 * - `not_granted`: no grant of theirs allows this (arming, disarming, bypassing, acknowledging, resetting, releasing).
 * - `remote_not_allowed`: disarming or releasing here only from the home network.
 * - `locked_out`: after too many wrong codes on this device, for a while (`lockedUntil`). Below 2.59: refused three times in
 *   ten minutes.
 * - `owner_only`: only an owner or admin takes a partition out of fault.
 * - `unknown_target`: no such partition, mode, lock or gate.
 * - `not_ready`: arming criteria (`items`), a zone that can't be bypassed, more bypasses than allowed, or a reset whose
 *   cause is still there (the latches it left, `items`; those whose cause was gone are reset).
 * - `unacknowledged`: acknowledge the incident first (`items`).
 * - `disarm_first`: acknowledging doesn't stop the alarm, resetting needs it disarmed, and a lock or gate tied to an
 *   armed partition stays shut.
 * - `nothing_to_do`: already armed, disarmed, unlocked, locked, or nothing to acknowledge or reset.
 * - `feedback_stale`: Home doesn't know the lock's or gate's state now, so nothing is done.
 * - `obstructed`: the gate's obstruction input is active or not fresh.
 * - `grant_changed`: the output's catalogue terms or physical channel changed since the setup was saved.
 * - `fault`: the alarm lost its state; a lock or gate stays as it is until someone looks.
 * - `off`: no alarm is set up, or it is switched off.
 * - `fenced`, `not_saved`, `busy`: another Core runs the alarm, it could not record this, or too much at once.
 */
export const ALARM_REFUSALS = [
  'stale',
  'not_granted',
  'remote_not_allowed',
  'locked_out',
  'owner_only',
  'unknown_target',
  'not_ready',
  'unacknowledged',
  'disarm_first',
  'nothing_to_do',
  'feedback_stale',
  'obstructed',
  'grant_changed',
  'fault',
  'off',
  'fenced',
  'not_saved',
  'busy',
  /*
   * From 2.59. `code_needed`, `passkey_needed`: ask again with it. `code_wrong`: not this person's code, or they have
   * none (never which); five wrong codes on a device in ten minutes lock that device's codes, never another phone.
   * `passkey_failed`: the touch didn't check out. `paused`: control is paused, so a live alarm couldn't sound.
   */
  'code_needed',
  'code_wrong',
  'passkey_needed',
  'passkey_failed',
  'paused',
] as const;
export const AlarmRefusal = z.enum(ALARM_REFUSALS);
export type AlarmRefusal = z.infer<typeof AlarmRefusal>;

/** What a refusal is about: a zone or lock that keeps a partition from arming, or a latch to acknowledge first. */
export const AlarmRefusalItem = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('zone'),
    id: AlarmItemId,
    problem: z.enum(['open', 'stale', 'unknown', 'tamper', 'not_bypassable', 'unconfirmed']),
  }),
  z.strictObject({ kind: z.literal('access'), id: AlarmItemId, problem: z.enum(['stale', 'not_secured']) }),
  /* From 2.59. */
  z.strictObject({ kind: z.literal('door'), id: DeviceId, problem: z.enum(['stale', 'not_secured']) }),
  z.strictObject({ kind: z.literal('latch'), id: z.int().min(1), latch: AlarmLatchKind }),
]);
export type AlarmRefusalItem = z.infer<typeof AlarmRefusalItem>;

const Refused = z.strictObject({
  status: z.literal('refused'),
  why: AlarmRefusal,
  items: z.array(AlarmRefusalItem).max(ALARM_ZONES_MAX + ALARM_ACCESS_MAX),
  revision: AlarmRevision,
});

/** Arming, disarming, acknowledging or resetting: done in the alarm's own state, or refused. */
export const AlarmRequestOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done'), revision: AlarmRevision }),
  Refused,
]);
export type AlarmRequestOutput = z.infer<typeof AlarmRequestOutput>;

/** Releasing or securing: every check passed and it was recorded, and nothing moved (`withheld`); or refused. */
export const AlarmAccessOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('withheld'), revision: AlarmRevision }),
  Refused,
]);
export type AlarmAccessOutput = z.infer<typeof AlarmAccessOutput>;

/* What the Home box's alarm says, as the contract says it -------------------------------------------------------- */

const ENGINE_WHY: Readonly<Record<string, AlarmRefusal>> = {
  stale_revision: 'stale',
  ...Object.fromEntries(ALARM_REFUSALS.map((w) => [w, w])),
};

/**
 * The refusal a person hears for the reason the Home box's alarm gave. Any reason the contract doesn't name (none
 * arises from a person's own call) is `not_granted`: nothing happened.
 */
export function alarmRefusal(why: string): AlarmRefusal {
  return Object.hasOwn(ENGINE_WHY, why) ? (ENGINE_WHY[why] as AlarmRefusal) : 'not_granted';
}

const LATCH_ID = /^[1-9]\d{0,8}$/;

/**
 * The items of the alarm's refusal as the contract says them: a latch by its number and kind, a zone or a lock or gate
 * by id, as `kindOf` finds it in the setup. An item the setup doesn't hold is left out; the refusal stays.
 */
export function alarmRefusalItems(
  items: readonly { readonly id: string; readonly problem: string }[],
  kindOf: (id: string) => 'zone' | 'access' | null,
): AlarmRefusalItem[] {
  const out: AlarmRefusalItem[] = [];
  for (const { id, problem } of items) {
    const latch = AlarmLatchKind.safeParse(problem);
    const item: unknown = LATCH_ID.test(id)
      ? latch.success
        ? { kind: 'latch', id: Number(id), latch: latch.data }
        : null
      : { kind: kindOf(id), id, problem };
    const read = AlarmRefusalItem.safeParse(item);
    if (read.success && out.length < ALARM_ZONES_MAX + ALARM_ACCESS_MAX) out.push(read.data);
  }
  return out;
}

/* Role-aware views ----------------------------------------------------------------------------------------------- */

/** The person asking, as the Home box knows them. */
export interface AlarmViewer {
  readonly person: PersonId;
  readonly role: HomeRole;
}

export type AlarmStatusBase = Omit<AlarmStatus, 'you' | 'needed'>;

/** A person's grants, only for the parts the view holds: a grant for a part it doesn't show reaches nobody. */
function grantIn(
  g: Pick<AlarmPersonGrant, 'arm' | 'disarm' | 'access'> | undefined,
  base: Pick<AlarmStatusBase, 'partitions' | 'access'>,
): AlarmGrantSet {
  const parts = new Set(base.partitions.map((p) => p.id));
  const access = new Set(base.access.map((a) => a.id));
  return {
    arm: (g?.arm ?? []).filter((p) => parts.has(p)),
    disarm: (g?.disarm ?? []).filter((p) => parts.has(p)),
    access: (g?.access ?? []).filter((a) => access.has(a)),
  };
}

/** What `alarm.live` waits for besides the home's own steps: the release (twice) and the owner's approval. */
const NOT_A_STEP: ReadonlySet<string> = new Set([
  'release_not_cleared',
  'outputs_disconnected',
  'owner_enable',
]);

/**
 * What needs doing, as `viewer` may hear it, with whether they can do it themselves (`you`, from their grants and
 * role). The owner alone also hears the setup's needs, from `gaps`.
 */
export function alarmNeeds(s: Omit<AlarmStatus, 'needed'>, role: HomeRole): AlarmNeed[] {
  const out: AlarmNeed[] = [];
  const mayDisarm = (p: string) => s.you.disarm.includes(p);
  if (s.fault === 'config_unreadable' && role === 'owner') out.push({ need: 'setup' });
  for (const p of s.partitions) {
    const mine = s.latches.filter((l) => l.partition === p.id);
    const open = mine.filter((l) => l.acknowledgedAt === null).map((l) => l.id);
    if (p.phase === 'fault')
      out.push({ need: 'fault', partition: p.id, you: role !== 'member' && mayDisarm(p.id) });
    if (open.length) out.push({ need: 'acknowledge', partition: p.id, latches: open, you: mayDisarm(p.id) });
    else if (mine.length && p.phase === 'disarmed')
      out.push({
        need: 'reset',
        partition: p.id,
        latches: mine.map((l) => l.id),
        you: role !== 'member' && mayDisarm(p.id),
      });
  }
  const gaps = s.gaps;
  if (role === 'owner' && s.partitions.length > 0) {
    if (s.operation === 'off') out.push({ need: 'shadow' });
    if (s.operation === 'shadow' && gaps && gaps.walkTestPending.length > 0)
      out.push({ need: 'walk_test', zones: [...gaps.walkTestPending] });
    if (gaps && gaps.peopleGone.length > 0) out.push({ need: 'review_grants', people: [...gaps.peopleGone] });
    // From 2.59 (`reach` says so): as many as `alarmStepsLeft` lists. Neither counts what only the release can close,
    // nor the owner's own approval, which comes after them.
    const left = (gaps?.missing ?? []).filter((m) => !NOT_A_STEP.has(m));
    // Also once it is live: it still guards, but not as it was checked (a replaced sensor, a phone that is gone).
    if (s.reach && s.operation !== 'off' && left.length > 0) out.push({ need: 'steps', left: left.length });
  }
  if (s.operation === 'live' && s.reach && (!s.reach.link || s.reach.people === 0))
    out.push({ need: 'reach' });
  if (s.mine && !s.mine.code && s.you.disarm.length > 0) out.push({ need: 'code' });
  return out;
}

function copyBlocker(b: AlarmBlocker): AlarmBlocker {
  switch (b.kind) {
    case 'zone':
      return { kind: 'zone', id: b.id, problem: b.problem, tamper: b.tamper };
    case 'access':
      return { kind: 'access', id: b.id, problem: b.problem };
    case 'door':
      return { kind: 'door', id: b.id, problem: b.problem };
    case 'home':
      return { kind: 'home', id: b.id, problem: b.problem };
  }
}

/**
 * `alarm` as `viewer` hears it, from the Home box's one view and the setup's grants: each part copied field by field,
 * their own grants as `you` (for the parts the view holds) and nobody else's, what needs doing for them, and the gaps for the owner alone. A field a
 * later minor adds to a row reaches nobody through this copy.
 */
export function alarmStatusFor(
  base: AlarmStatusBase,
  grants: readonly AlarmPersonGrant[],
  viewer: AlarmViewer,
): AlarmStatus {
  const you = grantIn(
    grants.find((g) => g.person === viewer.person),
    base,
  );
  const g = viewer.role === 'owner' ? base.gaps : null;
  const status: Omit<AlarmStatus, 'needed'> = {
    status: 'alarm',
    revision: base.revision,
    setupRevision: base.setupRevision,
    operation: base.operation,
    outputs: base.outputs,
    fault: base.fault,
    fenced: base.fenced,
    checked: base.checked,
    partitions: base.partitions.map((p) => ({
      id: p.id,
      name: p.name,
      modes: [...p.modes],
      phase: p.phase,
      mode: p.mode,
      since: p.since,
      deadline: p.deadline,
      sirenUntil: p.sirenUntil,
      audible: p.audible,
      bypassed: [...p.bypassed],
      maxBypass: p.maxBypass,
      remoteDisarm: p.remoteDisarm,
      ...(p.proof ? { proof: p.proof } : {}),
      ...(p.panic ? { panic: p.panic } : {}),
      blocking: p.blocking.map(copyBlocker),
      lockedUntil: p.lockedUntil,
    })),
    zones: base.zones.map((z) => ({
      id: z.id,
      name: z.name,
      partition: z.partition,
      type: z.type,
      modes: [...z.modes],
      bypassable: z.bypassable,
      ...(z.now ? { now: z.now } : {}),
      ...(z.heard !== undefined ? { heard: z.heard } : {}),
      ...(z.confirmed !== undefined ? { confirmed: z.confirmed } : {}),
      ...(z.battery ? { battery: z.battery } : {}),
      ...(z.fit ? { fit: z.fit } : {}),
      ...(z.fitWhy ? { fitWhy: [...z.fitWhy] } : {}),
    })),
    sirens: base.sirens.map((r) => ({ id: r.id, name: r.name, partitions: [...r.partitions], told: r.told })),
    access: base.access.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      partition: a.partition,
      armRequiresSecured: a.armRequiresSecured,
      remoteRelease: a.remoteRelease,
      secured: a.secured,
      lockedUntil: a.lockedUntil,
    })),
    latches: base.latches.map((l) => ({
      id: l.id,
      partition: l.partition,
      kind: l.kind,
      items: l.items.map((r) => ({ kind: r.kind, id: r.id })),
      openedAt: l.openedAt,
      updatedAt: l.updatedAt,
      count: l.count,
      acknowledgedAt: l.acknowledgedAt,
      ...(l.cause ? { cause: l.cause } : {}),
    })),
    ...(base.mine ? { mine: { code: base.mine.code, shared: base.mine.shared } } : {}),
    ...(base.reach ? { reach: { ...base.reach } } : {}),
    you,
    gaps: g
      ? {
          digest: g.digest,
          engine: g.engine,
          missing: [...g.missing],
          walkTestPending: [...g.walkTestPending],
          peopleGone: [...g.peopleGone],
        }
      : null,
  };
  return { ...status, needed: alarmNeeds(status, viewer.role) };
}

/**
 * What keeps `partition` from arming in `mode` with `bypass` now, as the Home box's alarm judges it: its zones in that
 * mode and its 24-hour zones, a bypassed zone only for tamper, and every lock or gate it needs secured. The Home box
 * judges again when the person asks.
 */
export function alarmArmBlockers(
  s: AlarmStatus,
  partition: string,
  mode: AlarmMode,
  bypass: readonly string[],
): AlarmBlocker[] {
  const p = s.partitions.find((x) => x.id === partition);
  if (!p) return [];
  const zones = new Map(s.zones.map((z) => [z.id, z]));
  return p.blocking.filter((b) => {
    if (b.kind !== 'zone') return true;
    const z = zones.get(b.id);
    if (!z || !(z.type === 'day24' || z.modes.includes(mode))) return false;
    return bypass.includes(z.id) && z.bypassable ? b.tamper : true;
  });
}

export interface AlarmPartitionControls {
  readonly partition: string;
  /** Modes the person may ask to arm now (`alarmArmBlockers` says what is in the way). */
  readonly arm: readonly AlarmMode[];
  /** Zones the person may bypass when arming. */
  readonly bypass: readonly string[];
  readonly disarm: boolean;
  readonly acknowledge: boolean;
  readonly reset: boolean;
}

export interface AlarmAccessControls {
  readonly access: string;
  readonly release: boolean;
  readonly secure: boolean;
}

/**
 * What an app offers the person from an `alarm` answer it holds, by their role and the route they came: nothing when
 * the answer is older than `ALARM_STATUS_FRESH_SECONDS` or from the future, the alarm is off or fenced. Each control
 * follows the person's own grants and the alarm's own rules, so a button that can only be refused never shows; the
 * Home box still decides.
 */
export function alarmControls(
  s: AlarmStatusOutput,
  viewer: { readonly role: HomeRole; readonly route: HomeRoute },
  now: number,
): {
  readonly partitions: readonly AlarmPartitionControls[];
  readonly access: readonly AlarmAccessControls[];
} {
  const none = { partitions: [], access: [] };
  if (s.status !== 'alarm' || s.operation === 'off' || s.fenced || !Number.isFinite(now)) return none;
  const checked = Date.parse(s.checked);
  if (!(checked <= now) || now - checked > ALARM_STATUS_FRESH_SECONDS * 1000) return none;
  const locked = (until: string | null) => until !== null && Date.parse(until) > now;
  const home = viewer.route === 'home_network';
  const byId = new Map(s.partitions.map((p) => [p.id, p]));
  const partitions = s.partitions.map((p): AlarmPartitionControls => {
    const mine = s.latches.filter((l) => l.partition === p.id);
    const open = mine.filter((l) => l.acknowledgedAt === null);
    const disarmGrant = s.you.disarm.includes(p.id);
    const armHeld = open.some((l) => l.kind !== 'trouble' && l.kind !== 'denied');
    return {
      partition: p.id,
      arm: s.you.arm.includes(p.id) && p.phase === 'disarmed' && !armHeld ? [...p.modes] : [],
      bypass:
        disarmGrant && p.phase === 'disarmed' && (home || p.remoteDisarm)
          ? s.zones.filter((z) => z.partition === p.id && z.bypassable).map((z) => z.id)
          : [],
      disarm:
        disarmGrant &&
        p.phase !== 'disarmed' &&
        (home || p.remoteDisarm) &&
        !locked(p.lockedUntil) &&
        !(p.phase === 'fault' && viewer.role === 'member'),
      acknowledge:
        disarmGrant &&
        open.length > 0 &&
        !(p.phase === 'triggered' || p.phase === 'entry' || p.phase === 'exit'),
      reset:
        disarmGrant &&
        viewer.role !== 'member' &&
        p.phase === 'disarmed' &&
        mine.length > 0 &&
        open.length === 0,
    };
  });
  const access = s.access.map((a): AlarmAccessControls => {
    const phase = a.partition === null ? null : (byId.get(a.partition)?.phase ?? 'fault');
    return {
      access: a.id,
      release:
        s.you.access.includes(a.id) &&
        (home || a.remoteRelease) &&
        !locked(a.lockedUntil) &&
        a.secured === 'secured' &&
        (phase === null || phase === 'disarmed'),
      secure: a.secured === 'not_secured' && phase !== 'fault',
    };
  });
  return { partitions, access };
}

/* Routes and the calls ------------------------------------------------------------------------------------------- */

export const ALARM_CALL_NAMES = [
  'alarm',
  'alarm.arm',
  'alarm.disarm',
  'alarm.acknowledge',
  'alarm.reset',
  'alarm.access.release',
  'alarm.access.secure',
  'alarm.setup',
  'alarm.setup.preview',
  'alarm.setup.save',
  'alarm.operation',
] as const;
export type AlarmCallName = (typeof ALARM_CALL_NAMES)[number];

const ANY: readonly HomeRoute[] = ['home_network', 'own_link', 'whombat'];
const LOCAL: readonly HomeRoute[] = ['home_network', 'own_link'];

/**
 * The routes a person's alarm call may come by. A person's own requests come by any route of their own session, and
 * the alarm itself keeps disarming and releasing to the home network unless the setup allows a remote route. The
 * owner's setup calls come only on the home network or the box's own Link; another route is refused (`route`).
 */
export const ALARM_CALL_ROUTES = {
  alarm: ANY,
  'alarm.arm': ANY,
  'alarm.disarm': ANY,
  'alarm.acknowledge': ANY,
  'alarm.reset': ANY,
  'alarm.access.release': ANY,
  'alarm.access.secure': ANY,
  'alarm.setup': LOCAL,
  'alarm.setup.preview': LOCAL,
  'alarm.setup.save': LOCAL,
  'alarm.operation': LOCAL,
} as const satisfies Record<AlarmCallName, readonly HomeRoute[]>;

export function alarmRouteAllowed(call: AlarmCallName, route: HomeRoute): boolean {
  return (ALARM_CALL_ROUTES[call] as readonly HomeRoute[]).includes(route);
}

/**
 * The alarm calls the Home box's root socket may answer for support: reading the status. Every other alarm call needs
 * the person's own session and is `unsupported_here` there, so support never arms, disarms, acknowledges, resets,
 * releases, secures, sets up or switches the alarm, whoever it stands in for.
 */
export const ALARM_SUPPORT_CALLS = ['alarm'] as const satisfies readonly AlarmCallName[];
export function alarmCallForSupport(call: string): boolean {
  return (ALARM_SUPPORT_CALLS as readonly string[]).includes(call);
}

/**
 * What an app offers about the alarm on one Home box, at the minor agreed with it: below 2.34 nothing (`older`); else
 * the status and the person's own requests, and the setup only to the owner on the home network or the box's own Link.
 */
export function alarmView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
): { readonly view: 'older' } | { readonly view: 'shown'; readonly setup: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_ALARM_MINOR) return { view: 'older' };
  return { view: 'shown', setup: asker.role === 'owner' && alarmSetupRouteAllowed(asker.route) };
}

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  over: { readonly need?: HomeRole; readonly changes?: HomeCallSpec['changes'] } = {},
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: (over.need ?? 'member') as HomeCallSpec['need'],
  whombatOwner: false,
  screens: false,
  agents: false,
  changes: (over.changes ?? 'nothing') as HomeCallSpec['changes'],
  since: HOME_ALARM_MINOR,
});

/**
 * The eleven calls, for `HOME_CALLS`. Everyone on the Home box reads the alarm and asks what their own grants allow;
 * resetting also needs an owner or admin; the setup is the owner's. No screen or assistant asks any of them.
 */
export const ALARM_CALL_SPECS = {
  alarm: spec(AlarmInput, AlarmStatusOutput),
  'alarm.arm': spec(AlarmArmInput, AlarmRequestOutput, { changes: 'devices' }),
  'alarm.disarm': spec(AlarmDisarmInput, AlarmRequestOutput, { changes: 'devices' }),
  'alarm.acknowledge': spec(AlarmPartitionInput, AlarmRequestOutput, { changes: 'devices' }),
  'alarm.reset': spec(AlarmPartitionInput, AlarmRequestOutput, { need: 'admin', changes: 'devices' }),
  'alarm.access.release': spec(AlarmAccessInput, AlarmAccessOutput, { changes: 'devices' }),
  'alarm.access.secure': spec(AlarmAccessInput, AlarmAccessOutput, { changes: 'devices' }),
  'alarm.setup': spec(AlarmSetupInput, AlarmSetupOutput, { need: 'owner' }),
  'alarm.setup.preview': spec(AlarmSetupPreviewInput, AlarmSetupPreviewOutput, { need: 'owner' }),
  'alarm.setup.save': spec(AlarmSetupSaveInput, AlarmSetupSaveOutput, { need: 'owner', changes: 'devices' }),
  'alarm.operation': spec(AlarmOperationInput, AlarmOperationOutput, { need: 'owner', changes: 'devices' }),
} as const satisfies Record<AlarmCallName, HomeCallSpec>;
