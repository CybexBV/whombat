/**
 * What the automation and scene editors let a person pick (`ruleForm.ts`): the home's devices and values by room, its
 * scenes, people, players, buttons and rooms, and the tests each value takes from what it reads or can hold.
 */
import type { DeviceRow, Reading, ValueRange } from '@whombat/home-api';
import {
  type AlarmMode,
  EVENT_DEVICE,
  HELPER_DEVICE,
  type SceneRow,
  type ValueTest,
} from '@whombat/home-api/v2';
import type { HomeButtonChoices } from './buttons';
import type { HomeMediaChoices } from './mediaSteps';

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
  /** The alarm is live; false while it only rehearses, when no routine starts from it. */
  real?: boolean;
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

/** What a test or a first value is worked out from. */
export type HomeReadable = Pick<HomeEditorValue, 'reading' | 'range' | 'reads'>;

/** The tests a value can take, from what it reads or can hold: above or below a number, on, open, someone there, a state. */
export function homeTestsFor(value: HomeReadable): HomeTestKind[] {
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
export function homeStatesOf(value: HomeReadable): string[] {
  if (value.reads?.kind === 'state') return [...value.reads.states];
  if (value.range?.kind === 'state') return [...value.range.states];
  if (value.reading?.kind === 'state') return [value.reading.state];
  return [];
}

/** The unit a number test is in, beside its field; empty when it has none. */
export function homeTestUnit(value: HomeReadable): string {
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
export function homeBlankTest(value: HomeReadable): HomeTestForm | null {
  const kind = homeTestsFor(value)[0];
  return kind ? homeTestOfKind(kind, value) : null;
}

/** A test of a kind for a value, keeping a number it may already have. */
export function homeTestOfKind(
  kind: HomeTestKind,
  value: HomeReadable,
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
