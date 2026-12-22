/**
 * Dashboards on a made-up Home box (Home API 2.14 to 2.16), for fixture mode, the phone's demo and tests: the
 * household's shared “Family” dashboard and a few more over the made-up home's own values, each person's start
 * dashboard, saving with revisions, and Bring in from a Home Assistant whose dashboards are made up here. It reads the
 * home through its own calls (`overview`, `devices`, `device`) and the scenes through the automations' fake, so a
 * dashboard shows what the home reads now. Like a Home box at 2.16 it answers `dashboard` one page at a time, a page's
 * named lights as rows with their level, and keeps 16 shared dashboards and 8 of each person's own; `minor` makes it
 * answer as an older Home box did (15: lights by their values, 16 dashboards in all; 14: every page at once). From
 * 2.22 it says which of Home Assistant's dashboards people opened first (the owner the wall tablet's, the admin and
 * Home Assistant itself the default one) and Bring in can make a copy someone's start (`startFor`).
 */
import type { DevicePage, DeviceRow, Overview, Value } from '@whombat/home-api';
import {
  answerForMinor,
  DASHBOARD_LIGHTS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX_2_15,
  type Dashboard,
  type DashboardFloor,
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
  dashboardFitsBefore216,
  dashboardNeedsLayout,
  dashboardNeedsWidgets,
  dashboardPageRefs,
  dashboardPagesBefore216,
  dashboardRefs,
  deviceOfValue,
  type HaDashboard,
  HOME_API,
  HOME_DASHBOARD_LAYOUT_MINOR,
  HOME_DASHBOARD_LIGHTS_MINOR,
  HOME_DASHBOARD_PAGES_MINOR,
  HOME_DASHBOARD_WIDGETS_MINOR,
  HOME_DASHBOARDS_MAX,
  HOME_MOVE_IN_MINOR,
  HOME_PERSONAL_DASHBOARDS_MAX,
  HOME_PERSONAL_DASHBOARDS_MINOR,
  type HomeCallName,
  type HomeCallOutput,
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
  /**
   * Saves a dashboard the AI move suggested and a person accepted: shared, made by Home's AI, theirs as maker. Null
   * when the Home box keeps as many shared dashboards as it may.
   */
  saveFromAi(input: DashboardInput, who: FakeDashboardsCaller): Promise<Dashboard | null>;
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
  /**
   * The Home API minor of major 2 it speaks: the newest by default. Below 2.16 it keeps 16 dashboards in all, no “All
   * off” chip and 48 lights a page, and lists a page's lights by their values; below 2.15 it answers every page at once.
   */
  minor?: number;
  /**
   * As many dashboards as a Home box keeps: 16 shared and 8 of the owner's own, one of them a page of every light
   * (`FAKE_MANY_LIGHTS` lights, which the home must have) with “All off” for the home and each floor inside.
   */
  many?: boolean;
}

/** How many lights the made-up home has for the `many` world's page of every light: a page's most. */
export const FAKE_MANY_LIGHTS = DASHBOARD_PAGE_LIGHTS_MAX;
/** The made-up home's own lights; the `many` world adds the rest (`addFakeExtraLights`). */
const OWN_LIGHTS = [
  'kitchen-ceiling.on',
  'kitchen-island.on',
  'kitchen-cupboards.on',
  'kitchen-dining-table.on',
  'living-reading-lamp.on',
  'bedroom-lamp.on',
  'study-desk-lamp.on',
] as const;
/** How many lights the `many` world adds to the made-up home's own. */
export const FAKE_EXTRA_LIGHTS = FAKE_MANY_LIGHTS - OWN_LIGHTS.length;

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
  /** In the `many` world: the page of every light. */
  everyLight: 'hb_everylightaaaaaa',
} as const;

/** A scene by its name in the made-up home; turned into its id when a dashboard is first read. */
const scene = (name: string) => `scene:${name}`;

type Seed = Omit<Dashboard, 'maker' | 'changed'> & { maker: 'owner' | 'admin'; hoursAgo: number };

function seeds(many: boolean): Seed[] {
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
          { kind: 'value', value: 'victron-gx.sun', label: 'Sun', page: 'energy' },
          { kind: 'lights_on', page: 'lights' },
          { kind: 'lights_off' },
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
    ...(many ? manySeeds() : []),
  ];
}

/** One plain page, for the `many` world's dashboards that only fill the list. */
const plainPage = (key: string, title: string, sections: DashboardSection[]): DashboardPage => ({
  key,
  title,
  icon: 'home',
  accent: 'neutral',
  room: null,
  bar: false,
  sections,
});

/**
 * The `many` world's: a page of every light, eleven more shared dashboards to make 16, and seven more of the owner's
 * own to make 8, so the list holds 24.
 */
function manySeeds(): Seed[] {
  const lights = [
    ...OWN_LIGHTS,
    ...Array.from({ length: FAKE_EXTRA_LIGHTS }, (_, i) => `extra-light-${i + 1}.on`),
  ];
  const every: Seed = {
    id: FAKE_DASHBOARD_IDS.everyLight,
    name: 'Every light',
    shared: true,
    maker: 'owner',
    madeBy: 'person',
    revision: 1,
    hoursAgo: 4,
    pages: [
      {
        key: 'every-light',
        title: 'Every light',
        icon: 'light',
        accent: 'amber',
        room: null,
        bar: false,
        sections: [
          {
            kind: 'chips',
            chips: [
              { kind: 'lights_off' },
              { kind: 'lights_off', where: { floor: 'ground-floor' } },
              { kind: 'lights_off', where: { floor: 'first-floor' } },
              { kind: 'lights_off', where: { floor: 'attic' } },
              { kind: 'lights_off', where: { room: 'kitchen' } },
            ],
          },
          { kind: 'lights', title: 'Lights', lights, all: true },
        ],
      },
    ],
  };
  const shared = [
    'Ground floor',
    'First floor',
    'Attic',
    'Heating',
    'Blinds',
    'Morning',
    'Night',
    'Guests',
    'Holiday',
    'Hallway tablet',
    'Weekend',
  ].map(
    (name, i): Seed => ({
      id: `hb_sharedfill${'abcdefghijk'[i]}aaaaa`,
      name,
      shared: true,
      maker: i % 3 === 0 ? 'admin' : 'owner',
      madeBy: 'person',
      revision: 1,
      hoursAgo: 24 + i * 6,
      pages: [plainPage('home', name, [{ kind: 'greeting', mode: true }])],
    }),
  );
  const own = ['My morning', 'Reading', 'Bedtime', 'Study', 'Workout', 'Dinner', 'Weekend away'].map(
    (name, i): Seed => ({
      id: `hb_ownfill${'abcdefg'[i]}aaaaaaaa`,
      name,
      shared: false,
      maker: 'owner',
      madeBy: 'person',
      revision: 1,
      hoursAgo: 12 + i * 5,
      pages: [plainPage('home', name, [{ kind: 'people' }])],
    }),
  );
  return [every, ...shared, ...own];
}

/** Home Assistant's dashboards, made up: what Bring in offers. */
const HA_DASHBOARDS = [
  { path: 'lovelace', title: 'Overview', views: 6, cards: 48, customCards: 0, broughtDaysAgo: 9 },
  { path: 'dashboard-wall', title: 'Wall tablet', views: 3, cards: 31, customCards: 5, broughtDaysAgo: null },
  { path: 'dashboard-energy', title: 'Energy', views: 2, cards: 9, customCards: 0, broughtDaysAgo: null },
  { path: 'map', title: 'Map', views: 1, cards: 1, customCards: 0, broughtDaysAgo: null },
] as const;

/**
 * Which Home Assistant dashboard each of the household opened first there (2.22): the owner the wall tablet's, the
 * admin the default one, which is also Home Assistant's own for everyone. Energy and Map are no one's.
 */
const HA_STARTS = { owner: 'dashboard-wall', admin: 'lovelace', home: 'lovelace' } as const;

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
  const minor = options.minor ?? HOME_API.minor;
  /** Below 2.15 a dashboard is answered whole; below 2.16 its lights by their values and 16 dashboards in all. */
  const layout = minor >= HOME_DASHBOARD_LAYOUT_MINOR;
  const widgets = minor >= HOME_DASHBOARD_WIDGETS_MINOR;
  const whole = minor < HOME_DASHBOARD_PAGES_MINOR;
  const lightsAsRows = minor >= HOME_DASHBOARD_LIGHTS_MINOR;
  const apart = minor >= HOME_PERSONAL_DASHBOARDS_MINOR;
  const moveIn = minor >= HOME_MOVE_IN_MINOR;
  /** The Home Assistant dashboard a person of the household opened first there; null for anyone else. */
  const haStartOf = (person: string): string | null =>
    person === options.owner ? HA_STARTS.owner : person === options.admin ? HA_STARTS.admin : null;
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
    kept = seeds(options.many ?? false).map(({ hoursAgo, maker, ...d }) => ({
      ...d,
      maker: makerOf(maker),
      changed: at(hoursAgo),
      // A Home box below 2.16 never kept an “All off” chip.
      pages: (lightsAsRows ? d.pages : dashboardPagesBefore216(d.pages)).map((p) => ({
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
  const percentOf = (level: Value) =>
    level.reading?.kind === 'number' ? Math.min(100, Math.max(0, level.reading.value)) : null;
  const rowValues = (row: DeviceRow) => [row.main, ...row.more].filter((v): v is Value => v !== null);
  const onCount = (rows: readonly DeviceRow[]) =>
    rows.filter((row) => lightOn(rowValues(row), row.id)).length;

  /** The rooms a page shows, with their floor's name and their lights now; those gone are `missing`. */
  const roomsOf = (
    ids: readonly string[],
    overview: Overview | HomeError,
    lights: readonly DeviceRow[],
    missing: DashboardMissing[],
  ): DashboardRoom[] =>
    ids.flatMap((id) => {
      const floor = failed(overview)
        ? undefined
        : overview.floors.find((f) => f.rooms.some((r) => r.id === id));
      const room = floor?.rooms.find((r) => r.id === id);
      if (!floor || !room) {
        missing.push({ kind: 'room', room: id });
        return [];
      }
      const own = lights.filter((row) => row.room === id);
      return [
        { room: id, name: room.name, floor: floor.name, lightsOn: onCount(own), lightsTotal: own.length },
      ];
    });

  const scenesOf = async (ids: readonly string[], missing: DashboardMissing[]): Promise<DashboardScene[]> => {
    const all = await options.scenes();
    return ids.flatMap((id) => {
      const s = all.find((x) => x.scene === id);
      if (s) return [{ scene: s.scene, name: s.name, room: s.room }];
      missing.push({ kind: 'scene', scene: id });
      return [];
    });
  };

  /**
   * A page as a Home box at 2.16 answers it: each light its `lights` sections name as a row with what draws and
   * controls it, the values it names besides them, the floors its “All off” chips name, and then the lights of its
   * rooms and floors (with All lights every light of the home), on first, up to a page's most.
   */
  const pageView = async (d: Dashboard, who: FakeDashboardsCaller, key?: string): Promise<DashboardView> => {
    const page = d.pages.find((p) => p.key === key) ?? (d.pages[0] as DashboardPage);
    const refs = dashboardPageRefs(d.pages, page.key);
    const devicePage = pagesOf();
    const values: DashboardValue[] = [];
    const missing: DashboardMissing[] = [];
    const listed = new Set<string>();
    const blinds = new Set(page.sections.flatMap((s) => (s.kind === 'blinds' ? s.blinds : [])));
    for (const id of refs.others) {
      const dp = await devicePage(deviceOfValue(id));
      const v = dp?.values.find((x) => x.id === id);
      if (!dp || !v) {
        missing.push({ kind: 'value', value: id });
        continue;
      }
      const add = (x: Value) => {
        if (listed.has(x.id)) return;
        listed.add(x.id);
        const observed = dp.device.health?.lastSeen ?? x.since;
        const state = dp.device.health?.state;
        values.push({
          ...valueRow(dp, x),
          ...(widgets
            ? {
                ...(layout && x.since ? { changed: x.since } : {}),
                ...(observed ? { observed } : {}),
                fresh: x.reading !== null && state !== 'unknown' && state !== 'not_responding',
              }
            : {}),
        });
      };
      add(v);
      // A blind brings its Stop where its device has one.
      const stop = blinds.has(id)
        ? dp.values.find((x) => x.writable && x.range?.kind === 'state' && x.range.states.includes('stop'))
        : undefined;
      if (stop) add(stop);
    }

    const named: DashboardLight[] = [];
    const namedDevices = new Set<string>();
    for (const id of refs.lights) {
      const dp = await devicePage(deviceOfValue(id));
      const v = dp?.values.find((x) => x.id === id);
      if (!dp || !v) {
        missing.push({ kind: 'value', value: id });
        continue;
      }
      if (namedDevices.has(dp.device.id)) continue;
      namedDevices.add(dp.device.id);
      const level = levelOf(dp.values, dp.device.id);
      // A light by its switch where it has one, however the section names it.
      const main = switchOf(dp.values, dp.device.id) ?? v;
      named.push({
        value: main.id,
        name: dp.device.name,
        room: dp.device.room,
        on: lightOn(dp.values, dp.device.id),
        control: Boolean(main.writable && main.range),
        level: level
          ? { value: level.id, percent: percentOf(level), control: Boolean(level.writable && level.range) }
          : null,
      });
    }

    const overview = await read<Overview>('overview');
    const lights = (await allDevices()).filter((row) => row.kind === 'light');
    const rooms = roomsOf(refs.rooms, overview, lights, missing);
    const floors: DashboardFloor[] = [];
    const shownRooms = new Set(rooms.map((r) => r.room));
    for (const id of refs.floors) {
      const floor = failed(overview) ? undefined : overview.floors.find((f) => f.id === id);
      if (!floor) {
        missing.push({ kind: 'floor', floor: id });
        continue;
      }
      const ids = floor.rooms.map((r) => r.id);
      for (const r of ids) shownRooms.add(r);
      const own = lights.filter((row) => row.room !== null && ids.includes(row.room));
      floors.push({
        floor: id,
        name: floor.name,
        rooms: ids,
        lightsOn: onCount(own),
        lightsTotal: own.length,
      });
    }
    const everyLight = page.sections.some((s) => s.kind === 'all_lights');
    const rest: DashboardLight[] = lights
      .filter(
        (row) => !namedDevices.has(row.id) && (everyLight || (row.room !== null && shownRooms.has(row.room))),
      )
      .map((row) => {
        const sw = switchOf(rowValues(row), row.id);
        const level = levelOf(rowValues(row), row.id);
        const main = sw ?? level;
        return {
          // By its switch, or by its level when it has none.
          value: main?.id ?? `${row.id}.on`,
          name: row.name,
          room: row.room,
          on: lightOn(rowValues(row), row.id),
          // Whether it can be set, for a room with one lamp. With All lights each light draws its own slider, so its
          // row has the level too, as one always has that is switched by its level.
          control: Boolean(main?.writable && main.range),
          ...(everyLight || !sw
            ? {
                level: level
                  ? {
                      value: level.id,
                      percent: percentOf(level),
                      control: Boolean(level.writable && level.range),
                    }
                  : null,
              }
            : {}),
        };
      })
      .sort((a, b) => Number(b.on) - Number(a.on));
    return {
      dashboard: d,
      mine: d.maker === who.person,
      page: page.key,
      ...(widgets && page.sections.some((s) => s.kind === 'weather')
        ? {
            forecast: {
              source: 'Linden Lane',
              updated: at(0),
              hours: [18, 18, 17, 16, 15, 14].map((temperature, i) => ({
                at: new Date((Math.floor(options.now().getTime() / 3600000) + i) * 3600000).toISOString(),
                temperature,
                rain: [10, 20, 45, 75, 60, 25][i] ?? 0,
                sky:
                  i === 0
                    ? ('partly_cloudy' as const)
                    : i === 3 || i === 4
                      ? ('rain' as const)
                      : ('cloudy' as const),
              })),
            },
          }
        : {}),
      values,
      rooms,
      lights: [...named, ...rest].slice(0, DASHBOARD_PAGE_LIGHTS_MAX),
      scenes: await scenesOf(refs.scenes, missing),
      floors,
      missing,
    };
  };

  /**
   * The dashboard with what it names resolved as a Home box below 2.16 does: every page, or from 2.15 the page `key`
   * (the first without one), its lights by their values.
   */
  const view = async (d: Dashboard, who: FakeDashboardsCaller, key?: string): Promise<DashboardView> => {
    if (lightsAsRows) return pageView(d, who, key);
    const page = whole ? null : (d.pages.find((p) => p.key === key) ?? d.pages[0]);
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
    const homeLights = (await allDevices()).filter((row) => row.kind === 'light');
    const rooms = roomsOf(refs.rooms, overview, homeLights, missing);
    const roomIds = new Set(rooms.map((r) => r.room));

    // Lights: those it names, those of its rooms and, with All lights, every light of the home; on first.
    const everyLight = shown.some((p) => p.sections.some((s) => s.kind === 'all_lights'));
    const namedDevices = new Set([...lightValues].map(deviceOfValue));
    const lights: DashboardLight[] = homeLights
      .filter((row) => everyLight || namedDevices.has(row.id) || (row.room !== null && roomIds.has(row.room)))
      .map((row) => ({
        value: switchOf(rowValues(row), row.id)?.id ?? `${row.id}.on`,
        name: row.name,
        room: row.room,
        on: lightOn(rowValues(row), row.id),
      }))
      .sort((a, b) => Number(b.on) - Number(a.on))
      .slice(0, page ? DASHBOARD_PAGE_LIGHTS_MAX_2_15 : DASHBOARD_LIGHTS_MAX);
    const scenes = await scenesOf(refs.scenes, missing);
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
    const floors = new Set(failed(overview) ? [] : overview.floors.map((f) => f.id));
    if (refs.floors.some((f) => !floors.has(f))) return { code: 'not_found', what: 'floor' };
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

  /**
   * Whether a new dashboard, or one turned shared or personal, goes past what the Home box keeps: 16 shared and 8 of
   * each person's own; below 2.16, 16 in all.
   */
  const full = (
    list: readonly Dashboard[],
    shared: boolean,
    before: Dashboard | undefined,
    who: FakeDashboardsCaller,
  ) => {
    if (!apart) return !before && list.length >= HOME_DASHBOARDS_MAX;
    if (before && before.shared === shared) return false;
    const maker = before?.maker ?? who.person;
    return shared
      ? list.filter((d) => d.shared).length >= HOME_DASHBOARDS_MAX
      : list.filter((d) => !d.shared && d.maker === maker).length >= HOME_PERSONAL_DASHBOARDS_MAX;
  };
  /** An answer as a Home box at `minor` gives it. */
  const asBox = <N extends HomeCallName>(call: N, output: HomeCallOutput<N>): FakeDashboardsAnswer => ({
    ok: true,
    output: answerForMinor(call, output, minor),
  });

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
        return asBox('dashboards', {
          dashboards: mine.map((d) => summary(d, who)),
          start: start && mine.some((d) => d.id === start) ? start : null,
        });
      }
      case 'dashboard': {
        const ref = DashboardViewInput.safeParse(input);
        if (!ref.success)
          return refuse({
            code: 'invalid_input',
            paths: ref.error.issues.map((i) => i.path.join('.') || 'id'),
          });
        if (whole && ref.data.page !== undefined) return refuse({ code: 'invalid_input', paths: ['page'] });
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
        // A Home box below 2.16 has no “All off” chip and keeps 48 lights a page.
        if (
          (!layout && dashboardNeedsLayout(dashboard.pages)) ||
          (!widgets && dashboardNeedsWidgets(dashboard.pages))
        )
          return refuse({ code: 'invalid_input', paths: ['dashboard.pages'] });
        if (!lightsAsRows && !dashboardFitsBefore216(dashboard.pages))
          return refuse({ code: 'invalid_input', paths: ['dashboard.pages'] });
        const before = dashboard.id ? list.find((d) => d.id === dashboard.id) : undefined;
        if (dashboard.id && (!before || !sees(before, who)))
          return refuse({ code: 'not_found', what: 'dashboard' });
        if ((dashboard.shared || before?.shared) && !admin)
          return refuse({ code: 'not_allowed', need: 'admin' });
        if (before && !mayChange(before, who)) return refuse({ code: 'not_allowed', need: 'admin' });
        if (before && revision !== undefined && revision !== before.revision)
          return refuse({ code: 'conflict', what: 'dashboard', revision: before.revision });
        if (full(list, dashboard.shared, before, who)) return refuse({ code: 'full', what: 'dashboards' });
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
        const matched = [
          ...new Set([options.owner, options.admin].map(haStartOf).filter((p): p is string => !!p)),
        ].sort();
        return asBox('ha.dashboards', {
          dashboards: out,
          recommended: { yours: haStartOf(who.person), home: HA_STARTS.home, matched, files: true },
        });
      }
      default: {
        if (!admin) return refuse({ code: 'not_allowed', need: 'admin' });
        const parsed = DashboardsBringInInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['dashboard'] });
        const ha = HA_DASHBOARDS.find((d) => d.path === parsed.data.dashboard);
        if (!ha) return refuse({ code: 'not_found', what: 'dashboard' });
        if (full(list, parsed.data.shared, undefined, who))
          return refuse({ code: 'full', what: 'dashboards' });
        const pages = bringInPages(ha.path);
        const saved = store(
          { name: parsed.data.name ?? ha.title, shared: parsed.data.shared, pages },
          who,
          'bring_in',
        );
        broughtIn.set(ha.path, saved.changed);
        // From 2.22 the copy may become the asker's start, or that of whoever opened it first and chose none here.
        if (moveIn && parsed.data.startFor === 'me') {
          starts.set(who.person, saved.id);
          options.changed?.('people', who.person);
        } else if (moveIn && parsed.data.startFor === 'matched') {
          for (const person of [options.owner, options.admin]) {
            const role = person === options.owner ? 'owner' : 'admin';
            if (haStartOf(person) !== ha.path || startOf({ person, role }) !== null) continue;
            starts.set(person, saved.id);
            options.changed?.('people', person);
          }
        }
        const notCopied = ha.customCards > 0 ? NOT_COPIED : [];
        return asBox('dashboards.bringIn', { dashboard: saved, notCopied, start: startOf(who) });
      }
    }
  };

  return {
    answer(call, input, who) {
      if (!CALLS.has(call)) return undefined;
      return answer(call, input, who);
    },
    async saveFromAi(input, who) {
      if (full(await dashboards(), input.shared, undefined, who)) return null;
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
