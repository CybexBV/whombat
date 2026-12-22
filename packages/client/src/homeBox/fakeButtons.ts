/**
 * The made-up home's buttons (Home API 2.54): a KNX keypad by the kitchen door, a Hue remote in the study, and any
 * button a test or a connector added. It lists and names them, hears a push while someone looks for one (the study's
 * remote by itself after a moment), says what goes off with a room and lets a test push a button, which also runs the
 * automations it starts. Every answer is read against the contract, so the apps meet only what a Home box may say.
 *
 * Its devices come with `addFakeButtonDevices` (the `buttons` option of the made-up homes): the design's own home has
 * no button, and its counts and pictures stay as they are.
 */
import type { DeviceId, HomeLiveMessage as HomeLive1, Value } from '@whombat/home-api';
import {
  BUTTON_FIND_SECONDS,
  BUTTON_HEARD_MAX,
  BUTTONS_PAGE,
  type ButtonHeard,
  type ButtonPress,
  type ButtonRef,
  ButtonRow,
  ButtonsFindOutput,
  ButtonsNameOutput,
  ButtonsOutput,
  buttonPressKey,
  HOME_BUTTONS_MINOR,
  type HomeCallInput,
  type HomeError,
  type HomeLiveMessage,
  type RoomOffRow,
  RoomsOffOutput,
  type RuleBody,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from './fakeHome';
import type { FakeHomeRules, FakeRulesAnswer } from './fakeRules';

export const FAKE_KEYPAD = 'kitchen-keypad';
export const FAKE_REMOTE = 'study-remote';
/** The device of the made-up home that is marked essential, so it never goes off with its room. */
export const FAKE_ESSENTIAL = 'study-router';
/** A KNX address the made-up home has no device for. */
export const FAKE_UNKNOWN_KNX = '6/1/9';

type Key = Pick<ButtonRow, 'presses' | 'others' | 'switches'> & {
  /** The key's own name (`Top left`). */
  name: string;
  scenes: Map<number, string | null> | null;
};

const key = (name: string, more: Partial<Key>): Key => ({
  name,
  presses: [],
  others: [],
  switches: [],
  scenes: null,
  ...more,
});

/** What each key of the made-up buttons can send, by its value. */
const KEYS: Record<string, Key> = {
  'kitchen-keypad.key-1': key('Top left', { presses: ['press', 'release', 'short', 'long'] }),
  // On the ceiling light's own address: the lamp switches by itself.
  'kitchen-keypad.key-2': key('Top right', { presses: ['on', 'off'], switches: ['kitchen-ceiling.on'] }),
  'kitchen-keypad.key-3': key('Scenes', {
    scenes: new Map([
      [1, 'Dinner'],
      [2, 'Film'],
    ]),
  }),
  'study-remote.button-1': key('Button 1', { presses: ['short', 'long', 'press'] }),
  'study-remote.button-2': key('Button 2', { presses: ['short', 'long', 'press'] }),
};

/** Adds the keypad, the remote and two plugs in the study, before the home is upgraded to control. */
export function addFakeButtonDevices(state: FakeHomeState): void {
  const since = new Date(state.now().getTime() - 40 * 60_000).toISOString();
  const device = (
    id: DeviceId,
    rest: Pick<FakeDeviceSpec, 'name' | 'room' | 'kind' | 'maker' | 'where' | 'source'>,
    values: Value[],
  ) =>
    state.devices.push({
      id,
      ...rest,
      mainId: values[0]?.id ?? null,
      moreIds: values.slice(1).map((v) => v.id),
      values,
      valueGroups: [],
      comparison: null,
      chart: [],
    });
  const keys = (id: DeviceId): Value[] =>
    Object.entries(KEYS)
      .filter(([value]) => value.startsWith(`${id}.`))
      .map(([value, k]) => ({ id: value, name: k.name, reading: null, since, compare: 'not_compared' }));
  const plug = (id: DeviceId, name: string, address: string) =>
    device(
      id,
      {
        name,
        room: 'study',
        kind: 'power',
        maker: 'shelly',
        where: 'Shelly Plug S',
        source: { via: 'shelly', address, model: 'Shelly Plug S', every: 10, sends: 'nothing' },
      },
      [{ id: `${id}.on`, name: 'Power', reading: { kind: 'on', on: true }, since, compare: 'not_compared' }],
    );
  device(
    FAKE_KEYPAD,
    {
      name: 'Keypad by the door',
      room: 'kitchen',
      kind: 'button',
      maker: 'knx',
      where: '4/0/1',
      source: {
        via: 'knx',
        interface: '10.100.20.2',
        groups: [
          { value: 'kitchen-keypad.key-1', address: '4/0/1', type: '1.001' },
          { value: 'kitchen-keypad.key-2', address: '1/1/1', type: '1.001' },
          { value: 'kitchen-keypad.key-3', address: '4/0/3', type: '18.001' },
        ],
        sends: 'nothing',
      },
    },
    keys(FAKE_KEYPAD),
  );
  device(
    FAKE_REMOTE,
    {
      name: 'Study remote',
      room: 'study',
      kind: 'button',
      maker: 'hue',
      where: 'Hue dimmer switch',
      source: {
        via: 'hue',
        bridgeId: '001788fffe100200',
        address: '10.100.20.60',
        model: 'Hue dimmer switch',
        sends: 'nothing',
      },
    },
    keys(FAKE_REMOTE),
  );
  plug('study-screens', 'Screens', '10.100.20.71');
  plug(FAKE_ESSENTIAL, 'Router', '10.100.20.72');
}

type Caller = { role: string; person?: string; screen?: boolean };

export interface FakeButtonsOptions {
  now: () => Date;
  home: FakeHomeState | undefined;
  minor: number;
  emit: (message: HomeLiveMessage) => void;
  /** The automations: which ones each button starts, and running them on a push. */
  rules: Pick<FakeHomeRules, 'rows' | 'pressed' | 'workshop'>;
  /** How long until the study's remote is heard while someone looks for a button; null: it is never pushed. */
  heardMs?: number | null;
}

export interface FakeButtons {
  /** Answers a call about buttons and rooms going off; undefined for any other. */
  answer(call: string, input: Record<string, unknown>, who: Caller): FakeRulesAnswer | undefined;
  /** The button's name, or null when the home hasn't it. */
  nameOf(button: ButtonRef): string | null;
  /** The values a room-off step switches off now, or null for a room the home hasn't. */
  goesOff(room: string, what: 'lights' | 'lights_and_devices'): { device: string; control: string }[] | null;
  /** Someone pushes a button. */
  press(button: ButtonRef, press: ButtonPress): Promise<void>;
  /** Someone pushes a KNX button Home has no device for. */
  pressUnknown(address?: string, scene?: number | null): void;
}

const CALLS = ['buttons', 'buttons.find', 'buttons.name', 'rooms.off'];
const refKey = (b: ButtonRef) => `${b.value}|${b.address ?? ''}`;

export function createFakeButtons(options: FakeButtonsOptions): FakeButtons {
  const { now, home, emit } = options;
  const iso = () => now().toISOString();
  const names = new Map<string, string>();
  const scenes = new Map<string, Map<number, string | null>>();
  const last = new Map<string, { at: string; press: ButtonPress }>();
  const choices = new Map<string, 'goes' | 'stays'>();
  let search: { find: string; until: number; heard: ButtonHeard[]; ended: boolean } | null = null;
  let searches = 0;

  const roomRank = new Map((home?.rooms ?? []).map((r, i) => [r.id as string, i]));
  /** The keys of a device: the made-up ones as they are, any other button as a remote with one. */
  const keysOf = (d: FakeDeviceSpec): [string, Key][] => {
    const own = d.values.flatMap((v): [string, Key][] => (KEYS[v.id] ? [[v.id, KEYS[v.id] as Key]] : []));
    if (own.length || !d.mainId) return own;
    return [[d.mainId, key(d.name, { presses: ['short', 'long', 'press'] })]];
  };
  const row = (d: FakeDeviceSpec, value: string, k: Key, alone: boolean): ButtonRow => {
    const button: ButtonRef = { value };
    const own = names.get(refKey(button)) ?? (alone ? null : k.name);
    const named = scenes.get(refKey(button)) ?? k.scenes;
    return ButtonRow.parse({
      button,
      name: own ? `${d.name} · ${own}` : d.name,
      device: d.id,
      room: d.room,
      maker: d.maker,
      presses: k.presses,
      scenes: named
        ? [...named].sort((a, b) => a[0] - b[0]).map(([number, name]) => ({ number, name }))
        : null,
      others: k.others,
      switches: k.switches,
      rules: options.rules
        .rows()
        .map((r) => r.rule)
        .filter((rule) => {
          const body = options.rules.workshop.get(rule)?.body;
          return (
            body?.kind === 'steps' &&
            [...body.when, ...(body.until ? [body.until.when] : [])].some(
              (w) => w.on === 'button' && refKey(w.button) === refKey(button),
            )
          );
        })
        .slice(0, 32),
      last: last.get(refKey(button)) ?? null,
    });
  };
  const rows = (): ButtonRow[] =>
    (home?.devices ?? [])
      .filter((d) => d.kind === 'button')
      .flatMap((d) => {
        const keys = keysOf(d);
        return keys.map(([value, k]) => row(d, value, k, keys.length === 1));
      })
      .sort(
        (a, b) =>
          (roomRank.get(a.room ?? '') ?? 999) - (roomRank.get(b.room ?? '') ?? 999) ||
          a.name.localeCompare(b.name),
      );
  const rowOf = (button: ButtonRef) => rows().find((r) => refKey(r.button) === refKey(button)) ?? null;

  const offRows = (room: string): RoomOffRow[] =>
    (home?.devices ?? [])
      .filter((d) => d.room === room && (d.kind === 'light' || d.kind === 'power'))
      .map((d): RoomOffRow => {
        const light = d.kind === 'light';
        const switched = d.values.some((v) => v.id === `${d.id}.on` && v.writable);
        const stays = d.id === FAKE_ESSENTIAL ? 'essential' : switched ? null : 'read_only';
        const choice = choices.get(d.id) ?? null;
        return {
          device: d.id,
          name: d.name,
          room,
          kind: light ? 'light' : 'device',
          goes: stays === null && (choice ? choice === 'goes' : light),
          choice,
          stays,
        };
      })
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'light' ? -1 : 1));

  const listening = () => {
    if (search && !search.ended && now().getTime() >= search.until) search.ended = true;
    return search !== null && !search.ended;
  };
  const hear = (heard: ButtonHeard) => {
    if (!search || !listening()) return;
    search.heard = [heard, ...search.heard].slice(0, BUTTON_HEARD_MAX);
    if (search.heard.length >= BUTTON_HEARD_MAX) search.ended = true;
    emit({ kind: 'button_heard', find: search.find, heard });
  };
  const press = async (button: ButtonRef, how: ButtonPress) => {
    last.set(refKey(button), { at: iso(), press: how });
    const found = rowOf(button);
    if (found) hear({ what: 'button', at: iso(), button: found, press: how });
    await options.rules.pressed(button, how);
  };

  const refuse = (error: HomeError): FakeRulesAnswer => ({ ok: false, error });
  const missing = (what: 'room' | 'device' | 'value') => refuse({ code: 'not_found', what } as HomeError);
  const answer = (call: string, input: Record<string, unknown>): FakeRulesAnswer => {
    switch (call) {
      case 'buttons': {
        const all = rows().filter((r) => input.room === undefined || r.room === input.room);
        const from = input.after ? Number(String(input.after).slice(1)) : 0;
        const next = from + BUTTONS_PAGE < all.length ? `p${from + BUTTONS_PAGE}` : null;
        return {
          ok: true,
          output: ButtonsOutput.parse({
            buttons: all.slice(from, from + BUTTONS_PAGE),
            total: all.length,
            next,
          }),
        };
      }
      case 'buttons.find': {
        const ask = input as HomeCallInput<'buttons.find'>;
        if (ask.action === 'start') {
          const letters = [...String(++searches)].map((d) => 'abcdefghij'[Number(d)]).join('');
          const find = `bf_${letters.padStart(16, 'k')}`;
          search = { find, until: now().getTime() + BUTTON_FIND_SECONDS * 1000, heard: [], ended: false };
          const wait = options.heardMs === undefined ? 1000 : options.heardMs;
          const remote = rows().find((r) => r.device === FAKE_REMOTE);
          if (wait !== null && remote)
            setTimeout(() => {
              if (search?.find === find) void press(remote.button, { is: 'short' });
            }, wait);
        } else {
          if (!search || search.find !== ask.find) return refuse({ code: 'expired' } as HomeError);
          if (ask.action === 'stop') search.ended = true;
        }
        const open = listening();
        return {
          ok: true,
          output: ButtonsFindOutput.parse({
            find: search.find,
            until: open ? new Date(search.until).toISOString() : null,
            heard: search.heard,
          }),
        };
      }
      case 'buttons.name': {
        const ask = input as HomeCallInput<'buttons.name'>;
        const found = rowOf(ask.button);
        if (!found) return missing('value');
        const at = refKey(ask.button);
        if (ask.scene !== undefined) {
          if (found.scenes === null) return refuse({ code: 'invalid_input', paths: ['scene'] });
          const own = new Map(found.scenes.map((s) => [s.number, s.name] as const));
          if (ask.name === null) own.delete(ask.scene);
          else own.set(ask.scene, ask.name);
          scenes.set(at, own);
        } else if (ask.name === null) names.delete(at);
        else names.set(at, ask.name);
        emit({ kind: 'changed', what: ['devices'] } as HomeLive1 as HomeLiveMessage);
        return { ok: true, output: ButtonsNameOutput.parse({ button: rowOf(ask.button) }) };
      }
      default: {
        const ask = input as HomeCallInput<'rooms.off'>;
        let room: string | undefined;
        if (ask.action === 'read') room = home?.rooms.find((r) => r.id === ask.room)?.id;
        else {
          const device = home?.devices.find((d) => d.id === ask.device);
          const own = device?.room ? offRows(device.room).find((r) => r.device === ask.device) : undefined;
          if (!own) return missing('device');
          if (own.stays) return refuse({ code: 'invalid_input', paths: ['choice'] });
          if (ask.choice) choices.set(ask.device, ask.choice);
          else choices.delete(ask.device);
          room = own.room;
          emit({ kind: 'changed', what: ['devices'] } as HomeLive1 as HomeLiveMessage);
        }
        if (!room) return missing('room');
        const all = offRows(room);
        return {
          ok: true,
          output: RoomsOffOutput.parse({
            room,
            rows: all.slice(0, 100),
            more: Math.max(0, all.length - 100),
          }),
        };
      }
    }
  };

  return {
    answer(call, input, who) {
      if (!CALLS.includes(call)) return undefined;
      if (options.minor < HOME_BUTTONS_MINOR) return refuse({ code: 'unknown_call', call });
      if ((who.role !== 'owner' && who.role !== 'admin') || who.screen)
        return refuse({ code: 'not_allowed', need: 'admin' });
      return answer(call, input);
    },
    nameOf: (button) => rowOf(button)?.name ?? null,
    goesOff(room, what) {
      if (!home?.rooms.some((r) => r.id === room)) return null;
      return offRows(room)
        .filter((r) => r.goes && (r.kind === 'light' || what === 'lights_and_devices'))
        .map((r) => ({ device: r.device, control: 'on' }));
    },
    press,
    pressUnknown: (address = FAKE_UNKNOWN_KNX, scene = null) =>
      hear({ what: 'unknown_knx', at: iso(), address, scene }),
  };
}

/** Whether a start is this push. */
export function fakeStartsOn(body: RuleBody, button: ButtonRef, press: ButtonPress) {
  if (body.kind !== 'steps') return null;
  const said = buttonPressKey({ button, press });
  return body.when.find((w) => w.on === 'button' && buttonPressKey(w) === said) ?? null;
}
