/**
 * Home API 2.59: safety sensors (HOM-330). Smoke, heat, carbon monoxide, gas and water detectors the home already has,
 * each picked once, that warn people by phone at any time: whether or not there is an alarm, armed or not, paused or not.
 *
 * - **Messages only.** A safety sensor never sounds a siren, closes a valve or switches anything. A routine may do that
 *   through the ordinary command gate. So this doesn't wait for the alarm's release gate.
 * - **Not a certified alarm.** Home passes on what a detector says while the box, the radio, the internet and the phone
 *   all work. The detectors' own horns stay the warning people rely on (`SAFETY_NOT_CERTIFIED` in every setup answer).
 * - **Never quieter than it should be.** A warning goes on after the detector is lost, comes through quiet hours, is
 *   repeated until someone answers or it is over, and a test never hides a real one.
 * - **From the start.** While nobody saved the setup (revision 0), the box watches every detector it recognises and warns
 *   the owners and admins. Nobody has to find a page first.
 * - Everyone on the Home box reads them and may answer a warning. Owners and admins choose the sensors and test them. No
 *   shared screen, assistant or support session changes anything.
 */
import { z } from 'zod';
import { Count, DeviceId, deviceOfValue, Name, RuleId, StateWord, Timestamp, ValueId } from '../common.js';
import type { HomeCallSpec } from './call-spec.js';
import { PersonId } from './people.js';
import { fitsHomePage } from './targets.js';

export const HOME_SAFETY_MINOR = 59;

export const SAFETY_KINDS = ['smoke', 'heat', 'carbon_monoxide', 'gas', 'water'] as const;
export const SafetyKind = z.enum(SAFETY_KINDS);
export type SafetyKind = z.infer<typeof SafetyKind>;

export const SAFETY_SENSORS_MAX = 64;
export const SAFETY_PEOPLE_MAX = 32;
export const SAFETY_ALARMS_MAX = 64;
export const SAFETY_ROUTINES_MAX = 64;
/** The longest silence an owner may allow before a sensor counts as lost: an hour to eight days. */
export const SAFETY_SILENCE_MIN_S = 3_600;
export const SAFETY_SILENCE_MAX_S = 691_200;
export const SAFETY_TEST_MINUTES = 10;
/** An activation in a test that lasts longer than this is told to everyone as real. */
export const SAFETY_TEST_REAL_AFTER_S = 120;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

export const SafetySensorId = z.string().regex(/^ss_[a-z2-7]{16}$/);
export type SafetySensorId = z.infer<typeof SafetySensorId>;
export const SafetyAlarmId = z.string().regex(/^sw_[a-z2-7]{16}$/);
export type SafetyAlarmId = z.infer<typeof SafetyAlarmId>;
/** 0 while nobody saved the setup: what `safety` and `safety.setup` then show is the Home box's own choice. */
export const SafetyRevision = z.int().min(0).max(1_000_000_000);

/** What the reading says when the detector goes off. Anything else of that kind is clear; an unknown word is neither. */
export const SafetyActive = z.discriminatedUnion('is', [
  z.strictObject({ is: z.literal('on'), on: z.boolean() }),
  z.strictObject({ is: z.literal('open'), open: z.boolean() }),
  z.strictObject({
    is: z.literal('state'),
    active: z.array(StateWord).min(1).max(4),
    clear: z.array(StateWord).min(1).max(4),
  }),
]);
export type SafetyActive = z.infer<typeof SafetyActive>;

export const SafetySensorSetup = z
  .strictObject({
    /** Null for one that is new; the Home box gives it an id. */
    id: SafetySensorId.nullable(),
    name: Name,
    kind: SafetyKind,
    deviceId: DeviceId,
    valueId: ValueId,
    active: SafetyActive,
    /** Null: only the device's own health says it is lost. */
    silentAfterS: z.int().min(SAFETY_SILENCE_MIN_S).max(SAFETY_SILENCE_MAX_S).nullable(),
  })
  .refine((s) => deviceOfValue(s.valueId) === s.deviceId, 'a value of this device')
  .refine(
    (s) =>
      s.active.is !== 'state' ||
      s.active.active.every((w) => s.active.is === 'state' && !s.active.clear.includes(w)),
    'a word means one thing',
  );
export type SafetySensorSetup = z.infer<typeof SafetySensorSetup>;

/**
 * Who is warned. Each person can still turn safety messages off for themselves (`notify.settings`). `admins`: the owners
 * and admins, whoever they are then. The Home box's own choice at revision 0, and one people may keep. At revision 0 the
 * others at home are warned when no owner or admin can be reached.
 */
export const SafetyTo = z.union([
  z.strictObject({ everyone: z.literal(true) }),
  z.strictObject({ admins: z.literal(true) }),
  z.strictObject({ people: z.array(PersonId).min(1).max(SAFETY_PEOPLE_MAX).refine(unique, 'each once') }),
]);
export type SafetyTo = z.infer<typeof SafetyTo>;

/* `safety` ----------------------------------------------------------------------------------------------------------- */

/**
 * `active`: going off. `lost`: not responding, silent too long, or, with `heard` null, never heard about what it
 * detects, whatever else its device says. `fault`: the detector reports a fault or the end of its life. `unknown`: a word
 * Home doesn't know.
 */
export const SafetySensorState = z.enum(['ok', 'active', 'lost', 'fault', 'unknown']);
export type SafetySensorState = z.infer<typeof SafetySensorState>;

/**
 * Someone on the home network, or on the bus's cable, could read what it says or say it in its place: a broker without
 * encryption or a login (`plain`, `open`), a device that talks in the clear, a wired bus. It still warns; people read
 * beside it that a warning, or its absence, could be faked.
 */
const SafetyImitable = z.boolean();

export const SafetySensorRow = z.strictObject({
  id: SafetySensorId,
  name: Name,
  kind: SafetyKind,
  device: DeviceId,
  roomName: Name.nullable(),
  state: SafetySensorState,
  since: Timestamp,
  /** When it last said something about what it detects, not about its battery or another value; null when never. */
  heard: Timestamp.nullable(),
  battery: z.enum(['ok', 'low', 'unknown']),
  /** When it last went off in a test here; null when never. */
  testedAt: Timestamp.nullable(),
  testingUntil: Timestamp.nullable(),
  canBeImitated: SafetyImitable,
});
export type SafetySensorRow = z.infer<typeof SafetySensorRow>;

/** One time a detector went off. `answered`: someone said they know; it stays until it is over. */
export const SafetyAlarmRow = z.strictObject({
  id: SafetyAlarmId,
  sensor: SafetySensorId,
  name: Name,
  kind: SafetyKind,
  roomName: Name.nullable(),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
  answered: z.strictObject({ at: Timestamp, person: PersonId }).nullable(),
  /** People whose phone control took the latest message for. 0: nobody has been told by phone. */
  told: Count,
  test: z.boolean(),
});
export type SafetyAlarmRow = z.infer<typeof SafetyAlarmRow>;

/** Whether a warning would leave the box now, and how many of the people it is for would get it. */
export const SafetyReach = z.strictObject({ link: z.boolean(), people: Count, of: Count });
export type SafetyReach = z.infer<typeof SafetyReach>;

export const SafetyInput = z.strictObject({});
export const SafetyOutput = z
  .strictObject({
    revision: SafetyRevision,
    checked: Timestamp,
    sensors: z.array(SafetySensorRow).max(SAFETY_SENSORS_MAX),
    /** Going off now, newest first, then those of the last seven days. */
    alarms: z.array(SafetyAlarmRow).max(SAFETY_ALARMS_MAX),
    /** Detectors Home recognises that nobody added; 0 for a member. */
    found: Count,
    reach: SafetyReach,
  })
  .refine(fitsHomePage);
export type SafetyOutput = z.infer<typeof SafetyOutput>;

/* `safety.setup`, `safety.save` --------------------------------------------------------------------------------------- */

export const SafetyFound = z.strictObject({
  deviceId: DeviceId,
  valueId: ValueId,
  name: Name,
  roomName: Name.nullable(),
  /** The kind Home reads from the detector itself; null when the person says what it is. */
  kind: SafetyKind.nullable(),
  active: SafetyActive,
  silentAfterS: z.int().min(SAFETY_SILENCE_MIN_S).max(SAFETY_SILENCE_MAX_S).nullable(),
  canBeImitated: SafetyImitable,
});
export type SafetyFound = z.infer<typeof SafetyFound>;

/**
 * A routine that is on, starts when this detector's reading changes, and sends a message: with a safety sensor on the
 * same reading, people hear it twice. The Home box changes nothing about it; the app offers to switch it off.
 */
export const SafetyRoutine = z.strictObject({ valueId: ValueId, rule: RuleId, name: Name });
export type SafetyRoutine = z.infer<typeof SafetyRoutine>;
export const SAFETY_NOT_CERTIFIED = 'not_certified';

export const SafetySetupInput = z.strictObject({});
export const SafetySetupOutput = z
  .strictObject({
    revision: SafetyRevision,
    sensors: z.array(SafetySensorSetup).max(SAFETY_SENSORS_MAX),
    found: z.array(SafetyFound).max(SAFETY_SENSORS_MAX),
    to: SafetyTo,
    /** A detector paired later whose kind Home recognises is added by itself. */
    addNew: z.boolean(),
    /** For the sensors and for what was found. */
    routines: z.array(SafetyRoutine).max(SAFETY_ROUTINES_MAX),
    notice: z.literal(SAFETY_NOT_CERTIFIED),
  })
  .refine(fitsHomePage);
export type SafetySetupOutput = z.infer<typeof SafetySetupOutput>;

export const SafetySaveInput = z
  .strictObject({
    revision: SafetyRevision,
    sensors: z.array(SafetySensorSetup).max(SAFETY_SENSORS_MAX),
    to: SafetyTo,
    addNew: z.boolean(),
  })
  .refine((s) => unique(s.sensors.map((x) => x.valueId)), 'each value once')
  .refine((s) => unique(s.sensors.flatMap((x) => x.id ?? [])), 'each sensor once');
export type SafetySaveInput = z.infer<typeof SafetySaveInput>;
/**
 * `going_off`: a sensor that is going off now can't be removed or changed until somebody answered its warning, or Home no
 *   longer hears it. `paths` names the sensors (`sensors.2`).
 */
export const SAFETY_SAVE_REFUSALS = [
  'stale',
  'no_device',
  'no_value',
  'wrong_reading',
  'not_on_box',
  'unknown_sensor',
  'going_off',
  'busy',
] as const;
export const SafetySaveOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('saved'), revision: SafetyRevision.min(1) }),
  z.strictObject({
    status: z.literal('refused'),
    why: z.enum(SAFETY_SAVE_REFUSALS),
    paths: z.array(z.string().max(40)).max(8),
    revision: SafetyRevision,
  }),
]);
export type SafetySaveOutput = z.infer<typeof SafetySaveOutput>;

/* `safety.answer`, `safety.test` ---------------------------------------------------------------------------------------- */

/** “I know”: the repeats stop for everyone. The detector and its horn go on. */
export const SafetyAnswerInput = z.strictObject({ alarm: SafetyAlarmId });
export const SafetyAnswerOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done') }),
  z.strictObject({ status: z.literal('refused'), why: z.enum(['gone', 'already']) }),
]);
export type SafetyAnswerOutput = z.infer<typeof SafetyAnswerOutput>;

/** Test one detector with its own button: for ten minutes its message goes to the person who asked, marked as a test. */
export const SafetyTestInput = z.strictObject({ sensor: SafetySensorId, on: z.boolean() });
export const SafetyTestOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('set'), until: Timestamp.nullable() }),
  z.strictObject({
    status: z.literal('refused'),
    why: z.enum(['unknown_sensor', 'going_off', 'lost', 'busy']),
  }),
]);
export type SafetyTestOutput = z.infer<typeof SafetyTestOutput>;

/* Repeats --------------------------------------------------------------------------------------------------------------- */

/** Minutes after the first message at which a warning nobody answered is sent again, while the detector goes off. */
export const SAFETY_REPEAT_MINUTES: Readonly<Record<SafetyKind, readonly number[]>> = {
  smoke: [1, 3, 6, 10, 20, 30, 60],
  heat: [1, 3, 6, 10, 20, 30, 60],
  carbon_monoxide: [1, 3, 6, 10, 20, 30, 60],
  gas: [1, 3, 6, 10, 20, 30, 60],
  water: [5, 15, 60, 180, 480],
};

/* The calls -------------------------------------------------------------------------------------------------------------- */

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  over: Partial<Pick<HomeCallSpec, 'need' | 'changes'>> = {},
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: (over.need ?? 'member') as HomeCallSpec['need'],
  whombatOwner: false,
  screens: false,
  agents: false,
  changes: (over.changes ?? 'nothing') as HomeCallSpec['changes'],
  since: HOME_SAFETY_MINOR,
});

export const SAFETY_CALL_SPECS = {
  safety: spec(SafetyInput, SafetyOutput),
  'safety.setup': spec(SafetySetupInput, SafetySetupOutput, { need: 'admin' }),
  'safety.save': spec(SafetySaveInput, SafetySaveOutput, { need: 'admin', changes: 'home_records' }),
  'safety.answer': spec(SafetyAnswerInput, SafetyAnswerOutput, { changes: 'home_records' }),
  'safety.test': spec(SafetyTestInput, SafetyTestOutput, { need: 'admin', changes: 'home_records' }),
} as const satisfies Record<string, HomeCallSpec>;
export type SafetyCallName = keyof typeof SAFETY_CALL_SPECS;
