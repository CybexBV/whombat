/**
 * Home API 2.34: the local alarm's words and its setup. A Home box can run an intruder alarm itself: partitions that
 * arm and disarm apart, zones with entry and exit delays, bypasses, tamper, sirens, latched incidents, and locks and
 * gates with their own permissions. This file holds the shapes every alarm call shares, and the setup the owner
 * previews and saves (`alarm-setup.ts`); the calls a person makes are in `alarm.ts`.
 *
 * The setup is the Home box's own alarm configuration, field for field, so the Home box reviews exactly what the owner
 * previewed, and nothing is translated on the way:
 *
 * - **Partitions** (at most 4) each list their modes, per mode an exit delay, an entry delay (0 to 300 seconds) and a
 *   siren time (0 for silent, or 30 to 900 seconds), what happens after the siren time (`rearm` or `disarm`), how many
 *   zones a person may bypass when arming, how often one zone may sound the sirens in one armed period, who hears of
 *   incidents, and whether a person away from the home network may disarm.
 * - **Zones** (at most 64) each watch one reading: a contact's `open`, a motion sensor's `presence` or a binary `on`.
 *   `entry_exit`, `follower` and `instant` zones are active in the modes they list; a `day24` zone (a tamper loop, a
 *   panic button) is active in every state and is never bypassed. A zone may have its sensor's own tamper input and a
 *   supervision time.
 * - **Sirens** (at most 8) belong to one or more partitions.
 * - **Locks and gates** (at most 16) each have a release and a secure command (`switch`, `move` or `position`), a
 *   feedback reading with a maximum age, and for a gate an obstruction input. They may be tied to a partition, which
 *   must be disarmed before they are released and, when asked, needs them secured before it arms.
 * - **Grants** (at most 32 people) name a person on the Home box and, separately, the partitions they may arm, the
 *   partitions they may disarm (which also lets them bypass and acknowledge there) and the locks and gates they may
 *   release. No role implies any of them, and holding one never implies another.
 *
 * In 2.34 no shared screen, assistant, rule or alert answer operates the alarm, so a setup says so outright: every
 * partition's `screenMayArm` is `false`, its `automationMayArm` empty, and every lock's and gate's `automationMaySecure`
 * `false`. A later minor may open them; a setup never holds a permission nobody can see.
 */
import { z } from 'zod';
import { DeviceId, deviceOfValue, ValueId } from '../common.js';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../sizes.js';
import { HomeRole, PersonId } from './people.js';

/** The minor of major 2 that brings the local alarm. */
export const HOME_ALARM_MINOR = 34;

/* Words ---------------------------------------------------------------------------------------------------------- */

/** A partition's, zone's, siren's or access point's id: one lower-case word of letters, digits and `_`. */
export const AlarmItemId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export type AlarmItemId = z.infer<typeof AlarmItemId>;

/** A name as people see it: text to show, never an instruction. */
export const AlarmName = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .refine((s) => !/\p{Cc}/u.test(s), 'no control characters');
export type AlarmName = z.infer<typeof AlarmName>;

export const ALARM_MODES = ['armed_away', 'armed_home', 'armed_night', 'armed_vacation'] as const;
export const AlarmMode = z.enum(ALARM_MODES);
export type AlarmMode = z.infer<typeof AlarmMode>;

export const ALARM_ZONE_TYPES = ['entry_exit', 'follower', 'instant', 'day24'] as const;
export const AlarmZoneType = z.enum(ALARM_ZONE_TYPES);
export type AlarmZoneType = z.infer<typeof AlarmZoneType>;

/** Which reading makes a zone active: a contact `open`, a motion `presence`, or a binary input `on`. */
export const ALARM_ZONE_SENSES = ['open', 'presence', 'on'] as const;
export const AlarmZoneSense = z.enum(ALARM_ZONE_SENSES);
export type AlarmZoneSense = z.infer<typeof AlarmZoneSense>;

export const ALARM_ACCESS_KINDS = ['lock', 'gate'] as const;
export const AlarmAccessKind = z.enum(ALARM_ACCESS_KINDS);
export type AlarmAccessKind = z.infer<typeof AlarmAccessKind>;

/** Where a partition is: disarmed, in its exit delay, armed, in an entry delay, triggered, or in fault. */
export const ALARM_PHASES = ['disarmed', 'exit', 'armed', 'entry', 'triggered', 'fault'] as const;
export const AlarmPhase = z.enum(ALARM_PHASES);
export type AlarmPhase = z.infer<typeof AlarmPhase>;

/** A latched incident's kind: one open latch per partition and kind. */
export const ALARM_LATCH_KINDS = ['intrusion', 'tamper', 'trouble', 'denied', 'fault'] as const;
export const AlarmLatchKind = z.enum(ALARM_LATCH_KINDS);
export type AlarmLatchKind = z.infer<typeof AlarmLatchKind>;

/**
 * How the alarm runs. `off` reads nothing. `shadow` computes and records what it would do and withholds every siren,
 * lock, gate and alert. 2.34 has no third word: the alarm never drives equipment through it.
 */
export const ALARM_OPERATIONS = ['off', 'shadow'] as const;
export const AlarmOperation = z.enum(ALARM_OPERATIONS);
export type AlarmOperation = z.infer<typeof AlarmOperation>;

/** One thing of the alarm, by kind and id. */
export const AlarmItemRef = z.strictObject({
  kind: z.enum(['partition', 'zone', 'siren', 'access']),
  id: AlarmItemId,
});
export type AlarmItemRef = z.infer<typeof AlarmItemRef>;

/** The setup's revision: every save makes a new one; 0 before there is any. */
export const AlarmSetupRevision = z.int().min(0).max(1_000_000_000);
export type AlarmSetupRevision = z.infer<typeof AlarmSetupRevision>;
/**
 * The alarm's state revision as `alarm` answered it. It moves at least whenever a phase, mode, bypass, latch or lockout
 * changes, and may move more often; a request names the one it saw and is refused (`stale`) when it moved.
 */
export const AlarmRevision = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
export type AlarmRevision = z.infer<typeof AlarmRevision>;
/** A setup's SHA-256, as the Home box computes it: any change to the setup changes it. */
export const AlarmDigest = z.string().regex(/^[a-f0-9]{64}$/);
export type AlarmDigest = z.infer<typeof AlarmDigest>;

/* Bounds --------------------------------------------------------------------------------------------------------- */

export const ALARM_PARTITIONS_MAX = 4;
export const ALARM_ZONES_MAX = 64;
export const ALARM_SIRENS_MAX = 8;
export const ALARM_ACCESS_MAX = 16;
export const ALARM_GRANTS_MAX = 32;
/** Exit and entry delays, in seconds. */
export const ALARM_DELAY_MAX_SECONDS = 300;
/** A siren time is 0 (silent: an incident only) or within these, in seconds. */
export const ALARM_SIREN_MIN_SECONDS = 30;
export const ALARM_SIREN_MAX_SECONDS = 900;
export const ALARM_SUPERVISION_MIN_SECONDS = 60;
export const ALARM_SUPERVISION_MAX_SECONDS = 86_400;
export const ALARM_SWINGER_MAX = 10;
export const ALARM_FEEDBACK_MAX_AGE_SECONDS = 3_600;
/**
 * The largest setup, as UTF-8 JSON. Every answer that carries one (`alarm.setup`, a preview's draft) still fits one
 * message around it, so a setup the owner could save can always be read back whole.
 */
export const ALARM_SETUP_MAX_BYTES = HOME_MESSAGE_MAX_BYTES - 1_024;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const ids = (max: number) => z.array(AlarmItemId).max(max).refine(unique, 'each once');
const modes = (min: number) =>
  z.array(AlarmMode).min(min).max(ALARM_MODES.length).refine(unique, 'each mode once');

/* The setup ------------------------------------------------------------------------------------------------------ */

/** A value of a device on the Home box. */
export const AlarmBinding = z
  .strictObject({ deviceId: DeviceId, valueId: ValueId })
  .refine((b) => deviceOfValue(b.valueId) === b.deviceId, 'a value of this device');
export type AlarmBinding = z.infer<typeof AlarmBinding>;

export const AlarmSensedBinding = z
  .strictObject({ deviceId: DeviceId, valueId: ValueId, sense: AlarmZoneSense })
  .refine((b) => deviceOfValue(b.valueId) === b.deviceId, 'a value of this device');
export type AlarmSensedBinding = z.infer<typeof AlarmSensedBinding>;

export const AlarmDelays = z.strictObject({
  exitS: z.int().min(0).max(ALARM_DELAY_MAX_SECONDS),
  entryS: z.int().min(0).max(ALARM_DELAY_MAX_SECONDS),
  sirenS: z.union([z.literal(0), z.int().min(ALARM_SIREN_MIN_SECONDS).max(ALARM_SIREN_MAX_SECONDS)]),
});
export type AlarmDelays = z.infer<typeof AlarmDelays>;

export const AlarmPartitionSetup = z
  .strictObject({
    id: AlarmItemId,
    name: AlarmName,
    modes: modes(1),
    /** Exactly one entry per mode the partition has. */
    delays: z.strictObject({
      armed_away: AlarmDelays.optional(),
      armed_home: AlarmDelays.optional(),
      armed_night: AlarmDelays.optional(),
      armed_vacation: AlarmDelays.optional(),
    }),
    afterTrigger: z.enum(['rearm', 'disarm']),
    maxBypass: z.int().min(0).max(ALARM_ZONES_MAX),
    swingerLimit: z.int().min(1).max(ALARM_SWINGER_MAX),
    /** Who hears of incidents, bound by their own consent on the Home box; nobody below `minRole`. */
    notify: z.strictObject({
      roles: z.array(HomeRole).min(1).max(3).refine(unique, 'each role once'),
      minRole: HomeRole,
    }),
    /** No rule arms in 2.34. */
    automationMayArm: z.array(AlarmMode).max(0),
    /** No shared screen arms in 2.34. */
    screenMayArm: z.literal(false),
    remoteDisarm: z.boolean(),
  })
  .refine(
    (p) => ALARM_MODES.every((m) => (p.delays[m] !== undefined) === p.modes.includes(m)),
    'delays for exactly its modes',
  );
export type AlarmPartitionSetup = z.infer<typeof AlarmPartitionSetup>;

export const AlarmZoneSetup = z
  .strictObject({
    id: AlarmItemId,
    name: AlarmName,
    partition: AlarmItemId,
    type: AlarmZoneType,
    /** The modes it is active in; a `day24` zone lists none. */
    modes: modes(0),
    input: AlarmSensedBinding,
    /** The sensor's own tamper input (`on` means tampered), when it has one. */
    tamper: AlarmBinding.nullable(),
    bypassable: z.boolean(),
    /** The longest silence before it counts as stale; null: only the device's health decides. */
    supervisionS: z.int().min(ALARM_SUPERVISION_MIN_SECONDS).max(ALARM_SUPERVISION_MAX_SECONDS).nullable(),
  })
  .refine(
    (zone) => (zone.type === 'day24' ? zone.modes.length === 0 : zone.modes.length > 0),
    'a day24 zone lists no modes',
  )
  .refine((zone) => zone.type !== 'day24' || !zone.bypassable, 'a day24 zone is never bypassed')
  .refine(
    (zone) => zone.tamper === null || zone.tamper.deviceId === zone.input.deviceId,
    'its own sensor’s tamper input',
  );
export type AlarmZoneSetup = z.infer<typeof AlarmZoneSetup>;

export const AlarmSirenSetup = z.strictObject({
  id: AlarmItemId,
  name: AlarmName,
  output: AlarmBinding,
  partitions: ids(ALARM_PARTITIONS_MAX).min(1),
});
export type AlarmSirenSetup = z.infer<typeof AlarmSirenSetup>;

/** A release or secure command, as the Home box's operation catalogue takes it. */
export const AlarmAccessCommand = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('switch'), on: z.boolean() }),
  z.strictObject({ kind: z.literal('move'), direction: z.enum(['up', 'down']) }),
  z.strictObject({ kind: z.literal('position'), percent: z.int().min(0).max(100) }),
]);
export type AlarmAccessCommand = z.infer<typeof AlarmAccessCommand>;

function sameCommand(a: AlarmAccessCommand, b: AlarmAccessCommand): boolean {
  if (a.kind === 'switch' && b.kind === 'switch') return a.on === b.on;
  if (a.kind === 'move' && b.kind === 'move') return a.direction === b.direction;
  if (a.kind === 'position' && b.kind === 'position') return a.percent === b.percent;
  return false;
}

/** The reading that says a lock or gate is secured: `securedWhen` a boolean for `open` and `on`, a word for `state`. */
export const AlarmAccessFeedback = z
  .strictObject({
    deviceId: DeviceId,
    valueId: ValueId,
    sense: z.enum(['open', 'on', 'state']),
    securedWhen: z.union([z.boolean(), z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)]),
    maxAgeS: z.int().min(1).max(ALARM_FEEDBACK_MAX_AGE_SECONDS),
  })
  .refine((f) => deviceOfValue(f.valueId) === f.deviceId, 'a value of this device')
  .refine(
    (f) => (f.sense === 'state') === (typeof f.securedWhen === 'string'),
    'a word for a state, else true or false',
  );
export type AlarmAccessFeedback = z.infer<typeof AlarmAccessFeedback>;

export const AlarmAccessSetup = z
  .strictObject({
    id: AlarmItemId,
    name: AlarmName,
    kind: AlarmAccessKind,
    output: AlarmBinding,
    release: AlarmAccessCommand,
    secure: AlarmAccessCommand,
    feedback: AlarmAccessFeedback,
    /** A gate's photocell: Home never closes it while this is active or not fresh. */
    obstruction: AlarmSensedBinding.nullable(),
    /** The partition that must be disarmed before it is released, and that may need it secured to arm. */
    partition: AlarmItemId.nullable(),
    armRequiresSecured: z.boolean(),
    /** Whether a person away from the home network may release it. */
    remoteRelease: z.boolean(),
    /** No rule locks or closes it in 2.34. */
    automationMaySecure: z.literal(false),
  })
  .refine((a) => !sameCommand(a.release, a.secure), 'release and secure differ')
  .refine((a) => a.kind !== 'gate' || a.obstruction !== null, 'a gate needs its obstruction input')
  .refine((a) => !a.armRequiresSecured || a.partition !== null, 'the partition it secures');
export type AlarmAccessSetup = z.infer<typeof AlarmAccessSetup>;

/** One person's explicit grants, each its own list. */
export const AlarmPersonGrant = z.strictObject({
  person: PersonId,
  arm: ids(ALARM_PARTITIONS_MAX),
  /** Disarming a partition also lets the person bypass its zones when arming and acknowledge its incidents. */
  disarm: ids(ALARM_PARTITIONS_MAX),
  /** Locks and gates the person may release (unlock, open). Anyone may secure one. */
  access: ids(ALARM_ACCESS_MAX),
});
export type AlarmPersonGrant = z.infer<typeof AlarmPersonGrant>;

/** The parts of a setup and the values each claims, in the order the Home box checks them. */
function claims(
  s: AlarmSetupShape,
): { readonly value: string; readonly path: string; readonly output: boolean }[] {
  const out: { value: string; path: string; output: boolean }[] = [];
  s.zones.forEach((zone, i) => {
    out.push({ value: zone.input.valueId, path: `zones[${i}].input`, output: false });
    if (zone.tamper) out.push({ value: zone.tamper.valueId, path: `zones[${i}].tamper`, output: false });
  });
  s.sirens.forEach((r, i) => {
    out.push({ value: r.output.valueId, path: `sirens[${i}].output`, output: true });
  });
  s.access.forEach((a, i) => {
    out.push({ value: a.output.valueId, path: `access[${i}].output`, output: true });
    // A lock may report its state on the value it is told by.
    if (a.feedback.valueId !== a.output.valueId)
      out.push({ value: a.feedback.valueId, path: `access[${i}].feedback`, output: false });
    if (a.obstruction)
      out.push({ value: a.obstruction.valueId, path: `access[${i}].obstruction`, output: false });
  });
  return out;
}

const AlarmSetupShape = z.strictObject({
  partitions: z.array(AlarmPartitionSetup).min(1).max(ALARM_PARTITIONS_MAX),
  zones: z.array(AlarmZoneSetup).min(1).max(ALARM_ZONES_MAX),
  sirens: z.array(AlarmSirenSetup).max(ALARM_SIRENS_MAX),
  access: z.array(AlarmAccessSetup).max(ALARM_ACCESS_MAX),
  grants: z.array(AlarmPersonGrant).max(ALARM_GRANTS_MAX),
});
type AlarmSetupShape = z.infer<typeof AlarmSetupShape>;

/**
 * Where a setup breaks one of the alarm's rules across its parts, by path as `invalid_input` names it; empty when it
 * holds. Every id is used once in the whole setup (a partition, a zone, a siren and a lock never share one); every
 * reference names a part that exists; a zone is active only in modes its partition has; one physical value has one role
 * (a value is no two inputs, and every output has one writer, the alarm); each partition has a zone and no more
 * bypasses than bypassable zones; and one entry per person.
 */
export function alarmSetupProblems(s: AlarmSetupShape): string[] {
  const problems: string[] = [];
  const add = (path: string) => {
    if (problems.length < 64 && !problems.includes(path)) problems.push(path);
  };
  const seen = new Set<string>();
  const once = (path: string, id: string) => {
    if (seen.has(id)) add(path);
    seen.add(id);
  };
  for (const key of ['partitions', 'zones', 'sirens', 'access'] as const)
    for (const [i, part] of s[key].entries()) once(`${key}.${i}.id`, part.id);

  const parts = new Map(s.partitions.map((p) => [p.id, p]));
  const access = new Set(s.access.map((a) => a.id));
  for (const [i, zone] of s.zones.entries()) {
    const p = parts.get(zone.partition);
    if (!p) add(`zones.${i}.partition`);
    else for (const [j, m] of zone.modes.entries()) if (!p.modes.includes(m)) add(`zones.${i}.modes.${j}`);
  }
  s.sirens.forEach((r, i) => {
    r.partitions.forEach((p, j) => {
      if (!parts.has(p)) add(`sirens.${i}.partitions.${j}`);
    });
  });
  s.access.forEach((a, i) => {
    if (a.partition !== null && !parts.has(a.partition)) add(`access.${i}.partition`);
  });
  const people = new Set<string>();
  s.grants.forEach((g, i) => {
    if (people.has(g.person)) add(`grants.${i}.person`);
    people.add(g.person);
    for (const key of ['arm', 'disarm'] as const)
      g[key].forEach((p, j) => {
        if (!parts.has(p)) add(`grants.${i}.${key}.${j}`);
      });
    g.access.forEach((a, j) => {
      if (!access.has(a)) add(`grants.${i}.access.${j}`);
    });
  });

  const claimed = new Set<string>();
  for (const c of claims(s)) {
    if (claimed.has(c.value)) add(c.path.replace(/\[(\d+)\]/g, '.$1'));
    claimed.add(c.value);
  }

  s.partitions.forEach((p, i) => {
    const own = s.zones.filter((zone) => zone.partition === p.id);
    if (own.length === 0) add(`partitions.${i}`);
    if (p.maxBypass > own.filter((zone) => zone.bypassable).length) add(`partitions.${i}.maxBypass`);
  });
  return problems;
}

/**
 * A whole alarm setup, as the owner drafts it and the Home box saves it. The schema checks every part's shape and
 * bounds, its size (`ALARM_SETUP_MAX_BYTES`) and every rule across parts (`alarmSetupProblems`); what only the Home box knows (whether each value exists,
 * reads what its role needs, is written by nobody else, and whether each person is on the box and some person may
 * disarm each partition) its preview says (`alarm.setup.preview`).
 */
export const AlarmSetup = AlarmSetupShape.superRefine((s, ctx) => {
  if (homeJsonBytes(s) > ALARM_SETUP_MAX_BYTES)
    ctx.addIssue({ code: 'custom', path: [], message: 'too big for one message' });
  for (const path of alarmSetupProblems(s))
    ctx.addIssue({
      code: 'custom',
      path: path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
      message: 'breaks a rule of the alarm',
    });
});
export type AlarmSetup = z.infer<typeof AlarmSetup>;

/** The outputs a setup gives the alarm: its sirens and locks and gates, each with one writer. */
export function alarmOwnedOutputs(
  s: AlarmSetup,
): { readonly kind: 'siren' | 'access'; readonly id: string; readonly valueId: string }[] {
  return [
    ...s.sirens.map((r) => ({ kind: 'siren' as const, id: r.id, valueId: r.output.valueId })),
    ...s.access.map((a) => ({ kind: 'access' as const, id: a.id, valueId: a.output.valueId })),
  ];
}
