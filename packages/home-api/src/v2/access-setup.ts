/**
 * Home API 2.55: the owner puts a gate, a garage door or a lock together, tests it, and decides who may open it
 * (`access.setup`, `access.setup.save`, `access.setup.test`, `access.setup.remove`, `access.rights`,
 * `access.rights.set`, `access.automation.set`). The owner alone, in their own session on the home network or the box's
 * own Link (`accessOwnerRoute`); a test's press only on the home network, where they can see it.
 *
 * - **It takes its outputs.** What `drive` names has one writer from the save on. A save is refused while a rule, a scene,
 *   the alarm or another gate or lock writes it. Removing gives every output back as it was.
 * - **Nothing works before its test.** A new one, one whose drive or contacts changed, one whose equipment was replaced
 *   and every one after a restore is `ready: false`: only the owner's test can move it.
 * - **Every save and right names the revision it saw.** Each change makes a new one.
 */
import { z } from 'zod';
import { AccessAction, AccessKind, AccessState, HOME_ACCESS_MINOR } from '../access-words.js';
import {
  DeviceId,
  deviceOfValue,
  Lang,
  Name,
  RoomId,
  RuleId,
  SceneId,
  StateWord,
  Timestamp,
  ValueId,
} from '../common.js';
import { RequestId } from '../control.js';
import { AskerId } from '../link.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { HomeRole, PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

export const ACCESS_OWNER_ROUTES = ['home_network', 'own_link'] as const satisfies readonly HomeRoute[];
export function accessOwnerRoute(route: HomeRoute): boolean {
  return (ACCESS_OWNER_ROUTES as readonly HomeRoute[]).includes(route);
}

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const ClockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const AccessRevision = z.int().min(0).max(1_000_000_000);

/* The setup ------------------------------------------------------------------------------------------------------ */

export const ACCESS_PULSE_MIN_MS = 200;
export const ACCESS_PULSE_MAX_MS = 3_000;
export const ACCESS_PULSE_DEFAULT_MS = 500;
/** How long a press lasts. The device lets go by itself where it can. */
export const AccessPulse = z.int().min(ACCESS_PULSE_MIN_MS).max(ACCESS_PULSE_MAX_MS).multipleOf(100);
export const ACCESS_RELEASE_MAX_SECONDS = 10;

/**
 * What moves it. Values are the driver's own (`gate-relay.on`, `garage-cover.position`), never the gate's.
 * - `toggle`: one button. Each press opens, stops or closes in turn.
 * - `buttons`: a button each for open, close and stop, as far as it has them.
 * - `switch`: held on (or off) for as long as it is to stay open (or unlocked).
 * - `motor`: a cover: a position from 0 open to 100 closed, or up and down.
 * - `lock`: a lock's own radio, which takes lock and unlock.
 * - `release`: a door release that opens the latch for some seconds and lets go.
 */
export const AccessDrive = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('toggle'), output: ValueId, pulse: AccessPulse }),
  z.strictObject({
    by: z.literal('buttons'),
    open: ValueId,
    close: ValueId.nullable(),
    stop: ValueId.nullable(),
    pulse: AccessPulse,
  }),
  z.strictObject({ by: z.literal('switch'), output: ValueId, openWhen: z.boolean() }),
  z.strictObject({ by: z.literal('motor'), output: ValueId }),
  z.strictObject({ by: z.literal('lock'), output: ValueId }),
  z.strictObject({
    by: z.literal('release'),
    output: ValueId,
    seconds: z.int().min(1).max(ACCESS_RELEASE_MAX_SECONDS),
  }),
]);
export type AccessDrive = z.infer<typeof AccessDrive>;

/** The outputs a drive takes, in a fixed order. */
export function accessOutputs(drive: AccessDrive): readonly ValueId[] {
  if (drive.by !== 'buttons') return [drive.output];
  return [drive.open, drive.close, drive.stop].filter((v): v is ValueId => v !== null);
}

/** A reading that tells something: it says so when `value` reads `when` (open or on as true, or a state's word). */
export const AccessSense = z.strictObject({ value: ValueId, when: z.union([z.boolean(), StateWord]) });
export type AccessSense = z.infer<typeof AccessSense>;

export const ACCESS_TRAVEL_MIN_SECONDS = 2;
export const ACCESS_TRAVEL_MAX_SECONDS = 180;
export const ACCESS_AUTO_CLOSE_MIN_SECONDS = 30;
export const ACCESS_AUTO_CLOSE_MAX_SECONDS = 14_400;

/** Who hears that it is still open: people by name, or everyone in the household. */
export const AccessTell = z.strictObject({
  afterMinutes: z.int().min(1).max(1_440),
  to: z.union([
    z.strictObject({ everyone: z.literal(true) }),
    z.strictObject({ people: z.array(PersonId).min(1).max(16).refine(unique, 'each once') }),
  ]),
});
export type AccessTell = z.infer<typeof AccessTell>;

const AccessSetupShape = z.strictObject({
  name: Name,
  room: RoomId.nullable(),
  kind: AccessKind,
  drive: AccessDrive,
  /** The contact at the closed end. Without it Home never says closed (unless the motor measures it or a lock reports). */
  closed: AccessSense.nullable(),
  /** The contact at the open end. */
  opened: AccessSense.nullable(),
  /** A lock's door contact: when it says the door is closed. */
  door: AccessSense.nullable(),
  /** The safety sensor: when it says something is in the way. Never a value something writes. */
  beam: AccessSense.nullable(),
  /** The longest it takes from end to end. The test measures it. */
  travelSeconds: z.int().min(ACCESS_TRAVEL_MIN_SECONDS).max(ACCESS_TRAVEL_MAX_SECONDS),
  /** `always`: confirm every opening. `away`: only from outside the home network; at home the app has it held. */
  confirm: z.enum(['always', 'away']),
  /** Who may close or lock it at home: everyone in the household, or only who may open it. */
  closing: z.enum(['everyone', 'who_may_open']),
  /**
   * Automations may close or lock it. Never open: that is `access.automation.set`. A gate or garage door they close only
   * while its safety sensor said "clear" itself a moment ago.
   */
  automationsMayClose: z.boolean(),
  /** Close it by itself after this long open. Needs a closed contact and a safety sensor. */
  autoCloseSeconds: z.int().min(ACCESS_AUTO_CLOSE_MIN_SECONDS).max(ACCESS_AUTO_CLOSE_MAX_SECONDS).nullable(),
  tell: AccessTell.nullable(),
  /** The language of its messages: that of the owner's app when they saved it. The Home box has none of its own. */
  lang: Lang,
});

/** Where a setup breaks its own rules, whatever the equipment. Empty when it holds. */
export function accessSetupProblems(s: z.infer<typeof AccessSetupShape>): AccessSetupIssue[] {
  const out: AccessSetupIssue[] = [];
  const add = (at: AccessSetupField, code: AccessSetupIssueCode) => out.push({ at, code });
  const lock = s.kind === 'lock';
  const drives = lock ? ['lock', 'release', 'switch'] : ['toggle', 'buttons', 'switch', 'motor'];
  if (!drives.includes(s.drive.by)) add('drive', 'wrong_drive');
  if (lock && s.opened) add('opened', 'not_for_a_lock');
  if (lock && s.beam) add('beam', 'not_for_a_lock');
  if (!lock && s.door) add('door', 'only_for_a_lock');
  const senses = (['closed', 'opened', 'door', 'beam'] as const).flatMap((at) => {
    const sense = s[at];
    return sense ? [{ at, value: sense.value }] : [];
  });
  const outputs = accessOutputs(s.drive);
  if (!unique(outputs)) add('drive', 'used_twice');
  const seen = new Set<string>(s.drive.by === 'lock' || s.drive.by === 'motor' ? [] : outputs);
  for (const { at, value } of senses) {
    if (seen.has(value)) add(at, 'used_twice');
    seen.add(value);
  }
  if (s.autoCloseSeconds !== null) {
    if (lock) add('autoCloseSeconds', 'not_for_a_lock');
    if (!s.closed) add('autoCloseSeconds', 'needs_closed');
    if (!s.beam) add('autoCloseSeconds', 'needs_beam');
    // One button may open it again when it stands halfway: only a contact at the open end tells it doesn't.
    if (s.drive.by === 'toggle' && !s.opened) add('autoCloseSeconds', 'needs_opened');
    if (s.drive.by === 'buttons' && !s.drive.close) add('autoCloseSeconds', 'needs_close_button');
  }
  // Without anything that tells its state, Home would never know that it is still open.
  if (s.tell && !s.closed && s.drive.by !== 'motor' && s.drive.by !== 'lock') add('tell', 'needs_closed');
  return out;
}

/* What the Home box finds ---------------------------------------------------------------------------------------- */

export const ACCESS_SETUP_FIELDS = [
  'name',
  'room',
  'kind',
  'drive',
  'closed',
  'opened',
  'door',
  'beam',
  'autoCloseSeconds',
  'tell',
] as const;
export const AccessSetupField = z.enum(ACCESS_SETUP_FIELDS);
export type AccessSetupField = z.infer<typeof AccessSetupField>;

/**
 * Its own rules: `wrong_drive`, `not_for_a_lock`, `only_for_a_lock`, `used_twice`, `needs_closed`, `needs_opened`,
 * `needs_beam`, `needs_close_button`. The equipment: `not_there` (no such value or room), `wrong_reading`,
 * `not_writable`, `other_writer` (a rule or scene writes it, see `usedBy`), `other_point`, `alarm`, `unclear_route` (more
 * than one way reaches that output), `pin_needed` (the lock wants a code from Home), `not_on_box` (a person who left).
 */
export const ACCESS_SETUP_ISSUES = [
  'wrong_drive',
  'not_for_a_lock',
  'only_for_a_lock',
  'used_twice',
  'needs_closed',
  'needs_opened',
  'needs_beam',
  'needs_close_button',
  'not_there',
  'wrong_reading',
  'not_writable',
  'other_writer',
  'other_point',
  'alarm',
  'unclear_route',
  'pin_needed',
  'not_on_box',
] as const;
export const AccessSetupIssueCode = z.enum(ACCESS_SETUP_ISSUES);
export type AccessSetupIssueCode = z.infer<typeof AccessSetupIssueCode>;
export const AccessSetupIssue = z.strictObject({ at: AccessSetupField, code: AccessSetupIssueCode });
export type AccessSetupIssue = z.infer<typeof AccessSetupIssue>;

export const AccessSetup = AccessSetupShape.superRefine((s, ctx) => {
  for (const { at, code } of accessSetupProblems(s))
    ctx.addIssue({ code: 'custom', path: [at], message: code });
});
export type AccessSetup = z.infer<typeof AccessSetup>;

/**
 * Good to know, and no obstacle. `state_unknown`: nothing will tell Home its state. `no_beam`: Home can't see whether
 * something is in the way, so only someone at home closes it: no automation, not by itself, nobody who is away.
 * `lets_go_by_home`: the device can't end a press itself, so Home does. `no_direction`: one button and no contact at the
 * open end, so it has no close. From closed a press opens it; from anywhere else a press counts as an opening too, and
 * only a person sends one.
 */
export const AccessSetupNote = z.enum(['state_unknown', 'no_beam', 'lets_go_by_home', 'no_direction']);

/** What writes an output now, for `other_writer`. */
export const AccessUser = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rule'), rule: RuleId, name: Name, on: z.boolean() }),
  z.strictObject({ kind: z.literal('scene'), scene: SceneId, name: Name }),
]);
export type AccessUser = z.infer<typeof AccessUser>;

/* `access.setup` ------------------------------------------------------------------------------------------------- */

/** An automation the owner let open a gate, in a fixed window. It holds for exactly the steps reviewed. */
export const AccessAutomation = z
  .strictObject({
    rule: RuleId,
    name: Name,
    /** ISO weekdays, 1 for Monday. */
    days: z.array(z.int().min(1).max(7)).min(1).max(7).refine(unique, 'each once'),
    from: ClockTime,
    to: ClockTime,
    /** False once the automation changed, or the owner who allowed it left: allow it again. */
    holds: z.boolean(),
  })
  .refine((w) => {
    const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const long = minutes(w.to) - minutes(w.from);
    return long > 0 && long <= 120;
  }, 'at most two hours, within one day');
export type AccessAutomation = z.infer<typeof AccessAutomation>;

export const AccessSetupRow = z.strictObject({
  device: DeviceId,
  setup: AccessSetup,
  live: z.boolean(),
  ready: z.boolean(),
  /** Why it isn't ready; null when it is. */
  needs: z.enum(['test', 'test_after_change', 'test_after_restore', 'equipment_gone']).nullable(),
  automations: z.array(AccessAutomation).max(8),
});
export type AccessSetupRow = z.infer<typeof AccessSetupRow>;

/**
 * Something Home thinks is a gate, garage door or lock: from Home Assistant's own words for it (`home_assistant`) or a
 * lock found on a radio (`lock`). A guess to start from: what Home can't tell is null, and nothing happens until the
 * owner saves it.
 */
export const AccessSuggestion = z.strictObject({
  id: z.string().regex(/^as_[a-f0-9]{16}$/),
  from: z.enum(['home_assistant', 'lock']),
  name: Name,
  room: RoomId.nullable(),
  kind: AccessKind,
  drive: AccessDrive.nullable(),
  closed: AccessSense.nullable(),
  opened: AccessSense.nullable(),
  door: AccessSense.nullable(),
  beam: AccessSense.nullable(),
});
export type AccessSuggestion = z.infer<typeof AccessSuggestion>;

export const AccessSetupInput = z.strictObject({});
export type AccessSetupInput = z.infer<typeof AccessSetupInput>;

const refused = <W extends readonly [string, ...string[]]>(why: W) =>
  z.strictObject({ status: z.literal('refused'), why: z.enum(why), revision: AccessRevision });

export const AccessSetupOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('setup'),
      revision: AccessRevision,
      /** What this version of Home drives for real. The rest can be set up and rehearsed. */
      drives: z.strictObject({ gates: z.boolean(), locks: z.boolean() }),
      points: z.array(AccessSetupRow).max(24),
      suggestions: z.array(AccessSuggestion).max(16),
    })
    .refine(fitsHomePage),
  refused(['route']),
]);
export type AccessSetupOutput = z.infer<typeof AccessSetupOutput>;

/* `access.setup.save` and `.remove` ------------------------------------------------------------------------------ */

export const AccessSetupSaveInput = z.strictObject({
  revision: AccessRevision,
  /** Null for a new one. */
  device: DeviceId.nullable(),
  setup: AccessSetup,
  /** The suggestion it came from, which then goes away. */
  suggestion: AccessSuggestion.shape.id.optional(),
  /** True: say what a save would find and change nothing. */
  check: z.boolean(),
});
export type AccessSetupSaveInput = z.infer<typeof AccessSetupSaveInput>;

const found = {
  issues: z.array(AccessSetupIssue).max(16),
  notes: z.array(AccessSetupNote).max(4).refine(unique, 'each once'),
  usedBy: z.array(AccessUser).max(32),
};
export const AccessSetupSaveOutput = z.discriminatedUnion('status', [
  /** `check`, or a save that found issues: nothing changed. */
  z.strictObject({ status: z.literal('checked'), revision: AccessRevision, ...found }),
  z.strictObject({
    status: z.literal('saved'),
    revision: AccessRevision,
    device: DeviceId,
    /** Whether it still works, or needs its test (again) first. */
    ready: z.boolean(),
  }),
  /** `busy`: it moves or is being tested. `full`: there are 24. */
  refused(['route', 'stale', 'busy', 'full', 'not_saved']),
]);
export type AccessSetupSaveOutput = z.infer<typeof AccessSetupSaveOutput>;

export const AccessSetupRemoveInput = z.strictObject({ revision: AccessRevision, device: DeviceId });
export type AccessSetupRemoveInput = z.infer<typeof AccessSetupRemoveInput>;
export const AccessSetupRemoveOutput = z.discriminatedUnion('status', [
  /** Its outputs can be switched as before again; its rights and history are gone. */
  z.strictObject({ status: z.literal('removed'), revision: AccessRevision }),
  refused(['route', 'stale', 'busy']),
]);
export type AccessSetupRemoveOutput = z.infer<typeof AccessSetupRemoveOutput>;

/* `access.setup.test` -------------------------------------------------------------------------------------------- */

/** A test ends by itself after this long without a step. */
export const ACCESS_TEST_SECONDS = 600;
const Test = z.uuid();

/**
 * The guided test, one step at a time, by the owner standing at it. `start` ends an earlier one. `look` reads how far it
 * is. `press` sends one real press. `moved` is what the person saw of it. `finish` keeps the result.
 */
export const AccessTestInput = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('start'), revision: AccessRevision, device: DeviceId }),
  z.strictObject({ step: z.literal('look'), test: Test }),
  z.strictObject({ step: z.literal('press'), test: Test, action: AccessAction, request: RequestId }),
  /** `saw`: what it did after the last press, as the person saw it. */
  z.strictObject({
    step: z.literal('moved'),
    test: Test,
    saw: z.enum(['opened', 'closed', 'stopped', 'locked', 'unlocked', 'nothing', 'other_way']),
  }),
  z.strictObject({ step: z.literal('finish'), test: Test }),
  z.strictObject({ step: z.literal('cancel'), test: Test }),
]);
export type AccessTestInput = z.infer<typeof AccessTestInput>;

/** A contact in the test: what it says now, and whether it was seen saying both. */
export const AccessTestSense = z.strictObject({
  at: z.enum(['closed', 'opened', 'door', 'beam']),
  says: z.boolean().nullable(),
  seen: z.strictObject({ yes: z.boolean(), no: z.boolean() }),
});
export type AccessTestSense = z.infer<typeof AccessTestSense>;

/** A press in the test: what was asked, what the person saw and what the contacts said. */
export const AccessTestPress = z.strictObject({
  action: AccessAction,
  state: z.enum(['waiting', 'agrees', 'disagrees', 'not_answered', 'uncertain']),
  /** From the press until the end contact said so. */
  seconds: z.number().min(0).max(600).nullable(),
});
export type AccessTestPress = z.infer<typeof AccessTestPress>;

/**
 * What the test still needs, the next first: seeing a contact say both, or a press of an action. Empty: it can finish.
 */
export const AccessTestNeed = z.discriminatedUnion('need', [
  z.strictObject({ need: z.literal('see'), at: AccessTestSense.shape.at, says: z.boolean() }),
  z.strictObject({ need: z.literal('press'), action: AccessAction }),
]);
export type AccessTestNeed = z.infer<typeof AccessTestNeed>;

export const AccessTestOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('testing'),
    test: Test,
    device: DeviceId,
    until: Timestamp,
    state: AccessState,
    senses: z.array(AccessTestSense).max(4),
    presses: z.array(AccessTestPress).max(6),
    needs: z.array(AccessTestNeed).max(16),
    /** The actions `press` takes now. Empty while the last one runs or waits for `moved`. */
    may: z.array(AccessAction).max(4),
    /** The longest travel measured, with a margin: `finish` keeps it as `travelSeconds`. */
    travelSeconds: z.int().min(ACCESS_TRAVEL_MIN_SECONDS).max(ACCESS_TRAVEL_MAX_SECONDS).nullable(),
  }),
  z.strictObject({ status: z.literal('done'), revision: AccessRevision, device: DeviceId }),
  z.strictObject({ status: z.literal('cancelled'), device: DeviceId }),
  z.strictObject({
    status: z.literal('refused'),
    why: z.enum([
      'route',
      'stale',
      /** Ended, another person's or unknown: start again. */
      'no_test',
      /** `press` only at home. */
      'away',
      /** The last press isn't answered yet, or this action isn't in `may`. */
      'not_now',
      /** `finish` with something in `needs`. */
      'not_finished',
      'paused',
      'not_released',
      'unreachable',
      'obstructed',
    ]),
  }),
]);
export type AccessTestOutput = z.infer<typeof AccessTestOutput>;

/* `access.rights` ------------------------------------------------------------------------------------------------ */

/** The most days a right for a while may last. */
export const ACCESS_RIGHT_DAYS_MAX = 366;

/** One person's right to open one of them. `until` null: for good. */
export const AccessRight = z.strictObject({
  from: z.enum(['home', 'anywhere']),
  until: Timestamp.nullable(),
});
export type AccessRight = z.infer<typeof AccessRight>;

/**
 * What a linked Whombat's screen may do with one that its Door widget shows. `open`: never; `unlocked`: once someone
 * unlocked the screen; `always`: also locked, by holding the button. `always` only for a screen that has 2.55.
 */
export const AccessScreenRight = z.strictObject({
  open: z.enum(['never', 'unlocked', 'always']),
  close: z.boolean(),
});
export type AccessScreenRight = z.infer<typeof AccessScreenRight>;

export const AccessRightsInput = z.strictObject({ device: DeviceId });
export type AccessRightsInput = z.infer<typeof AccessRightsInput>;
export const AccessRights = z.strictObject({
  status: z.literal('rights'),
  device: DeviceId,
  revision: AccessRevision,
  /** Everyone on the Home box. */
  people: z
    .array(
      z.strictObject({
        person: PersonId,
        name: Name,
        role: HomeRole,
        right: AccessRight.nullable(),
        /** Why it no longer holds: the day passed, their role changed since, or a backup was restored. Give it again. */
        ended: z.enum(['day', 'role', 'restore']).nullable(),
      }),
    )
    .max(64)
    .refine((all) => unique(all.map((p) => p.person)), 'each person once')
    .refine((all) => all.every((p) => p.ended === null || p.right !== null), 'only a right ends'),
  /** Screens that showed it in the last 30 days, or have a right. */
  screens: z
    .array(
      z.strictObject({
        screen: AskerId,
        name: Name.nullable(),
        right: AccessScreenRight,
        /** Whether `always` can be chosen. */
        canHold: z.boolean(),
      }),
    )
    .max(32)
    .refine((all) => unique(all.map((s) => s.screen)), 'each screen once'),
});
export type AccessRights = z.infer<typeof AccessRights>;
export const AccessRightsOutput = z.discriminatedUnion('status', [
  AccessRights.refine(fitsHomePage),
  refused(['route']),
]);
export type AccessRightsOutput = z.infer<typeof AccessRightsOutput>;

export const AccessRightsSetInput = z.strictObject({
  revision: AccessRevision,
  device: DeviceId,
  set: z.discriminatedUnion('who', [
    z.strictObject({
      who: z.literal('person'),
      person: PersonId,
      /** Null takes it away. `days`: from now, null for good. */
      right: z
        .strictObject({
          from: AccessRight.shape.from,
          days: z.int().min(1).max(ACCESS_RIGHT_DAYS_MAX).nullable(),
        })
        .nullable(),
    }),
    z.strictObject({ who: z.literal('screen'), screen: AskerId, right: AccessScreenRight }),
  ]),
});
export type AccessRightsSetInput = z.infer<typeof AccessRightsSetInput>;
export const AccessRightsSetOutput = z.discriminatedUnion('status', [
  AccessRights.refine(fitsHomePage),
  /** `clock`: Home doesn't know the time, so it can't give a right that ends. */
  refused(['route', 'stale', 'not_on_box', 'cant_hold', 'clock']),
]);
export type AccessRightsSetOutput = z.infer<typeof AccessRightsSetOutput>;

/* `access.automation.set` ---------------------------------------------------------------------------------------- */

/**
 * Let one automation open one gate, on fixed days in a window of at most two hours, or take that back (`window` null).
 * Only a gate: never a garage door or a lock. The automation must be started by a time of day only, within the window, and
 * `reviewed` is the review of its steps the owner read (`rules.operations`). Any change to it ends this.
 */
export const AccessAutomationSetInput = z.strictObject({
  revision: AccessRevision,
  device: DeviceId,
  rule: RuleId,
  reviewed: z.string().regex(/^[0-9a-f]{32}$/),
  window: z
    .strictObject({
      days: AccessAutomation.shape.days,
      from: ClockTime,
      to: ClockTime,
    })
    .nullable(),
});
export type AccessAutomationSetInput = z.infer<typeof AccessAutomationSetInput>;
export const AccessAutomationSetOutput = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('set'),
    revision: AccessRevision,
    automations: z.array(AccessAutomation).max(8),
  }),
  /**
   * `kind`: not a gate. `no_contact`: it has no closed contact. `trigger`: something else than a time of day starts it, or
   * a time outside the window. `no_step`: it doesn't open this gate. `changed`: its review is another one now.
   */
  refused(['route', 'stale', 'kind', 'no_contact', 'trigger', 'no_step', 'window', 'changed', 'full']),
]);
export type AccessAutomationSetOutput = z.infer<typeof AccessAutomationSetOutput>;

/* The calls ------------------------------------------------------------------------------------------------------- */

const owner = { need: 'owner' as HomeCallSpec['need'], since: HOME_ACCESS_MINOR };
export const ACCESS_SETUP_CALL_SPECS = {
  'access.setup': { ...read(AccessSetupInput, AccessSetupOutput), ...owner },
  'access.setup.save': { ...read(AccessSetupSaveInput, AccessSetupSaveOutput), ...owner, changes: 'devices' },
  'access.setup.test': { ...read(AccessTestInput, AccessTestOutput), ...owner, changes: 'devices' },
  'access.setup.remove': {
    ...read(AccessSetupRemoveInput, AccessSetupRemoveOutput),
    ...owner,
    changes: 'devices',
  },
  'access.rights': { ...read(AccessRightsInput, AccessRightsOutput), ...owner },
  'access.rights.set': { ...read(AccessRightsSetInput, AccessRightsSetOutput), ...owner, changes: 'devices' },
  'access.automation.set': {
    ...read(AccessAutomationSetInput, AccessAutomationSetOutput),
    ...owner,
    changes: 'rules',
  },
} as const satisfies Record<string, HomeCallSpec>;

/** Every device an output or a contact of a setup belongs to. */
export function accessParts(s: AccessSetup): readonly DeviceId[] {
  const values = [...accessOutputs(s.drive), s.closed, s.opened, s.door, s.beam].flatMap((v) =>
    v === null ? [] : [typeof v === 'string' ? v : v.value],
  );
  return [...new Set(values.map(deviceOfValue))];
}
