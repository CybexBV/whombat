/**
 * Making and changing a Home box's automations and scenes in the apps, without the assistant (Home API 2.1;
 * docs/decisions/home.md HOM-185, HOM-186): the editor's form, what a person can pick (devices and values by room,
 * each value's own range), and the form as the `rules.draft` and `scenes.draft` inputs the Home box checks. Pure: the
 * web and the phone share it, and the Home box writes the sentence a person reads, never this module.
 *
 * Each part of a rule is one of a few kinds (`homeRuleKinds`): those of 2.1, and from 2.8 the home's mode, who is
 * home and phone messages. A new kind of the contract is one more entry in its list, its blank form and its two
 * mappings, and the editors offer it as one more option where the Home box speaks it.
 *
 * From 2.21 an automation also reads helpers (`helper.<word>`) and event sources (`event.<word>`) with the value
 * triggers, conditions and steps it already has. They are no devices: the automation editor adds them to its choices
 * (`ruleWorkshopChoices.ts`), the scene editor never does, nothing sets an event, and an event lasts only a moment, so
 * a start never waits for one to last.
 *
 * From 2.30 a message may be an incident alert (`incident`): which alert of the rule, whether it opens, updates or
 * resolves it, quiet hours, the roles it reaches, its answers and how long they work. A rule may also start on an
 * answer to one of its own alerts (`alert_answer`). Every part of an alert is kept as the person saw it: the form reads
 * and writes each field, never a default in its place, so changing the name of such a rule keeps its alerts whole.
 *
 * From 2.32 a time window may hold only in some months and may last the whole day (`00:00` to `24:00`), and a step that
 * sets a light may fade (`transitionMs`) and keep a lowest level (`minLevel`) (`lightSteps.ts`). The form keeps each
 * exactly as the rule has it, so changing the name of a seasonal rule keeps its season, fades and floors; what a Home box
 * or a light doesn't take is a problem beside its part, never dropped.
 *
 * From 2.35 a step may act on a local media player or display (`media`, `mediaSteps.ts`): the operator's player, one
 * action and maybe the room it expects the player in, each kept exactly. Only a Home box at 2.35 is offered one, and it
 * acts only with an owner's or admin's grant, given on the automation's page.
 * From 2.40 a scene may hold player steps (`media`, `mediaScene.ts`), which its form keeps exactly, so no edit drops one.
 * From 2.54 a rule may start on a push on any button (`button`, `buttons.ts`) and a step may switch a room off
 * (`room_off`). A button or room the Home box doesn't list any more stays in the form as it is and is a problem.
 * From 2.59 a rule may start on the alarm, look at it and turn it on (`alarm`, `alarmRules.ts`), never off.
 */
import {
  type ControlValue,
  controlValueFits,
  type DeviceRow,
  type Reading,
  snapToRange,
  type ValueRange,
} from '@whombat/home-api';
import {
  type AlarmMode,
  type AlarmPhase,
  alertAnswerProblems,
  ButtonPress,
  type ButtonRef,
  CLOCK_DAY_END,
  CLOCK_DAY_START,
  EVENT_DEVICE,
  HELPER_DEVICE,
  HOME_ALARM_LIVE_MINOR,
  HOME_RULES_PEOPLE_MINOR,
  type HomeCallInput,
  type HomeRole,
  INCIDENT_ACKNOWLEDGE,
  INCIDENT_ACTION_ID_RE,
  INCIDENT_ACTION_LABEL_MAX,
  INCIDENT_ACTIONS_MAX,
  INCIDENT_EXPIRY_MAX_S,
  INCIDENT_EXPIRY_MIN_S,
  INCIDENT_KEY_RE,
  type IncidentChange,
  type IncidentQuiet,
  incidentAlertsOffered,
  LIGHT_TRANSITION_MAX_MS,
  notifyIncidentProblems,
  PLACE_MODES,
  type PlaceMode,
  RULE_NOTIFY_PEOPLE_MAX,
  RULE_NOTIFY_SAYS_MAX,
  RULE_NOTIFY_TITLE_MAX,
  RULE_STEPS_MAX,
  type RuleBody,
  type RuleDo,
  RuleDraftInput as RuleDraftSchema,
  type RuleIf,
  type RuleWhen,
  ruleArmsFromPresence,
  SCENE_SETS_MAX,
  SceneDraftInput as SceneDraftSchema,
  type SceneRow,
  setOptionProblems,
  type ValueTest,
} from '@whombat/home-api/v2';
import { type HomeButtonChoices, type HomePressForm, homeButtonsSpoken, homeSamePress } from './buttons';
import {
  type HomeLightOptions,
  homeFadeBounds,
  homeLightingSpoken,
  homeMonthsOf,
  NO_LIGHT_OPTIONS,
} from './lightSteps';
import {
  type HomeSceneMediaStepForm,
  type HomeSceneMediaWhy,
  homeSceneMediaFormOf,
  homeSceneMediaFormWhy,
  homeSceneMediaInput,
} from './mediaScene';
import {
  type HomeMediaChoices,
  type HomeMediaStepForm,
  type HomeMediaWhy,
  homeBlankMediaStep,
  homeMediaSpoken,
  homeMediaStepFormOf,
  homeMediaStepInput,
} from './mediaSteps';

/** A value to set, and a scene as the Home box lists it, for the apps that don't read the contract themselves. */
import { homeRuleAlerts } from './ruleFormAlerts';

export * from './ruleFormAlerts';

export type HomeControlValue = ControlValue;
export type HomeSceneRow = SceneRow;

/** A day of the week, as a rule names it (`mon` … `sun`). */
export type HomeWeekday = NonNullable<Extract<RuleWhen, { on: 'time' }>['days']>[number];
type Weekday = HomeWeekday;
type RuleDraftInput = HomeCallInput<'rules.draft'>;
type SceneDraftInput = HomeCallInput<'scenes.draft'>;

/* What a person can pick ----------------------------------------------------------------------------------------- */

/** A value an automation can read or set, with what it can hold. */
export interface HomeEditorValue {
  id: string;
  device: string;
  /** Its own word after the device (`brightness`), as `control` names it. */
  word: string;
  name: string;
  deviceName: string;
  reading: Reading | null;
  range: ValueRange | null;
  /** Whether a step may set it. */
  writable: boolean;
  /**
   * What a test reads it as, where that differs from what it can be set to: a helper's or an event's own shape (a
   * timer reads `finished`, which nobody sets). Absent for a device's value, whose range or reading says it.
   */
  reads?: HomeValueReads;
}

/** What a value reads as for a test: a number in a unit, on or off, open or closed, or one of a few states. */
export type HomeValueReads =
  | { kind: 'number'; unit: string }
  | { kind: 'on' }
  | { kind: 'open' }
  /** `said`: the words its own states read as, where they aren't a device's (a timer's, an event's). */
  | { kind: 'state'; states: readonly string[]; said?: Readonly<Record<string, string>> };

export interface HomeEditorDevice {
  id: string;
  name: string;
  room: string | null;
  values: HomeEditorValue[];
}

/** A room's devices, in Rooms' order; `id` null for devices in no room. */
export interface HomeEditorRoom {
  id: string | null;
  name: string | null;
  devices: HomeEditorDevice[];
}

export interface HomeEditorScene {
  scene: string;
  name: string;
  room: string | null;
}

/** A person on the Home box, whom a message goes to or whose coming and going a rule watches. */
export interface HomeEditorPerson {
  person: string;
  name: string;
}

export interface HomeEditorChoices {
  places?: { id: string; name: string }[];
  rooms: HomeEditorRoom[];
  scenes: HomeEditorScene[];
  people: HomeEditorPerson[];
  person(id: string): HomeEditorPerson | null;
  device(id: string): HomeEditorDevice | null;
  value(id: string): HomeEditorValue | null;
  /**
   * The automation editor's own groups after the rooms (from 2.21: helpers and event sources), by the part that may
   * use them: a start, a condition or a step. Absent from the choices the scene editor and the routine request read.
   */
  more?: Readonly<Record<HomeEditorUse, readonly HomeEditorRoom[]>>;
  /** From 2.35, for the automation editor: the media players a step may name, as Home lists them to the person. */
  media?: HomeMediaChoices | null;
  /** From 2.54, for owners and admins: the home's buttons by room; null while they are read or can't be. */
  buttons?: HomeButtonChoices | null;
  /** From 2.54: every room, for a step that switches one off, also a room without devices. */
  allRooms?: readonly { id: string; name: string }[];
  /** From 2.59: the alarm's partitions with their modes; null while it is read or there is none. */
  alarm?: readonly HomeEditorPartition[] | null;
}

/** A partition of the alarm an automation may look at or turn on (2.59). */
export interface HomeEditorPartition {
  id: string;
  name: string;
  modes: readonly AlarmMode[];
}

/** Where a value is picked: a start reads it, a condition reads it, a step sets it. */
export type HomeEditorUse = 'when' | 'read' | 'set';

/** Whether a value is a helper's (`helper.<word>`) or an event source's (`event.<word>`): never a device's. */
export function homeHelperValue(id: string | null | undefined): boolean {
  return !!id && id.startsWith(`${HELPER_DEVICE}.`);
}
export function homeEventValue(id: string | null | undefined): boolean {
  return !!id && id.startsWith(`${EVENT_DEVICE}.`);
}

/** Whether a start may wait for its value to last (`for`): an event lasts only a moment, so never for one. */
export function homeValueHolds(id: string | null | undefined): boolean {
  return !homeEventValue(id);
}

type DeviceLike = Pick<DeviceRow, 'id' | 'name' | 'room' | 'roomName' | 'main' | 'more'> & {
  /** Every value of the device, when its page was read (the devices list names only a few). */
  values?: DeviceRow['more'];
};

/**
 * What the editors offer: every device with its values, grouped by room in Rooms' order (`rooms`), devices without a
 * room last, and the scenes a step may apply.
 */
export function homeEditorChoices(
  devices: readonly DeviceLike[],
  rooms: readonly { id: string; name: string }[] = [],
  scenes: readonly Pick<SceneRow, 'scene' | 'name' | 'room'>[] = [],
  people: readonly HomeEditorPerson[] = [],
): HomeEditorChoices {
  const byId = new Map<string, HomeEditorDevice>();
  const values = new Map<string, HomeEditorValue>();
  const groups = new Map<string | null, HomeEditorRoom>();
  for (const r of rooms) groups.set(r.id, { id: r.id, name: r.name, devices: [] });
  for (const d of devices) {
    const list = d.values ?? [d.main, ...(d.more ?? [])];
    const own: HomeEditorValue[] = [];
    for (const v of list) {
      if (!v || values.has(v.id)) continue;
      const value: HomeEditorValue = {
        id: v.id,
        device: d.id,
        word: v.id.slice(d.id.length + 1),
        name: v.name,
        deviceName: d.name,
        reading: v.reading,
        range: v.range ?? null,
        // A colour is set from the device's own page; the editors offer on, open, a number or a state.
        writable: v.writable === true && !!v.range && v.range.kind !== 'colour',
      };
      values.set(v.id, value);
      own.push(value);
    }
    if (!own.length) continue;
    const device: HomeEditorDevice = { id: d.id, name: d.name, room: d.room, values: own };
    byId.set(d.id, device);
    const key = d.room ?? null;
    let group = groups.get(key);
    if (!group) {
      group = { id: key, name: key ? d.roomName : null, devices: [] };
      groups.set(key, group);
    }
    group.devices.push(device);
  }
  const ordered = [...groups.values()].filter((g) => g.devices.length);
  // Devices in no room go last, as Devices lists them.
  ordered.sort((a, b) => (a.id === null ? 1 : 0) - (b.id === null ? 1 : 0));
  return {
    rooms: ordered,
    scenes: scenes.map((s) => ({ scene: s.scene, name: s.name, room: s.room })),
    people: people.map((p) => ({ person: p.person, name: p.name })),
    person: (id) => {
      const p = people.find((x) => x.person === id);
      return p ? { person: p.person, name: p.name } : null;
    },
    device: (id) => byId.get(id) ?? null,
    value: (id) => values.get(id) ?? null,
  };
}

/**
 * The rooms with only the values a part may use: those a test can read (a start's `when`, a condition's `read`), or
 * those a step may set (`set`); then the automation editor's own groups for that part, when it has them.
 */
export function homeEditorRooms(choices: HomeEditorChoices, use: HomeEditorUse): HomeEditorRoom[] {
  const keep = (v: HomeEditorValue) => (use === 'set' ? v.writable : homeTestsFor(v).length > 0);
  const rooms = choices.rooms
    .map((r) => ({
      ...r,
      devices: r.devices
        .map((d) => ({ ...d, values: d.values.filter(keep) }))
        .filter((d) => d.values.length > 0),
    }))
    .filter((r) => r.devices.length > 0);
  return [...rooms, ...(choices.more?.[use] ?? [])];
}

/* Tests on a value ----------------------------------------------------------------------------------------------- */

export type HomeTestKind = ValueTest['is'];

type Readable = Pick<HomeEditorValue, 'reading' | 'range' | 'reads'>;

/** The tests a value can take, from what it reads or can hold: above or below a number, on, open, someone there, a state. */
export function homeTestsFor(value: Readable): HomeTestKind[] {
  const kind = value.reads?.kind ?? value.range?.kind ?? value.reading?.kind ?? null;
  switch (kind) {
    case 'number':
      return ['above', 'below'];
    case 'on':
      return ['on'];
    case 'open':
      return ['open'];
    case 'presence':
      return ['present'];
    case 'state':
      return ['state'];
    default:
      return [];
  }
}

/** The states a value may be in, for a state test: what it reads as, its range's, else the one it reads now. */
export function homeStatesOf(value: Readable): string[] {
  if (value.reads?.kind === 'state') return [...value.reads.states];
  if (value.range?.kind === 'state') return [...value.range.states];
  if (value.reading?.kind === 'state') return [value.reading.state];
  return [];
}

/** The unit a number test is in, beside its field; empty when it has none. */
export function homeTestUnit(value: Readable): string {
  if (value.reads?.kind === 'number') return value.reads.unit;
  if (value.range?.kind === 'number') return value.range.unit;
  if (value.reading?.kind === 'number') return value.reading.unit;
  return '';
}

/** A test's form: a number may be empty while the person types. */
export type HomeTestForm =
  | { is: 'above' | 'below'; than: number | null }
  | Exclude<ValueTest, { is: 'above' | 'below' }>;

/** A first test for a value: the first it can take, at what it reads now. */
export function homeBlankTest(value: Readable): HomeTestForm | null {
  const kind = homeTestsFor(value)[0];
  return kind ? homeTestOfKind(kind, value) : null;
}

/** A test of a kind for a value, keeping a number it may already have. */
export function homeTestOfKind(
  kind: HomeTestKind,
  value: Readable,
  before?: HomeTestForm | null,
): HomeTestForm {
  switch (kind) {
    case 'above':
    case 'below': {
      const kept = before && (before.is === 'above' || before.is === 'below') ? before.than : null;
      const now = value.reading?.kind === 'number' ? value.reading.value : null;
      return { is: kind, than: kept ?? now };
    }
    case 'on':
      return { is: 'on', on: true };
    case 'open':
      return { is: 'open', open: true };
    case 'present':
      return { is: 'present', present: true };
    case 'state':
      return { is: 'state', states: homeStatesOf(value).slice(0, 1) };
  }
}

/* The form ------------------------------------------------------------------------------------------------------- */

/** A home's mode (2.8): Home, Away, Night or Holiday. */
export type HomePlaceMode = PlaceMode;
export const HOME_PLACE_MODES = PLACE_MODES;

/** Whom presence watches: anyone, everyone sharing, or one person by id. */
export type HomePresenceWho = 'anyone' | 'everyone' | (string & {});

/** When it acts. A part of the form may be half filled while the person picks. */
export type HomeWhenForm =
  | { on: 'value'; value: string | null; test: HomeTestForm | null; forSeconds: number | null }
  | { on: 'time'; at: string; days: Weekday[] }
  | { on: 'sun'; event: 'sunrise' | 'sunset'; offset: number; days: Weekday[] }
  | { on: 'every'; minutes: number | null }
  | { on: 'start' }
  | { on: 'mode'; to: HomePlaceMode }
  | { on: 'presence'; who: HomePresenceWho; change: 'arrives' | 'leaves'; place?: string; first?: true }
  /** From 2.30: an answer to one of the rule's own alerts, by the alert's key and the answer's id. */
  | { on: 'alert_answer'; incident: string | null; action: string | null }
  /** From 2.54: a push on a button. `replies` is kept from a rule brought in with it; no editor sets it. */
  | { on: 'button'; button: ButtonRef | null; press: HomePressForm | null; replies?: true }
  /** From 2.59: the alarm came into a phase. */
  | { on: 'alarm'; partition: string | null; to: AlarmPhase };

/** From 2.30: one of an alert's own answers besides “acknowledge”, and the least role that may give it. */
export interface HomeIncidentActionForm {
  /** Never shown: it ties the answer to a start that waits for it. */
  id: string;
  label: string;
  /** Null: anyone the alert went to. */
  minRole: HomeRole | null;
}

/** From 2.30: what makes a message an incident alert. Every field is the person's own. */
export interface HomeIncidentForm {
  /** Which alert of the rule: the same key opens, updates and resolves it. Never shown. */
  key: string;
  change: IncidentChange;
  quiet: IncidentQuiet;
  /** Narrows a message to everyone to these roles; null for everyone. */
  roles: HomeRole[] | null;
  /** Nobody below this role gets it, even when named. */
  minRole: HomeRole;
  actions: HomeIncidentActionForm[];
  /** How long its answers work and a held copy may still go, in seconds; null while the person types. */
  expiresInS: number | null;
}

export type HomeIfOneForm =
  | { if: 'value'; value: string | null; test: HomeTestForm | null }
  /**
   * Between two times; `to` `24:00` from `00:00` is the whole day (2.32). From 2.32 only in `months` (January = 1);
   * absent or empty: every month.
   */
  | { if: 'time'; from: string; to: string; days: Weekday[]; months?: number[] }
  | { if: 'sun'; is: 'up' | 'down' }
  /** `guests` null: either way. */
  | { if: 'mode'; is: HomePlaceMode[]; guests: boolean | null }
  | { if: 'presence'; who: HomePresenceWho; is: 'home' | 'away' }
  /** From 2.59: the alarm is in one of these phases. */
  | { if: 'alarm'; partition: string | null; is: AlarmPhase[] };

export type HomeIfForm = HomeIfOneForm | { if: 'any'; of: HomeIfOneForm[] };

/**
 * A step that sets a value. From 2.32 a light's fade in milliseconds (`transitionMs`) and lowest level in percent
 * (`minLevel`): absent for none, null while the person fills it in.
 */
export interface HomeSetForm {
  do: 'set';
  device: string | null;
  control: string | null;
  value: ControlValue | null;
  transitionMs?: number | null;
  minLevel?: number | null;
}

export type HomeDoForm =
  | HomeSetForm
  | { do: 'scene'; scene: string | null }
  | { do: 'wait'; seconds: number | null }
  | { do: 'mode'; to: HomePlaceMode }
  /** A phone message: to everyone, or to the people picked; from 2.30 maybe an incident alert. */
  | {
      do: 'notify';
      everyone: boolean;
      people: string[];
      title: string;
      says: string;
      urgent: boolean;
      /** Absent or null: a plain message. */
      incident?: HomeIncidentForm | null;
    }
  /** From 2.35: one action on a local media player or display. */
  | HomeMediaStepForm
  /** From 2.54: a room's lights off, and with `lights_and_devices` the devices let go off with it. */
  | HomeRoomOffForm
  /** From 2.59: the alarm on, in a mode its owner opened to automations. */
  | { do: 'alarm'; partition: string | null; arm: AlarmMode | null };

export interface HomeRoomOffForm {
  do: 'room_off';
  room: string | null;
  what: 'lights' | 'lights_and_devices';
}

export interface HomeRuleForm {
  name: string;
  when: HomeWhenForm[];
  onlyIf: HomeIfForm[];
  do: HomeDoForm[];
  /** The optional undo: once it has acted, when this happens do these. */
  until: { when: HomeWhenForm; do: HomeDoForm[] } | null;
  /** The Home Assistant automations it takes over: kept as they are, the editor doesn't change them. */
  takesOver: string[];
}

/** The kinds each part offers, in the order the editors show them. */
export const HOME_WHEN_KINDS = [
  'value',
  'button',
  'time',
  'sun',
  'every',
  'start',
  'mode',
  'presence',
  'alert_answer',
] as const satisfies readonly HomeWhenForm['on'][];
export const HOME_IF_KINDS = [
  'value',
  'time',
  'sun',
  'mode',
  'presence',
  'any',
] as const satisfies readonly HomeIfForm['if'][];
export const HOME_IF_ONE_KINDS = [
  'value',
  'time',
  'sun',
  'mode',
  'presence',
] as const satisfies readonly HomeIfOneForm['if'][];
export const HOME_DO_KINDS = [
  'set',
  'scene',
  'room_off',
  'wait',
  'notify',
  'mode',
  'media',
] as const satisfies readonly HomeDoForm['do'][];

/** The kinds that came with 2.8: the home's mode, who is home, and phone messages. */
const KINDS_28: ReadonlySet<string> = new Set(['mode', 'presence', 'notify']);
/** The kind that came with 2.30: an answer to one of the rule's own alerts. */
const KINDS_230: ReadonlySet<string> = new Set(['alert_answer']);
/** The kind that came with 2.35: a step on a local media player or display. */
const KINDS_235: ReadonlySet<string> = new Set(['media']);
/** The kinds that came with 2.54: a start on a button, and a step that switches a room off. */
const KINDS_254: ReadonlySet<string> = new Set(['button', 'room_off']);

/** Whether a Home box speaking this minor of Home API 2 takes the 2.8 kinds. */
export function homeRulesPeopleSpoken(minor: number | null | undefined): boolean {
  return (minor ?? 0) >= HOME_RULES_PEOPLE_MINOR;
}

/**
 * Whether a Home box speaking this minor of Home API 2 takes incident alerts and answers to them (2.30). Below it the
 * editors offer neither, and the older box's strict schema refuses them rather than dropping them.
 */
export function homeIncidentAlertsSpoken(minor: number | null | undefined): boolean {
  return incidentAlertsOffered(minor ?? 0);
}

/**
 * The kinds the editors offer for a Home box at this minor: 2.1's, from 2.8 the mode, presence and messages, from 2.30
 * a start on an answer to one of the rule's alerts, from 2.35 a step on a media player or display, and from 2.54 a start
 * on a button and a step that switches a room off.
 */
export function homeRuleKinds(minor: number | null | undefined) {
  const keep = <K extends string>(kinds: readonly K[]): K[] =>
    kinds.filter(
      (k) =>
        (homeRulesPeopleSpoken(minor) || !KINDS_28.has(k)) &&
        (homeIncidentAlertsSpoken(minor) || !KINDS_230.has(k)) &&
        (homeMediaSpoken(minor) || !KINDS_235.has(k)) &&
        (homeButtonsSpoken(minor) || !KINDS_254.has(k)),
    );
  return {
    when: keep(HOME_WHEN_KINDS),
    if: keep(HOME_IF_KINDS),
    ifOne: keep(HOME_IF_ONE_KINDS),
    do: keep(HOME_DO_KINDS),
  };
}
export type HomeRuleKinds = ReturnType<typeof homeRuleKinds>;

/** How many of each the contract takes. */
export const HOME_RULE_LIMITS = {
  when: 8,
  onlyIf: 8,
  anyOf: 8,
  do: RULE_STEPS_MAX,
  /** `for`, in seconds: a day. */
  forSeconds: 86_400,
  everyMinutes: 1440,
  waitSeconds: 3600,
  sunOffset: 240,
  sets: SCENE_SETS_MAX,
  notifyPeople: RULE_NOTIFY_PEOPLE_MAX,
  notifyTitle: RULE_NOTIFY_TITLE_MAX,
  notifySays: RULE_NOTIFY_SAYS_MAX,
  /** An alert's own answers besides “acknowledge”, and the length of each one's label. */
  alertActions: INCIDENT_ACTIONS_MAX,
  alertActionLabel: INCIDENT_ACTION_LABEL_MAX,
  /** How long an alert's answers work, in seconds: a minute to a day. */
  alertExpiryMin: INCIDENT_EXPIRY_MIN_S,
  alertExpiryMax: INCIDENT_EXPIRY_MAX_S,
} as const;

/**
 * A start of a kind. An answer start takes the first alert of `form` that may be answered, and its acknowledgement,
 * so the person sees a whole start at once; without one it waits for them to pick.
 */
export function homeBlankWhen(kind: HomeWhenForm['on'], form?: HomeRuleForm | null): HomeWhenForm {
  switch (kind) {
    case 'value':
      return { on: 'value', value: null, test: null, forSeconds: null };
    case 'time':
      return { on: 'time', at: '07:00', days: [] };
    case 'sun':
      return { on: 'sun', event: 'sunset', offset: 0, days: [] };
    case 'every':
      return { on: 'every', minutes: 15 };
    case 'start':
      return { on: 'start' };
    case 'mode':
      return { on: 'mode', to: 'night' };
    case 'presence':
      return { on: 'presence', who: 'everyone', change: 'leaves' };
    case 'alert_answer': {
      const first = form ? homeRuleAlerts(form).find((a) => a.answerable) : undefined;
      return {
        on: 'alert_answer',
        incident: first?.key ?? null,
        action: first ? INCIDENT_ACKNOWLEDGE : null,
      };
    }
    case 'button':
      return { on: 'button', button: null, press: null };
    case 'alarm':
      return { on: 'alarm', partition: null, to: 'triggered' };
  }
}

export function homeBlankIfOne(kind: HomeIfOneForm['if']): HomeIfOneForm {
  switch (kind) {
    case 'value':
      return { if: 'value', value: null, test: null };
    case 'time':
      return { if: 'time', from: '18:00', to: '07:00', days: [], months: [] };
    case 'sun':
      return { if: 'sun', is: 'down' };
    case 'mode':
      return { if: 'mode', is: ['home'], guests: null };
    case 'presence':
      return { if: 'presence', who: 'anyone', is: 'home' };
    case 'alarm':
      return { if: 'alarm', partition: null, is: ['armed'] };
  }
}

export function homeBlankIf(kind: HomeIfForm['if']): HomeIfForm {
  if (kind === 'any') return { if: 'any', of: [homeBlankIfOne('value'), homeBlankIfOne('sun')] };
  return homeBlankIfOne(kind);
}

export function homeBlankDo(kind: HomeDoForm['do']): HomeDoForm {
  switch (kind) {
    case 'set':
      return { do: 'set', device: null, control: null, value: null };
    case 'scene':
      return { do: 'scene', scene: null };
    case 'wait':
      return { do: 'wait', seconds: 300 };
    case 'mode':
      return { do: 'mode', to: 'away' };
    case 'notify':
      return { do: 'notify', everyone: true, people: [], title: '', says: '', urgent: false };
    case 'media':
      return homeBlankMediaStep();
    case 'room_off':
      return { do: 'room_off', room: null, what: 'lights' };
    case 'alarm':
      return { do: 'alarm', partition: null, arm: null };
  }
}

/** A new automation's form: at 07:00, set something; no conditions, no undo. */
export function homeNewRuleForm(): HomeRuleForm {
  return {
    name: '',
    when: [homeBlankWhen('time')],
    onlyIf: [],
    do: [homeBlankDo('set')],
    until: null,
    takesOver: [],
  };
}

/* Incident alerts (2.30) ----------------------------------------------------------------------------------------- */

type NotifyForm = Extract<HomeDoForm, { do: 'notify' }>;

const days = (d: readonly Weekday[] | undefined): Weekday[] => [...(d ?? [])];

function testForm(test: ValueTest): HomeTestForm {
  return test.is === 'state' ? { is: 'state', states: [...test.states] } : { ...test };
}

function whenForm(w: RuleWhen): HomeWhenForm {
  switch (w.on) {
    case 'value':
      return { on: 'value', value: w.value, test: testForm(w.test), forSeconds: w.for ?? null };
    case 'time':
      return { on: 'time', at: w.at, days: days(w.days) };
    case 'sun':
      return { on: 'sun', event: w.event, offset: w.offset, days: days(w.days) };
    case 'every':
      return { on: 'every', minutes: w.minutes };
    case 'start':
      return { on: 'start' };
    case 'mode':
      return { on: 'mode', to: w.to };
    case 'presence':
      return { ...w };
    case 'alert_answer':
      return { on: 'alert_answer', incident: w.incident, action: w.action };
    case 'button':
      return {
        on: 'button',
        button: { ...w.button },
        press: { ...w.press },
        ...(w.replies ? { replies: true as const } : {}),
      };
    case 'alarm':
      return { on: 'alarm', partition: w.partition, to: w.to };
  }
}

function ifOneForm(i: Exclude<RuleIf, { if: 'any' }>): HomeIfOneForm {
  switch (i.if) {
    case 'value':
      return { if: 'value', value: i.value, test: testForm(i.test) };
    case 'time':
      // A season and a whole day are kept as the rule has them (2.32).
      return { if: 'time', from: i.from, to: i.to, days: days(i.days), months: [...(i.months ?? [])] };
    case 'sun':
      return { if: 'sun', is: i.is };
    case 'mode':
      return { if: 'mode', is: [...i.is], guests: i.guests ?? null };
    case 'presence':
      return { if: 'presence', who: i.who, is: i.is };
    case 'alarm':
      return { if: 'alarm', partition: i.partition, is: [...i.is] };
  }
}

function ifForm(i: RuleIf): HomeIfForm {
  return i.if === 'any' ? { if: 'any', of: i.of.map(ifOneForm) } : ifOneForm(i);
}

function incidentForm(i: NonNullable<Extract<RuleDo, { do: 'notify' }>['incident']>): HomeIncidentForm {
  return {
    key: i.key,
    change: i.change,
    quiet: i.quiet,
    roles: i.roles ? [...i.roles] : null,
    minRole: i.minRole,
    actions: i.actions.map((a) => ({ id: a.id, label: a.label, minRole: a.minRole ?? null })),
    expiresInS: i.expiresInS,
  };
}

function doForm(d: RuleDo): HomeDoForm {
  switch (d.do) {
    case 'set':
      // A light's fade and lowest level are kept exactly (2.32); a step without them stays as it was before.
      return {
        do: 'set',
        device: d.device,
        control: d.control,
        value: d.value,
        ...(d.transitionMs !== undefined ? { transitionMs: d.transitionMs } : {}),
        ...(d.minLevel !== undefined ? { minLevel: d.minLevel } : {}),
      };
    case 'scene':
      return { do: 'scene', scene: d.scene };
    case 'wait':
      return { do: 'wait', seconds: d.seconds };
    case 'mode':
      return { do: 'mode', to: d.to };
    case 'notify':
      return {
        do: 'notify',
        everyone: 'everyone' in d.to,
        people: 'people' in d.to ? [...d.to.people] : [],
        title: d.title,
        says: d.says,
        urgent: d.urgent,
        // A plain message's form stays as it was before alerts, without the part.
        ...(d.incident ? { incident: incidentForm(d.incident) } : {}),
      };
    case 'media':
      // The player, the action and the room it expects, exactly as the rule has them (2.35).
      return homeMediaStepFormOf(d);
    case 'room_off':
      return { do: 'room_off', room: d.room, what: d.what };
    case 'alarm':
      return { do: 'alarm', partition: d.partition, arm: d.arm };
  }
}

/** An automation's form from the rule as the Home box keeps it; null for one of the box's programs (read only). */
export function homeRuleFormOf(rule: {
  name: string;
  body: RuleBody;
  takesOver: readonly { entity: string }[];
}): HomeRuleForm | null {
  if (rule.body.kind !== 'steps') return null;
  const b = rule.body;
  return {
    name: rule.name,
    when: b.when.map(whenForm),
    onlyIf: b.onlyIf.map(ifForm),
    do: b.do.map(doForm),
    until: b.until ? { when: whenForm(b.until.when), do: b.until.do.map(doForm) } : null,
    takesOver: rule.takesOver.map((t) => t.entity),
  };
}

/* The form as the Home box takes it ------------------------------------------------------------------------------ */

/**
 * What keeps a form from being drafted, at its place in the form (`when.0`, `onlyIf.1.of.0`, `do.2`, `until.when`,
 * `sets.3`, `name`): the editors put the words beside it.
 */
export type HomeFormWhy =
  | 'name'
  | 'pick_value'
  | 'pick_test'
  | 'number'
  | 'pick_state'
  | 'minutes'
  | 'seconds'
  | 'offset'
  | 'time'
  | 'pick_device'
  | 'pick_scene'
  | 'out_of_range'
  | 'read_only'
  | 'need_when'
  | 'need_do'
  | 'too_many'
  | 'any_two'
  | 'twice'
  | 'pick_person'
  | 'pick_people'
  | 'pick_mode'
  | 'title'
  | 'message'
  | 'event_hold'
  | 'not_for_scenes'
  /* From 2.30: an alert's parts, and a start on an answer to one. */
  | 'pick_alert'
  | 'pick_answer'
  | 'break_through'
  | 'pick_roles'
  | 'roles_named'
  | 'answer_label'
  | 'answers_resolved'
  | 'expiry'
  /* From 2.32: a season, a whole day, a light's fade and lowest level, and parts an older Home box doesn't take. */
  | 'season'
  | 'whole_day'
  | 'fade'
  | 'fade_steps'
  | 'fade_not_here'
  | 'floor'
  | 'below_floor'
  | 'floor_not_here'
  | 'newer_home'
  /* From 2.54: a start on a button, and a step that switches a room off. */
  | 'pick_button'
  | 'pick_press'
  | 'scene_number'
  | 'same_press'
  | 'pick_room'
  /* From 2.59: a part on the alarm. */
  | 'pick_partition'
  | 'pick_phase'
  | 'arms_from_presence'
  /* From 2.35: a step on a media player or display. */
  | HomeMediaWhy;

export interface HomeFormProblem {
  at: string;
  why: HomeFormWhy;
  /** 2.40, at a scene's player step (`media.<n>`): its own reason (`homeSceneMediaProblemText`); `why` the nearest. */
  media?: HomeSceneMediaWhy;
}

export type HomeFormResult<T> = { ok: true; input: T } | { ok: false; problems: HomeFormProblem[] };

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const whole = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isInteger(n);

/**
 * What a form is read against: the values a person may pick, the minor of Home API 2 the Home box speaks (when known)
 * and what each light takes now (2.32).
 */
interface FormContext {
  choices?: HomeEditorChoices;
  minor?: number | null;
  lights?: HomeLightOptions;
}

/** A media step as the Home box takes it, or null with what keeps it (2.35). */
function mediaInput(
  d: HomeMediaStepForm,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): RuleDo | null {
  const read = homeMediaStepInput(d, { minor: ctx.minor ?? null, choices: ctx.choices?.media ?? null });
  if ('why' in read) {
    problems.push({ at, why: read.why });
    return null;
  }
  return read.step;
}

/** Whether the Home box is known to be older than 2.32, so it would refuse a season, a whole day, a fade or a floor. */
const olderThanLighting = (ctx: FormContext) =>
  ctx.minor !== undefined && ctx.minor !== null && !homeLightingSpoken(ctx.minor);

/** Whether the Home box is known to be older than 2.54, so it would refuse a button or a room-off step. */
const olderThanButtons = (ctx: FormContext) =>
  ctx.minor !== undefined && ctx.minor !== null && !homeButtonsSpoken(ctx.minor);

/** A partition the alarm has, or null with the problem said; without a list the Home box decides. */
function partitionInput(
  id: string | null,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): string | null {
  if (ctx.minor !== undefined && ctx.minor !== null && ctx.minor < HOME_ALARM_LIVE_MINOR) {
    problems.push({ at, why: 'newer_home' });
    return null;
  }
  const parts = ctx.choices?.alarm;
  if (id && (!parts || parts.some((p) => p.id === id))) return id;
  problems.push({ at, why: 'pick_partition' });
  return null;
}

function testInput(
  test: HomeTestForm | null,
  value: string | null,
  at: string,
  problems: HomeFormProblem[],
  choices?: HomeEditorChoices,
): ValueTest | null {
  if (!value) {
    problems.push({ at, why: 'pick_value' });
    return null;
  }
  if (!test) {
    problems.push({ at, why: 'pick_test' });
    return null;
  }
  const known = choices?.value(value);
  if (known && !homeTestsFor(known).includes(test.is)) {
    problems.push({ at, why: 'pick_test' });
    return null;
  }
  switch (test.is) {
    case 'above':
    case 'below':
      if (typeof test.than !== 'number' || !Number.isFinite(test.than)) {
        problems.push({ at, why: 'number' });
        return null;
      }
      return { is: test.is, than: test.than };
    case 'state':
      if (!test.states.length || test.states.length > 8) {
        problems.push({ at, why: 'pick_state' });
        return null;
      }
      return { is: 'state', states: [...new Set(test.states)] };
    default:
      return test;
  }
}

function withDays<T extends object>(o: T, d: readonly Weekday[]): T & { days?: Weekday[] } {
  // Every day is said by leaving the days out.
  const set = [...new Set(d)];
  return set.length && set.length < 7 ? { ...o, days: set } : o;
}

function whenInput(
  w: HomeWhenForm,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): RuleWhen | null {
  const choices = ctx.choices;
  switch (w.on) {
    case 'value': {
      const test = testInput(w.test, w.value, at, problems, choices);
      if (w.forSeconds !== null && (!whole(w.forSeconds) || w.forSeconds < 0 || w.forSeconds > 86_400)) {
        problems.push({ at, why: 'minutes' });
        return null;
      }
      // An event lasts only a moment: a start that waits for it to last would never come.
      if (w.forSeconds && !homeValueHolds(w.value)) {
        problems.push({ at, why: 'event_hold' });
        return null;
      }
      if (!test || !w.value) return null;
      return {
        on: 'value',
        value: w.value,
        test,
        ...(w.forSeconds ? { for: w.forSeconds } : {}),
      };
    }
    case 'time':
      if (!CLOCK.test(w.at)) {
        problems.push({ at, why: 'time' });
        return null;
      }
      return withDays({ on: 'time' as const, at: w.at }, w.days);
    case 'sun':
      if (!whole(w.offset) || Math.abs(w.offset) > HOME_RULE_LIMITS.sunOffset) {
        problems.push({ at, why: 'offset' });
        return null;
      }
      return withDays({ on: 'sun' as const, event: w.event, offset: w.offset }, w.days);
    case 'every':
      if (!whole(w.minutes) || w.minutes < 1 || w.minutes > HOME_RULE_LIMITS.everyMinutes) {
        problems.push({ at, why: 'minutes' });
        return null;
      }
      return { on: 'every', minutes: w.minutes };
    case 'start':
      return { on: 'start' };
    case 'mode':
      return { on: 'mode', to: w.to };
    case 'presence': {
      const who = whoInput(w.who, at, problems, choices);
      return who ? { ...w, who } : null;
    }
    case 'alert_answer':
      // Whether the rule offers this answer is checked against the whole rule once every part is read.
      if (!w.incident || !INCIDENT_KEY_RE.test(w.incident)) {
        problems.push({ at, why: 'pick_alert' });
        return null;
      }
      if (!w.action || !INCIDENT_ACTION_ID_RE.test(w.action)) {
        problems.push({ at, why: 'pick_answer' });
        return null;
      }
      return { on: 'alert_answer', incident: w.incident, action: w.action };
    case 'button':
      return buttonInput(w, at, problems, ctx);
    case 'alarm': {
      const partition = partitionInput(w.partition, at, problems, ctx);
      return partition ? { on: 'alarm', partition, to: w.to } : null;
    }
  }
}

/**
 * A start on a button as the Home box takes it, the button, the press and `replies` as the form has them. A button the
 * Home box doesn't list is a problem; without a list, or for a press the button doesn't mention, the Home box decides.
 */
function buttonInput(
  w: Extract<HomeWhenForm, { on: 'button' }>,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): RuleWhen | null {
  if (olderThanButtons(ctx)) {
    problems.push({ at, why: 'newer_home' });
    return null;
  }
  const buttons = ctx.choices?.buttons ?? null;
  if (!w.button || (buttons && !buttons.of(w.button))) {
    problems.push({ at, why: 'pick_button' });
    return null;
  }
  const press = w.press ? ButtonPress.safeParse(w.press) : null;
  if (!press?.success) {
    problems.push({ at, why: w.press?.is === 'scene' ? 'scene_number' : 'pick_press' });
    return null;
  }
  return {
    on: 'button',
    button: { ...w.button },
    press: press.data,
    ...(w.replies ? { replies: true as const } : {}),
  };
}

/** Whom presence watches: anyone, everyone, or a person the Home box has. */
function whoInput(
  who: HomePresenceWho,
  at: string,
  problems: HomeFormProblem[],
  choices?: HomeEditorChoices,
): HomePresenceWho | null {
  if (who === 'anyone' || who === 'everyone') return who;
  if (!who || (choices && !choices.person(who))) {
    problems.push({ at, why: 'pick_person' });
    return null;
  }
  return who;
}

function ifOneInput(
  i: HomeIfOneForm,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): Exclude<RuleIf, { if: 'any' }> | null {
  const choices = ctx.choices;
  switch (i.if) {
    case 'value': {
      const test = testInput(i.test, i.value, at, problems, choices);
      return test && i.value ? { if: 'value', value: i.value, test } : null;
    }
    case 'time':
      return timeIfInput(i, at, problems, ctx);
    case 'sun':
      return { if: 'sun', is: i.is };
    case 'mode': {
      const is = HOME_PLACE_MODES.filter((m) => i.is.includes(m));
      if (!is.length) {
        problems.push({ at, why: 'pick_mode' });
        return null;
      }
      return { if: 'mode', is, ...(i.guests === null ? {} : { guests: i.guests }) };
    }
    case 'presence': {
      const who = whoInput(i.who, at, problems, choices);
      return who ? { if: 'presence', who, is: i.is } : null;
    }
    case 'alarm': {
      if (!i.is.length) {
        problems.push({ at, why: 'pick_phase' });
        return null;
      }
      const partition = partitionInput(i.partition, at, problems, ctx);
      return partition ? { if: 'alarm', partition, is: [...new Set(i.is)] } : null;
    }
  }
}

/**
 * A time window as the Home box takes it. A whole day runs from `00:00` to `24:00` and needs days or months, or it would
 * always hold; `24:00` is only ever an end. Months are kept as picked, each once and in order. A Home box known to be
 * older than 2.32 takes neither, so the form says so rather than leaving them out.
 */
function timeIfInput(
  i: Extract<HomeIfOneForm, { if: 'time' }>,
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): Extract<RuleIf, { if: 'time' }> | null {
  const wholeDay = i.to === CLOCK_DAY_END;
  if (!CLOCK.test(i.from) || (!CLOCK.test(i.to) && !wholeDay) || i.from === i.to) {
    problems.push({ at, why: 'time' });
    return null;
  }
  if (wholeDay && i.from !== CLOCK_DAY_START) {
    problems.push({ at, why: 'time' });
    return null;
  }
  const given = i.months ?? [];
  const months = homeMonthsOf(given);
  if (months.length !== given.length) {
    problems.push({ at, why: 'season' });
    return null;
  }
  if ((wholeDay || months.length) && olderThanLighting(ctx)) {
    problems.push({ at, why: 'newer_home' });
    return null;
  }
  const out = withDays({ if: 'time' as const, from: i.from, to: i.to }, i.days);
  if (wholeDay && !out.days && !months.length) {
    problems.push({ at, why: 'whole_day' });
    return null;
  }
  return months.length ? { ...out, months } : out;
}

function ifInput(i: HomeIfForm, at: string, problems: HomeFormProblem[], ctx: FormContext): RuleIf | null {
  if (i.if !== 'any') return ifOneInput(i, at, problems, ctx);
  if (i.of.length < 2 || i.of.length > HOME_RULE_LIMITS.anyOf) {
    problems.push({ at, why: 'any_two' });
    return null;
  }
  const of = i.of.map((one, n) => ifOneInput(one, `${at}.of.${n}`, problems, ctx));
  return of.every((x) => x !== null) ? { if: 'any', of: of as Exclude<RuleIf, { if: 'any' }>[] } : null;
}

/**
 * A value a step or a scene sets, checked against the value's own range when the editor knows it. Nothing sets an
 * event, and a scene sets only devices: a helper is set by an automation's step.
 */
function setInput(
  s: { device: string | null; control: string | null; value: ControlValue | null },
  at: string,
  problems: HomeFormProblem[],
  choices?: HomeEditorChoices,
  scene = false,
): { device: string; control: string; value: ControlValue } | null {
  if (!s.device || !s.control) {
    problems.push({ at, why: 'pick_device' });
    return null;
  }
  if (scene && (s.device === HELPER_DEVICE || s.device === EVENT_DEVICE)) {
    problems.push({ at, why: 'not_for_scenes' });
    return null;
  }
  if (s.device === EVENT_DEVICE) {
    problems.push({ at, why: 'read_only' });
    return null;
  }
  if (s.value === null || (typeof s.value === 'number' && !Number.isFinite(s.value))) {
    problems.push({ at, why: 'number' });
    return null;
  }
  const known = choices?.value(`${s.device}.${s.control}`);
  if (known) {
    // The editors offer no colour picker, but a colour step made elsewhere (by the assistant, say) is kept as it is,
    // so renaming its rule or scene still saves.
    const keptColour = known.range?.kind === 'colour';
    if ((!known.writable && !keptColour) || !known.range) {
      problems.push({ at, why: 'read_only' });
      return null;
    }
    if (!controlValueFits(known.range, s.value)) {
      problems.push({ at, why: 'out_of_range' });
      return null;
    }
  }
  return { device: s.device, control: s.control, value: s.value };
}

/**
 * A light's fade and lowest level as the Home box takes them, exactly as the person left them: a fade in whole
 * milliseconds up to an hour, with on or off, a level, a colour temperature or a colour; a lowest level in whole percent,
 * with a level that is 0 or at least it. Where every light was read, a light that doesn't take one now is told here, in
 * the steps it takes; otherwise the Home box's review decides. Null with what keeps it.
 */
function setOptionsInput(
  d: HomeSetForm,
  set: { device: string; control: string; value: ControlValue },
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): { transitionMs?: number; minLevel?: number } | null {
  const before = problems.length;
  const out: { transitionMs?: number; minLevel?: number } = {};
  const hasFade = d.transitionMs !== undefined;
  const hasFloor = d.minLevel !== undefined;
  if (!hasFade && !hasFloor) return out;
  if (olderThanLighting(ctx)) {
    problems.push({ at, why: 'newer_home' });
    return null;
  }
  const lights = ctx.lights ?? NO_LIGHT_OPTIONS;
  const row = lights.known ? lights.of(`${set.device}.${set.control}`) : null;
  if (hasFade) {
    const ms = d.transitionMs;
    if (!whole(ms) || ms < 0 || ms > LIGHT_TRANSITION_MAX_MS) problems.push({ at, why: 'fade' });
    else if (setOptionProblems({ value: set.value, transitionMs: ms }).length)
      problems.push({ at, why: 'fade_not_here' });
    else if (lights.known && row?.transition !== 'yes') problems.push({ at, why: 'fade_not_here' });
    else if (lights.known) {
      const { step, max } = homeFadeBounds(row);
      if (ms % step !== 0 || ms > max) problems.push({ at, why: 'fade_steps' });
      else out.transitionMs = ms;
    } else out.transitionMs = ms;
  }
  if (hasFloor) {
    const floor = d.minLevel;
    if (!whole(floor) || floor < 0 || floor > 100) problems.push({ at, why: 'floor' });
    else if (typeof set.value !== 'number') problems.push({ at, why: 'floor_not_here' });
    else if (setOptionProblems({ value: set.value, minLevel: floor }).length)
      problems.push({ at, why: 'below_floor' });
    else if (lights.known && !(row?.sets === 'level' && row.floor))
      problems.push({ at, why: 'floor_not_here' });
    else out.minLevel = floor;
  }
  return problems.length > before ? null : out;
}

function doInput(d: HomeDoForm, at: string, problems: HomeFormProblem[], ctx: FormContext): RuleDo | null {
  const choices = ctx.choices;
  switch (d.do) {
    case 'set': {
      const set = setInput(d, at, problems, choices);
      if (!set) return null;
      const options = setOptionsInput(d, set, at, problems, ctx);
      return options ? { do: 'set', ...set, ...options } : null;
    }
    case 'scene':
      if (!d.scene) {
        problems.push({ at, why: 'pick_scene' });
        return null;
      }
      return { do: 'scene', scene: d.scene };
    case 'wait':
      if (!whole(d.seconds) || d.seconds < 1 || d.seconds > HOME_RULE_LIMITS.waitSeconds) {
        problems.push({ at, why: 'seconds' });
        return null;
      }
      return { do: 'wait', seconds: d.seconds };
    case 'mode':
      return { do: 'mode', to: d.to };
    case 'notify': {
      const title = d.title.trim();
      const says = d.says.trim();
      const people = [...new Set(d.people)];
      let ok = true;
      if (!d.everyone) {
        if (!people.length) {
          problems.push({ at, why: 'pick_people' });
          ok = false;
        } else if (people.length > HOME_RULE_LIMITS.notifyPeople) {
          problems.push({ at, why: 'too_many' });
          ok = false;
        } else if (choices && people.some((p) => !choices.person(p))) {
          problems.push({ at, why: 'pick_people' });
          ok = false;
        }
      }
      if (!title || title.length > HOME_RULE_LIMITS.notifyTitle) {
        problems.push({ at, why: 'title' });
        ok = false;
      }
      if (!says || says.length > HOME_RULE_LIMITS.notifySays) {
        problems.push({ at, why: 'message' });
        ok = false;
      }
      const incident = d.incident ? incidentInput(d.incident, d, at, problems) : undefined;
      if (!ok || incident === null) return null;
      return {
        do: 'notify',
        to: d.everyone ? { everyone: true } : { people },
        title,
        says,
        urgent: d.urgent,
        ...(incident ? { incident } : {}),
      };
    }
    case 'media':
      return mediaInput(d, at, problems, ctx);
    case 'room_off': {
      if (olderThanButtons(ctx)) {
        problems.push({ at, why: 'newer_home' });
        return null;
      }
      const rooms = choices?.allRooms;
      if (!d.room || (rooms && !rooms.some((r) => r.id === d.room))) {
        problems.push({ at, why: 'pick_room' });
        return null;
      }
      return { do: 'room_off', room: d.room, what: d.what };
    }
    case 'alarm': {
      const partition = partitionInput(d.partition, at, problems, ctx);
      const modes = choices?.alarm?.find((p) => p.id === partition)?.modes;
      if (partition && (!d.arm || (modes && !modes.includes(d.arm)))) problems.push({ at, why: 'pick_mode' });
      else if (partition && d.arm) return { do: 'alarm', partition, arm: d.arm };
      return null;
    }
  }
}

type RuleIncidentInput = NonNullable<Extract<RuleDo, { do: 'notify' }>['incident']>;

/**
 * A message's alert part as the Home box takes it, each field as the person left it, or null with what keeps it. A
 * problem with one field sits at that field (`do.0.incident.quiet`), as the Home box would say it.
 */
function incidentInput(
  i: HomeIncidentForm,
  step: Pick<NotifyForm, 'everyone' | 'urgent'>,
  at: string,
  problems: HomeFormProblem[],
): RuleIncidentInput | null {
  const here = `${at}.incident`;
  const before = problems.length;
  if (!INCIDENT_KEY_RE.test(i.key)) problems.push({ at: `${here}.key`, why: 'pick_alert' });
  const roles = i.roles ? [...new Set(i.roles)] : null;
  if (roles && roles.length === 0) problems.push({ at: `${here}.roles`, why: 'pick_roles' });
  // Only an urgent alert breaks through quiet hours, and roles narrow only a message to everyone.
  for (const field of notifyIncidentProblems({
    to: step.everyone ? { everyone: true } : { people: [] },
    urgent: step.urgent,
    incident: { ...i, roles: roles ?? undefined } as RuleIncidentInput,
  }))
    problems.push({ at: `${here}.${field}`, why: field === 'quiet' ? 'break_through' : 'roles_named' });
  if (i.change === 'resolved' && i.actions.length)
    problems.push({ at: `${here}.actions`, why: 'answers_resolved' });
  if (i.actions.length > HOME_RULE_LIMITS.alertActions)
    problems.push({ at: `${here}.actions`, why: 'too_many' });
  const seen = new Set<string>();
  const actions = i.actions.map((a, n) => {
    const label = a.label.trim();
    if (!label || label.length > HOME_RULE_LIMITS.alertActionLabel || /\p{Cc}/u.test(label))
      problems.push({ at: `${here}.actions.${n}`, why: 'answer_label' });
    if (!INCIDENT_ACTION_ID_RE.test(a.id) || a.id === INCIDENT_ACKNOWLEDGE || seen.has(a.id))
      problems.push({ at: `${here}.actions.${n}`, why: 'twice' });
    seen.add(a.id);
    return { id: a.id, label, ...(a.minRole ? { minRole: a.minRole } : {}) };
  });
  const expires = i.expiresInS;
  if (
    !whole(expires) ||
    expires < HOME_RULE_LIMITS.alertExpiryMin ||
    expires > HOME_RULE_LIMITS.alertExpiryMax
  )
    problems.push({ at: `${here}.expiresInS`, why: 'expiry' });
  if (problems.length > before || !whole(expires)) return null;
  return {
    key: i.key,
    change: i.change,
    quiet: i.quiet,
    ...(roles ? { roles } : {}),
    minRole: i.minRole,
    actions,
    expiresInS: expires,
  };
}

function stepsInput(
  steps: readonly HomeDoForm[],
  at: string,
  problems: HomeFormProblem[],
  ctx: FormContext,
): RuleDo[] {
  if (!steps.length) problems.push({ at, why: 'need_do' });
  if (steps.length > HOME_RULE_LIMITS.do) problems.push({ at, why: 'too_many' });
  return steps.flatMap((d, n) => {
    const step = doInput(d, `${at}.${n}`, problems, ctx);
    return step ? [step] : [];
  });
}

/**
 * The form as `rules.draft` takes it, or what keeps it from being drafted. With `choices` each value is checked
 * against its own range and tests, so the person hears it beside the part before the Home box would refuse it. With
 * `minor` a season, a whole day, a fade or a floor is refused for a Home box older than 2.32, and with `lights` a fade or
 * floor a light doesn't take now (2.32); none is ever left out.
 */
export function homeRuleInput(
  form: HomeRuleForm,
  options: {
    rule?: string | null;
    choices?: HomeEditorChoices;
    minor?: number | null;
    lights?: HomeLightOptions;
  } = {},
): HomeFormResult<RuleDraftInput> {
  const problems: HomeFormProblem[] = [];
  const ctx: FormContext = { choices: options.choices, minor: options.minor, lights: options.lights };
  const name = form.name.trim();
  if (!name || name.length > 80) problems.push({ at: 'name', why: 'name' });
  if (!form.when.length) problems.push({ at: 'when', why: 'need_when' });
  if (form.when.length > HOME_RULE_LIMITS.when) problems.push({ at: 'when', why: 'too_many' });
  if (form.onlyIf.length > HOME_RULE_LIMITS.onlyIf) problems.push({ at: 'onlyIf', why: 'too_many' });
  const when = form.when.flatMap((w, n) => {
    const one = whenInput(w, `when.${n}`, problems, ctx);
    return one ? [one] : [];
  });
  for (const n of homeSamePress(form.when)) problems.push({ at: `when.${n}`, why: 'same_press' });
  const onlyIf = form.onlyIf.flatMap((i, n) => {
    const one = ifInput(i, `onlyIf.${n}`, problems, ctx);
    return one ? [one] : [];
  });
  const steps = stepsInput(form.do, 'do', problems, ctx);
  let until: { when: RuleWhen; do: RuleDo[] } | null = null;
  if (form.until) {
    const w = whenInput(form.until.when, 'until.when', problems, ctx);
    const d = stepsInput(form.until.do, 'until.do', problems, ctx);
    if (w) until = { when: w, do: d };
  }
  if (problems.length) return { ok: false, problems };
  const body = { kind: 'steps' as const, when, onlyIf, do: steps, until };
  // Nobody seen at home never means an empty home, so the alarm isn't turned on from it.
  if (ruleArmsFromPresence(body))
    return {
      ok: false,
      problems: steps
        .flatMap((d, n) => (d.do === 'alarm' ? [{ at: `do.${n}`, why: 'arms_from_presence' as const }] : []))
        .concat(
          (until?.do ?? []).flatMap((d, n) =>
            d.do === 'alarm' ? [{ at: `until.do.${n}`, why: 'arms_from_presence' as const }] : [],
          ),
        ),
    };
  // A start on an answer hears only an answer one of the rule's own alerts offers (`when.1`, `until.when`).
  const unanswered = alertAnswerProblems(body);
  if (unanswered.length) return { ok: false, problems: unanswered.map((at) => ({ at, why: 'pick_answer' })) };
  const input = {
    ...(options.rule ? { rule: options.rule } : {}),
    name,
    body,
    takesOver: [...new Set(form.takesOver)],
  };
  // The contract has the last word: anything the checks above missed is still caught before it is sent.
  const parsed = RuleDraftSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problems: [schemaProblem(parsed.error.issues[0]?.path ?? [])] };
  return { ok: true, input: parsed.data };
}

/** Where the contract refused a form the checks above let through, and why, as near as its place says. */
function schemaProblem(path: readonly PropertyKey[]): HomeFormProblem {
  if (path[0] !== 'body') return { at: 'name', why: 'name' };
  const rest = path.slice(1).map(String);
  const field = rest[rest.length - 1];
  const at = rest.filter((k) => !['transitionMs', 'minLevel', 'months', 'from', 'to'].includes(k)).join('.');
  if (field === 'transitionMs') return { at, why: 'fade_not_here' };
  if (field === 'minLevel') return { at, why: 'below_floor' };
  if (field === 'months') return { at, why: 'season' };
  if (field === 'to' || field === 'from') return { at, why: 'whole_day' };
  return { at: at || 'name', why: at ? 'out_of_range' : 'name' };
}

/** The problems at one place of the form, and under it (`do.1` has `do.1`'s and none of `do.10`'s). */
export function homeFormProblemsAt(problems: readonly HomeFormProblem[], at: string): HomeFormProblem[] {
  return problems.filter((p) => p.at === at || p.at.startsWith(`${at}.`));
}

/* Values a step sets --------------------------------------------------------------------------------------------- */

/** What a value reads now as a value to set, when it fits its range. */
export function homeControlValueOf(reading: Reading | null, range: ValueRange): ControlValue | null {
  if (!reading) return null;
  let value: ControlValue | null = null;
  if (reading.kind === 'on' && range.kind === 'on') value = reading.on;
  else if (reading.kind === 'open' && range.kind === 'open') value = reading.open;
  else if (reading.kind === 'number' && range.kind === 'number') value = snapToRange(range, reading.value);
  else if (reading.kind === 'state' && range.kind === 'state') value = reading.state;
  return value !== null && controlValueFits(range, value) ? value : null;
}

/** A first value for a step that sets this value: what it reads now, else on, open, the range's lowest or first state. */
export function homeDefaultSetValue(value: Readable): ControlValue | null {
  const range = value.range;
  if (!range) return null;
  const now = homeControlValueOf(value.reading, range);
  if (now !== null) return now;
  switch (range.kind) {
    case 'on':
    case 'open':
      return true;
    case 'number':
      return range.min;
    case 'state':
      return range.states[0] ?? null;
    default:
      return null;
  }
}

/* Scenes --------------------------------------------------------------------------------------------------------- */

export interface HomeSceneSetForm {
  device: string | null;
  control: string | null;
  value: ControlValue | null;
}

export interface HomeSceneForm {
  name: string;
  /** Its room, where it is a button; null for the whole home. */
  room: string | null;
  sets: HomeSceneSetForm[];
  /** 2.40: its player steps exactly as the scene has them; build the form with `homeSceneFormOf` to keep them. */
  media?: HomeSceneMediaStepForm[];
}

/** A scene's form: from the scene as the Home box keeps it, or a new one for a room (or the whole home). */
export function homeSceneFormOf(
  scene: (Pick<SceneRow, 'name' | 'room' | 'sets'> & Partial<Pick<SceneRow, 'media'>>) | null,
  room: string | null,
): HomeSceneForm {
  if (!scene) return { name: '', room, sets: [] };
  const form: HomeSceneForm = { name: scene.name, room: scene.room, sets: scene.sets.map((s) => ({ ...s })) };
  if (scene.media) form.media = homeSceneMediaFormOf(scene.media);
  return form;
}

/**
 * “Use how the room is now”: every value of the room's devices a scene may set, at what it reads now, up to the most a
 * scene sets. The whole home's (`room` null) takes every room's.
 */
export function homeSceneSetsNow(choices: HomeEditorChoices, room: string | null): HomeSceneSetForm[] {
  const out: HomeSceneSetForm[] = [];
  for (const r of choices.rooms) {
    if (room !== null && r.id !== room) continue;
    for (const d of r.devices)
      for (const v of d.values) {
        if (!v.writable || !v.range || homeHelperValue(v.id) || homeEventValue(v.id)) continue;
        const value = homeControlValueOf(v.reading, v.range);
        if (value === null) continue;
        out.push({ device: d.id, control: v.word, value });
      }
  }
  return out.slice(0, SCENE_SETS_MAX);
}

/**
 * The form as `scenes.draft` takes it, or what keeps it from being drafted. Its player steps (2.40) go exactly as the
 * form has them, checked against `media` (else `choices.media`) and refused for a Home box whose `minor` is older.
 */
export function homeSceneInput(
  form: HomeSceneForm,
  options: {
    scene?: string | null;
    choices?: HomeEditorChoices;
    minor?: number | null;
    media?: HomeMediaChoices | null;
  } = {},
): HomeFormResult<SceneDraftInput> {
  const problems: HomeFormProblem[] = [];
  const name = form.name.trim();
  if (!name || name.length > 80) problems.push({ at: 'name', why: 'name' });
  const steps = form.media ?? [];
  if (!form.sets.length && !steps.length) problems.push({ at: 'sets', why: 'need_do' });
  if (form.sets.length > SCENE_SETS_MAX) problems.push({ at: 'sets', why: 'too_many' });
  const seen = new Set<string>();
  const sets = form.sets.flatMap((s, n) => {
    const set = setInput(s, `sets.${n}`, problems, options.choices, true);
    if (!set) return [];
    const key = `${set.device}.${set.control}`;
    if (seen.has(key)) {
      problems.push({ at: `sets.${n}`, why: 'twice' });
      return [];
    }
    seen.add(key);
    return [set];
  });
  const media = homeSceneMediaInput(steps, {
    sceneRoom: form.room,
    minor: options.minor ?? null,
    choices: options.media ?? options.choices?.media ?? null,
  });
  for (const p of media.problems)
    problems.push({ at: p.at, why: homeSceneMediaFormWhy(p.why), media: p.why });
  if (problems.length) return { ok: false, problems };
  const input = {
    ...(options.scene ? { scene: options.scene } : {}),
    name,
    room: form.room,
    sets,
    ...(media.media ? { media: media.media } : {}),
  };
  const parsed = SceneDraftSchema.safeParse(input);
  if (!parsed.success) {
    // Only a room's scene with a step of another room passes every check above and not the scene's own.
    const at = parsed.error.issues[0]?.path ?? [];
    const problem: HomeFormProblem =
      at[0] === 'media'
        ? { at: at.slice(0, 2).join('.'), why: 'media_not_offered', media: 'wrong_room' }
        : { at: 'name', why: 'name' };
    return { ok: false, problems: [problem] };
  }
  return { ok: true, input: parsed.data };
}
