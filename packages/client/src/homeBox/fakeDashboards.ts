/**
 * Dashboards on a made-up Home box (Home API 2.14), for fixture mode, the phone's demo and tests: the household's
 * shared “Family” dashboard and a few more over the made-up home's own values, each person's start dashboard, saving
 * with revisions, and Bring in from a Home Assistant whose dashboards are made up here. It reads the home through its
 * own calls (`overview`, `devices`, `device`) and the scenes through the automations' fake, so a dashboard shows what
 * the home reads now. Like a Home box at 2.15 it answers `dashboard` one page at a time; `wholeDashboards` makes it
 * answer as 2.14 did, every page at once.
 */
import type { DevicePage, DeviceRow, Overview, Value } from '@whombat/home-api';
import {
  DASHBOARD_LIGHTS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX,
  type Dashboard,
  type DashboardInput,
  type DashboardLight,
  type DashboardMissing,
  type DashboardPage,
  DashboardRef,
  type DashboardRoom,
  type DashboardScene,
  type DashboardSection,
  type DashboardSummary,
  DashboardsBringInInput,
  type DashboardsBringInOutput,
  DashboardsSaveInput,
  DashboardsStartSetInput,
  type DashboardValue,
  type DashboardView,
  DashboardViewInput,
  dashboardPageRefs,
  dashboardRefs,
  deviceOfValue,
  type HaDashboard,
  HOME_DASHBOARDS_MAX,
  type HomeError,
  type SceneRow,
} from '@whombat/home-api/v2';

export type FakeDashboardsAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeDashboardsCaller {
  person: string;
  role: 'owner' | 'admin' | 'member';
}

export interface FakeHomeDashboards {
  /** One of the dashboards' calls; undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: FakeDashboardsCaller,
  ): Promise<FakeDashboardsAnswer> | undefined;
  /** Saves a dashboard the AI move suggested and a person accepted: shared, made by Home's AI, theirs as maker. */
  saveFromAi(input: DashboardInput, who: FakeDashboardsCaller): Promise<Dashboard>;
}

export interface FakeHomeDashboardsOptions {
  /** One of the made-up home's own calls (its 1.2 shapes). */
  home: (call: string, input: Record<string, unknown>) => Promise<FakeDashboardsAnswer>;
  /** The scenes the Home box keeps. */
  scenes: () => Promise<readonly SceneRow[]>;
  now: () => Date;
  /** The household's owner and admin, who made the shared dashboards. */
  owner: string;
  admin: string;
  /** Something changed for everyone (`dashboards`), or a person's own start (`people`, theirs only). */
  changed?: (what: 'dashboards' | 'people', person: string | null) => void;
  /**
   * `family`: the owner and the member start on “Family” and the admin on “Overview”, as the design has it. Without it
   * nobody has a start dashboard and Home opens as before.
   */
  starts?: 'none' | 'family';
  /** Answer `dashboard` whole, every page at once, as a Home box below 2.15 does. */
  wholeDashboards?: boolean;
}

const CALLS = new Set([
  'dashboards',
  'dashboard',
  'dashboards.save',
  'dashboards.delete',
  'dashboards.start.set',
  'ha.dashboards',
  'dashboards.bringIn',
]);

export const FAKE_DASHBOARD_IDS = {
  family: 'hb_familyaaaaaaaaaa',
  overview: 'hb_overviewaaaaaaaa',
  garden: 'hb_gardenaaaaaaaaaa',
  kitchenWall: 'hb_kitchenwallaaaaa',
  evening: 'hb_myeveningaaaaaaa',
} as const;

/** A scene by its name in the made-up home; turned into its id when a dashboard is first read. */
const scene = (name: string) => `scene:${name}`;

type Seed = Omit<Dashboard, 'maker' | 'changed'> & { maker: 'owner' | 'admin'; hoursAgo: number };

function seeds(): Seed[] {
  const home: DashboardPage = {
    key: 'home',
    title: 'Home',
    icon: 'home',
    accent: 'blue',
    room: null,
    bar: true,
    sections: [
      { kind: 'greeting', temperature: 'garden-weather.temperature', mode: true },
      {
        kind: 'chips',
        chips: [
          { kind: 'lights_on', page: 'lights' },
          { kind: 'value', value: 'victron-gx.sun', label: 'Sun', page: 'energy' },
          { kind: 'value', value: 'victron-gx.battery', label: 'Battery', page: 'energy' },
        ],
      },
      { kind: 'people', title: 'Who’s home' },
      {
        kind: 'rooms',
        title: 'Rooms',
        style: 'tiles',
        rooms: [
          {
            room: 'kitchen',
            page: 'kitchen',
            temperature: 'kitchen-thermostat.temperature',
            humidity: 'kitchen-presence.humidity',
          },
          { room: 'living-room', page: 'living-room', temperature: 'living-thermostat.temperature' },
          {
            room: 'bathroom',
            temperature: 'bathroom-thermostat.temperature',
            status: 'bathroom-window.open',
          },
          { room: 'bedroom' },
          { room: 'study', status: 'study-workstation.power' },
          { room: 'utility-room', status: 'utility-room-heat-pump.power' },
          { room: 'garage', status: 'car-charger.state', page: 'charger' },
          {
            room: 'garden',
            temperature: 'garden-weather.temperature',
            humidity: 'garden-weather.humidity',
            status: 'garden-gate.open',
          },
        ],
      },
    ],
  };
  const lights: DashboardPage = {
    key: 'lights',
    title: 'Lights',
    icon: 'light',
    accent: 'amber',
    room: null,
    bar: true,
    sections: [{ kind: 'all_lights' }],
  };
  const energy: DashboardPage = {
    key: 'energy',
    title: 'Energy',
    subtitle: 'Sun, battery and the house',
    icon: 'bolt',
    accent: 'green',
    room: null,
    bar: true,
    sections: [
      { kind: 'energy' },
      {
        kind: 'readings',
        title: 'Today',
        items: [
          { value: 'victron-gx.sun', label: 'Sun', chart: true },
          { value: 'victron-gx.using', label: 'House', chart: true },
          { value: 'victron-gx.battery', label: 'Battery', chart: true },
        ],
      },
    ],
  };
  const charger: DashboardPage = {
    key: 'charger',
    title: 'Charger',
    icon: 'charger',
    accent: 'cyan',
    room: null,
    bar: true,
    sections: [
      { kind: 'charger' },
      { kind: 'note', text: 'The car charges from the sun first, then from the grid after 23:00.' },
    ],
  };
  const kitchen: DashboardPage = {
    key: 'kitchen',
    title: 'Kitchen',
    icon: 'kitchen',
    accent: 'amber',
    room: 'kitchen',
    bar: false,
    sections: [
      {
        kind: 'readings',
        title: 'Readings',
        items: [
          { value: 'kitchen-thermostat.temperature', chart: true },
          { value: 'kitchen-presence.humidity', chart: true },
          { value: 'kitchen-dishwasher.power', label: 'Dishwasher', chart: true },
        ],
      },
      { kind: 'scenes', title: 'Quick', scenes: [scene('Dinner'), scene('Cooking'), scene('Breakfast')] },
      {
        kind: 'lights',
        title: 'Lights',
        lights: [
          'kitchen-ceiling.on',
          'kitchen-island.on',
          'kitchen-cupboards.on',
          'kitchen-dining-table.on',
        ],
        all: true,
      },
      { kind: 'blinds', title: 'Blinds', blinds: ['kitchen-blind.position'] },
      {
        kind: 'climate',
        title: 'Climate',
        temperature: 'kitchen-thermostat.temperature',
        setpoint: 'kitchen-thermostat.set-to',
        humidity: 'kitchen-presence.humidity',
        mode: 'kitchen-thermostat.mode',
      },
    ],
  };
  const living: DashboardPage = {
    key: 'living-room',
    title: 'Living room',
    icon: 'sofa',
    accent: 'violet',
    room: 'living-room',
    bar: false,
    sections: [
      { kind: 'scenes', title: 'Quick', scenes: [scene('Movie'), scene('Reading')] },
      { kind: 'lights', title: 'Lights', lights: ['living-reading-lamp.on'], all: false },
      { kind: 'blinds', title: 'Blinds', blinds: ['living-blind.position'] },
      {
        kind: 'climate',
        title: 'Climate',
        temperature: 'living-thermostat.temperature',
        setpoint: 'living-thermostat.set-to',
      },
    ],
  };
  return [
    {
      id: FAKE_DASHBOARD_IDS.family,
      name: 'Family',
      shared: true,
      maker: 'owner',
      madeBy: 'person',
      revision: 3,
      hoursAgo: 20,
      pages: [home, lights, energy, charger, kitchen, living],
    },
    {
      id: FAKE_DASHBOARD_IDS.overview,
      name: 'Overview',
      shared: true,
      maker: 'admin',
      madeBy: 'bring_in',
      revision: 1,
      hoursAgo: 9 * 24,
      pages: [
        {
          key: 'overview',
          title: 'Overview',
          icon: 'home',
          accent: 'neutral',
          room: null,
          bar: true,
          sections: [
            {
              kind: 'rooms',
              style: 'rows',
              rooms: [{ room: 'kitchen' }, { room: 'living-room' }, { room: 'bedroom' }, { room: 'study' }],
            },
            {
              kind: 'switches',
              title: 'Outside',
              items: [{ value: 'garden-gate.open', label: 'Gate' }, { value: 'bathroom-window.open' }],
            },
          ],
        },
        {
          key: 'climate',
          title: 'Climate',
          icon: 'thermometer',
          accent: 'cyan',
          room: null,
          bar: true,
          sections: [
            {
              kind: 'climate',
              title: 'Kitchen',
              temperature: 'kitchen-thermostat.temperature',
              setpoint: 'kitchen-thermostat.set-to',
            },
            {
              kind: 'climate',
              title: 'Bathroom',
              temperature: 'bathroom-thermostat.temperature',
              setpoint: 'bathroom-thermostat.set-to',
            },
          ],
        },
      ],
    },
    {
      id: FAKE_DASHBOARD_IDS.garden,
      name: 'Garden and barn',
      shared: true,
      maker: 'owner',
      madeBy: 'ai',
      revision: 1,
      hoursAgo: 2 * 24,
      pages: [
        {
          key: 'garden',
          title: 'Garden',
          icon: 'garden',
          accent: 'green',
          room: 'garden',
          bar: false,
          sections: [
            {
              kind: 'readings',
              items: [
                { value: 'garden-weather.temperature', chart: true },
                { value: 'garden-weather.humidity', chart: false },
              ],
            },
            { kind: 'switches', items: [{ value: 'garden-gate.open', label: 'Gate' }] },
          ],
        },
      ],
    },
    {
      id: FAKE_DASHBOARD_IDS.kitchenWall,
      name: 'Kitchen wall',
      shared: true,
      maker: 'owner',
      madeBy: 'person',
      revision: 2,
      hoursAgo: 5 * 24,
      pages: [kitchen, { ...lights, bar: false }],
    },
    {
      id: FAKE_DASHBOARD_IDS.evening,
      name: 'My evening',
      shared: false,
      maker: 'owner',
      madeBy: 'person',
      revision: 1,
      hoursAgo: 30,
      pages: [
        {
          key: 'evening',
          title: 'Evening',
          icon: 'moon',
          accent: 'violet',
          room: null,
          bar: false,
          sections: [
            { kind: 'scenes', scenes: [scene('Movie'), scene('Reading'), scene('Night')] },
            { kind: 'lights', lights: ['living-reading-lamp.on', 'bedroom-lamp.on'], all: false },
          ],
        },
      ],
    },
  ];
}

/** Home Assistant's dashboards, made up: what Bring in offers. */
const HA_DASHBOARDS = [
  { path: 'lovelace', title: 'Overview', views: 6, cards: 48, customCards: 0, broughtDaysAgo: 9 },
  { path: 'dashboard-wall', title: 'Wall tablet', views: 3, cards: 31, customCards: 5, broughtDaysAgo: null },
  { path: 'dashboard-energy', title: 'Energy', views: 2, cards: 9, customCards: 0, broughtDaysAgo: null },
  { path: 'map', title: 'Map', views: 1, cards: 1, customCards: 0, broughtDaysAgo: null },
] as const;

/** What Bring in leaves out of the wall tablet's dashboard: made-up card and entity names. */
const NOT_COPIED: DashboardsBringInOutput['notCopied'] = [
  { what: 'custom:weather-radar-card', why: 'custom_card' },
  { what: 'custom:mushroom-chips-card', why: 'custom_card' },
  { what: 'custom:button-card', why: 'custom_card' },
  { what: 'custom:mini-graph-card', why: 'custom_card' },
  { what: 'custom:clock-weather-card', why: 'custom_card' },
  { what: 'camera.front_door', why: 'no_home_value' },
  { what: 'picture-elements', why: 'unsupported_card' },
];

export function createFakeHomeDashboards(options: FakeHomeDashboardsOptions): FakeHomeDashboards {
  const at = (hoursAgo: number) => new Date(options.now().getTime() - hoursAgo * 3_600_000).toISOString();
  const makerOf = (m: 'owner' | 'admin') => (m === 'owner' ? options.owner : options.admin);
  let kept: Dashboard[] | null = null;
  const starts = new Map<string, string | null>();
  const broughtIn = new Map<string, string>();
  for (const d of HA_DASHBOARDS)
    if (d.broughtDaysAgo !== null) broughtIn.set(d.path, at(d.broughtDaysAgo * 24));
  let ids = 0;

  const read = async <T>(call: string, input: Record<string, unknown> = {}): Promise<T | HomeError> => {
    const out = await options.home(call, input);
    return out.ok ? (out.output as T) : out.error;
  };
  const failed = (x: unknown): x is HomeError =>
    typeof x === 'object' && x !== null && 'code' in x && typeof (x as { code: unknown }).code === 'string';

  /** The seeds with their scenes named by id, made once. */
  const dashboards = async (): Promise<Dashboard[]> => {
    if (kept) return kept;
    const scenes = await options.scenes();
    const byName = new Map(scenes.map((s) => [s.name, s.scene]));
    const sceneIds = (list: readonly string[]) =>
      list.flatMap((s) => {
        const id = byName.get(s.slice('scene:'.length));
        return id ? [id] : [];
      });
    kept = seeds().map(({ hoursAgo, maker, ...d }) => ({
      ...d,
      maker: makerOf(maker),
      changed: at(hoursAgo),
      pages: d.pages.map((p) => ({
        ...p,
        sections: p.sections.flatMap((s): DashboardSection[] => {
          if (s.kind !== 'scenes') return [s];
          const ids = sceneIds(s.scenes);
          return ids.length > 0 ? [{ ...s, scenes: ids }] : [];
        }),
      })),
    })) as Dashboard[];
    if (options.starts === 'family') {
      starts.set(options.owner, FAKE_DASHBOARD_IDS.family);
      starts.set(options.admin, FAKE_DASHBOARD_IDS.overview);
    }
    return kept;
  };

  const sees = (d: Dashboard, who: FakeDashboardsCaller) => d.shared || d.maker === who.person;
  const mayChange = (d: Dashboard, who: FakeDashboardsCaller) =>
    d.shared ? who.role !== 'member' : d.maker === who.person;
  /** The member's start, when the design's starts are on: the shared “Family” too. */
  const startOf = (who: FakeDashboardsCaller): string | null => {
    if (starts.has(who.person)) return starts.get(who.person) ?? null;
    return options.starts === 'family' && who.role === 'member' ? FAKE_DASHBOARD_IDS.family : null;
  };

  const summary = (d: Dashboard, who: FakeDashboardsCaller): DashboardSummary => ({
    id: d.id,
    name: d.name,
    shared: d.shared,
    maker: d.maker,
    mine: d.maker === who.person,
    madeBy: d.madeBy,
    pages: d.pages.length,
    changed: d.changed,
  });

  /* Reading the home ---------------------------------------------------------------------------------------------- */

  const allDevices = async (): Promise<DeviceRow[]> => {
    const rows: DeviceRow[] = [];
    let after: string | undefined;
    for (let page = 0; page < 8; page++) {
      const out = await read<{ rows: DeviceRow[]; next: string | null }>('devices', {
        limit: 200,
        ...(after ? { after } : {}),
      });
      if (failed(out)) return rows;
      rows.push(...out.rows);
      if (!out.next) break;
      after = out.next;
    }
    return rows;
  };

  /** Each device page once per answer. */
  const pagesOf = () => {
    const seen = new Map<string, Promise<DevicePage | null>>();
    return (device: string) => {
      let page = seen.get(device);
      if (!page) {
        page = read<DevicePage>('device', { device }).then((p) => (failed(p) ? null : p));
        seen.set(device, page);
      }
      return page;
    };
  };

  const valueRow = (page: DevicePage, value: Value): DashboardValue => {
    const word = value.id.slice(page.device.id.length + 1);
    return {
      value: value.id,
      deviceName: page.device.name,
      name: value.name,
      deviceKind: page.device.kind,
      room: page.device.room,
      reading: value.reading,
      control: value.writable && value.range ? { word, range: value.range } : null,
    };
  };

  const switchOf = (values: readonly Value[], device: string) =>
    values.find((v) => v.id === `${device}.on`) ?? null;
  const levelOf = (values: readonly Value[], device: string) =>
    values.find((v) => v.id === `${device}.level`) ?? null;
  const lightOn = (values: readonly Value[], device: string) => {
    const sw = switchOf(values, device);
    if (sw?.reading?.kind === 'on') return sw.reading.on;
    const level = levelOf(values, device);
    return level?.reading?.kind === 'number' ? level.reading.value > 0 : false;
  };

  /** The dashboard with what it names resolved: every page, or from 2.15 the page `key` (the first without one). */
  const view = async (d: Dashboard, who: FakeDashboardsCaller, key?: string): Promise<DashboardView> => {
    const page = options.wholeDashboards ? null : (d.pages.find((p) => p.key === key) ?? d.pages[0]);
    const shown = page ? [page] : d.pages;
    const refs = page ? dashboardPageRefs(d.pages, page.key) : dashboardRefs(d.pages);
    const devicePage = pagesOf();
    const values: DashboardValue[] = [];
    const missing: DashboardMissing[] = [];
    const listed = new Set<string>();
    const add = (page: DevicePage, v: Value) => {
      if (listed.has(v.id)) return;
      listed.add(v.id);
      values.push(valueRow(page, v));
    };
    const lightValues = new Set(
      shown.flatMap((p) => p.sections.flatMap((s) => (s.kind === 'lights' ? s.lights : []))),
    );
    const blindValues = new Set(
      shown.flatMap((p) => p.sections.flatMap((s) => (s.kind === 'blinds' ? s.blinds : []))),
    );
    for (const id of refs.values) {
      const page = await devicePage(deviceOfValue(id));
      const v = page?.values.find((x) => x.id === id);
      if (!page || !v) {
        missing.push({ kind: 'value', value: id });
        continue;
      }
      add(page, v);
      // A light's switch brings its dimmer and the other way round.
      if (lightValues.has(id)) {
        const partner = id.endsWith('.on')
          ? levelOf(page.values, page.device.id)
          : switchOf(page.values, page.device.id);
        if (partner) add(page, partner);
      }
      // A blind brings its Stop where its device has one.
      if (blindValues.has(id)) {
        const stop = page.values.find(
          (x) => x.writable && x.range?.kind === 'state' && x.range.states.includes('stop'),
        );
        if (stop) add(page, stop);
      }
    }

    // Rooms, with their lights now.
    const overview = await read<Overview>('overview');
    const devices = await allDevices();
    const lightRows = devices.filter((row) => row.kind === 'light');
    const lightsIn = (room: string) => lightRows.filter((row) => row.room === room);
    const rowValues = (row: DeviceRow) => [row.main, ...row.more].filter((v): v is Value => v !== null);
    const rooms: DashboardRoom[] = [];
    const roomIds = new Set<string>();
    for (const id of refs.rooms) {
      const floor = failed(overview)
        ? undefined
        : overview.floors.find((f) => f.rooms.some((r) => r.id === id));
      const room = floor?.rooms.find((r) => r.id === id);
      if (!floor || !room) {
        missing.push({ kind: 'room', room: id });
        continue;
      }
      roomIds.add(id);
      const own = lightsIn(id);
      rooms.push({
        room: id,
        name: room.name,
        floor: floor.name,
        lightsOn: own.filter((row) => lightOn(rowValues(row), row.id)).length,
        lightsTotal: own.length,
      });
    }

    // Lights: those it names, those of its rooms and, with All lights, every light of the home; on first.
    const everyLight = shown.some((p) => p.sections.some((s) => s.kind === 'all_lights'));
    const namedDevices = new Set([...lightValues].map(deviceOfValue));
    const lights: DashboardLight[] = lightRows
      .filter((row) => everyLight || namedDevices.has(row.id) || (row.room !== null && roomIds.has(row.room)))
      .map((row) => ({
        value: switchOf(rowValues(row), row.id)?.id ?? `${row.id}.on`,
        name: row.name,
        room: row.room,
        on: lightOn(rowValues(row), row.id),
      }))
      .sort((a, b) => Number(b.on) - Number(a.on))
      .slice(0, page ? DASHBOARD_PAGE_LIGHTS_MAX : DASHBOARD_LIGHTS_MAX);

    const allScenes = await options.scenes();
    const scenes: DashboardScene[] = [];
    for (const id of refs.scenes) {
      const s = allScenes.find((x) => x.scene === id);
      if (s) scenes.push({ scene: s.scene, name: s.name, room: s.room });
      else missing.push({ kind: 'scene', scene: id });
    }
    return {
      dashboard: d,
      mine: d.maker === who.person,
      ...(page ? { page: page.key } : {}),
      values,
      rooms,
      lights,
      scenes,
      missing,
    };
  };

  /** Every value, room and scene a dashboard names is the home's: else `not_found`. */
  const unknown = async (input: DashboardInput): Promise<HomeError | null> => {
    const refs = dashboardRefs(input.pages);
    const devicePage = pagesOf();
    for (const id of refs.values) {
      const page = await devicePage(deviceOfValue(id));
      if (!page?.values.some((v) => v.id === id)) return { code: 'not_found', what: 'value' };
    }
    const overview = await read<Overview>('overview');
    const known = new Set(failed(overview) ? [] : overview.floors.flatMap((f) => f.rooms.map((r) => r.id)));
    if (refs.rooms.some((r) => !known.has(r))) return { code: 'not_found', what: 'room' };
    const scenes = await options.scenes();
    if (refs.scenes.some((s) => !scenes.some((x) => x.scene === s)))
      return { code: 'not_found', what: 'scene' };
    return null;
  };

  /** A new dashboard's id: `hb_` and sixteen letters of base 32. */
  const nextId = () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz234567';
    let n = ++ids;
    let tail = '';
    for (let i = 0; i < 4; i++) {
      tail = letters[n % 32] + tail;
      n = Math.floor(n / 32);
    }
    return `hb_newdashboard${tail}`;
  };

  const store = (
    input: DashboardInput,
    who: FakeDashboardsCaller,
    madeBy: Dashboard['madeBy'],
  ): Dashboard => {
    const list = kept ?? [];
    const before = input.id ? list.find((d) => d.id === input.id) : undefined;
    const saved: Dashboard = {
      id: before?.id ?? nextId(),
      name: input.name,
      shared: input.shared,
      maker: before?.maker ?? who.person,
      madeBy: before?.madeBy ?? madeBy,
      revision: (before?.revision ?? 0) + 1,
      changed: options.now().toISOString(),
      pages: input.pages,
    };
    kept = before ? list.map((d) => (d.id === saved.id ? saved : d)) : [...list, saved];
    options.changed?.('dashboards', null);
    return saved;
  };

  const answer = async (
    call: string,
    input: Record<string, unknown>,
    who: FakeDashboardsCaller,
  ): Promise<FakeDashboardsAnswer> => {
    const list = await dashboards();
    const refuse = (error: HomeError): FakeDashboardsAnswer => ({ ok: false, error });
    const admin = who.role !== 'member';
    switch (call) {
      case 'dashboards': {
        const mine = list.filter((d) => sees(d, who));
        mine.sort((a, b) => Number(b.shared) - Number(a.shared) || a.name.localeCompare(b.name));
        const start = startOf(who);
        return {
          ok: true,
          output: {
            dashboards: mine.map((d) => summary(d, who)),
            start: start && mine.some((d) => d.id === start) ? start : null,
          },
        };
      }
      case 'dashboard': {
        const ref = DashboardViewInput.safeParse(input);
        if (!ref.success)
          return refuse({
            code: 'invalid_input',
            paths: ref.error.issues.map((i) => i.path.join('.') || 'id'),
          });
        if (options.wholeDashboards && ref.data.page !== undefined)
          return refuse({ code: 'invalid_input', paths: ['page'] });
        const d = list.find((x) => x.id === ref.data.id);
        if (!d || !sees(d, who)) return refuse({ code: 'not_found', what: 'dashboard' });
        return { ok: true, output: await view(d, who, ref.data.page) };
      }
      case 'dashboards.save': {
        const parsed = DashboardsSaveInput.safeParse(input);
        if (!parsed.success)
          return refuse({
            code: 'invalid_input',
            paths: parsed.error.issues.map((i) => i.path.join('.') || 'dashboard'),
          });
        const { dashboard, revision } = parsed.data;
        const before = dashboard.id ? list.find((d) => d.id === dashboard.id) : undefined;
        if (dashboard.id && (!before || !sees(before, who)))
          return refuse({ code: 'not_found', what: 'dashboard' });
        if ((dashboard.shared || before?.shared) && !admin)
          return refuse({ code: 'not_allowed', need: 'admin' });
        if (before && !mayChange(before, who)) return refuse({ code: 'not_allowed', need: 'admin' });
        if (before && revision !== undefined && revision !== before.revision)
          return refuse({ code: 'conflict', what: 'dashboard', revision: before.revision });
        if (!before && list.length >= HOME_DASHBOARDS_MAX)
          return refuse({ code: 'full', what: 'dashboards' });
        const gone = await unknown(dashboard);
        if (gone) return refuse(gone);
        return { ok: true, output: store(dashboard, who, 'person') };
      }
      case 'dashboards.delete': {
        const ref = DashboardRef.safeParse(input);
        if (!ref.success) return refuse({ code: 'invalid_input', paths: ['id'] });
        const d = list.find((x) => x.id === ref.data.id);
        if (!d || !sees(d, who)) return refuse({ code: 'not_found', what: 'dashboard' });
        if (!mayChange(d, who)) return refuse({ code: 'not_allowed', need: 'admin' });
        kept = list.filter((x) => x.id !== d.id);
        for (const [person, start] of starts) if (start === d.id) starts.set(person, null);
        options.changed?.('dashboards', null);
        return { ok: true, output: { deleted: true } };
      }
      case 'dashboards.start.set': {
        const parsed = DashboardsStartSetInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['id'] });
        const id = parsed.data.id;
        if (id !== null && !list.some((d) => d.id === id && sees(d, who)))
          return refuse({ code: 'not_found', what: 'dashboard' });
        starts.set(who.person, id);
        options.changed?.('people', who.person);
        return { ok: true, output: { start: id } };
      }
      case 'ha.dashboards': {
        if (!admin) return refuse({ code: 'not_allowed', need: 'admin' });
        const out: HaDashboard[] = HA_DASHBOARDS.map((d) => ({
          path: d.path,
          title: d.title,
          views: d.views,
          cards: d.cards,
          customCards: d.customCards,
          broughtIn: broughtIn.get(d.path) ?? null,
        }));
        return { ok: true, output: { dashboards: out } };
      }
      default: {
        if (!admin) return refuse({ code: 'not_allowed', need: 'admin' });
        const parsed = DashboardsBringInInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['dashboard'] });
        const ha = HA_DASHBOARDS.find((d) => d.path === parsed.data.dashboard);
        if (!ha) return refuse({ code: 'not_found', what: 'dashboard' });
        if (list.length >= HOME_DASHBOARDS_MAX) return refuse({ code: 'full', what: 'dashboards' });
        const pages = bringInPages(ha.path);
        const saved = store(
          { name: parsed.data.name ?? ha.title, shared: parsed.data.shared, pages },
          who,
          'bring_in',
        );
        broughtIn.set(ha.path, saved.changed);
        const notCopied = ha.customCards > 0 ? NOT_COPIED : [];
        return { ok: true, output: { dashboard: saved, notCopied } };
      }
    }
  };

  return {
    answer(call, input, who) {
      if (!CALLS.has(call)) return undefined;
      return answer(call, input, who);
    },
    async saveFromAi(input, who) {
      await dashboards();
      return store({ name: input.name, shared: input.shared, pages: input.pages }, who, 'ai');
    },
  };
}

/** What a made-up Home Assistant dashboard translates to: the same few pages for each, over the made-up home. */
function bringInPages(path: string): DashboardPage[] {
  const first: DashboardPage = {
    key: 'home',
    title: 'Home',
    icon: 'home',
    accent: 'blue',
    room: null,
    bar: true,
    sections: [
      { kind: 'greeting', temperature: 'garden-weather.temperature', mode: false },
      {
        kind: 'lights',
        title: 'Lights',
        lights: ['kitchen-ceiling.on', 'living-reading-lamp.on', 'bedroom-lamp.on'],
        all: true,
      },
      { kind: 'switches', items: [{ value: 'garden-gate.open' }, { value: 'bathroom-window.open' }] },
    ],
  };
  if (path === 'dashboard-energy') return [{ ...first, sections: [{ kind: 'energy' }, { kind: 'charger' }] }];
  return [
    first,
    {
      key: 'climate',
      title: 'Climate',
      icon: 'thermometer',
      accent: 'cyan',
      room: null,
      bar: true,
      sections: [
        {
          kind: 'climate',
          temperature: 'living-thermostat.temperature',
          setpoint: 'living-thermostat.set-to',
        },
      ],
    },
    {
      key: 'blinds',
      title: 'Blinds',
      icon: 'blinds',
      accent: 'violet',
      room: null,
      bar: true,
      sections: [{ kind: 'blinds', blinds: ['kitchen-blind.position', 'living-blind.position'] }],
    },
  ];
}
