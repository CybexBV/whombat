/**
 * Home API 2.59: the alarm for real (HOM-330). The steps an owner takes before the alarm may drive a siren or alert
 * anyone, going live, a person's own code, panic, and what happened. The status and requests are in `alarm.ts`, the
 * setup in `alarm-model.ts` and `alarm-setup.ts`.
 *
 * - **Steps, bound to the setup.** `alarm.checks` answers every step with its state. Each is kept for the setup's digest
 *   (a zone's walk for that zone's own part of it) and this engine; a changed setup needs the changed steps again.
 * - **One way in.** Only `alarm.live` makes the alarm live, only from `shadow`, and only while no step is missing. The
 *   release's own block is a step like the others (`release`): no input here opens it.
 * - **One way back.** `alarm.operation` takes a live alarm back to `shadow` or `off`, once it is disarmed.
 * - **Proof.** A partition may ask more than the session to disarm: a passkey touch, or on a shared device the person's
 *   own code. A code stands in for the touch on the home network only. The Home box checks both itself.
 */
import { z } from 'zod';
import { DeviceId, Name, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import {
  ALARM_FIT_WHYS,
  ALARM_GRANTS_MAX,
  ALARM_SIRENS_MAX,
  ALARM_SUPERVISION_MAX_SECONDS,
  ALARM_SUPERVISION_MIN_SECONDS,
  ALARM_ZONES_MAX,
  AlarmActiveWhen,
  AlarmDigest,
  AlarmFit,
  AlarmFitWhy,
  AlarmItemId,
  AlarmItemRef,
  AlarmRevision,
  AlarmRuns,
  AlarmSetupRevision,
  AlarmTamperBinding,
  AlarmZoneSense,
  HOME_ALARM_LIVE_MINOR,
} from './alarm-model.js';
import { PasskeyAssertion } from './app-session.js';
import type { HomeCallSpec } from './call-spec.js';
import { PersonalPasskeyNonce, PersonalPasskeyRpId } from './passkeys.js';
import { type HomeRole, PersonId } from './people.js';
import { HomeRemoteHelpRequestOptions } from './remote-help.js';
import { fitsHomePage } from './targets.js';

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/* Proof that it is them ------------------------------------------------------------------------------------------- */

/** A person's own alarm code: six to eight digits. Never answered, logged or kept as typed. */
export const AlarmCode = z.string().regex(/^\d{6,8}$/);
export type AlarmCode = z.infer<typeof AlarmCode>;

/** Codes nobody may choose: one digit repeated, or a run up or down. */
export function alarmCodeWeak(code: string): boolean {
  const step = [...code].slice(1).map((c, i) => Number(c) - Number(code[i]));
  return step.every((d) => d === 0) || step.every((d) => d === 1) || step.every((d) => d === -1);
}

/**
 * What a person shows besides their session. `code`: on a shared device, whose code it is and the code (the session is
 * the device's, so the code says who). `passkey`: a touch over the challenge `alarm.proof` gave for this partition.
 */
export const AlarmProof = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('code'), person: PersonId, code: AlarmCode }),
  z.strictObject({ by: z.literal('passkey'), nonce: PersonalPasskeyNonce, assertion: PasskeyAssertion }),
]);
export type AlarmProof = z.infer<typeof AlarmProof>;

/** How long a challenge of `alarm.proof` holds. */
export const ALARM_PROOF_SECONDS = 120;

/**
 * What a touch is for: disarming this partition, or going live with this setup, at the revision the call that carries it
 * will name. A touch for one never counts for another, nor for another revision. Leaving zones out lowers the same
 * protection, so `alarm.arm` with a `bypass` takes the touch for disarming that partition.
 */
export const AlarmProofFor = z.discriminatedUnion('what', [
  z.strictObject({ what: z.literal('disarm'), partition: AlarmItemId, revision: AlarmRevision }),
  z.strictObject({ what: z.literal('live'), digest: AlarmDigest, revision: AlarmSetupRevision.min(1) }),
]);
export type AlarmProofFor = z.infer<typeof AlarmProofFor>;

export const AlarmProofInput = z.strictObject({ for: AlarmProofFor, rpId: PersonalPasskeyRpId.optional() });
export type AlarmProofInput = z.infer<typeof AlarmProofInput>;

/** The purpose no other challenge of Whombat or Home has, so a touch asked here can sign nothing else. */
export const ALARM_PROOF_PURPOSE = 'whombat-home-alarm/1';
/** What both sides know of the session a touch is asked in. */
export interface AlarmProofSession {
  /** The Home box's PeerId and the app's own: the two keys of the sealed channel. */
  readonly box: string;
  readonly app: string;
  /** The `nonce` of this session's `app_ready`. */
  readonly session: string;
  /** Who is signed in (`app_welcome`'s `you.person`). */
  readonly person: string;
}
/**
 * The text a touch signs: `options.challenge` is base64url, without padding, of the SHA-256 of these UTF-8 bytes. The
 * Home box makes it from what it knows of the session, never from what an app sent; the app makes it again from what it
 * knows itself and asks for no touch unless `options.challenge` is exactly that. So a touch is one person's, in one
 * session, for one purpose, partition or setup and revision, once (`nonce`).
 */
export function alarmProofText(at: AlarmProofSession, what: AlarmProofFor, nonce: string): string {
  const about =
    what.what === 'disarm' ? ['disarm', what.partition, what.revision] : ['live', what.digest, what.revision];
  // An array of plain ASCII strings and whole numbers: every JSON writer gives the same bytes.
  return JSON.stringify([ALARM_PROOF_PURPOSE, at.box, at.app, at.session, at.person, nonce, ...about]);
}
export const AlarmProofOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('challenge'),
    nonce: PersonalPasskeyNonce,
    options: HomeRemoteHelpRequestOptions,
    expires: Timestamp,
  }),
  /** The person has no passkey on this Home box for this app: the app says how to add one. */
  z.strictObject({ status: z.literal('no_passkey') }),
]);
export type AlarmProofOutput = z.infer<typeof AlarmProofOutput>;

/* `alarm.codes` ---------------------------------------------------------------------------------------------------- */

export const AlarmCodesInput = z.strictObject({});
/** The asker's own codes, never the digits. The owner also hears who has one, never who has a duress code. */
export const AlarmCodesOutput = z.strictObject({
  code: z.boolean(),
  duress: z.boolean(),
  people: z
    .array(z.strictObject({ person: PersonId, code: z.boolean() }))
    .max(ALARM_GRANTS_MAX)
    .nullable(),
});
export type AlarmCodesOutput = z.infer<typeof AlarmCodesOutput>;

export const AlarmCodesSetInput = z.discriminatedUnion('do', [
  /** Your own code, or null to have none. Taking the code away takes the duress code too. */
  z.strictObject({ do: z.literal('mine'), code: AlarmCode.nullable() }),
  /** Your own duress code, or null. It disarms like the other and tells the setup's `duressTo` people silently. */
  z.strictObject({ do: z.literal('duress'), code: AlarmCode.nullable() }),
  /** The owner takes someone's codes away (they lost a paper, they left). Nobody sets another person's code. */
  z.strictObject({ do: z.literal('clear'), person: PersonId }),
]);
export type AlarmCodesSetInput = z.infer<typeof AlarmCodesSetInput>;
/**
 * `weak`: a repeated digit or a run. `same`: the code and the duress code are equal. `code_first`: no code yet.
 * `shared_device`: set it on your own phone. `nobody_told`: the setup names nobody else for a duress code.
 */
export const ALARM_CODE_REFUSALS = [
  'weak',
  'same',
  'code_first',
  'shared_device',
  'nobody_told',
  'no_setup',
  'not_saved',
  'busy',
] as const;
export const AlarmCodesSetOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('set') }),
  z.strictObject({ status: z.literal('refused'), why: z.enum(ALARM_CODE_REFUSALS) }),
]);
export type AlarmCodesSetOutput = z.infer<typeof AlarmCodesSetOutput>;

/* `alarm.panic` ---------------------------------------------------------------------------------------------------- */

/**
 * Set the alarm off by hand, armed or not. No revision: a call for help is never stale. `request` makes a second tap
 * or a retry the same call. `silent` is taken only where the partition's `panic` allows it, and never makes an audible
 * partition's setup louder than it is.
 */
export const AlarmPanicInput = z.strictObject({
  request: RequestId,
  partition: AlarmItemId,
  silent: z.boolean(),
});
export type AlarmPanicInput = z.infer<typeof AlarmPanicInput>;
export const AlarmPanicOutput = z.discriminatedUnion('status', [
  /** The alarm went off; `alerted`: phones control took the alert for (0: nobody has been told by phone). */
  z.strictObject({ status: z.literal('raised'), alerted: z.int().min(0).max(10_000) }),
  /** Rehearsing: recorded, nobody told, nothing sounded. The app says so in red, never as help on its way. */
  z.strictObject({ status: z.literal('withheld') }),
  z.strictObject({
    status: z.literal('refused'),
    why: z.enum(['off', 'not_offered', 'unknown_target', 'fenced', 'busy']),
  }),
]);
export type AlarmPanicOutput = z.infer<typeof AlarmPanicOutput>;

/* `alarm.checks` --------------------------------------------------------------------------------------------------- */

/** `blocked`: not now (an earlier step, or this release, stands before it). */
export const AlarmCheckState = z.enum(['done', 'todo', 'failed', 'blocked']);
export type AlarmCheckState = z.infer<typeof AlarmCheckState>;

/**
 * What the Home box itself finds in the setup. A `stop` keeps the alarm from going live; a `warn` is something the
 * owner reads and accepts.
 */
export const ALARM_FINDINGS = {
  /** In at least one of its modes nothing but extra sensors watches this partition, or a door people use is one. */
  only_extra: 'stop',
  /** A sensor that says nothing between events, with no limit on its silence. */
  not_supervised: 'stop',
  /** Its silence limit is longer than its kind may have. */
  silence_too_long: 'stop',
  /** The siren or signal is reached through a connector or a cloud. */
  output_third_party: 'stop',
  /** Home cannot read back whether the siren sounds. */
  output_no_feedback: 'stop',
  /** The siren can't end its own sound: it would sound on when the Home box is gone. */
  output_no_cutoff: 'stop',
  /** The setup still names a lock or gate the alarm would drive itself; pick it from the home's locks and gates. */
  old_door: 'stop',
  /** An entry delay under 15 seconds on a door people use. */
  entry_too_short: 'stop',
  /** One person, on one phone, is the only one who can disarm. */
  one_disarmer: 'stop',
  /** Fewer than two people of this partition can be warned by phone now, and it has no siren either. */
  too_few_warned: 'stop',
  /** Someone in the setup left the home or changed role. */
  grants_gone: 'stop',
  /** Control is paused, the home hasn't taken control over yet, or the box's clock isn't trusted. */
  control_paused: 'stop',
  moving_in: 'stop',
  clock_untrusted: 'stop',
  /** Someone who may disarm uses an app too old to show a live alarm. */
  app_too_old: 'stop',
  /** Works without encryption: someone on the home network or the bus can imitate it. */
  can_be_imitated: 'warn',
  no_tamper: 'warn',
  battery_low: 'warn',
  no_siren: 'warn',
  /** It went off in the rehearsal in the last seven days: find out why first. */
  went_off: 'warn',
  /** Fewer than three nights or absences rehearsed with this setup. */
  little_rehearsed: 'warn',
  no_own_code: 'warn',
} as const satisfies Record<string, 'stop' | 'warn'>;
export type AlarmFindingCode = keyof typeof ALARM_FINDINGS;
const FINDING_CODES = Object.keys(ALARM_FINDINGS) as [AlarmFindingCode, ...AlarmFindingCode[]];

export const AlarmFinding = z.strictObject({
  code: z.enum(FINDING_CODES),
  item: AlarmItemRef.nullable(),
  person: PersonId.nullable(),
});
export type AlarmFinding = z.infer<typeof AlarmFinding>;

export const ALARM_WALK_MINUTES = 60;
const seen = { active: Timestamp.nullable(), clear: Timestamp.nullable() };

/** Every step, in the order the app walks them. */
export const AlarmChecks = z
  .strictObject({
    status: z.literal('checks'),
    revision: AlarmSetupRevision.min(1),
    digest: AlarmDigest,
    operation: AlarmRuns,
    engine: z.string().regex(/^local-alarm\/[1-9]\d{0,3}$/),
    setup: z.strictObject({ state: AlarmCheckState, findings: z.array(AlarmFinding).max(128) }),
    walk: z.strictObject({
      state: AlarmCheckState,
      /** The walk runs until then; null while none does. */
      until: Timestamp.nullable(),
      zones: z
        .array(
          z.strictObject({
            id: AlarmItemId,
            ...seen,
            /** The sensor's own tamper switch in this walk; `none` without one. Recommended, never required. */
            tamper: z.enum(['seen', 'todo', 'none']),
          }),
        )
        .max(ALARM_ZONES_MAX),
    }),
    alerts: z.strictObject({
      state: AlarmCheckState,
      sentAt: Timestamp.nullable(),
      /**
       * Everyone the partitions alert. `done` once each of them can be reached now (`reach: 'yes'`) and opened the test
       * alert on their own phone, two people for each partition, or one and a siren.
       */
      people: z
        .array(
          z.strictObject({
            person: PersonId,
            opened: Timestamp.nullable(),
            reach: z.enum(['yes', 'no_phone', 'muted']),
          }),
        )
        .max(64),
    }),
    handback: z.strictObject({
      state: AlarmCheckState,
      /** What guards the home without this alarm; null until the owner said. */
      before: z.enum(['panel', 'home_assistant', 'none']).nullable(),
      /** Home's alarm is off for the rehearsal since then. */
      since: Timestamp.nullable(),
      at: Timestamp.nullable(),
    }),
    sirens: z.strictObject({
      state: AlarmCheckState,
      sirens: z
        .array(z.strictObject({ id: AlarmItemId, heardAt: Timestamp.nullable() }))
        .max(ALARM_SIRENS_MAX),
    }),
    review: z.strictObject({
      state: AlarmCheckState,
      /** Whether this release's engine was reviewed once for every home, or a reviewer looks at this one. */
      by: z.enum(['release', 'home']),
      reviewer: z.string().min(1).max(80).nullable(),
      at: Timestamp.nullable(),
    }),
    /** Whether this release may drive outputs at all. `blocked` until one does. */
    release: z.strictObject({ state: z.enum(['done', 'blocked']) }),
    enable: z.strictObject({ state: AlarmCheckState, at: Timestamp.nullable() }),
  })
  .refine(fitsHomePage);
export type AlarmChecks = z.infer<typeof AlarmChecks>;

/** The steps of the home itself, in order: what `alarm`'s `steps` need counts and `alarmStepsLeft` lists. */
export const ALARM_HOME_STEPS = ['setup', 'walk', 'alerts', 'handback', 'sirens', 'review'] as const;
export type AlarmHomeStep = (typeof ALARM_HOME_STEPS)[number];
/** Those and the release's own, as the app walks them; the owner's approval (`enable`) comes last, with `alarm.live`. */
export const ALARM_STEPS = [...ALARM_HOME_STEPS, 'release'] as const;
export type AlarmStep = (typeof ALARM_STEPS)[number];
/** The home's steps still to take. `alarm.live` also needs the release (`c.release`), which nobody at home can take. */
export function alarmStepsLeft(c: AlarmChecks): AlarmHomeStep[] {
  return ALARM_HOME_STEPS.filter((s) => c[s].state !== 'done');
}

export const AlarmChecksInput = z.strictObject({});
const LIVE_WHYS = [
  'route',
  'stale',
  'no_setup',
  'disarm_first',
  'not_shadow',
  'release',
  'not_saved',
  'fenced',
  'busy',
] as const;

export const AlarmChecksOutput = z.discriminatedUnion('status', [
  AlarmChecks,
  z.strictObject({
    status: z.literal('refused'),
    why: z.enum(['route', 'no_setup']),
    revision: AlarmSetupRevision,
  }),
]);
export type AlarmChecksOutput = z.infer<typeof AlarmChecksOutput>;

/* `alarm.evidence` -------------------------------------------------------------------------------------------------- */

const at = { revision: AlarmSetupRevision.min(1), digest: AlarmDigest };
/** One step the owner takes. Nobody can hand in a review or open the release here. */
export const AlarmEvidenceInput = z.discriminatedUnion('do', [
  /** Start the walk (again) or end it. It ends by itself after `ALARM_WALK_MINUTES`. Only while disarmed, in shadow. */
  z.strictObject({ do: z.literal('walk'), on: z.boolean(), ...at }),
  /** Send everyone the alarm alerts one test alert, clearly marked as a test. */
  z.strictObject({ do: z.literal('alerts'), ...at }),
  /** The handback rehearsal: Home's alarm goes off, the owner checks what guards the home without it, and answers. */
  z.strictObject({ do: z.literal('handback'), before: z.enum(['panel', 'home_assistant', 'none']), ...at }),
  z.strictObject({ do: z.literal('handback_done'), passed: z.boolean(), ...at }),
  /** Sound one siren for three seconds: only from the home network, disarmed, and never before the release allows it. */
  z.strictObject({ do: z.literal('siren'), siren: AlarmItemId, ...at }),
  z.strictObject({ do: z.literal('siren_heard'), siren: AlarmItemId, heard: z.boolean(), ...at }),
]);
export type AlarmEvidenceInput = z.infer<typeof AlarmEvidenceInput>;
/**
 * Why a step wasn't taken; nothing changed. `route`: not from the home network or the box's own Link. `stale`: another
 * setup than the one named. `no_setup`. `disarm_first`: a partition is on. `not_shadow`: only while it rehearses, or no
 * handback runs. `release`: this release doesn't let it sound anything. `too_soon`: a handback of under a minute proves
 * nothing. `unknown_target`: no such siren. `link_off`: no message can leave the home. `not_confirmed`: Home didn't read
 * back that the siren went on, or this answer belongs to no test of just now, from the same person and phone. `not_saved`,
 * `fenced`, `busy`.
 */
export const ALARM_EVIDENCE_REFUSALS = [
  ...LIVE_WHYS,
  'too_soon',
  'unknown_target',
  'link_off',
  'not_confirmed',
] as const;
export const AlarmEvidenceRefusal = z.enum(ALARM_EVIDENCE_REFUSALS);
export type AlarmEvidenceRefusal = z.infer<typeof AlarmEvidenceRefusal>;
export const AlarmEvidenceOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('done'), checks: AlarmChecks }),
  z.strictObject({
    status: z.literal('refused'),
    why: AlarmEvidenceRefusal,
    revision: AlarmSetupRevision,
  }),
]);
export type AlarmEvidenceOutput = z.infer<typeof AlarmEvidenceOutput>;

/* `alarm.live` ------------------------------------------------------------------------------------------------------ */

/** What the owner reads and agrees to, each on its own. */
export const ALARM_LIVE_TERMS = [
  'not_certified',
  'needs_power_and_internet',
  'warnings_read',
  'old_alarm',
] as const;
export const AlarmLiveInput = z.strictObject({
  ...at,
  agreed: z.array(z.enum(ALARM_LIVE_TERMS)).length(ALARM_LIVE_TERMS.length).refine(unique, 'each once'),
  /** An owner with a passkey on this Home box touches it; one without needs none. */
  proof: AlarmProof.optional(),
});
export type AlarmLiveInput = z.infer<typeof AlarmLiveInput>;
/** As for a step, and: `steps`: some are still to take (`alarmStepsLeft`). `passkey_needed`, `passkey_failed`. */
export const ALARM_LIVE_REFUSALS = [...LIVE_WHYS, 'steps', 'passkey_needed', 'passkey_failed'] as const;
export const AlarmLiveRefusal = z.enum(ALARM_LIVE_REFUSALS);
export type AlarmLiveRefusal = z.infer<typeof AlarmLiveRefusal>;
export const AlarmLiveOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('live'), revision: AlarmSetupRevision.min(1), since: Timestamp }),
  z.strictObject({ status: z.literal('refused'), why: AlarmLiveRefusal, revision: AlarmSetupRevision }),
]);
export type AlarmLiveOutput = z.infer<typeof AlarmLiveOutput>;

/* `alarm.sensors` ---------------------------------------------------------------------------------------------------- */

/**
 * What could be a zone, judged before it is one, for the setup's picker: every reading of this home a zone may watch,
 * with how far Home would trust it (`fit`) and why no further. The Home box judges it the same way once it is a zone.
 */
export const AlarmSensorRow = z.strictObject({
  deviceId: DeviceId,
  valueId: ValueId,
  /** The device's name, or the device and the value where a device has more than one. */
  name: Name,
  roomName: Name.nullable(),
  sense: AlarmZoneSense,
  activeWhen: AlarmActiveWhen.optional(),
  /** The same sensor's tamper switch, ready to use; null when it has none. */
  tamper: AlarmTamperBinding.nullable(),
  /** The silence limit Home proposes, with which `fit` holds; null when its kind needs none. */
  supervisionS: z.int().min(ALARM_SUPERVISION_MIN_SECONDS).max(ALARM_SUPERVISION_MAX_SECONDS).nullable(),
  /** Null: no zone may watch it, whatever the owner thinks of it (`why`): anyone on the home network can write it. */
  fit: AlarmFit.nullable(),
  why: z.array(AlarmFitWhy).max(ALARM_FIT_WHYS.length).refine(unique, 'each once'),
});
export type AlarmSensorRow = z.infer<typeof AlarmSensorRow>;
export const ALARM_SENSORS_MAX = 60;

/** `after`: the last row's value, for the next page. */
export const AlarmSensorsInput = z.strictObject({ after: ValueId.optional() });
export type AlarmSensorsInput = z.infer<typeof AlarmSensorsInput>;
export const AlarmSensorsOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('sensors'),
      /** By value id. */
      sensors: z.array(AlarmSensorRow).max(ALARM_SENSORS_MAX),
      more: z.boolean(),
    })
    .refine((o) => unique(o.sensors.map((s) => s.valueId)), 'each value once')
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: z.literal('route'), revision: AlarmSetupRevision }),
]);
export type AlarmSensorsOutput = z.infer<typeof AlarmSensorsOutput>;

/* `alarm.log` -------------------------------------------------------------------------------------------------------- */

export const ALARM_LOG_WHAT = [
  'armed',
  'disarmed',
  'arm_refused',
  'disarm_refused',
  'entry',
  'triggered',
  'siren_on',
  'siren_off',
  'siren_failed',
  'acknowledged',
  'reset',
  'panic',
  'duress',
  'sensor_lost',
  'sensor_back',
  'radio_lost',
  'home_off',
  'paused',
  'setup',
  'operation',
  'test',
] as const;
export const AlarmLogRow = z.strictObject({
  at: Timestamp,
  what: z.enum(ALARM_LOG_WHAT),
  partition: AlarmItemId.nullable(),
  item: AlarmItemRef.nullable(),
  by: z.enum(['person', 'code', 'rule', 'alarm']),
  person: PersonId.nullable(),
  /**
   * For a refusal or a failure: the word the asker heard. For `home_off`: null, with `until`. `rehearsal`: it happened
   * while the alarm only rehearsed (`armed`, `disarmed`, `entry`, `triggered`, `panic`), so nothing was guarded then.
   */
  why: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .nullable(),
  until: Timestamp.nullable(),
});
export type AlarmLogRow = z.infer<typeof AlarmLogRow>;
export const ALARM_LOG_ROWS_MAX = 50;
/** `before`: rows older than this one (the last row's `at`). */
export const AlarmLogInput = z.strictObject({
  before: Timestamp.optional(),
  limit: z.int().min(1).max(ALARM_LOG_ROWS_MAX).default(20),
});
export type AlarmLogInput = z.infer<typeof AlarmLogInput>;
export const AlarmLogOutput = z
  .strictObject({ rows: z.array(AlarmLogRow).max(ALARM_LOG_ROWS_MAX), more: z.boolean() })
  .refine(fitsHomePage);
export type AlarmLogOutput = z.infer<typeof AlarmLogOutput>;

/* The calls ----------------------------------------------------------------------------------------------------------- */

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
  since: HOME_ALARM_LIVE_MINOR,
});

export const ALARM_LIVE_CALL_NAMES = [
  'alarm.proof',
  'alarm.panic',
  'alarm.codes',
  'alarm.codes.set',
  'alarm.checks',
  'alarm.evidence',
  'alarm.live',
  'alarm.log',
  'alarm.sensors',
] as const;
export type AlarmLiveCallName = (typeof ALARM_LIVE_CALL_NAMES)[number];
/** The owner's steps come on the home network or the box's own Link, as the setup does; the rest by any route. */
export const ALARM_LIVE_LOCAL_CALLS = [
  'alarm.checks',
  'alarm.evidence',
  'alarm.live',
  'alarm.sensors',
] as const satisfies readonly AlarmLiveCallName[];

export const ALARM_LIVE_CALL_SPECS = {
  'alarm.proof': spec(AlarmProofInput, AlarmProofOutput),
  'alarm.panic': spec(AlarmPanicInput, AlarmPanicOutput, { changes: 'devices' }),
  'alarm.codes': spec(AlarmCodesInput, AlarmCodesOutput),
  'alarm.codes.set': spec(AlarmCodesSetInput, AlarmCodesSetOutput, { changes: 'home_records' }),
  'alarm.checks': spec(AlarmChecksInput, AlarmChecksOutput, { need: 'owner' }),
  'alarm.evidence': spec(AlarmEvidenceInput, AlarmEvidenceOutput, { need: 'owner', changes: 'devices' }),
  'alarm.live': spec(AlarmLiveInput, AlarmLiveOutput, { need: 'owner', changes: 'devices' }),
  'alarm.log': spec(AlarmLogInput, AlarmLogOutput, { need: 'admin' }),
  'alarm.sensors': spec(AlarmSensorsInput, AlarmSensorsOutput, { need: 'owner' }),
} as const satisfies Record<AlarmLiveCallName, HomeCallSpec>;
