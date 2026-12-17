/**
 * Everyday Home harness (dev only, served by Vite at `/visual/everyday.html`). Draws the everyday cards of a shared Home
 * box (`features/homeBox/Everyday*.tsx`) with the app's providers, styles and router, each from its view as the shared
 * client builds it (`everydaySetupView`, `everydayNowView`, `everydayRepairView`, `everydayOfflineView`,
 * `everydayMatterGuideView`) for a given role, so every state of a new home, a device's history, its repair path, the
 * offline path and the Matter guide is on one page with controlled data. The column is Home's own (HomeSection's
 * page and body), so 320, 390 and 1440 wide draw as the pages do. Linden Lane's people are the design handoff's.
 *
 *   /visual/everyday.html?area=setup&theme=dark&lang=nl     one area: setup, member, history, repair, offline, matter
 *   /visual/everyday.html?area=journey                      a new household's own home, step by step (`FreshJourney`)
 *
 * The clock of every view is Saturday 12 December 2026, 19:42 in Amsterdam (`NOW`), as in the Home box handoff.
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import {
  type DevicePage,
  type DeviceRow,
  type HomeControlContext,
  type HomeViewOptions,
  homeRowControls,
} from '@whombat/client/home-box';
import {
  type EverydayHistory,
  type EverydayRoutine,
  type EverydayRoutines,
  type EverydaySetupInput,
  everydayAccess,
  everydayNowView,
  everydayOfflineView,
  everydayRepairView,
  everydaySetupShown,
  everydaySetupView,
  type HomeOverview,
  type HomeRole,
  homeEverydayWords,
  type MatterCommissionProblem,
} from '@whombat/client/home-box-app';
import { Fragment, type MouseEvent, type ReactNode, StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { EverydayNowCard, EverydayRepairCard } from '../src/features/homeBox/EverydayDevice';
import { EverydayMatterGuide } from '../src/features/homeBox/EverydayMatterGuide';
import { EverydayOfflineCard } from '../src/features/homeBox/EverydayOffline';
import { EverydaySetupSteps } from '../src/features/homeBox/EverydaySetup';
import addStyles from '../src/features/homeBox/HomeAddDevice.module.css';
import styles from '../src/features/homeBox/HomeSection.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'setup';
writeStoredTheme(theme);
applyTheme(theme);

/** Saturday 12 December 2026, 19:42 in Amsterdam. */
const NOW = new Date('2026-12-12T18:42:00Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const BASE = '/homebox/12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const ROOMS = ['Living room', 'Kitchen', 'Bedroom', 'Hall'];

type LastSet = NonNullable<DeviceRow['main']>['lastSet'];
type Health = NonNullable<DevicePage['health']>;

function lamp(over: Partial<DeviceRow> = {}, lastSet: LastSet = null): DeviceRow {
  return {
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
      reading: { kind: 'on', on: true },
      since: ago(14),
      compare: 'not_compared',
      writable: true,
      range: { kind: 'on' },
      lastSet,
    },
    more: [],
    compare: 'not_compared',
    ...over,
  } as DeviceRow;
}

const placed = (lastSet: LastSet = null) => lamp({ room: 'room-0', roomName: ROOMS[0] as string }, lastSet);
/** The same lamp, but only watched: this person can't switch it from here. */
const watchedOnly = (row: DeviceRow): DeviceRow =>
  row.main ? { ...row, main: { ...row.main, writable: false } } : row;

function set(state: NonNullable<LastSet>['state'], minutes: number, name = 'Mara Okafor'): LastSet {
  return {
    request: 'req-00000007',
    by: { who: 'person', name },
    at: ago(minutes),
    wanted: { kind: 'on', on: true },
    state,
  } as LastSet;
}

function overview(input: { lights: number; noRoomLights: number; rooms: number }): HomeOverview {
  return {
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
        rooms: ROOMS.slice(0, input.rooms).map((name, i) => ({
          id: `room-${i}`,
          name,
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
  } as unknown as HomeOverview;
}

const phoneWay = { ways: [{ kind: 'phone' }, { kind: 'browser' }] } as never;
const browserOnly = { ways: [{ kind: 'browser' }] } as never;
const NO_ROUTINES: EverydayRoutines = { rows: [], total: 0 };
const routines = (...rows: EverydayRoutine[]): EverydayRoutines => ({ rows, total: rows.length });
/** A routine that may set the towel rail only: about something else than the lamp. */
const RAIL_ROUTINE: EverydayRoutine = {
  rule: 'hr_rail',
  name: 'Towel rail mornings',
  on: true,
  sets: ['towel-rail.on'],
};

/** One state of a card: what it shows, for whom. */
interface Story {
  id: string;
  caption: string;
  node: ReactNode;
}

function SetupStory({
  input,
  o,
}: {
  input: Omit<EverydaySetupInput, 'locale' | 'surface'>;
  o: HomeViewOptions;
}) {
  const ctx: HomeControlContext = {
    switching: true,
    paused: input.paused,
    reachable: true,
    me: 'Mara Okafor',
  };
  const [said, setSaid] = useState<string | null>(null);
  const w = homeEverydayWords(o.locale).setup;
  return (
    <EverydaySetupSteps
      view={everydaySetupView({ ...input, surface: 'web', locale: o.locale ?? null })}
      base={BASE}
      onHide={() => {}}
      switchOf={(row) => homeRowControls(row, ctx, o)?.toggle ?? null}
      room={{ save: () => setSaid(w.room.saved), saving: false, said }}
      hideLabel={w.hide}
    />
  );
}

function access(role: HomeRole, paused = false, reach: 'live' | 'saved' = 'live') {
  return everydayAccess({ role, surface: 'web', reach, paused });
}

function setupStories(o: HomeViewOptions): Story[] {
  return [
    {
      id: 'owner-new',
      caption: 'Owner · a new home: nothing found yet',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('owner'),
            owner: true,
            you: browserOnly,
            overview: overview({ lights: 0, noRoomLights: 0, rooms: 0 }),
            devices: [],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'owner-room',
      caption: 'Owner · a lamp found, its room to choose',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('owner'),
            owner: true,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 1, rooms: 4 }),
            devices: [lamp()],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'owner-operate',
      caption: 'Owner · switched from here, waiting for the lamp',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('owner'),
            owner: true,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [placed(set('waiting', 0))],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'admin-not-confirmed',
      caption: 'Admin · the lamp didn’t confirm',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('admin'),
            owner: false,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [placed(set('not_confirmed', 2, 'Ines Rahman'))],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'admin-paused',
      caption: 'Admin · control paused',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('admin', true),
            owner: false,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [placed()],
            rules: NO_ROUTINES,
            paused: true,
          }}
        />
      ),
    },
    {
      id: 'owner-routine-off',
      caption: 'Owner · the lamp’s routine is saved but off; another routine is about the towel rail',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('owner'),
            owner: true,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [placed(set('confirmed', 5))],
            rules: routines(RAIL_ROUTINE, {
              rule: 'hr_dusk',
              name: 'Dusk',
              on: false,
              sets: ['reading-lamp.on'],
            }),
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'admin-cannot',
      caption: 'Admin · a lamp the Home box only watches',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('admin'),
            owner: false,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [watchedOnly(placed())],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
  ];
}

function memberStories(o: HomeViewOptions): Story[] {
  return [
    {
      id: 'member-new',
      caption: 'Member · a new home: an owner or admin sets it up',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('member'),
            owner: false,
            you: browserOnly,
            overview: overview({ lights: 0, noRoomLights: 0, rooms: 0 }),
            devices: [],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
    {
      id: 'member-switch',
      caption: 'Member · the lamp is in its room: switch it',
      node: (
        <SetupStory
          o={o}
          input={{
            access: access('member'),
            owner: false,
            you: phoneWay,
            overview: overview({ lights: 1, noRoomLights: 0, rooms: 4 }),
            devices: [placed()],
            rules: NO_ROUTINES,
            paused: false,
          }}
        />
      ),
    },
  ];
}

function sensorPage(health: Health | null = null): DevicePage {
  const temperature = {
    id: 'garden-weather.temperature',
    name: 'Temperature',
    reading: { kind: 'number', value: 4.6, unit: '°C' },
    since: health?.lastSeen ?? ago(6),
    compare: 'not_compared',
    writable: false,
    range: null,
    lastSet: null,
  };
  const humidity = {
    ...temperature,
    id: 'garden-weather.humidity',
    name: 'Humidity',
    reading: { kind: 'number', value: 87, unit: '%' },
  };
  return {
    device: {
      id: 'garden-weather',
      name: 'Weather station',
      room: 'garden',
      roomName: 'Garden',
      kind: 'sensor',
      maker: 'shelly',
      where: 'Shelly Plus H&T',
      main: temperature,
      more: [humidity],
      compare: 'not_compared',
      health,
    },
    values: [temperature, humidity],
    groups: [],
    source: null,
    comparison: null,
    chart: [],
    health,
  } as unknown as DevicePage;
}

const lampPage = (lastSet: LastSet, health: Health | null = null): DevicePage =>
  ({
    device: { ...placed(lastSet), health },
    values: [placed(lastSet).main],
    groups: [],
    source: { via: 'zigbee', ieee: '0x00158d0001a2b3c4', model: 'LED2101G4', sends: 'nothing' },
    comparison: null,
    chart: [],
    health,
  }) as unknown as DevicePage;

const TODAY: EverydayHistory = {
  series: [
    { value: 'garden-weather.temperature', unit: '°C', home: [1.8, 2.4, 3.9, 5.2, 4.6, null] },
    { value: 'garden-weather.humidity', unit: '%', home: [92, 90, 84, 81, 87] },
  ],
};

const quiet: Health = {
  state: 'not_responding',
  since: ago(120),
  lastSeen: ago(124),
  battery: null,
  reason: 'No reading for 2 hours',
} as Health;

function historyStories(o: HomeViewOptions): Story[] {
  return [
    {
      id: 'now-confirmed',
      caption: 'A lamp Mara switched, confirmed',
      node: (
        <EverydayNowCard view={everydayNowView({ page: lampPage(set('confirmed', 15)), reach: 'live' }, o)} />
      ),
    },
    {
      id: 'now-sensor',
      caption: 'A weather station today, never set from Whombat',
      node: (
        <EverydayNowCard view={everydayNowView({ page: sensorPage(), history: TODAY, reach: 'live' }, o)} />
      ),
    },
    {
      id: 'now-stale',
      caption: 'Home hasn’t heard from it for two hours',
      node: (
        <EverydayNowCard
          view={everydayNowView({ page: sensorPage(quiet), history: { series: [] }, reach: 'live' }, o)}
        />
      ),
    },
    {
      id: 'now-saved',
      caption: 'A saved copy while the app can’t reach the home',
      node: (
        <EverydayNowCard
          view={everydayNowView(
            { page: lampPage(set('overridden', 40)), reach: 'saved', savedAt: Date.parse(ago(10)) },
            o,
          )}
        />
      ),
    },
  ];
}

function repairStories(o: HomeViewOptions): Story[] {
  const repair = (
    role: HomeRole,
    device: { name: string; maker: DeviceRow['maker']; kind: DeviceRow['kind'] },
    health: Pick<Health, 'state' | 'battery'>,
    reach: 'live' | 'saved' = 'live',
  ) => {
    const view = everydayRepairView({ device, health, access: access(role, false, reach), role }, o.locale);
    return view ? (
      <EverydayRepairCard view={view} base={BASE} onCheckAgain={() => {}} checking={false} />
    ) : null;
  };
  const zigbeeLamp = { name: 'Reading lamp', maker: 'zigbee', kind: 'light' } as const;
  return [
    {
      id: 'repair-owner',
      caption: 'Owner · a Zigbee lamp isn’t answering',
      node: repair('owner', zigbeeLamp, { state: 'not_responding', battery: null }),
    },
    {
      id: 'repair-admin',
      caption: 'Admin · a Matter plug isn’t answering',
      node: repair(
        'admin',
        { name: 'Coffee machine plug', maker: 'matter', kind: 'power' },
        { state: 'not_responding', battery: null },
      ),
    },
    {
      id: 'repair-member',
      caption: 'Member · the same Zigbee lamp',
      node: repair('member', zigbeeLamp, { state: 'not_responding', battery: null }),
    },
    {
      id: 'repair-away',
      caption: 'Owner away · the saved copy of the same lamp',
      node: repair('owner', zigbeeLamp, { state: 'not_responding', battery: null }, 'saved'),
    },
    {
      id: 'repair-battery',
      caption: 'Owner · a sensor’s battery is low',
      node: repair(
        'owner',
        { name: 'Kitchen presence', maker: 'zigbee', kind: 'sensor' },
        { state: 'battery_low', battery: 12 },
      ),
    },
  ];
}

function offlineStories(o: HomeViewOptions): Story[] {
  const offline = (role: HomeRole, savedAt: string | null, retryAt: string | null) => (
    <EverydayOfflineCard
      view={everydayOfflineView({ home: 'Linden Lane', surface: 'web', role, savedAt, retryAt }, o)}
      onRetry={() => {}}
    />
  );
  const soon = new Date(NOW.getTime() + 90_000).toISOString();
  return [
    {
      id: 'offline-owner',
      caption: 'Owner · a copy from 25 minutes ago',
      node: offline('owner', ago(25), soon),
    },
    {
      id: 'offline-member',
      caption: 'Member · a copy from 25 minutes ago',
      node: offline('member', ago(25), null),
    },
    {
      id: 'offline-nothing',
      caption: 'Admin · nothing saved in this browser',
      node: offline('admin', null, null),
    },
  ];
}

function matterStories(o: HomeViewOptions): Story[] {
  const guide = (problem: MatterCommissionProblem | null) => (
    // As it sits in Add a Matter device's dialog: under the code form.
    <section className={styles.card}>
      <div className={addStyles.flowBody}>
        <EverydayMatterGuide locale={o.locale} problem={problem} />
      </div>
    </section>
  );
  return [
    { id: 'matter-closed', caption: 'Under the code: closed', node: guide(null) },
    { id: 'matter-ble', caption: 'The device only pairs over Bluetooth', node: guide('ble_only') },
    { id: 'matter-not-found', caption: 'The device wasn’t found', node: guide('not_found') },
  ];
}

/* A new household's own home, step by step ----------------------------------------------------------------------- */

/** How long the made-up Home box takes to save a room and for the lamp to confirm a switch. */
const SAVE_MS = 250;
const CONFIRM_MS = 400;

/** Rooms of the new home: none of Linden Lane's. */
const FRESH_ROOMS = [
  { id: 'study', name: 'Study' },
  { id: 'pantry', name: 'Pantry' },
];

function freshDevice(
  id: string,
  name: string,
  over: Partial<DeviceRow> & { writable?: boolean; lastSet?: LastSet; on?: boolean },
): DeviceRow {
  const { writable = true, lastSet = null, on = false, ...row } = over;
  return {
    id,
    name,
    room: null,
    roomName: null,
    kind: 'light',
    maker: 'hue',
    where: 'LCA006',
    main: {
      id: `${id}.on`,
      name: 'On',
      reading: { kind: 'on', on },
      since: ago(3),
      compare: 'not_compared',
      writable,
      range: { kind: 'on' },
      lastSet,
    },
    more: [],
    compare: 'not_compared',
    ...row,
  } as DeviceRow;
}

/**
 * What the Home box finds once the person looks: a lantern it only watches (already in the pantry), the lamp they can
 * switch (in no room yet) and a towel rail that is placed and confirmed its own switch. None of that may tick a step
 * about the lamp.
 */
function freshFinds(): DeviceRow[] {
  const pantry = { room: 'pantry', roomName: 'Pantry' };
  return [
    freshDevice('garden-lantern', 'Garden lantern', {
      ...pantry,
      maker: 'shelly',
      where: 'Plus 1',
      writable: false,
    }),
    freshDevice('window-lamp', 'Window lamp', {}),
    freshDevice('towel-rail', 'Towel rail', {
      ...pantry,
      kind: 'power',
      maker: 'shelly',
      where: 'Plug S',
      on: true,
      lastSet: set('confirmed', 9, 'Ines Rahman'),
    }),
  ];
}

function freshOverview(devices: readonly DeviceRow[]): HomeOverview {
  const lights = devices.filter((d) => d.kind === 'light');
  const loose = lights.filter((d) => d.room === null).length;
  return {
    mode: 'switching',
    devices: devices.length,
    values: devices.length,
    tiles: {
      lights: { on: 0, of: lights.length, rooms: 0 },
      open: { count: 0, first: null },
      using: null,
      battery: null,
      outside: null,
    },
    floors: [
      {
        id: 'ground',
        name: 'Ground floor',
        rooms: FRESH_ROOMS.map((r) => ({
          ...r,
          floor: 'ground',
          outside: false,
          temperature: null,
          facts: [],
          devices: devices.filter((d) => d.room === r.id).length,
        })),
      },
    ],
    noRoom: {
      devices: devices.filter((d) => d.room === null).length,
      kinds: loose ? [{ maker: 'hue', kind: 'light', count: loose }] : [],
    },
    compare: null,
  } as unknown as HomeOverview;
}

/**
 * A new household's first ten minutes on its own Home box, with invented equipment: the card is the page's own
 * (`EverydaySetupSteps` from `everydaySetupView`, shown while `everydaySetupShown`), and this made-up Home box answers
 * what the card asks (a room saved, a switch the lamp confirms a moment later). The buttons above the card stand in
 * for what happens elsewhere: a phone added in People, devices found, a routine saved or switched on in Automations.
 */
function FreshJourney({ o }: { o: HomeViewOptions }) {
  const [ways, setWays] = useState<{ kind: string }[]>([{ kind: 'browser' }]);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [rows, setRows] = useState<EverydayRoutine[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(
    () => () => {
      for (const t of timers.current) window.clearTimeout(t);
    },
    [],
  );
  const later = (ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  };
  const w = homeEverydayWords(o.locale).setup;
  const update = (id: string, change: (row: DeviceRow) => DeviceRow) =>
    setDevices((all) => all.map((d) => (d.id === id ? change(d) : d)));
  const input: EverydaySetupInput = {
    surface: 'web',
    access: access('owner'),
    owner: true,
    you: { ways } as never,
    overview: freshOverview(devices),
    devices,
    rules: { rows, total: rows.length },
    paused: false,
    locale: o.locale ?? null,
  };
  const ctx: HomeControlContext = { switching: true, paused: false, reachable: true, me: 'Mara Okafor' };
  // The lamp's own switch asks this home: it says it is waiting, then the lamp confirms.
  const onSwitch = (e: MouseEvent) => {
    const toggle = (e.target as HTMLElement).closest('[data-home-control="switch"]');
    const value = toggle?.getAttribute('data-home-control-value');
    if (!toggle || !value) return;
    const device = value.slice(0, value.indexOf('.'));
    const on = toggle.getAttribute('aria-checked') !== 'true';
    const lastSet = (state: NonNullable<LastSet>['state']): LastSet =>
      ({ ...set(state, 0), wanted: { kind: 'on', on } }) as LastSet;
    update(device, (d) => (d.main ? { ...d, main: { ...d.main, lastSet: lastSet('waiting') } } : d));
    later(CONFIRM_MS, () =>
      update(device, (d) =>
        d.main
          ? {
              ...d,
              main: {
                ...d.main,
                reading: { kind: 'on', on },
                since: NOW.toISOString(),
                lastSet: lastSet('confirmed'),
              },
            }
          : d,
      ),
    );
  };
  const evening = (on: boolean): EverydayRoutine => ({
    rule: 'hr_evening',
    name: 'Evening window',
    on,
    sets: ['window-lamp.on'],
  });
  const steps: { id: string; label: string; run: () => void; ready: boolean }[] = [
    {
      id: 'phone',
      label: 'Add the phone in People',
      run: () => setWays((all) => [...all, { kind: 'phone' }]),
      ready: !ways.some((way) => way.kind === 'phone'),
    },
    {
      id: 'find',
      label: 'The Home box finds three devices',
      run: () => setDevices(freshFinds()),
      ready: !devices.length,
    },
    {
      id: 'rail-routine',
      label: 'Save “Towel rail mornings”, on',
      run: () => setRows((all) => [...all, RAIL_ROUTINE]),
      ready: devices.length > 0 && !rows.some((r) => r.rule === RAIL_ROUTINE.rule),
    },
    {
      id: 'lamp-routine',
      label: 'Save “Evening window” for the window lamp, off',
      run: () => setRows((all) => [...all, evening(false)]),
      ready: devices.length > 0 && !rows.some((r) => r.rule === 'hr_evening'),
    },
    {
      id: 'routine-on',
      label: 'Switch “Evening window” on',
      run: () => setRows((all) => all.map((r) => (r.rule === 'hr_evening' ? evening(true) : r))),
      ready: rows.some((r) => r.rule === 'hr_evening' && !r.on),
    },
  ];
  const shown = everydaySetupShown(input);
  return (
    <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
      <div data-harness-caption="" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {steps.map((step) => (
          <button
            key={step.id}
            type="button"
            data-journey={step.id}
            disabled={!step.ready}
            onClick={step.run}
            style={{ font: '500 11px var(--font-mono)' }}
          >
            {step.label}
          </button>
        ))}
      </div>
      {shown ? (
        // The clicks it hears are the lamp switch's own (a button, so a key press is a click too).
        <div onClickCapture={onSwitch}>
          <EverydaySetupSteps
            view={everydaySetupView(input)}
            base={BASE}
            onHide={() => {}}
            switchOf={(row) => homeRowControls(row, ctx, o)?.toggle ?? null}
            room={{
              saving,
              said,
              save: (device, room) => {
                setSaid(null);
                setSaving(true);
                later(SAVE_MS, () => {
                  const name = FRESH_ROOMS.find((r) => r.id === room)?.name ?? null;
                  update(device, (d) => ({ ...d, room, roomName: name }));
                  setSaving(false);
                  setSaid(w.room.saved);
                });
              },
            }}
            hideLabel={w.hide}
          />
        </div>
      ) : (
        <p data-harness-caption="" data-journey-left="" style={{ font: '500 11px var(--font-mono)' }}>
          The steps left: the window lamp is in a room and its routine is on.
        </p>
      )}
    </div>
  );
}

function journeyStories(o: HomeViewOptions): Story[] {
  return [
    {
      id: 'fresh',
      caption: 'Owner · a new home with its own equipment, from nothing to a routine',
      node: <FreshJourney o={o} />,
    },
  ];
}

const AREAS: Record<string, (o: HomeViewOptions) => Story[]> = {
  setup: setupStories,
  journey: journeyStories,
  member: memberStories,
  history: historyStories,
  repair: repairStories,
  offline: offlineStories,
  matter: matterStories,
};

function Gallery() {
  const { tag } = useWebI18n();
  const o: HomeViewOptions = { locale: tag, timeZone: 'Europe/Amsterdam', now: NOW };
  const stories = (AREAS[area] ?? setupStories)(o);
  return (
    <div className={styles.scroll} data-everyday-area={area}>
      <div className={styles.page}>
        <div className={styles.body}>
          {stories.map((s) => (
            <Fragment key={s.id}>
              <p
                data-harness-caption=""
                style={{ margin: '8px 0 -8px', color: 'var(--mut)', font: '500 11px var(--font-mono)' }}
              >
                {s.caption}
              </p>
              <div data-everyday-story={s.id} style={{ display: 'grid', minWidth: 0 }}>
                {s.node}
              </div>
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Gallery }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      notFoundMode: 'root',
    }),
  );
  return (
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
