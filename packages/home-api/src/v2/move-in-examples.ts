/**
 * Examples of Home API 2.22's familiar move-in (`move-in.ts`), in the design's made-up home: Linden Lane, owned by Mara
 * Okafor. On Tuesday 15 December 2026 Ines Rahman, an admin, brought the home in from both sources, the Home box's own
 * Home Assistant connection and Home Assistant's folder through Burrow HQ, and Mara switched compatibility on that
 * evening. On Wednesday 16 December most of the house is Home's own; the bedroom's Hue lamps still go through Home
 * Assistant, the garden gate stays Home Assistant's, and the attic fan needs a look. `examples.ts` puts the first of
 * each call with the rest; the tests read each.
 */
import { CALL_EXAMPLES as CALLS_1 } from '../examples.js';
import { DASHBOARD_CALL_EXAMPLES, DASHBOARD_IDS } from './dashboards-examples.js';

const MARA = 'Mara Okafor';
const BROUGHT_IN = '2026-12-15T10:20:00+01:00';
const SWITCHED_ON = '2026-12-15T20:05:00+01:00';
const NOW = '2026-12-16T09:30:00+01:00';

export const MOVE_IN_KEYS = {
  kitchenCeiling: 'mk_kitchenceilingaa',
  bedsideLamp: 'mk_bedsidelampaaaaa',
  gardenGate: 'mk_gardengateaaaaaa',
  garageTemperature: 'mk_garagetempaaaaaa',
  atticFan: 'mk_atticfanaaaaaaaa',
} as const;

const compatibility = {
  enabled: true,
  available: true,
  why: null,
  since: SWITCHED_ON,
  by: MARA,
} as const;

/** One row of each state, and a light Home could reach itself once it adds the Hue bridge it found. */
export const MOVE_IN_ROWS = {
  native: {
    key: MOVE_IN_KEYS.kitchenCeiling,
    name: 'Kitchen ceiling',
    room: { room: 'kitchen', name: 'Kitchen' },
    kind: 'light',
    state: 'native',
    reasons: ['native_driver'],
    native: { device: 'kitchen-ceiling', values: ['kitchen-ceiling.on'] },
    reading: { reading: { kind: 'on', on: true }, from: 'home', at: '2026-12-16T09:29:41+01:00' },
    controls: [{ control: 'power', via: 'home', value: 'kitchen-ceiling.on', now: true }],
    verification: { reading: 'matches', control: 'confirmed', at: '2026-12-16T07:02:10+01:00' },
    withoutHomeAssistant: 'keeps_working',
    usedBy: { routines: 2, dashboards: 2 },
    review: 0,
    replace: null,
  },
  connected: {
    key: MOVE_IN_KEYS.bedsideLamp,
    name: 'Bedside lamp',
    room: { room: 'bedroom', name: 'Bedroom' },
    kind: 'light',
    state: 'connected',
    reasons: ['through_home_assistant', 'control_supported', 'native_possible'],
    native: {
      device: 'bedroom-bedside-lamp',
      values: ['bedroom-bedside-lamp.on', 'bedroom-bedside-lamp.level'],
    },
    reading: {
      reading: { kind: 'number', value: 40, unit: '%' },
      from: 'home_assistant',
      at: '2026-12-16T09:28:03+01:00',
    },
    controls: [
      { control: 'power', via: 'home_assistant', value: null, now: true },
      { control: 'brightness', via: 'home_assistant', value: null, now: true },
    ],
    verification: { reading: 'not_compared', control: 'confirmed', at: '2026-12-15T22:41:00+01:00' },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 1, dashboards: 1 },
    review: 0,
    replace: { discovered: 'hue:001788fffe123456' },
  },
  readOnlySafety: {
    key: MOVE_IN_KEYS.gardenGate,
    name: 'Garden gate',
    room: null,
    kind: null,
    state: 'read_only',
    reasons: ['yaml_only', 'safety'],
    native: null,
    reading: {
      reading: { kind: 'open', open: false },
      from: 'home_assistant',
      at: '2026-12-16T08:12:55+01:00',
    },
    controls: [],
    verification: { reading: 'not_compared', control: 'not_tried', at: null },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 0, dashboards: 0 },
    review: 0,
    replace: null,
  },
  readOnlySensor: {
    key: MOVE_IN_KEYS.garageTemperature,
    name: 'Garage temperature',
    room: { room: 'garage', name: 'Garage' },
    kind: 'sensor',
    state: 'read_only',
    reasons: ['cloud', 'sensor_only'],
    native: { device: 'garage-climate', values: ['garage-climate.temperature'] },
    reading: {
      reading: { kind: 'number', value: 6.5, unit: '°C' },
      from: 'home_assistant',
      at: '2026-12-16T09:25:00+01:00',
    },
    controls: [],
    verification: { reading: 'not_compared', control: 'not_tried', at: null },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 0, dashboards: 1 },
    review: 0,
    replace: null,
  },
  attention: {
    key: MOVE_IN_KEYS.atticFan,
    name: 'Attic fan',
    room: { room: 'attic', name: 'Attic' },
    kind: null,
    state: 'attention',
    reasons: ['unavailable', 'no_match', 'review_open'],
    native: null,
    reading: null,
    controls: [],
    verification: { reading: 'not_compared', control: 'not_tried', at: null },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 1, dashboards: 0 },
    review: 1,
    replace: null,
  },
} as const;

const totals = {
  things: 151,
  byState: { native: 118, connected: 14, read_only: 13, attention: 6 },
  withoutHomeAssistant: { keepsWorking: 118, partly: 0, stops: 33 },
  routines: { total: 42, home: 3, homeAssistant: 5, stay: 34, toCheck: 2 },
  review: { guesses: 4, suggestions: 7 },
} as const;

const readiness = {
  ready: false,
  blockers: [
    { blocker: 'home_assistant_needed', count: 33 },
    { blocker: 'attention', count: 6 },
    { blocker: 'review_open', count: 4 },
    { blocker: 'routines_in_home_assistant', count: 5 },
    { blocker: 'routines_to_check', count: 2 },
  ],
} as const;

const status = {
  checked: NOW,
  broughtIn: { at: BROUGHT_IN, live: true, files: true },
  compatibility,
  totals,
  readiness,
} as const;

/** One input and output for each way of asking `migration.status`, `migration.compatibility` and `migration.control`. */
export const MOVE_IN_EXAMPLES = {
  status: {
    input: { limit: 5 },
    output: {
      ...status,
      rows: [
        MOVE_IN_ROWS.attention,
        MOVE_IN_ROWS.readOnlySafety,
        MOVE_IN_ROWS.connected,
        MOVE_IN_ROWS.readOnlySensor,
        MOVE_IN_ROWS.native,
      ],
      next: 'p2',
    },
  },
  /** The owner's dashboard page names two lights: one Home switches itself, one through Home Assistant. */
  statusByValues: {
    input: { values: ['kitchen-ceiling.on', 'bedroom-bedside-lamp.level'] },
    output: { ...status, rows: [MOVE_IN_ROWS.connected, MOVE_IN_ROWS.native], next: null },
  },
  /** Ines looks only at what needs a look. */
  statusAttention: {
    input: { state: 'attention' },
    output: { ...status, rows: [MOVE_IN_ROWS.attention], next: null },
  },
  compatibilityOn: { input: { enabled: true }, output: compatibility },
  compatibilityOff: {
    input: { enabled: false },
    output: { enabled: false, available: true, why: null, since: NOW, by: MARA },
  },
  controlConfirmed: {
    input: {
      key: MOVE_IN_KEYS.bedsideLamp,
      set: { control: 'brightness', percent: 60 },
      request: 'mvc-7Hq2Lp9Xa1',
    },
    output: {
      outcome: 'confirmed',
      request: 'mvc-7Hq2Lp9Xa1',
      key: MOVE_IN_KEYS.bedsideLamp,
      reading: { kind: 'number', value: 60, unit: '%' },
      at: '2026-12-16T09:31:02+01:00',
      again: false,
    },
  },
  controlUnconfirmed: {
    input: { key: MOVE_IN_KEYS.bedsideLamp, set: { control: 'power', on: false }, request: 'mvc-7Hq2Lp9Xa2' },
    output: {
      outcome: 'unconfirmed',
      request: 'mvc-7Hq2Lp9Xa2',
      key: MOVE_IN_KEYS.bedsideLamp,
      sentAt: '2026-12-16T09:32:00+01:00',
      again: false,
    },
  },
  controlRefused: {
    input: { key: MOVE_IN_KEYS.gardenGate, set: { control: 'power', on: true }, request: 'mvc-7Hq2Lp9Xa3' },
    output: { outcome: 'refused', request: 'mvc-7Hq2Lp9Xa3', key: MOVE_IN_KEYS.gardenGate, why: 'safety' },
  },
} as const;

/** `examples.ts`'s one example of each 2.22 call. */
export const MOVE_IN_CALL_EXAMPLES = {
  'migration.status': MOVE_IN_EXAMPLES.status,
  'migration.compatibility': MOVE_IN_EXAMPLES.compatibilityOn,
  'migration.control': MOVE_IN_EXAMPLES.controlConfirmed,
} as const;

/** Older calls as a 2.22 Home box answers them, with what 2.22 added. */
export const MOVE_IN_OLDER_CALLS = {
  /** Mara's Home Assistant opens the hall tablet's dashboard first; somebody else's opens the default one. */
  'ha.dashboards': {
    input: {},
    output: {
      ...DASHBOARD_CALL_EXAMPLES['ha.dashboards'].output,
      recommended: {
        yours: 'dashboard-hall',
        home: 'lovelace',
        household: ['dashboard-hall', 'lovelace'],
        files: true,
      },
    },
  },
  'dashboards.bringIn': {
    input: { ...DASHBOARD_CALL_EXAMPLES['dashboards.bringIn'].input, startFor: 'household' },
    output: { ...DASHBOARD_CALL_EXAMPLES['dashboards.bringIn'].output, start: DASHBOARD_IDS.hallTablet },
  },
  'import.preview': {
    input: { from: { kind: 'zip', bytes: 4_812_331, sha256: 'b'.repeat(64), combineLive: true } },
    output: {
      ...CALLS_1['import.preview'].output,
      sources: { live: true, files: true, fromFiles: { yamlEntities: 9, starts: true } },
    },
  },
} as const;

/** Inputs every 2.22 Home box refuses with `invalid_input`. */
export const MOVE_IN_REFUSED = [
  {
    call: 'migration.control',
    input: {
      key: MOVE_IN_KEYS.bedsideLamp,
      set: { control: 'power', on: true },
      request: 'mvc-7Hq2Lp9Xa4',
      entity: 'light.bedside_lamp',
    },
    why: 'a row’s key, never a Home Assistant entity',
  },
  {
    call: 'migration.control',
    input: {
      key: MOVE_IN_KEYS.bedsideLamp,
      set: { control: 'power', on: true, service: 'light.toggle' },
      request: 'mvc-7Hq2Lp9Xa5',
    },
    why: 'no Home Assistant service rides along',
  },
  {
    call: 'migration.control',
    input: { key: 'light.bedside_lamp', set: { control: 'power', on: true }, request: 'mvc-7Hq2Lp9Xa6' },
    why: 'a key is the Home box’s own',
  },
  {
    call: 'migration.control',
    input: {
      key: MOVE_IN_KEYS.bedsideLamp,
      set: { control: 'brightness', percent: 101 },
      request: 'mvc-7Hq2Lp9Xa7',
    },
    why: 'brightness is 0 to 100 %',
  },
  {
    call: 'migration.control',
    input: { key: MOVE_IN_KEYS.gardenGate, set: { control: 'open', open: true }, request: 'mvc-7Hq2Lp9Xa8' },
    why: 'power and brightness only',
  },
  {
    call: 'migration.control',
    input: { key: MOVE_IN_KEYS.bedsideLamp, set: { control: 'power', on: true } },
    why: 'every control has its request id',
  },
  { call: 'migration.status', input: { limit: 51 }, why: 'a page holds 50 at most' },
  { call: 'migration.status', input: { values: [] }, why: 'naming values names one at least' },
  {
    call: 'migration.status',
    input: { entity: 'light.bedside_lamp' },
    why: 'no filter by Home Assistant’s ids',
  },
  { call: 'migration.compatibility', input: {}, why: 'the owner says on or off' },
  {
    call: 'dashboards.bringIn',
    input: { dashboard: 'dashboard-hall', shared: false, startFor: 'household' },
    why: 'a household start is a shared dashboard',
  },
  {
    call: 'import.preview',
    input: { from: { kind: 'zip', bytes: 4_812_331, sha256: 'b'.repeat(64), combineLive: 'yes' } },
    why: 'combining is yes or no',
  },
] as const;
