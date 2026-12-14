/**
 * Examples of Home API 2.14's dashboards (`dashboards.ts`) in the design's made-up home, Linden Lane: Mara's shared
 * “Home” dashboard opens on a greeting, the rooms and the energy, with a page for the kitchen, the living room, every
 * light and the energy; the hall tablet's dashboard came in from Home Assistant. The living room's floor lamp was
 * removed after the dashboard named it, so the whole answer lists it as missing. From 2.15 `dashboard` answers one page
 * (`dashboard-pages.ts`): the example opens the kitchen's, and from 2.16 answers each of its lights once, with its level
 * (`dashboard-lights.ts`). Teo's evening dashboard has the “All off” chips of 2.16: the whole home, the ground floor and
 * the kitchen. `examples.ts` merges these with the rest.
 */

const AT = '2026-12-14T09:20:00+01:00';
const MARA_ID = 'hp_maraokaforaaaaaa';
const DINNER = 'hs_kitchendinneraaa';

export const DASHBOARD_IDS = {
  home: 'hb_homeaaaaaaaaaaaa',
  hallTablet: 'hb_halltabletaaaaaa',
  teoEvening: 'hb_teoeveningaaaaaa',
} as const;

const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
const onOff = { kind: 'on' } as const;

/** Mara's shared dashboard, as she arranged it. */
const homePages = [
  {
    key: 'home',
    title: 'Home',
    icon: 'home',
    accent: 'blue',
    room: null,
    bar: true,
    sections: [
      {
        kind: 'greeting',
        temperature: 'weather-station.temperature',
        wind: 'weather-station.wind',
        mode: true,
      },
      {
        kind: 'chips',
        chips: [
          { kind: 'lights_on', page: 'lights' },
          { kind: 'value', value: 'victron-gx.battery', label: 'Battery', page: 'energy' },
        ],
      },
      { kind: 'people', title: 'Who’s home' },
      {
        kind: 'rooms',
        title: 'Rooms',
        style: 'tiles',
        rooms: [
          { room: 'kitchen', page: 'kitchen', temperature: 'kitchen-thermostat.temperature' },
          { room: 'living-room', page: 'living-room' },
          { room: 'hall' },
        ],
      },
      { kind: 'energy', title: 'Energy' },
    ],
  },
  {
    key: 'kitchen',
    title: 'Kitchen',
    icon: 'kitchen',
    accent: 'amber',
    room: 'kitchen',
    bar: true,
    sections: [
      {
        kind: 'lights',
        title: 'Lights',
        lights: ['kitchen-ceiling.on', 'kitchen-dining-table.on', 'kitchen-cupboards.level'],
        all: true,
      },
      { kind: 'scenes', title: 'Scenes', scenes: [DINNER] },
      {
        kind: 'climate',
        title: 'Climate',
        temperature: 'kitchen-thermostat.temperature',
        setpoint: 'kitchen-thermostat.set-to',
        mode: 'kitchen-thermostat.mode',
      },
    ],
  },
  {
    key: 'living-room',
    title: 'Living room',
    icon: 'sofa',
    accent: 'violet',
    room: 'living-room',
    bar: true,
    sections: [
      { kind: 'blinds', title: 'Blinds', blinds: ['living-room-blind-left.closed'] },
      { kind: 'lights', title: 'Lights', lights: ['living-room-floor-lamp.on'], all: false },
    ],
  },
  {
    key: 'lights',
    title: 'Lights',
    subtitle: 'Everything on now',
    icon: 'light',
    accent: 'amber',
    room: null,
    bar: false,
    sections: [{ kind: 'all_lights' }],
  },
  {
    key: 'energy',
    title: 'Energy',
    subtitle: 'Sun, battery and the car',
    icon: 'bolt',
    accent: 'green',
    room: null,
    bar: true,
    sections: [
      {
        kind: 'readings',
        title: 'Now',
        items: [
          { value: 'victron-gx.sun', label: 'Sun', chart: true },
          { value: 'smart-meter.grid-import', label: 'Grid', chart: true },
        ],
      },
      { kind: 'charger', title: 'Car' },
      { kind: 'switches', items: [{ value: 'car-charger.charging', label: 'Charge now' }] },
      { kind: 'note', text: 'The car charges from the sun first, then from the grid after 23:00.' },
    ],
  },
] as const;

export const DASHBOARD_HOME = {
  id: DASHBOARD_IDS.home,
  name: 'Home',
  shared: true,
  maker: MARA_ID,
  madeBy: 'person',
  revision: 4,
  changed: AT,
  pages: homePages,
} as const;

/** The hall tablet's dashboard, as Bring in copied it from Home Assistant. */
const hallTabletDashboard = {
  id: DASHBOARD_IDS.hallTablet,
  name: 'Hall tablet',
  shared: true,
  maker: MARA_ID,
  madeBy: 'bring_in',
  revision: 1,
  changed: '2026-12-14T09:05:00+01:00',
  pages: [
    {
      key: 'overview',
      title: 'Overview',
      icon: 'home',
      accent: 'neutral',
      room: null,
      bar: false,
      sections: [
        {
          kind: 'switches',
          title: 'Hall',
          items: [{ value: 'hall-ceiling.on' }, { value: 'hall-motion.present', label: 'Movement' }],
        },
      ],
    },
    {
      key: 'climate',
      title: 'Climate',
      icon: 'thermometer',
      accent: 'cyan',
      room: 'kitchen',
      bar: false,
      sections: [{ kind: 'climate', temperature: 'kitchen-thermostat.temperature' }],
    },
  ],
} as const;

const value = (
  id: string,
  deviceName: string,
  name: string,
  deviceKind: string,
  room: string | null,
  reading: unknown,
  control: unknown,
) => ({
  value: id,
  deviceName,
  name,
  deviceKind,
  room,
  reading,
  control,
});

/** Everything `dashboard` resolves for Mara's dashboard below 2.15, every page at once. */
const homeView = {
  dashboard: DASHBOARD_HOME,
  mine: true,
  values: [
    value(
      'weather-station.temperature',
      'Weather station',
      'Temperature',
      'sensor',
      null,
      { kind: 'number', value: 6.5, unit: '°C' },
      null,
    ),
    value(
      'weather-station.wind',
      'Weather station',
      'Wind',
      'sensor',
      null,
      { kind: 'number', value: 4.2, unit: 'm/s' },
      null,
    ),
    value(
      'victron-gx.battery',
      'Victron',
      'Battery',
      'energy',
      null,
      { kind: 'number', value: 84, unit: '%' },
      null,
    ),
    value(
      'kitchen-thermostat.temperature',
      'Kitchen thermostat',
      'Temperature',
      'climate',
      'kitchen',
      { kind: 'number', value: 21.4, unit: '°C' },
      null,
    ),
    value(
      'kitchen-thermostat.set-to',
      'Kitchen thermostat',
      'Set to',
      'climate',
      'kitchen',
      { kind: 'number', value: 21.5, unit: '°C' },
      { word: 'set-to', range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } },
    ),
    value(
      'kitchen-thermostat.mode',
      'Kitchen thermostat',
      'Mode',
      'climate',
      'kitchen',
      { kind: 'state', state: 'comfort' },
      { word: 'mode', range: { kind: 'state', states: ['comfort', 'standby', 'night', 'frost'] } },
    ),
    value(
      'kitchen-ceiling.on',
      'Kitchen ceiling',
      'On',
      'light',
      'kitchen',
      { kind: 'on', on: true },
      { word: 'on', range: onOff },
    ),
    value(
      'kitchen-dining-table.on',
      'Dining table',
      'On',
      'light',
      'kitchen',
      { kind: 'on', on: false },
      { word: 'on', range: onOff },
    ),
    value(
      'kitchen-cupboards.level',
      'Cupboards',
      'Brightness',
      'light',
      'kitchen',
      { kind: 'number', value: 0, unit: '%' },
      { word: 'level', range: percent },
    ),
    value(
      'kitchen-cupboards.on',
      'Cupboards',
      'On',
      'light',
      'kitchen',
      { kind: 'on', on: false },
      { word: 'on', range: onOff },
    ),
    value(
      'living-room-blind-left.closed',
      'Left blind',
      'Closed',
      'blind',
      'living-room',
      { kind: 'number', value: 80, unit: '%' },
      { word: 'closed', range: percent },
    ),
    value(
      'victron-gx.sun',
      'Victron',
      'Sun',
      'energy',
      null,
      { kind: 'number', value: 3120, unit: 'W' },
      null,
    ),
    value(
      'smart-meter.grid-import',
      'Smart meter',
      'From the grid',
      'energy',
      null,
      { kind: 'number', value: 0, unit: 'W' },
      null,
    ),
    value(
      'car-charger.charging',
      'Car charger',
      'Charging',
      'charger',
      null,
      { kind: 'on', on: true },
      { word: 'charging', range: onOff },
    ),
  ],
  rooms: [
    { room: 'kitchen', name: 'Kitchen', floor: 'Ground floor', lightsOn: 1, lightsTotal: 3 },
    { room: 'living-room', name: 'Living room', floor: 'Ground floor', lightsOn: 0, lightsTotal: 0 },
    { room: 'hall', name: 'Hall', floor: 'Ground floor', lightsOn: 1, lightsTotal: 1 },
  ],
  lights: [
    { value: 'kitchen-ceiling.on', name: 'Kitchen ceiling', room: 'kitchen', on: true },
    { value: 'hall-ceiling.on', name: 'Hall ceiling', room: 'hall', on: true },
    { value: 'kitchen-dining-table.on', name: 'Dining table', room: 'kitchen', on: false },
    { value: 'kitchen-cupboards.on', name: 'Cupboards', room: 'kitchen', on: false },
  ],
  scenes: [{ scene: DINNER, name: 'Dinner', room: 'kitchen' }],
  missing: [{ kind: 'value', value: 'living-room-floor-lamp.on' }],
} as const;

export const DASHBOARD_WHOLE_VIEW = homeView;

/**
 * The kitchen's page of Mara's dashboard, as `dashboard` answered it at 2.15, and still does to an asker below 2.16: the
 * cupboards' dimmer brings its switch.
 */
const KITCHEN_VALUES: readonly string[] = [
  'kitchen-ceiling.on',
  'kitchen-dining-table.on',
  'kitchen-cupboards.level',
  'kitchen-cupboards.on',
  'kitchen-thermostat.temperature',
  'kitchen-thermostat.set-to',
  'kitchen-thermostat.mode',
];
export const DASHBOARD_KITCHEN_VIEW_2_15 = {
  dashboard: DASHBOARD_HOME,
  mine: true,
  page: 'kitchen',
  values: homeView.values.filter((v) => KITCHEN_VALUES.includes(v.value)),
  rooms: homeView.rooms.filter((r) => r.room === 'kitchen'),
  lights: homeView.lights.filter((l) => l.room === 'kitchen'),
  scenes: homeView.scenes,
  missing: [],
} as const;

/**
 * The kitchen's page as `dashboard` answers it from 2.16: the three lights its `lights` section names are rows of
 * `lights`, each with whether it is switched here and its level (the cupboards', named by their level, dim); `values`
 * keep only the thermostat's.
 */
const kitchenView = {
  ...DASHBOARD_KITCHEN_VIEW_2_15,
  values: DASHBOARD_KITCHEN_VIEW_2_15.values.filter((v) => v.value.startsWith('kitchen-thermostat.')),
  lights: [
    {
      value: 'kitchen-ceiling.on',
      name: 'Kitchen ceiling',
      room: 'kitchen',
      on: true,
      control: true,
      level: null,
    },
    {
      value: 'kitchen-dining-table.on',
      name: 'Dining table',
      room: 'kitchen',
      on: false,
      control: true,
      level: null,
    },
    {
      value: 'kitchen-cupboards.on',
      name: 'Cupboards',
      room: 'kitchen',
      on: false,
      control: true,
      level: { value: 'kitchen-cupboards.level', percent: 0, control: true },
    },
  ],
} as const;

/**
 * Teo's evening dashboard (2.16): “All off” for the whole home, for the ground floor and for the kitchen, above the
 * kitchen's lights.
 */
export const DASHBOARD_ALL_OFF = {
  id: DASHBOARD_IDS.teoEvening,
  name: 'Evening',
  shared: false,
  maker: 'hp_teolindqvistaaaa',
  madeBy: 'person',
  revision: 2,
  changed: AT,
  pages: [
    {
      key: 'evening',
      title: 'Evening',
      icon: 'moon',
      accent: 'violet',
      room: null,
      bar: false,
      sections: [
        {
          kind: 'chips',
          chips: [
            { kind: 'lights_off' },
            { kind: 'lights_off', where: { floor: 'ground-floor' } },
            { kind: 'lights_off', where: { room: 'kitchen' } },
          ],
        },
        {
          kind: 'lights',
          title: 'Kitchen',
          lights: ['kitchen-ceiling.on', 'kitchen-cupboards.level'],
          all: true,
        },
      ],
    },
  ],
} as const;

/**
 * Its page as `dashboard` answers it: the kitchen's lights now for its chip, the ground floor's rooms and lights now for
 * its chip, and the ground floor's lights among `lights` so a live change moves both counts. The whole home's chip
 * counts by the overview's lights tile.
 */
export const DASHBOARD_ALL_OFF_VIEW = {
  dashboard: DASHBOARD_ALL_OFF,
  mine: true,
  page: 'evening',
  values: [],
  rooms: homeView.rooms.filter((r) => r.room === 'kitchen'),
  lights: [
    kitchenView.lights[0],
    kitchenView.lights[2],
    { value: 'hall-ceiling.on', name: 'Hall ceiling', room: 'hall', on: true },
    { value: 'kitchen-dining-table.on', name: 'Dining table', room: 'kitchen', on: false },
  ],
  scenes: [],
  floors: [
    {
      floor: 'ground-floor',
      name: 'Ground floor',
      rooms: ['kitchen', 'living-room', 'hall'],
      lightsOn: 2,
      lightsTotal: 4,
    },
  ],
  missing: [],
} as const;

const summary = {
  id: DASHBOARD_IDS.home,
  name: 'Home',
  shared: true,
  maker: MARA_ID,
  mine: true,
  madeBy: 'person',
  pages: homePages.length,
  changed: AT,
} as const;

export const DASHBOARD_CALL_EXAMPLES = {
  dashboards: {
    input: {},
    output: {
      dashboards: [
        summary,
        {
          id: DASHBOARD_IDS.hallTablet,
          name: 'Hall tablet',
          shared: true,
          maker: MARA_ID,
          mine: true,
          madeBy: 'bring_in',
          pages: 2,
          changed: hallTabletDashboard.changed,
        },
      ],
      start: DASHBOARD_IDS.home,
    },
  },
  dashboard: { input: { id: DASHBOARD_IDS.home, page: 'kitchen' }, output: kitchenView },
  'dashboards.save': {
    input: {
      dashboard: { id: DASHBOARD_IDS.home, name: 'Home', shared: true, pages: homePages },
      revision: 3,
    },
    output: DASHBOARD_HOME,
  },
  'dashboards.delete': { input: { id: DASHBOARD_IDS.teoEvening }, output: { deleted: true } },
  'dashboards.start.set': { input: { id: DASHBOARD_IDS.home }, output: { start: DASHBOARD_IDS.home } },
  'ha.dashboards': {
    input: {},
    output: {
      dashboards: [
        {
          path: 'lovelace',
          title: 'Overview',
          views: 3,
          cards: 24,
          customCards: 0,
          broughtIn: '2026-12-05T20:14:00+01:00',
        },
        {
          path: 'dashboard-hall',
          title: 'Hall tablet',
          views: 4,
          cards: 31,
          customCards: 6,
          broughtIn: null,
        },
      ],
    },
  },
  'dashboards.bringIn': {
    input: { dashboard: 'dashboard-hall', name: 'Hall tablet', shared: true },
    output: {
      dashboard: hallTabletDashboard,
      notCopied: [
        { what: 'custom:button-card', why: 'custom_card' },
        { what: 'camera.front_door', why: 'no_home_value' },
        { what: 'picture-elements', why: 'unsupported_card' },
      ],
    },
  },
} as const;

export const DASHBOARD_ERRORS = {
  conflict: { code: 'conflict', what: 'dashboard', revision: 4 },
  notFound: { code: 'not_found', what: 'dashboard' },
  full: { code: 'full', what: 'dashboards' },
} as const;

const page = homePages[3];

/** Dashboard inputs every Home box must refuse with `invalid_input`. */
export const DASHBOARD_REFUSED = [
  {
    call: 'dashboards.save',
    input: { dashboard: { name: 'Empty', shared: false, pages: [] } },
    why: 'a dashboard has a page to open on',
  },
  {
    call: 'dashboards.save',
    input: { dashboard: { name: 'Twice', shared: false, pages: [page, page] } },
    why: 'each page key once',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Bar',
        shared: false,
        pages: ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => ({ ...page, key, bar: true })),
      },
    },
    why: 'at most five pages in the bar',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Link',
        shared: false,
        pages: [{ ...page, sections: [{ kind: 'chips', chips: [{ kind: 'lights_on', page: 'garden' }] }] }],
      },
    },
    why: 'a section opens only a page of its own dashboard',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Lights',
        shared: false,
        pages: [
          {
            ...page,
            sections: [{ kind: 'lights', lights: ['hall-ceiling.on', 'hall-ceiling.on'], all: false }],
          },
        ],
      },
    },
    why: 'each light once',
  },
  {
    call: 'dashboards.save',
    input: { dashboard: { name: 'Icon', shared: false, pages: [{ ...page, icon: 'mdi:sofa' }] } },
    why: 'an icon by Home’s own words, not Home Assistant’s',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Card',
        shared: false,
        pages: [{ ...page, sections: [{ kind: 'custom:button-card' }] }],
      },
    },
    why: 'only Home’s own sections',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Off',
        shared: false,
        pages: [
          { ...page, sections: [{ kind: 'chips', chips: [{ kind: 'lights_off', where: { home: true } }] }] },
        ],
      },
    },
    why: 'the whole home is an “All off” chip without a place',
  },
  {
    call: 'dashboards.save',
    input: {
      dashboard: {
        name: 'Off',
        shared: false,
        pages: [
          {
            ...page,
            sections: [
              {
                kind: 'chips',
                chips: [{ kind: 'lights_off', where: { floor: 'ground-floor', room: 'kitchen' } }],
              },
            ],
          },
        ],
      },
    },
    why: 'an “All off” chip for one place',
  },
  {
    call: 'dashboard',
    input: { id: DASHBOARD_IDS.home, page: 'Living room' },
    why: 'a page by its key',
  },
  {
    call: 'dashboards.bringIn',
    input: { dashboard: 'https://ha.example.com/dashboard-hall', shared: true },
    why: 'a Home Assistant dashboard by its path',
  },
] as const;
