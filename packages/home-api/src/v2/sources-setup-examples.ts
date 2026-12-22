/** Examples of `connections.setup`, `weather.setup` and `events.setup` (2.60), in the made-up home. Every secret here is
 * invented, and is only ever in an input or in a webhook's one `once`. */

const draft = 'cd_aaaaaaaaaaaaaaaa';
const console_ = 'co_bbbbbbbbbbbbbbbb';
const broker = 'co_cccccccccccccccc';
const porch = 'ci_dddddddddddddddd';
const confirm = '5e'.repeat(32);
const fingerprint = Array.from({ length: 32 }, () => 'A7').join(':');
const at = '2026-12-10T19:30:00Z';
const later = '2026-12-10T19:45:00Z';
const identity = {
  kind: 'certificate',
  fingerprint,
  name: 'Camera console',
  until: '2028-01-01T00:00:00Z',
} as const;
const camera = {
  kind: 'camera',
  item: porch,
  name: 'Front door',
  doorbell: true,
  events: ['motion', 'person', 'doorbell'],
  snapshot: true,
  stream: [],
  liveView: [],
  zones: [],
} as const;
const settings = { name: 'Porch cameras', on: true, items: [camera] } as const;
const consoleRow = {
  connection: console_,
  family: 'unifi_protect',
  name: 'Porch cameras',
  address: '192.168.4.2',
  port: 443,
  state: 'on',
  since: at,
  protection: 'pinned',
  identity,
  login: { kind: 'api_key', set: at },
  items: 1,
  via: null,
  takenOver: false,
} as const;
const brokerRow = {
  connection: broker,
  family: 'mqtt',
  name: 'Message broker',
  address: '192.168.4.3',
  port: 1883,
  state: 'on',
  since: at,
  protection: 'open',
  identity: { kind: 'plain' },
  login: { kind: 'none', set: at },
  items: 0,
  via: { push: 'mqtt', connection: 'pc_eeeeeeeeeeeeeeee' },
  takenOver: false,
} as const;
const undo = { undo: 'undo-0001-porch', undoUntil: '2026-12-10T20:00:00Z' } as const;

export const CONNECTIONS_SETUP_EXAMPLES = {
  summary: {
    input: { action: 'summary' },
    output: {
      status: 'summary',
      summary: {
        revision: 4,
        limits: [
          { family: 'unifi_protect', used: 1, max: 8 },
          { family: 'mqtt', used: 1, max: 4 },
          { family: 'esphome', used: 0, max: 32 },
        ],
        connections: [consoleRow, brokerRow],
        next: null,
        room: 61,
        older: [{ file: 'media', state: 'refused', at }],
      },
    },
  },
  begin: {
    input: { action: 'begin', target: { family: 'unifi_protect', address: '192.168.4.2' } },
    output: {
      status: 'draft',
      draft: {
        draft,
        family: 'unifi_protect',
        connection: null,
        address: '192.168.4.2',
        port: 443,
        expires: later,
        identity,
        identityChanged: false,
        protection: null,
        found: null,
        next: null,
        suggested: null,
      },
    },
  },
  signIn: {
    input: { action: 'signIn', draft, identity, login: { kind: 'api_key', key: 'made-up-key-for-examples' } },
    output: {
      status: 'draft',
      draft: {
        draft,
        family: 'unifi_protect',
        connection: null,
        address: '192.168.4.2',
        port: 443,
        expires: later,
        identity,
        identityChanged: false,
        protection: 'pinned',
        found: [
          {
            kind: 'camera',
            item: porch,
            name: 'Front door',
            connected: true,
            doorbell: true,
            events: ['motion', 'person', 'vehicle', 'animal', 'package', 'doorbell'],
            snapshot: true,
            stream: ['low', 'medium', 'high'],
            liveView: [],
            zones: [],
          },
        ],
        next: null,
        suggested: { ...settings, items: [{ ...camera, snapshot: false }] },
      },
    },
  },
  signInRefused: {
    input: { action: 'signIn', draft, identity, login: { kind: 'api_key', key: 'another-made-up-key' } },
    output: { status: 'failed', problem: 'login_refused', draft, triesLeft: 4 },
  },
  preview: {
    input: { action: 'preview', revision: 3, change: { kind: 'save', draft, settings } },
    output: {
      status: 'preview',
      revision: 3,
      confirm,
      expires: later,
      kind: 'add',
      name: 'Porch cameras',
      protection: 'pinned',
      network: { address: '192.168.4.2', port: 443, effect: 'open' },
      items: { added: 1, changed: 0, removed: 0 },
      uses: [],
      usesMore: 0,
    },
  },
  confirm: {
    input: { action: 'confirm', confirm, request: 'save-0001-porch' },
    output: {
      status: 'saved',
      request: 'save-0001-porch',
      again: false,
      connection: consoleRow,
      revision: 4,
      ...undo,
    },
  },
  topics: {
    input: { action: 'topics', connection: broker },
    output: {
      status: 'topics',
      topics: [
        { topic: 'zigbee2mqtt/hall', access: 'read' },
        { topic: 'zigbee2mqtt/hall/set', access: 'write' },
      ],
      next: null,
    },
  },
  openBroker: {
    input: {
      action: 'preview',
      revision: 4,
      change: { kind: 'save', draft, settings: { name: 'Message broker', on: true, items: [] } },
    },
    output: { status: 'refused', why: 'needs_understood', revision: 4 },
  },
} as const;

const weather = {
  area: true,
  sensors: { temperature: 'garden-sensor.temperature', humidity: null, rain: null, wind: null, light: null },
  uses: { dashboard: true, energy: true, climate: false, water: true, rules: [] },
  panels: [
    { name: 'South roof', kWp: 4.2, tilt: 35, direction: 170 },
    { name: 'Garage', kWp: 1.6, tilt: 10, direction: 260 },
  ],
  inverterKw: 5,
} as const;
const square = { south: 50, west: 5, north: 55, east: 10 } as const;
const solar = {
  today: 0,
  tomorrow: 6.3,
  hours: [
    { at: '2026-12-11T10:00:00Z', kWh: 1.1 },
    { at: '2026-12-11T11:00:00Z', kWh: 1.4 },
  ],
  learned: 0.94,
} as const;
const status = {
  revision: 2,
  settings: weather,
  area: {
    state: 'ready',
    square,
    made: '2026-12-10T12:00:00Z',
    until: '2026-12-13T12:00:00Z',
    credit: {
      text: 'Contains modified ECMWF open data',
      url: 'https://creativecommons.org/licenses/by/4.0/',
    },
  },
  candidates: [{ sensor: 'temperature', value: 'garden-sensor.temperature', name: 'Garden sensor' }],
  hours: [{ at: '2026-12-10T20:00:00Z', temperature: 4.1, rain: 35, sky: 'cloudy' }],
  solar,
  older: [],
} as const;

export const WEATHER_SETUP_EXAMPLES = {
  status: { input: { action: 'status' }, output: { status: 'status', weather: status } },
  preview: {
    input: { action: 'preview', revision: 1, change: { kind: 'settings', settings: weather } },
    output: {
      status: 'preview',
      revision: 1,
      confirm,
      expires: later,
      fetches: square,
      solar,
      loses: [],
      losesMore: 0,
    },
  },
  confirm: {
    input: { action: 'confirm', confirm, request: 'save-0002-weather' },
    output: { status: 'saved', request: 'save-0002-weather', again: false, weather: status, ...undo },
  },
} as const;

const letterbox = {
  source: 'he_ffffffffffffffff',
  kind: 'webhook',
  name: 'Letterbox',
  value: 'event.letterbox',
  state: 'ready',
  from: null,
  auth: 'key',
  url: 'http://192.168.4.10:4792/api/webhook/letterbox',
  broker: null,
  rules: 0,
  last: null,
  until: null,
  takenOver: false,
} as const;

export const EVENTS_SETUP_EXAMPLES = {
  list: {
    input: { action: 'list' },
    output: { status: 'list', revision: 7, sources: [letterbox], presence: [], prices: [], next: null },
  },
  addWebhook: {
    input: {
      action: 'preview',
      revision: 6,
      change: {
        kind: 'add',
        name: 'Letterbox',
        word: 'letterbox',
        fields: [],
        spec: { kind: 'webhook', auth: 'key', methods: ['POST'] },
      },
    },
    output: {
      status: 'preview',
      revision: 6,
      confirm,
      expires: later,
      rules: [],
      rulesMore: 0,
      anyone: false,
      next: [],
    },
  },
  whoHasTheCalendar: {
    input: {
      action: 'preview',
      revision: 6,
      change: {
        kind: 'add',
        name: 'Holidays',
        word: 'holidays',
        fields: [],
        spec: {
          kind: 'calendar',
          calendar: {
            from: 'server',
            address: '192.168.4.60',
            port: 443,
            path: '/calendars/holidays.ics',
            login: { username: 'home', password: 'made-up-0004' },
          },
        },
      },
    },
    output: { status: 'answers', revision: 6, identity, problem: null },
  },
  confirmWebhook: {
    input: { action: 'confirm', confirm, request: 'save-0003-letterbox' },
    output: {
      status: 'saved',
      request: 'save-0003-letterbox',
      again: false,
      revision: 7,
      row: letterbox,
      once: { url: letterbox.url, auth: 'key', secret: 'Bearer made-up-key-shown-once-in-examples' },
      ...undo,
    },
  },
  addTopic: {
    input: {
      action: 'preview',
      revision: 7,
      change: {
        kind: 'add',
        name: 'Hall button',
        word: 'hall-button',
        fields: [],
        spec: { kind: 'mqtt', broker, topic: 'hall/button', payload: 'pressed', stamp: null },
      },
    },
    output: {
      status: 'preview',
      revision: 7,
      confirm,
      expires: later,
      rules: [],
      rulesMore: 0,
      anyone: true,
      next: [],
    },
  },
  listen: {
    input: { action: 'listen', source: letterbox.source },
    output: { status: 'listening', until: later, heard: { at, fields: [] }, refused: 0 },
  },
} as const;
