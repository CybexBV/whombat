import { DevicePage, DeviceRow } from '@whombat/home-api';
import { HomeOverview, type HomeRole } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import type { HomeConnectionState } from './connection';
import { everydayAccess, everydayReach } from './everydayAccess';
import { everydayMatterGuideOpens, everydayMatterGuideView, everydayPhoneOf } from './everydayMatter';
import { everydayDeviceHeader, everydayNowView, everydayStamp } from './everydayNow';
import {
  EVERYDAY_AWAY_START,
  everydayAway,
  everydayAwaySavedAt,
  everydayOfflineView,
} from './everydayOffline';
import { everydayAgainOf, everydayRepairView } from './everydayRepair';
import {
  type EverydayRoutine,
  type EverydaySetupInput,
  everydayLamp,
  everydayLampRoutine,
  everydaySetupShown,
  everydaySetupView,
  everydaySetupWorth,
  homeEverydayWords,
} from './everydaySetup';

const NOW = new Date('2026-12-16T14:20:00Z');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };

/** A lamp as the Home box sends it in `devices`, checked against the contract. */
function lamp(
  over: Partial<DeviceRow> = {},
  lastSet: NonNullable<DeviceRow['main']>['lastSet'] = null,
): DeviceRow {
  return DeviceRow.parse({
    id: 'reading-lamp',
    name: 'Reading lamp',
    room: null,
    roomName: null,
    kind: 'light',
    maker: 'zigbee',
    where: 'IKEA LED2101G4',
    main: {
      id: 'reading-lamp.on',
      name: 'On',
      reading: { kind: 'on', on: false },
      since: '2026-12-16T13:05:00Z',
      compare: 'not_compared',
      writable: true,
      range: { kind: 'on' },
      lastSet,
    },
    more: [],
    compare: 'not_compared',
    ...over,
  });
}

function overview(input: { lights: number; noRoomLights: number; rooms: number }) {
  return HomeOverview.parse({
    mode: 'switching',
    devices: input.lights,
    values: input.lights,
    tiles: {
      lights: { on: 0, of: input.lights, rooms: 0 },
      open: { count: 0, first: null },
      using: null,
      battery: null,
      outside: null,
    },
    floors: [
      {
        id: 'ground',
        name: 'Ground floor',
        rooms: Array.from({ length: input.rooms }, (_, i) => ({
          id: `room-${i}`,
          name: i === 0 ? 'Living room' : `Room ${i}`,
          floor: 'ground',
          outside: false,
          temperature: null,
          facts: [],
          devices: 0,
        })),
      },
    ],
    noRoom: {
      devices: input.noRoomLights,
      kinds: input.noRoomLights ? [{ maker: 'zigbee', kind: 'light', count: input.noRoomLights }] : [],
    },
    compare: null,
  });
}

const ADMIN = everydayAccess({ role: 'admin', surface: 'web', reach: 'live' });
const MEMBER = everydayAccess({ role: 'member', surface: 'web', reach: 'live' });

function setup(over: Partial<EverydaySetupInput> = {}): EverydaySetupInput {
  return {
    surface: 'web',
    access: ADMIN,
    owner: false,
    you: { ways: [] },
    overview: overview({ lights: 0, noRoomLights: 0, rooms: 1 }),
    devices: [],
    rules: { rows: [], total: 0 },
    paused: false,
    locale: 'en',
    ...over,
  };
}

/** A routine as `rules` lists it: what it may set, and whether it is on. */
function routine(rule: string, name: string, sets: string[], on = true): EverydayRoutine {
  return { rule, name, on, sets };
}

const routines = (...rows: EverydayRoutine[]) => ({ rows, total: rows.length });

const states = (input: EverydaySetupInput) =>
  Object.fromEntries(everydaySetupView(input).steps.map((s) => [s.id, s.state]));

describe('everyday access', () => {
  const roles: (HomeRole | null)[] = ['owner', 'admin', 'member', null];

  it('lets owners and admins set up, members use, and never more than the Home box allows', () => {
    const owner = everydayAccess({ role: 'owner', surface: 'phone', reach: 'live' });
    expect(owner).toMatchObject({ setUp: true, control: true, remoteHelp: true, repairActions: true });
    expect(ADMIN).toMatchObject({ setUp: true, control: true, remoteHelp: false, matterGuide: true });
    expect(MEMBER).toMatchObject({
      setupSteps: true,
      setUp: false,
      control: true,
      repairChecks: true,
      repairActions: false,
      matterGuide: false,
    });
  });

  it('gives a shared screen only control of what it shows, while live and not paused', () => {
    for (const role of roles) {
      const wall = everydayAccess({ role, surface: 'wall', reach: 'live' });
      expect(wall).toMatchObject({
        setupSteps: false,
        setUp: false,
        control: true,
        favourites: false,
        history: false,
        repairChecks: false,
        remoteHelp: false,
        manualPath: 'short',
      });
      expect(everydayAccess({ role, surface: 'wall', reach: 'live', paused: true }).control).toBe(false);
      expect(everydayAccess({ role, surface: 'wall', reach: 'saved' }).control).toBe(false);
    }
  });

  it('switches nothing and sets nothing up from a saved copy, but still shows it', () => {
    for (const surface of ['web', 'phone'] as const) {
      const saved = everydayAccess({ role: 'owner', surface, reach: 'saved' });
      expect(saved).toMatchObject({
        setupSteps: false,
        setUp: false,
        control: false,
        remoteHelp: false,
        favourites: true,
        history: true,
        repairChecks: true,
        manualPath: 'full',
      });
      expect(everydayAccess({ role: 'owner', surface, reach: 'none' }).favourites).toBe(false);
    }
    expect(everydayAccess({ role: 'member', surface: 'phone', reach: 'live', paused: true }).control).toBe(
      false,
    );
  });

  it('reads the reach from the connection', () => {
    expect(everydayReach('open', false)).toBe('live');
    expect(everydayReach('closed', true)).toBe('saved');
    expect(everydayReach('connecting', true)).toBe('saved');
    expect(everydayReach('closed', false)).toBe('none');
    expect(everydayReach('refused', true)).toBe('none');
  });
});

describe('the first ten minutes', () => {
  it('describes the room and switch before a new home has found a lamp', () => {
    for (const locale of ['en', 'nl'] as const) {
      const view = everydaySetupView(setup({ locale, owner: true }));
      for (const id of ['room', 'operate']) {
        expect(view.steps.find((s) => s.id === id)?.line).toContain(locale === 'nl' ? 'de lamp' : 'the lamp');
      }
    }
  });

  it('starts a new home at finding a lamp, the phone done on the phone itself', () => {
    expect(states(setup({ surface: 'phone' }))).toEqual({
      phone: 'done',
      lamp: 'now',
      room: 'later',
      operate: 'later',
      routine: 'later',
    });
    const view = everydaySetupView(setup({ surface: 'phone' }));
    expect(view.done).toBe(1);
    expect(view.steps.find((s) => s.id === 'lamp')?.act).toMatchObject({ kind: 'discover' });
    // Nothing to place or switch before there is a lamp.
    expect(view.steps.find((s) => s.id === 'room')?.act).toBeNull();
    expect(view.steps.find((s) => s.id === 'operate')?.act).toBeNull();
  });

  it('ticks the phone from the person’s ways in on the web, and offers an invite only to the owner', () => {
    const phone = { way: 'w1', kind: 'phone' as const };
    expect(states(setup({ you: { ways: [phone] as never } })).phone).toBe('done');
    const owner = everydaySetupView(setup({ owner: true }));
    expect(owner.steps[0]).toMatchObject({ id: 'phone', state: 'now', act: { kind: 'people' } });
    expect(everydaySetupView(setup()).steps[0]?.act).toBeNull();
    expect(owner.steps[0]?.line).toContain('invite');
    expect(everydaySetupView(setup()).steps[0]?.line).toContain('owner');
  });

  it('sends someone already in the home to Whombat Home as themselves, never to the box’s letters', () => {
    // The letters join as a new person: an existing person signs in with their passkey or opens an invite in their name.
    for (const locale of ['en', 'nl'] as const)
      for (const owner of [true, false]) {
        const line = everydaySetupView(setup({ owner, locale })).steps[0]?.line ?? '';
        expect(line).toContain('Whombat Home');
        expect(line).toContain('passkey');
        expect(line).not.toContain('letters');
      }
  });

  it('chooses the lamp’s room right there, from the home’s rooms', () => {
    const view = everydaySetupView(
      setup({
        surface: 'phone',
        devices: [lamp()],
        overview: overview({ lights: 1, noRoomLights: 1, rooms: 2 }),
      }),
    );
    expect(view.lamp).toEqual({ id: 'reading-lamp', name: 'Reading lamp' });
    const room = view.steps.find((s) => s.id === 'room');
    expect(room?.state).toBe('now');
    expect(room?.line).toContain('Reading lamp');
    expect(room?.act).toMatchObject({ kind: 'room', device: 'reading-lamp' });
    expect(room?.act?.kind === 'room' && room.act.rooms.map((r) => r.id)).toEqual(['room-0', 'room-1']);
  });

  it('asks for a room first when the home has none', () => {
    const view = everydaySetupView(
      setup({ devices: [lamp()], overview: overview({ lights: 1, noRoomLights: 1, rooms: 0 }) }),
    );
    expect(view.steps.find((s) => s.id === 'room')?.act).toMatchObject({ kind: 'addRoom' });
  });

  it('ticks switching only when the lamp confirmed it, and says when it is waiting or didn’t', () => {
    const placed = { room: 'room-0', roomName: 'Living room' };
    const ov = overview({ lights: 1, noRoomLights: 0, rooms: 1 });
    const set = (state: 'waiting' | 'confirmed' | 'not_confirmed') => ({
      request: 'req-00000001',
      by: { who: 'person' as const, name: 'Noor' },
      at: '2026-12-16T14:19:00Z',
      wanted: { kind: 'on' as const, on: true },
      state,
    });
    const never = everydaySetupView(setup({ surface: 'phone', devices: [lamp(placed)], overview: ov }));
    const operate = never.steps.find((s) => s.id === 'operate');
    expect(operate).toMatchObject({ state: 'now', note: null, act: { kind: 'switch' } });

    const waiting = everydaySetupView(
      setup({ surface: 'phone', devices: [lamp(placed, set('waiting'))], overview: ov }),
    ).steps.find((s) => s.id === 'operate');
    expect(waiting?.state).toBe('now');
    expect(waiting?.note?.warn).toBe(false);

    const refused = everydaySetupView(
      setup({ surface: 'phone', devices: [lamp(placed, set('not_confirmed'))], overview: ov }),
    ).steps.find((s) => s.id === 'operate');
    expect(refused?.note?.warn).toBe(true);

    const confirmed = everydaySetupView(
      setup({ surface: 'phone', devices: [lamp(placed, set('confirmed'))], overview: ov }),
    );
    expect(confirmed.steps.find((s) => s.id === 'operate')?.state).toBe('done');
    expect(confirmed.steps.find((s) => s.id === 'routine')).toMatchObject({
      state: 'now',
      act: { kind: 'routine' },
    });
  });

  it('offers no switch while control is paused, and says why', () => {
    const view = everydaySetupView(
      setup({
        surface: 'phone',
        paused: true,
        devices: [lamp({ room: 'room-0', roomName: 'Living room' })],
        overview: overview({ lights: 1, noRoomLights: 0, rooms: 1 }),
      }),
    );
    const operate = view.steps.find((s) => s.id === 'operate');
    expect(operate?.act).toBeNull();
    expect(operate?.note?.warn).toBe(true);
  });

  it('shows a member how far the home is, with nothing they can’t do', () => {
    const view = everydaySetupView(
      setup({
        access: MEMBER,
        devices: [lamp()],
        overview: overview({ lights: 1, noRoomLights: 1, rooms: 1 }),
      }),
    );
    expect(Object.fromEntries(view.steps.map((s) => [s.id, s.state]))).toMatchObject({
      lamp: 'done',
      room: 'admin',
      routine: 'admin',
    });
    for (const s of view.steps.filter((s) => s.state === 'admin')) expect(s.act).toBeNull();
    // Switching the lamp is anyone’s, once it is there.
    expect(view.steps.find((s) => s.id === 'operate')?.act).toMatchObject({ kind: 'switch' });
  });

  it('prefers the lamp already switched from here, then one in a room', () => {
    const inRoom = lamp({ id: 'desk', name: 'Desk', room: 'room-0', roomName: 'Living room' });
    const loose = lamp({ id: 'hall', name: 'Hall' });
    expect(everydayLamp([loose, inRoom])?.id).toBe('desk');
    const switched = lamp(
      { id: 'porch', name: 'Porch' },
      {
        request: 'req-00000002',
        by: { who: 'system', rule: null, name: 'Home' },
        at: '2026-12-16T14:00:00Z',
        wanted: { kind: 'on', on: true },
        state: 'confirmed',
      },
    );
    expect(everydayLamp([loose, inRoom, switched])?.id).toBe('porch');
    expect(everydayLamp([])).toBeNull();
  });

  it('reads nothing more for a home that has a lamp in a room, unless its steps already started', () => {
    expect(everydaySetupWorth(overview({ lights: 0, noRoomLights: 0, rooms: 0 }), false)).toBe(true);
    expect(everydaySetupWorth(overview({ lights: 2, noRoomLights: 2, rooms: 1 }), false)).toBe(true);
    const placed = overview({ lights: 40, noRoomLights: 2, rooms: 9 });
    expect(everydaySetupWorth(placed, false)).toBe(false);
    // Placing the lamp from the steps doesn't end them before its switch and the routine.
    expect(everydaySetupWorth(placed, true)).toBe(true);
    expect(everydaySetupWorth(null, false)).toBe(false);
  });

  it('stops showing once a lamp is in a room and a routine runs, as on a home moved from Home Assistant', () => {
    expect(everydaySetupShown(setup())).toBe(true);
    const moved = setup({
      devices: [],
      overview: overview({ lights: 40, noRoomLights: 2, rooms: 9 }),
      rules: { rows: [routine('hr_hall', 'Hall at night', ['hall-ceiling.on'])], total: 31 },
    });
    expect(everydaySetupShown(moved)).toBe(false);
    // A big home whose first page has no lamp still ticks the lamp and its room from the overview.
    expect(states(moved)).toMatchObject({ lamp: 'done', room: 'done', routine: 'done' });
    expect(
      everydaySetupShown(
        setup({ access: everydayAccess({ role: 'owner', surface: 'web', reach: 'saved' }) }),
      ),
    ).toBe(false);
  });

  it('ticks the routine only for one that sets the lamp, and only while it is on', () => {
    const confirmed = {
      request: 'req-00000003',
      by: { who: 'person' as const, name: 'Noor' },
      at: '2026-12-16T14:19:00Z',
      wanted: { kind: 'on' as const, on: true },
      state: 'confirmed' as const,
    };
    const placed = lamp({ room: 'room-0', roomName: 'Living room' }, confirmed);
    const at = (rules: EverydaySetupInput['rules'], locale = 'en') =>
      setup({
        surface: 'phone',
        devices: [placed],
        overview: overview({ lights: 1, noRoomLights: 0, rooms: 1 }),
        rules,
        locale,
      });
    const step = (input: EverydaySetupInput) =>
      everydaySetupView(input).steps.find((s) => s.id === 'routine');

    // Routines that set something else, or a device whose id only starts like the lamp's, tick nothing.
    const others = routines(
      routine('hr_rail', 'Towel rail mornings', ['towel-rail.on']),
      routine('hr_twin', 'Second lamp', ['reading-lamp-2.on']),
    );
    expect(step(at(others))).toMatchObject({ state: 'now', act: { kind: 'routine', rule: null } });
    expect(step(at(others))?.line).toContain('None of your routines switches Reading lamp');
    expect(everydaySetupShown(at(others))).toBe(true);

    // The lamp's own routine, saved but off: opened to switch it on, not counted yet.
    const off = routines(...others.rows, routine('hr_dusk', 'Dusk', ['reading-lamp.on'], false));
    expect(step(at(off))).toMatchObject({
      state: 'now',
      act: { kind: 'routine', rule: 'hr_dusk', label: 'Open routine' },
    });
    expect(step(at(off))?.line).toContain('“Dusk”');
    expect(step(at(off, 'nl'))?.line).toContain('staat uit');
    expect(everydaySetupShown(at(off))).toBe(true);

    // On: done, named, and the steps leave.
    const on = routines(...others.rows, routine('hr_dusk', 'Dusk', ['reading-lamp.on'], true));
    expect(step(at(on))).toMatchObject({ state: 'done', act: null });
    expect(step(at(on))?.line).toContain('“Dusk” switches Reading lamp');
    expect(everydaySetupShown(at(on))).toBe(false);
    expect(everydayLampRoutine(placed, on).on?.rule).toBe('hr_dusk');
    expect(everydayLampRoutine(placed, null)).toEqual({ on: null, off: null });

    // An on routine for the lamp doesn't end the steps before the lamp has a room.
    const loose = setup({
      surface: 'phone',
      devices: [lamp()],
      overview: overview({ lights: 1, noRoomLights: 1, rooms: 1 }),
      rules: on,
    });
    expect(everydaySetupShown(loose)).toBe(true);
    expect(states(loose)).toMatchObject({ room: 'now', routine: 'done' });
  });

  it('keeps the room and the switch to the same lamp, whatever else is placed or confirmed', () => {
    const rail = lamp(
      { id: 'towel-rail', name: 'Towel rail', kind: 'power', room: 'room-0', roomName: 'Living room' },
      {
        request: 'req-00000004',
        by: { who: 'person', name: 'Noor' },
        at: '2026-12-16T14:10:00Z',
        wanted: { kind: 'on', on: true },
        state: 'confirmed',
      },
    );
    const input = setup({
      surface: 'phone',
      devices: [rail, lamp()],
      // The overview counts another lamp in a room that this page of devices doesn't hold.
      overview: overview({ lights: 2, noRoomLights: 1, rooms: 1 }),
      rules: routines(routine('hr_rail', 'Towel rail mornings', ['towel-rail.on'])),
    });
    expect(everydaySetupView(input).lamp?.id).toBe('reading-lamp');
    expect(states(input)).toMatchObject({ lamp: 'done', room: 'now', operate: 'later', routine: 'later' });
    expect(everydaySetupShown(input)).toBe(true);
  });

  it('chooses a lamp this person may switch, and says when the lamp can’t be switched from here', () => {
    const watched = (over: Partial<DeviceRow> = {}) => {
      const row = lamp({ id: 'porch-lantern', name: 'Porch lantern', ...over });
      return { ...row, main: row.main ? { ...row.main, writable: false } : null };
    };
    expect(everydayLamp([watched({ room: 'room-0', roomName: 'Living room' }), lamp()])?.id).toBe(
      'reading-lamp',
    );
    const only = setup({
      surface: 'phone',
      devices: [watched({ room: 'room-0', roomName: 'Living room' })],
      overview: overview({ lights: 1, noRoomLights: 0, rooms: 1 }),
    });
    const operate = everydaySetupView(only).steps.find((s) => s.id === 'operate');
    expect(operate).toMatchObject({ state: 'now', act: null, note: { warn: true } });
    expect(operate?.note?.text).toBe(homeEverydayWords('en').setup.operate.cannot);
    for (const locale of ['en', 'nl'] as const) {
      const words = homeEverydayWords(locale).setup;
      expect(everydaySetupView({ ...only, locale }).steps[3]?.note?.text).toBe(words.operate.cannot);
    }
  });

  it('speaks each step with its number and state, in Dutch too', () => {
    const en = everydaySetupView(setup());
    expect(en.steps[1]?.spoken).toContain('2');
    const nl = everydaySetupView(setup({ locale: 'nl' }));
    expect(nl.title).not.toBe(en.title);
    expect(nl.steps.map((s) => s.state)).toEqual(en.steps.map((s) => s.state));
  });
});

describe('a device now and lately', () => {
  const page = (over: Partial<DevicePage> = {}) =>
    DevicePage.parse({
      device: lamp({ room: 'room-0', roomName: 'Living room' }),
      values: [lamp().main],
      groups: [],
      source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'LED2101G4', sends: 'nothing' },
      comparison: null,
      chart: [],
      ...over,
    });

  it('says what it reads now and when that changed', () => {
    const view = everydayNowView({ page: page(), reach: 'live' }, o);
    expect(view.now.value).toBe('Off');
    expect(view.now.updated).toContain('14:05');
    expect(view.freshness).toBeNull();
    expect(view.lastSet).toHaveProperty('never');
    expect(view.today).toBeNull();
  });

  it('says who set it last and whether the device confirmed', () => {
    const set = {
      request: 'req-00000003',
      by: { who: 'person' as const, name: 'Noor' },
      at: '2026-12-16T14:10:00Z',
      wanted: { kind: 'on' as const, on: true },
      state: 'not_confirmed' as const,
    };
    const withSet = page({ device: lamp({ room: 'room-0', roomName: 'Living room' }, set) });
    const view = everydayNowView({ page: withSet, reach: 'live' }, o);
    expect(view.lastSet).toMatchObject({ tone: 'warn' });
    expect(view.lastSet && 'who' in view.lastSet && view.lastSet.who).toContain('Noor');
  });

  it('marks a device Home hasn’t heard from, and a saved copy, as possibly out of date', () => {
    const quiet = page({
      health: {
        state: 'not_responding',
        since: '2026-12-16T11:00:00Z',
        lastSeen: '2026-12-16T10:55:00Z',
        battery: null,
        reason: null,
      },
    });
    expect(everydayNowView({ page: quiet, reach: 'live' }, o).freshness?.text).toContain('11:55');
    const saved = everydayNowView(
      { page: page(), reach: 'saved', savedAt: Date.parse('2026-12-16T12:00:00Z') },
      o,
    );
    expect(saved.freshness?.text).toContain('13:00');
  });

  it('gives today’s lowest and highest, and says when nothing was recorded', () => {
    const temp = page({
      device: lamp({ kind: 'climate', name: 'Thermostat' }),
      values: [
        {
          id: 'thermostat.temperature',
          name: 'Temperature',
          reading: { kind: 'number', value: 20.4, unit: '°C' },
          since: '2026-12-16T14:00:00Z',
          compare: 'not_compared',
        },
      ],
    });
    const history = {
      series: [
        {
          value: 'thermostat.temperature',
          unit: '°C' as const,
          home: [19.5, null, 21.25],
          homeAssistant: null,
        },
      ],
    };
    const view = everydayNowView({ page: temp, history, reach: 'live' }, o);
    expect(view.today?.rows).toHaveLength(1);
    expect(view.today?.rows[0]?.range).toMatch(/19[.,]5.*21[.,]3/);
    const [first] = history.series;
    if (!first) throw new Error('no series');
    const empty = everydayNowView(
      { page: temp, history: { series: [{ ...first, home: [null] }] }, reach: 'live' },
      o,
    );
    expect(empty.today?.rows).toEqual([]);
    expect(empty.today?.none).toBeTruthy();
  });

  it('has no line about setting for a sensor nothing can set, nor for a Home box that doesn’t say', () => {
    const presence = {
      id: 'hall.presence',
      name: 'Presence',
      reading: { kind: 'state' as const, state: 'someone' },
      since: '2026-12-16T13:54:00Z',
      compare: 'not_compared' as const,
    };
    const humidity = {
      id: 'hall.humidity',
      name: 'Humidity',
      reading: { kind: 'number' as const, value: 49, unit: '%' as const },
      since: '2026-12-16T14:05:00Z',
      compare: 'not_compared' as const,
    };
    const sensor = (writable?: boolean) =>
      page({
        device: lamp({
          kind: 'sensor',
          name: 'Hall sensor',
          main: { ...presence, ...(writable === undefined ? {} : { writable }) },
        }),
        values: [presence, humidity].map((v) => (writable === undefined ? v : { ...v, writable })),
      });
    expect(everydayNowView({ page: sensor(false), reach: 'live' }, o).lastSet).toBeNull();
    // Before 1.2 a value says nothing of being settable: nothing is assumed.
    expect(everydayNowView({ page: sensor(), reach: 'live' }, o).lastSet).toBeNull();
    // A lamp that can be set but never was still says so.
    expect(everydayNowView({ page: page(), reach: 'live' }, o).lastSet).toHaveProperty('never');

    // Today's range of another measure than Now's is named; the one of Now's own stays plain.
    const day = (value: string, unit: '%' | '°C', home: number[]) => ({
      value,
      unit,
      home,
      homeAssistant: null,
    });
    const mixed = everydayNowView(
      { page: sensor(false), history: { series: [day('hall.humidity', '%', [47, 51])] }, reach: 'live' },
      o,
    );
    expect(mixed.today?.rows).toEqual([{ name: 'Humidity', range: expect.stringMatching(/47.*51/) }]);
    const own = everydayNowView(
      {
        page: page({
          device: lamp({ kind: 'climate', main: { ...humidity, writable: false } }),
          values: [humidity],
        }),
        history: { series: [day('hall.humidity', '%', [47, 51])] },
        reach: 'live',
      },
      o,
    );
    expect(own.today?.rows[0]?.name).toBeNull();
    // A line of none of its values isn't passed off as the device's.
    const stray = everydayNowView(
      { page: sensor(false), history: { series: [day('garden.temperature', '°C', [3])] }, reach: 'live' },
      o,
    );
    expect(stray.today?.rows).toEqual([]);
  });

  it('never calls a device live that Home can’t hear, and leaves the Home box’s own state otherwise', () => {
    const live = { tone: 'ok' as const, state: 'Home box connected', live: 'Live', counts: null };
    const quiet = { state: 'not_responding' as const, battery: null };
    const head = everydayDeviceHeader(live, quiet, o);
    expect(head.tone).toBe('warn');
    expect(head.live).not.toBe('Live');
    expect(everydayDeviceHeader(live, quiet, { ...o, locale: 'nl' }).live).not.toBe(head.live);
    expect(everydayDeviceHeader(live, { state: 'battery_low', battery: 12 }, o)).toBe(live);
    expect(everydayDeviceHeader(live, undefined, o)).toBe(live);
    // The Home box out of reach says so itself, whatever the device's last state.
    const away = { ...live, tone: 'warn' as const, live: 'as of 13:00' };
    expect(everydayDeviceHeader(away, quiet, o)).toBe(away);
  });

  it('stamps a list only when it isn’t live', () => {
    expect(everydayStamp('live', Date.now(), o)).toBeNull();
    expect(everydayStamp('saved', Date.parse('2026-12-16T12:00:00Z'), o)?.text).toContain('13:00');
  });
});

describe('the manual path', () => {
  it('says what keeps working and how to get back in, the Link step by role', () => {
    const owner = everydayOfflineView(
      {
        home: 'Linden Lane',
        surface: 'phone',
        role: 'owner',
        savedAt: '2026-12-16T12:00:00Z',
        retryAt: null,
      },
      o,
    );
    expect(owner.title).toContain('Linden Lane');
    expect(owner.keeps).toHaveLength(2);
    expect(owner.saved).toContain('13:00');
    expect(owner.back?.steps).toHaveLength(4);
    const member = everydayOfflineView(
      { home: 'Linden Lane', surface: 'web', role: 'member', savedAt: null, retryAt: '2026-12-16T14:21:00Z' },
      o,
    );
    expect(member.back?.steps[2]).not.toBe(owner.back?.steps[2]);
    expect(member.saved).toContain('browser');
    expect(member.nextTry).toContain('15:21');
  });

  it('keeps the role and the end of the last session through failed tries, not while first connecting', () => {
    const at = (iso: string) => () => new Date(iso);
    const open = (role: HomeRole) =>
      ({
        phase: 'open',
        you: { role },
        route: 'home_network',
        api: { major: 2, minor: 18 },
        reach: null,
      }) as never;
    const closed = (since: string, why: 'unreachable' | 'removed' = 'unreachable') =>
      ({ phase: 'closed', why, since, retryAt: null }) as HomeConnectionState;
    const connecting: HomeConnectionState = { phase: 'connecting' };

    // Still connecting the first time: nothing failed, nothing to say yet.
    let away = everydayAway(EVERYDAY_AWAY_START, connecting);
    expect(away).toBe(EVERYDAY_AWAY_START);
    away = everydayAway(away, open('owner'));
    expect(away).toEqual({ open: true, role: 'owner', failed: false, endedAt: null, failedAt: null });
    expect(everydayAway(away, open('owner'))).toBe(away);

    // The session drops: the role stays, the copy is from when it ended, however often a try fails after it.
    away = everydayAway(away, connecting, at('2026-12-16T13:00:00Z'));
    expect(away).toMatchObject({
      open: false,
      role: 'owner',
      failed: false,
      endedAt: '2026-12-16T13:00:00.000Z',
    });
    away = everydayAway(away, closed('2026-12-16T13:00:05Z'), at('2026-12-16T13:00:05Z'));
    expect(away).toMatchObject({ role: 'owner', failed: true, failedAt: '2026-12-16T13:00:05Z' });
    expect(everydayAwaySavedAt(away, Date.parse('2026-12-16T09:00:00Z'))).toBe('2026-12-16T13:00:00.000Z');
    const retrying = everydayAway(away, connecting, at('2026-12-16T13:20:00Z'));
    expect(retrying).toBe(away);
    expect(everydayAway(retrying, closed('2026-12-16T13:20:15Z'), at('2026-12-16T13:20:15Z'))).toBe(away);

    // Never open on this page: a saved start's time; without one, no time (nothing was read when the try failed).
    const cold = everydayAway(EVERYDAY_AWAY_START, closed('2026-12-16T13:40:00Z'));
    expect(everydayAwaySavedAt(cold, Date.parse('2026-12-16T09:00:00Z'))).toBe(
      Date.parse('2026-12-16T09:00:00Z'),
    );
    expect(everydayAwaySavedAt(cold)).toBeNull();

    // Open again: live, failed no more; removed: nothing of the role stays.
    expect(everydayAway(away, open('owner'))).toEqual({
      open: true,
      role: 'owner',
      failed: false,
      endedAt: null,
      failedAt: null,
    });
    expect(everydayAway(away, closed('2026-12-16T13:30:00Z', 'removed'))).toMatchObject({
      role: null,
      failed: false,
    });
    expect(everydayAway(away, { phase: 'refused', refusal: { reason: 'removed' } } as never).role).toBeNull();
  });

  it('speaks of a copy only when the screen holds one, and gives it a time only when it is known', () => {
    const base = { home: 'Linden Lane', surface: 'phone' as const, role: 'owner' as const, retryAt: null };
    const none = everydayOfflineView({ ...base, savedAt: '2026-12-16T12:00:00Z', shown: false }, o);
    expect(none.saved).toContain('phone');
    expect(none.saved).not.toContain('13:00');
    const undated = everydayOfflineView({ ...base, savedAt: null, shown: true }, o);
    expect(undated.saved).toBeTruthy();
    expect(undated.saved).not.toBe(none.saved);
    expect(undated.saved).not.toMatch(/\d:\d\d/);
    expect(everydayOfflineView({ ...base, savedAt: '2026-12-16T12:00:00Z', shown: true }, o).saved).toContain(
      '13:00',
    );
    expect(
      everydayOfflineView({ ...base, surface: 'wall', savedAt: null, shown: false }, o).saved,
    ).toBeNull();
    expect(
      everydayOfflineView({ ...base, savedAt: null, shown: true }, { ...o, locale: 'nl' }).saved,
    ).not.toBe(undated.saved);
  });

  it('keeps a shared screen to what keeps working', () => {
    const wall = everydayOfflineView(
      { home: 'Linden Lane', surface: 'wall', role: null, savedAt: null, retryAt: null },
      o,
    );
    expect(wall.back).toBeNull();
    expect(wall.saved).toBeNull();
    expect(wall.keeps).toHaveLength(2);
  });
});

describe('fixing a device', () => {
  const device = { name: 'Reading lamp', maker: 'zigbee' as const, kind: 'light' as const };
  const down = { state: 'not_responding' as const, battery: null };

  it('shows nothing while the device answers', () => {
    expect(everydayRepairView({ device, health: { state: 'ok', battery: 80 }, access: ADMIN })).toBeNull();
    expect(everydayRepairView({ device, health: undefined, access: ADMIN })).toBeNull();
  });

  it('orders the checks by how the device is connected', () => {
    const zigbee = everydayRepairView({ device, health: down, access: ADMIN });
    expect(zigbee?.checks).toHaveLength(2);
    const matter = everydayRepairView({
      device: { ...device, maker: 'matter' },
      health: down,
      access: ADMIN,
    });
    expect(matter?.checks).toHaveLength(3);
    expect(matter?.again?.action.kind).toBe('matter');
    const knx = everydayRepairView({ device: { ...device, maker: 'knx' }, health: down, access: ADMIN });
    expect(knx?.again).toBeNull();
  });

  it('gives the actions to owners and admins, remote help to the owner, and words to a member', () => {
    const member = everydayRepairView({ device, health: down, access: MEMBER });
    expect(member?.again).toBeNull();
    expect(member?.replace).toBeNull();
    expect(member?.help.action).toBeNull();
    const owner = everydayRepairView({
      device,
      health: down,
      access: everydayAccess({ role: 'owner', surface: 'phone', reach: 'live' }),
    });
    expect(owner?.again?.action.kind).toBe('zigbee');
    expect(owner?.help.action).toBeTruthy();
    // Nothing for a shared screen.
    const wall = everydayAccess({ role: null, surface: 'wall', reach: 'live' });
    expect(everydayRepairView({ device, health: down, access: wall })).toBeNull();
  });

  it('speaks the last resort to the person: an admin asks the owner, the owner away waits for home', () => {
    const w = homeEverydayWords('en').repair;
    const help = (role: HomeRole, reach: 'live' | 'saved') =>
      everydayRepairView({
        device,
        health: down,
        access: everydayAccess({ role, surface: 'web', reach }),
        role,
      })?.help;
    expect(help('owner', 'live')).toEqual({ text: w.help, action: w.helpAction });
    expect(help('owner', 'saved')).toEqual({ text: w.helpLater, action: null });
    expect(help('admin', 'live')).toEqual({ text: w.helpAdmin, action: null });
    expect(help('member', 'live')).toEqual({ text: w.member, action: null });
    // Without a role it stays the safe words for anyone.
    expect(everydayRepairView({ device, health: down, access: ADMIN })?.help.text).toBe(w.member);
  });

  it('asks for a fresh battery and nothing more when the battery is low', () => {
    const low = everydayRepairView({ device, health: { state: 'battery_low', battery: 8 }, access: ADMIN });
    expect(low?.checks).toHaveLength(1);
    expect(low?.again).toBeNull();
  });

  it('adds each maker again its own way', () => {
    expect(everydayAgainOf('zigbee')).toBe('zigbee');
    expect(everydayAgainOf('hue')).toBe('hue');
    expect(everydayAgainOf('shelly')).toBe('network');
    expect(everydayAgainOf('victron')).toBeNull();
  });
});

describe('a Bluetooth Matter device with the phone first', () => {
  it('opens by itself when the device only pairs over Bluetooth or wasn’t found', () => {
    expect(everydayMatterGuideOpens('ble_only')).toBe(true);
    expect(everydayMatterGuideOpens('not_found')).toBe(true);
    expect(everydayMatterGuideOpens('wrong_passcode')).toBe(false);
    expect(everydayMatterGuideOpens(null)).toBe(false);
  });

  it('gives the steps for the phone in hand, then the network code', () => {
    const iphone = everydayMatterGuideView({ phone: 'iphone' });
    const android = everydayMatterGuideView({ phone: 'android' });
    expect(iphone.steps).toHaveLength(3);
    expect(android.steps).toHaveLength(3);
    expect(iphone.steps[0]).not.toBe(android.steps[0]);
    expect(everydayPhoneOf('Mozilla/5.0 (Linux; Android 15)')).toBe('android');
    expect(everydayPhoneOf('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)')).toBe('iphone');
  });

  it('explains the Thread border router, and points at it when the device wasn’t found', () => {
    expect(everydayMatterGuideView({ phone: 'iphone' }).thread.notFound).toBeNull();
    const nf = everydayMatterGuideView({ phone: 'iphone', problem: 'not_found' });
    expect(nf.thread.notFound).toContain('IPv6');
    expect(everydayMatterGuideView({ phone: 'android' }, 'nl').thread.title).toContain('Thread');
  });
});
