/**
 * Examples of Home API 2.9's device connectors and builder (`connectors.ts`, `builder.ts`) in the made-up home
 * (Linden Lane, `10.100.20.x`): an AirGradient ONE in the living room that Home learns as a description, a WLED strip
 * with a ready-made connector, and a heat pump Home can't learn yet. `examples.ts` merges these with the rest.
 */

const NOW = '2026-12-12T15:10:00+01:00';
const STARTED = '2026-12-12T14:52:00+01:00';
const READY = '2026-12-12T15:09:00+01:00';
const UNTIL = '2026-12-12T15:25:00+01:00';
const SIGNIN = 'bs_7Qm2Lx9Ka1';
const BUILD = 'cb_4Rn8Tz2Wq6';
const SETUP = 'cs_9Hd3Vb7Pe2';
const SHARE = 'sh_Y2b8Qk4Lm9Xn1Pz7';

/* Found on your network ------------------------------------------------------------------------------------------ */

/** Found devices as 2.9 tells them: what Home can do with each (`support`), and the new ways it finds them. */
export const DISCOVERED_2_9 = {
  airGradient: {
    id: 'airgradient:84f703a1b2c4',
    category: 'unsupported',
    maker: null,
    brand: 'airgradient',
    name: 'AirGradient ONE',
    model: 'I-9PSL',
    address: '10.100.20.71',
    port: 80,
    via: 'mdns',
    hardwareId: '84f703a1b2c4',
    state: 'new',
    deviceKind: 'sensor',
    needs: null,
    sleeps: false,
    generation: null,
    seenAt: NOW,
    existingDevice: null,
    support: 'can_learn',
  },
  wled: {
    id: 'wled:e8db84c1d2e3',
    category: 'unsupported',
    maker: null,
    brand: 'wled',
    name: 'Kitchen strip',
    model: 'WLED',
    address: '10.100.20.72',
    port: 80,
    via: 'ssdp',
    hardwareId: 'e8db84c1d2e3',
    state: 'new',
    deviceKind: 'light',
    needs: null,
    sleeps: false,
    generation: null,
    seenAt: NOW,
    existingDevice: null,
    support: 'ready',
  },
  heatPump: {
    id: 'dhcp:a4e57c0d1e2f',
    category: 'unsupported',
    maker: null,
    brand: 'daikin',
    name: 'Daikin heat pump',
    model: null,
    address: '10.100.20.73',
    port: null,
    via: 'dhcp',
    hardwareId: 'a4e57c0d1e2f',
    state: 'new',
    deviceKind: 'climate',
    needs: null,
    sleeps: false,
    generation: null,
    seenAt: NOW,
    existingDevice: null,
    support: 'not_yet',
  },
} as const;

/* Connectors and their devices ----------------------------------------------------------------------------------- */

export const AIR_GRADIENT_REF = {
  id: 'c-airgradient-one',
  version: '1.0.0',
  title: 'AirGradient ONE',
} as const;
const WLED_REF = { id: 'c-wled', version: '2.3.1', title: 'WLED light' } as const;

/** The AirGradient ONE as a row once it reads: maker `connector`, logo by brand. */
export const CONNECTOR_DEVICE_ROW = {
  id: 'living-room-air',
  name: 'Air quality',
  room: 'living-room',
  roomName: 'Living room',
  kind: 'sensor',
  maker: 'connector',
  brand: 'airgradient',
  where: 'AirGradient ONE',
  main: {
    id: 'living-room-air.temperature',
    name: 'Temperature',
    reading: { kind: 'number', value: 21.4, unit: '°C' },
    since: NOW,
    compare: 'not_compared',
  },
  more: [
    {
      id: 'living-room-air.humidity',
      name: 'Humidity',
      reading: { kind: 'number', value: 46, unit: '%' },
      since: NOW,
      compare: 'not_compared',
    },
  ],
  compare: 'not_compared',
  health: { state: 'ok', since: READY, lastSeen: NOW, battery: null, reason: null },
  voice: false,
  connector: AIR_GRADIENT_REF,
} as const;

/** Where Home reads it: through its connector, every 30 s; its display's brightness under Ask me. */
export const CONNECTOR_SOURCE = {
  via: 'connector',
  connector: AIR_GRADIENT_REF.id,
  version: AIR_GRADIENT_REF.version,
  key: '84f703a1b2c4',
  address: '10.100.20.71',
  every: 30,
  sends: {
    actions: [{ value: 'living-room-air.display', action: 'display_brightness', permission: 'ask' }],
  },
} as const;

export const AIR_GRADIENT_ROW = {
  id: AIR_GRADIENT_REF.id,
  version: AIR_GRADIENT_REF.version,
  title: AIR_GRADIENT_REF.title,
  brand: 'airgradient',
  runtime: 'profile',
  origin: 'this_home',
  state: 'reading',
  problem: null,
  devices: 1,
  actions: [
    {
      action: 'display_brightness',
      label: 'Display brightness',
      permission: 'ask',
      confirmedUses: 3,
      allowedOffered: true,
    },
  ],
  shared: false,
  since: READY,
} as const;

const CONNECTORS_LIST = {
  connectors: [
    {
      id: 'c-homewizard',
      version: '1.0.0',
      title: 'HomeWizard',
      brand: 'homewizard',
      runtime: 'built_in',
      origin: 'built_in',
      state: 'reading',
      problem: null,
      devices: 2,
      actions: [],
      shared: false,
      since: '2026-12-01T09:00:00+01:00',
    },
    AIR_GRADIENT_ROW,
    {
      id: WLED_REF.id,
      version: WLED_REF.version,
      title: WLED_REF.title,
      brand: 'wled',
      runtime: 'profile',
      origin: 'catalog',
      state: 'degraded',
      problem: 'unreachable',
      devices: 1,
      actions: [
        {
          action: 'power_on',
          label: 'On and off',
          permission: 'off',
          confirmedUses: 0,
          allowedOffered: false,
        },
      ],
      shared: false,
      since: '2026-12-10T20:15:00+01:00',
    },
  ],
  code: { used: 0, max: 8 },
} as const;

/* A build -------------------------------------------------------------------------------------------------------- */

export const BUILD_RUNNING = {
  build: BUILD,
  discovery: DISCOVERED_2_9.airGradient.id,
  name: DISCOVERED_2_9.airGradient.name,
  step: 'reading',
  state: 'running',
  startedAt: STARTED,
  endedAt: null,
  problem: null,
  result: null,
} as const;

/** "Home read 2 values for 10 minutes. They match what your current system shows." CO₂ and dust Home has no word for. */
export const BUILD_READY = {
  ...BUILD_RUNNING,
  step: 'ready',
  state: 'ready',
  endedAt: READY,
  result: {
    runtime: 'profile',
    title: AIR_GRADIENT_REF.title,
    minutes: 10,
    values: [
      {
        name: 'Temperature',
        kind: 'sensor',
        unit: '°C',
        reading: { kind: 'number', value: 21.4, unit: '°C' },
      },
      { name: 'Humidity', kind: 'sensor', unit: '%', reading: { kind: 'number', value: 46, unit: '%' } },
    ],
    leftOut: ['CO₂', 'Fine dust', 'Air quality index'],
    actions: [{ action: 'display_brightness', label: 'Display brightness' }],
    matchesCurrent: true,
  },
} as const;

const BUILD_FAILED = {
  ...BUILD_RUNNING,
  build: 'cb_2Kp5Xc8Nv3',
  discovery: DISCOVERED_2_9.heatPump.id,
  name: DISCOVERED_2_9.heatPump.name,
  step: 'looking',
  state: 'failed',
  endedAt: '2026-12-12T14:40:00+01:00',
  problem: 'needs_vendor_account',
} as const;

/* Setup ---------------------------------------------------------------------------------------------------------- */

const SETUP_PRESS = {
  state: 'step',
  setup: SETUP,
  connector: WLED_REF,
  step: { kind: 'press_button', where: 'Hold the button on the strip’s controller', waitSeconds: 30 },
  index: 1,
  of: 2,
} as const;

const SETUP_FIELDS = {
  state: 'step',
  setup: SETUP,
  connector: WLED_REF,
  step: {
    kind: 'fields',
    fields: [{ key: 'pin', label: 'The strip’s PIN', secret: true, pattern: '^[0-9]{4}$' }],
  },
  index: 2,
  of: 2,
} as const;

const WLED_ROW = {
  id: 'kitchen-strip',
  name: 'Kitchen strip',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'light',
  maker: 'connector',
  brand: 'wled',
  where: 'WLED',
  main: {
    id: 'kitchen-strip.on',
    name: 'Light',
    reading: { kind: 'on', on: false },
    since: NOW,
    compare: 'not_compared',
  },
  more: [],
  compare: 'not_compared',
  connector: WLED_REF,
} as const;

const SETUP_DONE = { state: 'done', setup: SETUP, connector: WLED_REF, added: [WLED_ROW] } as const;

/* The builder ---------------------------------------------------------------------------------------------------- */

const SIGNED_IN = {
  state: 'signed_in',
  provider: 'claude',
  method: 'subscription',
  account: 'mara@example.com',
  since: '2026-12-12T14:45:00+01:00',
} as const;

export const BUILDER_STATUS = {
  learning: true,
  ai: SIGNED_IN,
  build: BUILD_RUNNING,
  cannot: 'build_running',
  client: '2.1.341',
} as const;

const BUILDER_OFF = {
  learning: false,
  ai: { state: 'signed_out' },
  build: null,
  cannot: 'learning_off',
  client: null,
} as const;

const SIGNIN_WAITING = {
  signin: SIGNIN,
  method: 'subscription',
  state: 'waiting',
  url: 'https://claude.ai/oauth/authorize?code=true&state=Zx81',
  until: UNTIL,
  problem: null,
} as const;

/** One input and one answer for every 2.9 call. */
export const CONNECTOR_CALL_EXAMPLES = {
  connectors: { input: {}, output: CONNECTORS_LIST },
  'connectors.install': {
    input: { discovery: DISCOVERED_2_9.wled.id, room: 'kitchen' },
    output: SETUP_PRESS,
  },
  'connectors.setup.step': { input: { setup: SETUP, answers: { pin: '4711' } }, output: SETUP_DONE },
  'connectors.build.start': {
    input: { discovery: DISCOVERED_2_9.airGradient.id, understood: true },
    output: { ...BUILD_RUNNING, step: 'looking' },
  },
  'connectors.build.cancel': {
    input: { build: BUILD },
    output: { ...BUILD_RUNNING, state: 'cancelled', endedAt: NOW },
  },
  'connectors.enable': {
    input: { build: BUILD, name: 'Air quality', room: 'living-room' },
    output: {
      state: 'done',
      setup: 'cs_1Gf6Ns4Yt8',
      connector: AIR_GRADIENT_REF,
      added: [CONNECTOR_DEVICE_ROW],
    },
  },
  'connectors.permission.set': {
    input: { connector: AIR_GRADIENT_REF.id, action: 'display_brightness', permission: 'allowed' },
    output: {
      ...AIR_GRADIENT_ROW,
      actions: [{ ...AIR_GRADIENT_ROW.actions[0], permission: 'allowed' }],
    },
  },
  'connectors.remove': { input: { connector: WLED_REF.id }, output: { removed: true, devices: 1 } },
  'connectors.share.preview': {
    input: { connector: AIR_GRADIENT_REF.id },
    output: {
      connector: AIR_GRADIENT_REF,
      share: SHARE,
      until: UNTIL,
      files: [
        { path: 'connector.json', bytes: 2_816 },
        { path: 'profile.json', bytes: 1_904 },
        { path: 'fixtures/measures-current.json', bytes: 742 },
        { path: 'LICENSES/Apache-2.0.txt', bytes: 11_358 },
      ],
      scrubbed: [
        { what: 'address', count: 3 },
        { what: 'serial', count: 2 },
      ],
      recordings: 1,
    },
  },
  'connectors.share.send': {
    input: { connector: AIR_GRADIENT_REF.id, share: SHARE },
    output: { sent: true, at: NOW },
  },
  'builder.status': { input: {}, output: BUILDER_STATUS },
  'builder.learning.set': { input: { on: false }, output: BUILDER_OFF },
  'builder.signin.start': { input: { method: 'subscription' }, output: SIGNIN_WAITING },
  'builder.signin.submit': {
    input: { signin: SIGNIN, code: 'Kp3x9QzLm2#Zx81' },
    output: { ...SIGNIN_WAITING, state: 'checking' },
  },
  'builder.signin.status': { input: { signin: SIGNIN }, output: { ...SIGNIN_WAITING, state: 'signed_in' } },
  'builder.signin.cancel': { input: { signin: SIGNIN }, output: { ...SIGNIN_WAITING, state: 'cancelled' } },
  'builder.signout': {
    input: {},
    output: {
      learning: true,
      ai: { state: 'signed_out' },
      build: BUILD_READY,
      cannot: 'signed_out',
      client: '2.1.341',
    },
  },
} as const;

/** One of each 2.9 live message. */
export const CONNECTOR_LIVE_EXAMPLES = {
  connector_build: {
    kind: 'connector_build',
    build: BUILD,
    step: 'checking',
    state: 'running',
    problem: null,
  },
  connector_setup: { kind: 'connector_setup', setup: SETUP_FIELDS },
} as const;

/** 2.9's error. */
export const CONNECTOR_ERRORS = {
  connector: { code: 'connector', problem: 'learning_off' },
} as const;

/** Other answers worth checking: a failed build, a stopped setup, an API key sign-in, an expired AI. */
export const CONNECTOR_MORE = {
  buildFailed: BUILD_FAILED,
  buildReady: BUILD_READY,
  setupFailed: { state: 'failed', setup: SETUP, connector: WLED_REF, problem: 'timed_out' },
  signinKey: { ...SIGNIN_WAITING, method: 'api_key', url: null, problem: null },
  signinFailed: { ...SIGNIN_WAITING, state: 'failed', problem: 'extra_usage_only' },
  aiExpired: { state: 'expired', provider: 'claude', method: 'subscription' },
} as const;

/** 2.9 inputs every Home box must refuse with `invalid_input`. */
export const CONNECTOR_REFUSED = [
  {
    call: 'connectors.build.start',
    input: { discovery: DISCOVERED_2_9.airGradient.id },
    why: 'the person saw that readings go to Claude while learning',
  },
  {
    call: 'connectors.build.start',
    input: { discovery: DISCOVERED_2_9.airGradient.id, understood: false },
    why: 'the person saw that readings go to Claude while learning',
  },
  {
    call: 'connectors.permission.set',
    input: { connector: AIR_GRADIENT_REF.id, action: 'display_brightness', permission: 'always' },
    why: 'Off, Ask me or Allowed',
  },
  {
    call: 'connectors.permission.set',
    input: { connector: 'airgradient-one', action: 'display_brightness', permission: 'ask' },
    why: 'a connector id is Home’s own, c-…',
  },
  {
    call: 'connectors.setup.step',
    input: { setup: SETUP, answers: { 'Not A Key': 'x' } },
    why: 'answers by the step’s field keys',
  },
  {
    call: 'builder.signin.submit',
    input: { signin: SIGNIN, code: 'Kp3x9QzLm2', apiKey: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' },
    why: 'a code or a key, not both',
  },
  {
    call: 'builder.signin.submit',
    input: { signin: SIGNIN, apiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz' },
    why: 'an Anthropic API key',
  },
  {
    call: 'builder.signin.start',
    input: { method: 'shared_account' },
    why: 'the owner’s own subscription or key',
  },
  {
    call: 'discovery.addManual',
    input: { maker: 'connector', address: '10.100.20.71' },
    why: 'a connector’s device comes through connectors.install or a build',
  },
] as const;

/** 2.8-era answers with 2.9 in them, to check what an older asker hears. */
export const CONNECTOR_OLDER_CALLS = {
  devices: {
    input: {},
    output: {
      rows: [CONNECTOR_DEVICE_ROW, WLED_ROW],
      total: 2,
      counts: { all: 2, differs: 0, makers: [{ maker: 'connector', count: 2 }] },
      next: null,
    },
  },
  discovery: {
    input: {},
    output: {
      scanning: false,
      lastScanAt: NOW,
      shellyPushUrl: null,
      items: [DISCOVERED_2_9.airGradient, DISCOVERED_2_9.wled, DISCOVERED_2_9.heatPump],
      next: 'wled:e8db84c1d2e3',
    },
  },
} as const;
