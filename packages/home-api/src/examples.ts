/**
 * Examples of every call, error, widget view, live message, frame and ask of the Home box, taken from the design's
 * made-up home (the Kitchen, the gate, the ventilation). Each fits this definition; the ones under `REFUSED` must not.
 * Whombat's apps and the Home box test their own code against the same examples.
 */
import type { HomeCallName } from './calls.js';
import type { HomeErrorCode } from './errors.js';
import type { BoxAskName } from './link.js';
import type { Value } from './model.js';
import type { HomeWidgetViewName } from './widgets.js';

const AT = '2026-12-12T14:32:00+01:00';
/** The Home box's made-up peer id (its public key), as `box.status` shows it, and its fingerprint and handle. */
const HOME_BOX_PEER_ID = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const HOME_BOX_FINGERPRINT = 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB';
const HOME_BOX_HANDLE = 'nhzrp4zb';
const v = (id: string, name: string, reading: Value['reading'], since = AT): Value => ({
  id,
  name,
  reading,
  since,
  compare: 'matches',
});
const temp = (value: number) => ({ kind: 'number', value, unit: '°C' }) as const;

const thermostat = {
  id: 'kitchen-thermostat',
  name: 'Thermostat',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'climate',
  maker: 'knx',
  where: '3/1/2',
  main: v('kitchen-thermostat.temperature', 'Temperature', temp(21.8)),
  more: [
    v('kitchen-thermostat.set-to', 'Set to', temp(21.5), '2026-12-12T06:30:00+01:00'),
    v('kitchen-thermostat.heating', 'Heating', { kind: 'number', value: 12, unit: '%' }),
  ],
  compare: 'matches',
} as const;
/** The thermostat's set point: 5 to 30 °C in half degrees. */
const SET_TO_RANGE = { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } as const;
/** A blind or a valve: 0 to 100 % in steps of one. */
const PERCENT_RANGE = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;

/** The thermostat's fourth value: its mode, on its page but not on its row. */
const thermostatMode = v('kitchen-thermostat.mode', 'Mode', { kind: 'state', state: 'comfort' });

const kitchenCard = {
  id: 'kitchen',
  name: 'Kitchen',
  floor: 'ground-floor',
  outside: false,
  temperature: 21.8,
  facts: [
    { fact: 'lights', on: 3, of: 6 },
    { fact: 'blinds', closed: 0 },
    { fact: 'humidity', percent: 49 },
    { fact: 'someone_here', since: '2026-12-12T14:21:00+01:00' },
    { fact: 'power', watts: 412 },
  ],
  devices: 14,
} as const;

const gate = {
  id: 'gate-today',
  device: 'garden-gate',
  value: 'garden-gate.open',
  name: 'Gate',
  place: 'Garden',
  maker: 'knx',
  where: '4/3/1',
  home: { kind: 'open', open: false },
  homeAssistant: { kind: 'open', open: true },
  since: '2026-12-12T09:14:00+01:00',
  until: null,
  homeWasRight: null,
} as const;

const paired = {
  paired: true,
  homeBox: {
    key: HOME_BOX_PEER_ID,
    fingerprint: HOME_BOX_FINGERPRINT,
    version: '0.1.0',
    api: { major: 1, minor: 0 },
  },
  pairedAt: '2026-12-09T10:02:00+01:00',
  pairedBy: 'Mara Okafor',
  link: { state: 'connected', since: '2026-12-12T03:12:00+01:00' },
  mode: 'watching',
} as const;

const week = [
  { day: '2026-12-09', state: 'clean', homeWasRight: 0, toExplain: 0 },
  { day: '2026-12-10', state: 'clean', homeWasRight: 0, toExplain: 0 },
  { day: '2026-12-11', state: 'clean', homeWasRight: 1, toExplain: 0 },
  { day: '2026-12-12', state: 'today', homeWasRight: 0, toExplain: 3 },
  { day: '2026-12-13', state: 'later', homeWasRight: 0, toExplain: 0 },
  { day: '2026-12-14', state: 'later', homeWasRight: 0, toExplain: 0 },
  { day: '2026-12-15', state: 'later', homeWasRight: 0, toExplain: 0 },
] as const;

/** One input and one answer for every call. */
/** A made-up recovery code, in the code's own letters. */
export const RECOVERY_CODE = 'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQT';

/** What the made-up home reads: the KNX/IP interface, the Victron, the charger, the ventilation and two Shellys. */
const sources = {
  settings: {
    knx: { on: true, interface: '10.100.20.2' },
    victron: { on: true, address: '10.100.20.112', every: 5 },
    charger: { on: true, address: '10.100.20.114', every: 10 },
    menerga: { on: true, address: '10.100.20.15', every: 30 },
    shelly: {
      on: true,
      devices: [
        { address: '10.100.20.41', generation: 2, sleeps: false, name: 'Dishwasher' },
        { address: '10.100.20.42', generation: 3, sleeps: true, name: 'Garden door' },
      ],
    },
  },
  state: [
    { maker: 'knx', state: 'reading', devices: 124, lastAt: AT },
    { maker: 'victron', state: 'reading', devices: 1, lastAt: AT },
    { maker: 'charger', state: 'reading', devices: 1, lastAt: AT },
    { maker: 'menerga', state: 'unreachable', devices: 1, lastAt: '2026-12-12T09:02:00+01:00' },
    { maker: 'shelly', state: 'waiting', devices: 2, lastAt: null },
  ],
  shellyPushPort: 4785,
} as const;

export const CALL_EXAMPLES = {
  'box.status': { input: {}, output: paired },
  'pair.begin': {
    input: {},
    output: {
      waiting: [{ box: HOME_BOX_HANDLE, address: '10.100.20.40', since: '2026-12-09T09:58:00+01:00' }],
    },
  },
  'pair.prove': { input: { box: HOME_BOX_HANDLE, letters: 'KXQMTR' }, output: paired },
  unpair: { input: {}, output: { unpaired: true } },
  overview: {
    input: {},
    output: {
      mode: 'watching',
      devices: 145,
      values: 312,
      tiles: {
        lights: { on: 8, of: 60, rooms: 5 },
        open: { count: 1, first: { device: 'bathroom-window', name: 'Window', room: 'Bathroom' } },
        using: { watts: 1900, fromSun: 600 },
        battery: { percent: 64, watts: 400 },
        outside: { temperature: 4.2, humidity: 89, room: 'garden', roomName: 'Garden' },
      },
      floors: [{ id: 'ground-floor', name: 'Ground floor', rooms: [kitchenCard] }],
      noRoom: {
        devices: 6,
        kinds: [
          { maker: 'knx', kind: 'interface', count: 1 },
          { maker: 'knx', kind: 'button', count: 2 },
          { maker: 'shelly', kind: 'power', count: 3 },
        ],
      },
      compare: { toExplain: 3 },
    },
  },
  room: {
    input: { room: 'kitchen' },
    output: {
      room: kitchenCard,
      floorName: 'Ground floor',
      tiles: {
        temperature: { now: 21.8, setTo: 21.5 },
        humidity: 49,
        lights: { on: 3, of: 6, since: '2026-12-12T13:58:00+01:00' },
        power: { watts: 412, from: ['Dishwasher', 'Fridge'] },
      },
      groups: [{ group: 'climate', devices: [thermostat] }],
    },
  },
  devices: {
    input: { maker: 'knx', limit: 1 },
    output: {
      rows: [thermostat],
      total: 124,
      counts: {
        all: 145,
        differs: 2,
        makers: [
          { maker: 'knx', count: 124 },
          { maker: 'shelly', count: 18 },
        ],
      },
      next: 'a1',
    },
  },
  device: {
    input: { device: 'kitchen-thermostat' },
    output: {
      device: thermostat,
      values: [thermostat.main, ...thermostat.more, thermostatMode],
      groups: [],
      source: {
        via: 'knx',
        interface: '10.100.20.2',
        groups: [
          { value: 'kitchen-thermostat.temperature', address: '3/1/2', type: '9.001' },
          { value: 'kitchen-thermostat.set-to', address: '3/2/2', type: '9.001' },
          { value: 'kitchen-thermostat.heating', address: '3/3/2', type: '5.001' },
          { value: 'kitchen-thermostat.mode', address: '3/4/2', type: '20.102' },
        ],
        sends: 'nothing',
      },
      comparison: {
        entities: ['climate.kitchen'],
        matchNow: 4,
        of: 4,
        week: { readings: 1616, differed: 0, since: '2026-12-09T00:00:00+01:00' },
      },
      chart: ['kitchen-thermostat.temperature'],
    },
  },
  history: {
    input: { values: ['kitchen-thermostat.temperature'], day: '2026-12-12' },
    output: {
      day: '2026-12-12',
      start: '2026-12-12T00:00:00+01:00',
      step: 900,
      series: [
        {
          value: 'kitchen-thermostat.temperature',
          unit: '°C',
          home: [19.4, 19.3, null, 19.3],
          homeAssistant: [19.4, 19.3, 19.3, 19.2],
        },
      ],
    },
  },
  energy: {
    input: {},
    output: {
      now: { sun: 600, battery: { percent: 64, watts: 400 }, grid: 1700, using: 1900 },
      today: { sun: 3.1, grid: 18.4, using: 21 },
      batteryLowest: { percent: 41, at: '2026-12-12T08:30:00+01:00' },
      victron: {
        device: 'victron-gx',
        values: [v('victron-gx.battery', 'Battery', { kind: 'number', value: 64, unit: '%' })],
      },
      charger: {
        device: 'car-charger',
        state: 'connected',
        watts: 0,
        lastCharge: { kWh: 18.2, ended: '2026-12-10T07:15:00+01:00' },
      },
      shellys: [{ device: 'utility-room-heat-pump', name: 'Heat pump', room: 'Utility room', watts: 820 }],
      readEvery: [
        { maker: 'victron', seconds: 5 },
        { maker: 'charger', seconds: 10 },
        { maker: 'menerga', seconds: 30 },
      ],
      chart: { using: 'victron-gx.using', sun: 'victron-gx.sun', battery: 'victron-gx.battery' },
    },
  },
  compare: {
    input: {},
    output: {
      check: { day: 4, cleanInARow: 3, ended: null },
      week,
      values: { total: 312, match: 310, differ: 2 },
      differences: [gate],
      next: null,
      sameWhen: {
        temperature: { within: 0.2 },
        humidity: { within: 2 },
        power: { withinPercent: 2, orWatts: 10 },
        positions: { within: 2 },
        states: { within: 10 },
      },
    },
  },
  'compare.homeIsRight': {
    input: { difference: 'gate-today' },
    output: {
      difference: { ...gate, homeWasRight: { by: 'Mara Okafor', at: AT } },
      day: { ...week[3], homeWasRight: 1, toExplain: 2 },
    },
  },
  'import.preview': {
    input: { from: { kind: 'home_assistant' } },
    output: {
      preview: 'first-bring-in',
      readAt: '2026-12-09T10:12:00+01:00',
      until: '2026-12-09T10:42:00+01:00',
      floors: 4,
      rooms: 15,
      devices: 145,
      values: 312,
      makers: [{ maker: 'knx', devices: 124, values: 254, kinds: [{ kind: 'light', count: 52 }] }],
      knxInterface: '10.100.20.2',
      needsLook: [
        { look: 'no_room', devices: 6 },
        { look: 'address_twice', addresses: ['1/5/2', '1/5/3'], names: ['Barn lights'] },
      ],
      leftOut: [
        { what: 'zigbee', count: 12 },
        { what: 'cloud', count: 9 },
        { what: 'automations', count: 38 },
        { what: 'scenes', count: 11 },
      ],
      adds: 145,
    },
  },
  'import.commit': { input: { preview: 'first-bring-in' }, output: { added: 145, rooms: 15 } },
  settings: {
    input: {},
    output: {
      homeBox: {
        version: '0.1.0',
        api: { major: 1, minor: 0 },
        startedAt: '2026-12-12T03:11:00+01:00',
        storage: { used: 3_221_225_472, total: 128_035_676_160 },
      },
      reads: [
        { maker: 'knx', devices: 124, every: null },
        { maker: 'victron', devices: 1, every: 5 },
      ],
      updates: {
        channel: 'stable',
        state: 'up_to_date',
        available: null,
        checkedAt: '2026-12-12T04:00:00+01:00',
      },
      backups: {
        last: { at: '2026-12-12T03:10:00+01:00', bytes: 224_395_264 },
        next: '2026-12-13T03:10:00+01:00',
        recovery: 'written',
      },
      homeAssistant: { url: 'http://10.100.20.10:8123', reachable: true },
    },
  },
  widget: {
    input: { ref: 'homebox:lights:kitchen' },
    output: {
      view: 'lights',
      at: AT,
      place: { kind: 'room', id: 'kitchen', name: 'Kitchen' },
      on: 3,
      of: 6,
      rows: [
        { row: 'light', device: 'kitchen-ceiling', name: 'Ceiling', on: true, level: 80 },
        { row: 'light', device: 'kitchen-pantry', name: 'Pantry', on: false, level: null },
      ],
    },
  },
  sources: { input: {}, output: sources },
  'sources.set': { input: sources.settings, output: sources },
  'compare.mapping': {
    input: { maker: 'victron', unmapped: false, limit: 50 },
    output: {
      rows: [
        {
          value: 'victron-gx.battery',
          device: 'victron-gx',
          name: 'Battery',
          maker: 'victron',
          entity: 'sensor.victron_battery_soc',
          suggested: 'sensor.victron_battery_soc',
          fromBringIn: false,
        },
        {
          value: 'victron-gx.sun',
          device: 'victron-gx',
          name: 'Sun',
          maker: 'victron',
          entity: null,
          suggested: 'sensor.victron_pv_power',
          fromBringIn: false,
        },
      ],
      total: 2,
      unmapped: 1,
      next: null,
    },
  },
  'compare.map': {
    input: { map: [{ value: 'victron-gx.sun', entity: 'sensor.victron_pv_power' }] },
    output: { mapped: 2, unmapped: 0 },
  },
  'shadow.check': {
    input: {},
    output: {
      ready: false,
      at: AT,
      checks: [
        { check: 'core', ok: true, missing: [] },
        { check: 'drivers', ok: true, missing: [] },
        { check: 'store', ok: true, missing: [] },
        { check: 'home_assistant', ok: true, missing: [] },
        { check: 'makers', ok: false, missing: ['menerga'] },
        { check: 'mapping', ok: true, missing: [] },
      ],
      makers: [
        { maker: 'knx', readings: 18_211, lastAt: AT, ok: true },
        { maker: 'menerga', readings: 0, lastAt: null, ok: false },
      ],
    },
  },
  'shadow.week': {
    input: {},
    output: {
      verdict: 'running',
      passed: null,
      cleanInARow: 3,
      days: [
        {
          day: '2026-12-09',
          state: 'short',
          coverage: 41.5,
          longestGap: 0,
          toExplain: 0,
          makers: ['knx', 'victron'],
        },
        {
          day: '2026-12-10',
          state: 'clean',
          coverage: 99.8,
          longestGap: 70,
          toExplain: 0,
          makers: ['knx', 'shelly', 'victron', 'charger', 'menerga'],
        },
        {
          day: '2026-12-12',
          state: 'today',
          coverage: 60.4,
          longestGap: 35,
          toExplain: 2,
          makers: ['knx', 'shelly', 'victron', 'charger', 'menerga'],
        },
      ],
      needs: {
        days: 7,
        maxGapSeconds: 600,
        minCoverage: 95,
        makers: ['knx', 'shelly', 'victron', 'charger', 'menerga'],
      },
    },
  },
  'recovery.written': { input: {}, output: { recovery: 'written' } },
  'backup.restore': {
    input: { name: 'home-20261212T021000Z.backup', recoveryCode: RECOVERY_CODE },
    output: { restored: true, from: '2026-12-12T03:10:00+01:00' },
  },
  backups: {
    input: {},
    output: {
      backups: [
        { name: 'home-20261211T021000Z.backup', bytes: 224_002_048, at: '2026-12-11T03:10:00+01:00' },
        { name: 'home-20261212T021000Z.backup', bytes: 224_395_264, at: '2026-12-12T03:10:00+01:00' },
      ],
      place: true,
    },
  },
  'backups.delete': { input: { name: 'home-20261211T021000Z.backup' }, output: { deleted: true } },
  control: {
    input: { device: 'kitchen-ceiling', control: 'on', value: true, request: 'tap-7Qm2xK9a' },
    output: {
      request: 'tap-7Qm2xK9a',
      value: 'kitchen-ceiling.on',
      outcome: 'confirmed',
      reading: { kind: 'on', on: true },
      at: AT,
      again: false,
    },
  },
  pause: { input: {}, output: { paused: false, since: null, by: null } },
  'pause.set': {
    input: { paused: true },
    output: { paused: true, since: AT, by: 'Mara Okafor' },
  },
} as const satisfies Record<HomeCallName, { input: unknown; output: unknown }>;

/* Home API 1.2: control -------------------------------------------------------------------------------------------- */

const lastSetToByScreen = {
  request: 'plus-9Tn3VbWe',
  by: { who: 'screen', name: 'Kitchen wall' },
  at: '2026-12-12T14:10:00+01:00',
  wanted: temp(21.5),
  state: 'confirmed',
} as const;

/** The thermostat as a Home box at 1.2 shows it to a person: its set point writable, the rest read. */
const thermostat12 = {
  ...thermostat,
  main: {
    ...thermostat.main,
    writable: false,
    range: { kind: 'number', min: -20, max: 50, step: 0.1, unit: '°C' },
  },
  more: [
    { ...thermostat.more[0], writable: true, range: SET_TO_RANGE, lastSet: lastSetToByScreen },
    { ...thermostat.more[1], writable: false, range: null, lastSet: null },
  ],
} as const;

/** One of the floor heating's valves: a kind of its own from 1.2, how far open, set by hand. */
const kitchenValve = {
  id: 'kitchen-floor-valve',
  name: 'Floor heating',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'valve',
  maker: 'knx',
  where: '3/3/7',
  main: {
    ...v('kitchen-floor-valve.position', 'Open', { kind: 'number', value: 35, unit: '%' }),
    writable: true,
    range: PERCENT_RANGE,
    lastSet: null,
  },
  more: [],
  compare: 'matches',
} as const;

const charger12 = {
  id: 'car-charger',
  name: 'Car charger',
  room: null,
  roomName: null,
  kind: 'charger',
  maker: 'charger',
  where: 'Modbus 1',
  main: {
    ...v('car-charger.charging', 'Charging', { kind: 'on', on: false }),
    writable: true,
    range: { kind: 'on' },
    lastSet: null,
  },
  more: [
    {
      ...v('car-charger.current', 'Current', { kind: 'number', value: 16, unit: 'A' }),
      writable: true,
      range: { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' },
      lastSet: {
        request: 'slide-2Kd7NwQs',
        by: { who: 'person', name: 'Mara Okafor' },
        at: '2026-12-12T13:40:00+01:00',
        wanted: { kind: 'number', value: 10, unit: 'A' },
        state: 'overridden',
      },
    },
  ],
  compare: 'not_compared',
} as const;

const paused = { paused: true, since: '2026-12-12T14:02:00+01:00', by: 'Mara Okafor' } as const;

/**
 * Answers as a Home box at 1.2 gives them to an asker at 1.2: Home switches, values say whether they may be set and
 * what may, each source what it sends, valves are valves. `answerForMinor` turns each into what an asker at 1.1 hears.
 */
export const SWITCHING_EXAMPLES = [
  { call: 'box.status', input: {}, output: { ...paired, mode: 'switching' } },
  {
    call: 'overview',
    input: {},
    output: {
      ...CALL_EXAMPLES.overview.output,
      mode: 'switching',
      noRoom: {
        devices: 7,
        kinds: [
          ...CALL_EXAMPLES.overview.output.noRoom.kinds,
          { maker: 'knx', kind: 'climate', count: 1 },
          { maker: 'knx', kind: 'valve', count: 1 },
        ],
      },
      pause: paused,
    },
  },
  {
    call: 'room',
    input: { room: 'kitchen' },
    output: {
      ...CALL_EXAMPLES.room.output,
      groups: [{ group: 'climate', devices: [thermostat12, kitchenValve] }],
    },
  },
  {
    call: 'device',
    input: { device: 'kitchen-thermostat' },
    output: {
      ...CALL_EXAMPLES.device.output,
      device: thermostat12,
      values: [...thermostat12.more, thermostat12.main, { ...thermostatMode, writable: false }],
      source: {
        ...CALL_EXAMPLES.device.output.source,
        sends: { groups: [{ value: 'kitchen-thermostat.set-to', address: '3/2/1', type: '9.001' }] },
      },
    },
  },
  {
    call: 'device',
    input: { device: 'car-charger' },
    output: {
      device: charger12,
      values: [charger12.main, ...charger12.more],
      groups: [],
      source: {
        via: 'modbus',
        address: '10.100.20.114',
        unit: 1,
        every: 10,
        values: 6,
        oneAtATime: true,
        sends: {
          registers: [
            { value: 'car-charger.charging', unit: 1, register: 5010, words: 1 },
            { value: 'car-charger.current', unit: 1, register: 5016, words: 1 },
          ],
        },
      },
      comparison: null,
      chart: ['car-charger.current'],
    },
  },
  {
    call: 'widget',
    input: { ref: 'homebox:room:kitchen' },
    output: {
      view: 'room',
      at: AT,
      paused: false,
      room: 'kitchen',
      roomName: 'Kitchen',
      temperature: 21.8,
      humidity: 49,
      setTo: 21.5,
      heating: 12,
      someoneHere: true,
      lights: {
        on: 1,
        of: 2,
        rows: [
          {
            row: 'light',
            device: 'kitchen-ceiling',
            name: 'Ceiling',
            on: true,
            level: 80,
            controls: { on: 'on', level: 'brightness' },
          },
          {
            row: 'light',
            device: 'kitchen-pantry',
            name: 'Pantry',
            on: false,
            level: null,
            controls: { on: 'on', level: null },
          },
        ],
      },
      setpoint: { device: 'kitchen-thermostat', control: 'set-to', range: SET_TO_RANGE },
    },
  },
  {
    call: 'widget',
    input: { ref: 'homebox:blinds:living-room' },
    output: {
      view: 'blinds',
      at: AT,
      paused: true,
      place: { kind: 'room', id: 'living-room', name: 'Living room' },
      rows: [
        {
          row: 'blind',
          device: 'living-room-blind-left',
          name: 'Blind left',
          closed: 30,
          controls: { closed: 'closed' },
        },
      ],
    },
  },
  {
    call: 'widget',
    input: { ref: 'homebox:door:garden-gate' },
    output: {
      view: 'door',
      at: AT,
      paused: false,
      device: 'garden-gate',
      name: 'Gate',
      roomName: 'Garden',
      open: false,
      since: '2026-12-12T09:14:00+01:00',
      compare: 'matches',
      controls: { open: 'open' },
    },
  },
  {
    call: 'shadow.week',
    input: {},
    output: { ...CALL_EXAMPLES['shadow.week'].output, verdict: 'superseded' },
  },
  {
    call: 'import.preview',
    input: {},
    output: {
      ...CALL_EXAMPLES['import.preview'].output,
      makers: [
        {
          maker: 'knx',
          devices: 124,
          values: 254,
          kinds: [
            { kind: 'light', count: 52 },
            { kind: 'climate', count: 15 },
            { kind: 'valve', count: 22 },
          ],
        },
      ],
    },
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; output: unknown }[];

/** A screen in the kitchen as Whombat names it when it controls, with the Home widgets it shows. */
export const SCREEN_ASKER = {
  who: 'screen',
  screen: 'scr_kitchen-wall',
  locked: true,
  name: 'Kitchen wall',
  shows: [
    'homebox:room:kitchen',
    'homebox:blinds:ground-floor',
    'homebox:energy',
    'homebox:door:garden-gate',
  ],
} as const;

/** The wall screen's widgets in the design, each with its ref: one of every view. */
export const WIDGET_EXAMPLES = [
  {
    ref: 'homebox:room:kitchen',
    view: {
      view: 'room',
      at: AT,
      room: 'kitchen',
      roomName: 'Kitchen',
      temperature: 21.8,
      humidity: 49,
      setTo: 21.5,
      heating: 12,
      someoneHere: true,
      lights: {
        on: 3,
        of: 4,
        rows: [
          { row: 'light', device: 'kitchen-ceiling', name: 'Ceiling', on: true, level: 80 },
          { row: 'light', device: 'kitchen-island', name: 'Kitchen island', on: true, level: null },
          { row: 'light', device: 'kitchen-cupboards', name: 'Under the cupboards', on: true, level: 60 },
          { row: 'light', device: 'kitchen-dining-table', name: 'Dining table', on: false, level: null },
        ],
      },
    },
  },
  {
    ref: 'homebox:lights',
    view: {
      view: 'lights',
      at: AT,
      place: { kind: 'home' },
      on: 8,
      of: 21,
      rows: [
        { row: 'room', room: 'living-room', name: 'Living room', on: 2, of: 5 },
        { row: 'room', room: 'kitchen', name: 'Kitchen', on: 3, of: 4 },
        { row: 'room', room: 'hall', name: 'Hall', on: 1, of: 1 },
        { row: 'room', room: 'garden', name: 'Garden', on: 0, of: 3 },
      ],
    },
  },
  {
    ref: 'homebox:blinds:ground-floor',
    view: {
      view: 'blinds',
      at: AT,
      place: { kind: 'floor', id: 'ground-floor', name: 'Ground floor' },
      rows: [
        { row: 'room', room: 'living-room', name: 'Living room', closed: 30, blinds: 3 },
        { row: 'room', room: 'kitchen', name: 'Kitchen', closed: 0, blinds: 2 },
        { row: 'room', room: 'office', name: 'Office', closed: 60, blinds: 1 },
      ],
    },
  },
  {
    ref: 'homebox:blinds:living-room',
    view: {
      view: 'blinds',
      at: AT,
      place: { kind: 'room', id: 'living-room', name: 'Living room' },
      rows: [
        { row: 'blind', device: 'living-room-blind-left', name: 'Blind left', closed: 30 },
        { row: 'blind', device: 'living-room-blind-right', name: 'Blind right', closed: null },
      ],
    },
  },
  {
    ref: 'homebox:climate:kitchen',
    view: {
      view: 'climate',
      at: AT,
      room: 'kitchen',
      roomName: 'Kitchen',
      temperature: 21.8,
      setTo: 21.5,
      heating: 12,
      humidity: 49,
    },
  },
  {
    ref: 'homebox:energy',
    view: { view: 'energy', at: AT, sun: 600, battery: { percent: 64, watts: 400 }, grid: 1700, using: 1900 },
  },
  {
    ref: 'homebox:charger',
    view: {
      view: 'charger',
      at: AT,
      state: 'connected',
      watts: 0,
      lastCharge: { kWh: 18.2, ended: '2026-12-10T07:15:00+01:00' },
    },
  },
  {
    ref: 'homebox:ventilation',
    view: {
      view: 'ventilation',
      at: AT,
      state: 'normal',
      temperature: 21.2,
      attention: [
        {
          id: 'ventilation.exhaust-filter',
          name: 'Exhaust filter',
          reading: { kind: 'state', state: 'change_soon' },
          since: '2026-12-12T06:00:00+01:00',
          compare: 'differs',
        },
      ],
      differs: ['Exhaust filter'],
    },
  },
  {
    ref: 'homebox:door:garden-gate',
    view: {
      view: 'door',
      at: AT,
      device: 'garden-gate',
      name: 'Gate',
      roomName: 'Garden',
      open: false,
      since: '2026-12-12T09:14:00+01:00',
      compare: 'differs',
    },
  },
] as const satisfies readonly { ref: string; view: { view: HomeWidgetViewName; [field: string]: unknown } }[];

/** One of each live message kind. */
export const LIVE_EXAMPLES = [
  { kind: 'pairing', paired: true },
  { kind: 'link', state: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  {
    kind: 'values',
    at: AT,
    changes: [
      {
        value: 'kitchen-thermostat.temperature',
        device: 'kitchen-thermostat',
        reading: temp(21.9),
        compare: 'matches',
      },
    ],
  },
  { kind: 'compare', toExplain: 2, values: { total: 312, match: 310, differ: 2 }, cleanInARow: 3 },
  {
    kind: 'box',
    version: '0.1.0',
    updates: 'up_to_date',
    lastBackup: { at: '2026-12-12T03:10:00+01:00', bytes: 224_395_264 },
  },
  { kind: 'changed', what: ['rooms', 'devices'] },
  { kind: 'control', paused: true, since: '2026-12-12T14:02:00+01:00', by: 'Mara Okafor' },
] as const;

/** Live values from 1.2: one a control confirms, one on its way, and one something else changed after Whombat set it. */
export const CONTROL_LIVE_EXAMPLE = {
  kind: 'values',
  at: AT,
  changes: [
    {
      value: 'kitchen-ceiling.on',
      device: 'kitchen-ceiling',
      reading: { kind: 'on', on: true },
      compare: 'not_compared',
      request: 'tap-7Qm2xK9a',
      confirmed: true,
    },
    {
      value: 'living-room-blind-left.closed',
      device: 'living-room-blind-left',
      reading: { kind: 'number', value: 40, unit: '%' },
      compare: 'not_compared',
      request: 'slide-4Hc8LpQz',
      confirmed: false,
    },
    {
      value: 'kitchen-thermostat.set-to',
      device: 'kitchen-thermostat',
      reading: temp(20),
      compare: 'matches',
      overridden: {
        request: 'plus-9Tn3VbWe',
        by: { who: 'screen', name: 'Kitchen wall' },
        at: '2026-12-12T14:10:00+01:00',
        wanted: temp(21.5),
      },
    },
  ],
} as const;

/** One frame of each kind on the link, and of the pairing. */
export const LINK_EXAMPLES = [
  { t: 'hello', api: { major: 1, minor: 0 }, whombat: { version: '3.253.0' } },
  { t: 'welcome', api: { major: 1, minor: 0 }, homeBox: { version: '0.1.0', mode: 'watching' } },
  { t: 'refused', reason: 'unsupported_version', api: { major: 2, minor: 0 }, whoMustUpdate: 'whombat' },
  {
    t: 'ask',
    id: 'ask-00000001',
    asker: { who: 'person', person: 'p_mara', name: 'Mara Okafor', role: 'owner' },
    minor: 0,
    lang: 'en',
    call: 'room',
    input: { room: 'kitchen' },
    deadlineMs: 10_000,
  },
  { t: 'answer', id: 'ask-00000001', result: { ok: false, error: { code: 'not_found', what: 'room' } } },
  {
    t: 'ask',
    id: 'ask-00000002',
    asker: { who: 'person', person: 'p_mara', name: 'Mara Okafor', role: 'owner' },
    minor: 1,
    lang: 'en',
    call: 'import.preview',
    input: { from: { kind: 'home_assistant' } },
    attached: { kind: 'home_assistant_summary', bytes: 3, sha256: 'b'.repeat(64) },
    deadlineMs: 60_000,
  },
  { t: 'chunk', id: 'ask-00000002', seq: 0, last: true, data: 'e30K' },
  {
    t: 'ask',
    id: 'ask-00000003',
    asker: { who: 'person', person: 'p_mara', name: 'Mara Okafor', role: 'owner' },
    minor: 1,
    lang: 'en',
    call: 'unpair',
    input: {},
    deadlineMs: 5_000,
  },
  { t: 'answer', id: 'ask-00000003', result: { ok: true, output: { unpaired: true } } },
  { t: 'live', seq: 0, message: { kind: 'changed', what: ['settings'] } },
  {
    t: 'box_ask',
    id: 'box-00000001',
    ask: 'backup.put',
    input: { name: 'home-20261212T021000Z.backup', bytes: 3, sha256: 'a'.repeat(64) },
  },
  { t: 'chunk', id: 'box-00000001', seq: 0, last: true, data: 'AAEC' },
  { t: 'box_answer', id: 'box-00000001', result: { ok: true, output: { kept: true, at: AT } } },
  { t: 'ping', n: 7 },
  { t: 'pong', n: 7 },
] as const;

/**
 * One whole pairing, to check an implementation against: the Home box and Whombat as they see each other in Noise, the
 * letters, the `pairId`, the two CPace scalars (the 32 bytes each side's random source gave, as hex), and what each side
 * sends. Whombat's peer id is the made-up one of the test world's community box.
 */
export const PAIR_VECTOR = {
  homeBoxPeerId: HOME_BOX_PEER_ID,
  whombatPeerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  letters: 'KXQMTR',
  pairId: 'oaKjpKWmp6ipqqusra6vsA',
  whombatScalar: '11'.repeat(32),
  homeBoxScalar: '22'.repeat(32),
  whombatShare: 'aufjYtsVn9DVCKG2es2Q9UqUGTvz8ufgiC2QL3_jw0k',
  homeBoxShare: 'DF6c8kSyPnaqU-slPkEtPLtbx1s80aMQFPvrJcDmOEs',
  whombatConfirm: 'BRIiSLa83ihtv-OEIVZsWxpO7mrrS66dNFpOYkT7rk4',
  homeBoxConfirm: 'V7uTWgdtf-2jxkaA9s-LXLVkhMT7nykO-8d9dNou3FE',
} as const;

/** The pairing's frames in order, from `PAIR_VECTOR`, then every way the Home box refuses. */
export const PAIR_EXAMPLES = [
  { t: 'pair_ready', api: { major: 1, minor: 0 }, pairId: PAIR_VECTOR.pairId },
  {
    t: 'pair_start',
    api: { major: 1, minor: 0 },
    suite: 'CPACE-RISTR255-SHA512',
    share: PAIR_VECTOR.whombatShare,
  },
  { t: 'pair_share', share: PAIR_VECTOR.homeBoxShare },
  { t: 'pair_confirm', confirm: PAIR_VECTOR.whombatConfirm },
  {
    t: 'pair_done',
    confirm: PAIR_VECTOR.homeBoxConfirm,
    homeBox: { version: '0.1.0', api: { major: 1, minor: 0 } },
  },
  { t: 'pair_refused', reason: 'wrong_letters' },
  { t: 'pair_refused', reason: 'too_many_tries', until: '2026-12-09T10:05:00+01:00' },
  { t: 'pair_refused', reason: 'already_paired' },
  {
    t: 'pair_refused',
    reason: 'unsupported_version',
    api: { major: 2, minor: 0 },
    whoMustUpdate: 'whombat',
  },
] as const;

const SHA = 'a'.repeat(64);
const BACKUP = 'home-20261212T021000Z.backup';

/** One input and one answer for everything the Home box asks Whombat. */
export const BOX_ASK_EXAMPLES = {
  'backup.put': {
    input: { name: BACKUP, bytes: 224_395_264, sha256: SHA },
    output: { kept: true, at: '2026-12-12T03:10:00+01:00' },
  },
  'backup.list': {
    input: {},
    output: {
      backups: [
        { name: 'home-20261211T021000Z.backup', bytes: 224_002_048, at: '2026-12-11T03:10:00+01:00' },
        { name: BACKUP, bytes: 224_395_264, at: '2026-12-12T03:10:00+01:00' },
      ],
    },
  },
  'backup.get': { input: { name: BACKUP }, output: { name: BACKUP, bytes: 224_395_264, sha256: SHA } },
  'update.check': {
    input: { channel: 'stable', current: '0.1.0' },
    output: { available: { version: '0.1.1', bytes: 41_943_040, sha256: SHA } },
  },
  'update.get': {
    input: { channel: 'stable', version: '0.1.1' },
    output: { version: '0.1.1', bytes: 41_943_040, sha256: SHA },
  },
  'update.signed': {
    input: { channel: 'stable', version: '0.1.1' },
    output: {
      channel: {
        signed: { kind: 'home-update-channel', channel: 'stable', latest: '0.1.1' },
        signatures: [],
      },
      release: { signed: { kind: 'home-update-release', version: '0.1.1' }, signatures: [] },
    },
  },
  time: { input: {}, output: { now: AT } },
  'ha.states': {
    input: { entities: ['climate.kitchen', 'cover.garden_gate'] },
    output: {
      states: [
        {
          entity: 'climate.kitchen',
          state: 'heat',
          attributes: { current_temperature: 21.4, temperature: 21.5, friendly_name: 'Kitchen' },
          changedAt: '2026-12-12T06:30:00+01:00',
          updatedAt: AT,
        },
        {
          entity: 'cover.garden_gate',
          state: 'closed',
          attributes: { current_position: 0, device_class: 'gate' },
          changedAt: '2026-12-12T08:05:00+01:00',
          updatedAt: '2026-12-12T08:05:00+01:00',
        },
      ],
      readAt: AT,
    },
  },
} as const satisfies Record<BoxAskName, { input: unknown; output: unknown }>;

/** The made-up home's Home Assistant, as Whombat sums it up for Bring in from any of its three sources. */
export const HA_SUMMARY_EXAMPLE = {
  schema: 1,
  from: 'home_assistant',
  readAt: '2026-12-09T10:12:00+01:00',
  knx: {
    interface: '10.100.20.2',
    yaml: {
      light: [
        { name: 'Kitchen ceiling', address: '1/1/1', state_address: '1/1/2', brightness_address: '1/1/3' },
      ],
      cover: [{ name: 'Garden gate', move_long_address: '2/1/1', position_state_address: '2/1/4' }],
      sensor: [{ name: 'Kitchen temperature', state_address: '3/1/1', type: 'temperature' }],
    },
    ui: null,
  },
  areas: [
    { id: 'kitchen', name: 'Kitchen', floor: 'ground', aliases: [] },
    { id: 'garden', name: 'Garden', floor: null, aliases: [] },
  ],
  floors: [{ id: 'ground', name: 'Ground floor', level: 0, aliases: [] }],
  devices: [
    {
      id: 'dev-victron-gx',
      name: 'Victron GX',
      nameByUser: null,
      manufacturer: 'Victron Energy',
      model: 'Cerbo GX',
      area: null,
      integrations: ['victron'],
    },
  ],
  entities: [
    {
      entity: 'light.kitchen_ceiling',
      uniqueId: '1/1/1',
      platform: 'knx',
      name: null,
      originalName: 'Kitchen ceiling',
      area: 'kitchen',
      device: null,
      disabled: false,
      category: null,
    },
    {
      entity: 'sensor.victron_battery_soc',
      uniqueId: 'victron-gx-battery-soc',
      platform: 'victron',
      name: null,
      originalName: 'Battery',
      area: null,
      device: 'dev-victron-gx',
      disabled: false,
      category: null,
    },
  ],
  integrations: [
    { domain: 'knx', entries: 1 },
    { domain: 'zha', entries: 1 },
  ],
  automations: 38,
  scenes: 11,
} as const;

/** One of every reason a call gets no answer. */
export const ERROR_EXAMPLES = {
  not_paired: { code: 'not_paired' },
  unreachable: { code: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  unsupported_version: {
    code: 'unsupported_version',
    homeBox: { major: 2, minor: 0 },
    whoMustUpdate: 'whombat',
  },
  unknown_call: { code: 'unknown_call', call: 'lights.switch' },
  owners_only: { code: 'owners_only' },
  not_found: { code: 'not_found', what: 'room' },
  invalid_input: { code: 'invalid_input', paths: ['room'] },
  no_box_waiting: { code: 'no_box_waiting' },
  wrong_letters: { code: 'wrong_letters' },
  too_many_tries: { code: 'too_many_tries', until: '2026-12-09T10:05:00+01:00' },
  already_paired: { code: 'already_paired' },
  expired: { code: 'expired' },
  busy: { code: 'busy', until: '2026-12-09T10:15:00+01:00' },
  home_assistant: { code: 'home_assistant', problem: 'refused' },
  too_big: { code: 'too_big' },
  import_source: { code: 'import_source', source: 'github', problem: 'not_found' },
  wrong_recovery_code: { code: 'wrong_recovery_code' },
  paused: { code: 'paused', since: '2026-12-12T14:02:00+01:00', by: 'Mara Okafor' },
  out_of_range: { code: 'out_of_range', value: 'kitchen-thermostat.set-to', range: SET_TO_RANGE },
  not_controllable: { code: 'not_controllable', value: 'garden-gate.open', why: 'unlock_first' },
  not_confirmed: {
    code: 'not_confirmed',
    request: 'tap-7Qm2xK9a',
    value: 'kitchen-ceiling.on',
    sentAt: '2026-12-12T14:31:58+01:00',
  },
} as const satisfies { [C in HomeErrorCode]: { code: C; [field: string]: unknown } };

/** A device that doesn't answer a control, as a Home box at 1.2 says it. */
export const DEVICE_UNREACHABLE = {
  code: 'unreachable',
  since: '2026-12-12T09:02:00+01:00',
  device: 'menerga-ventilation',
} as const;

/** Inputs every answering side must refuse with `invalid_input`. */
export const REFUSED = [
  { call: 'room', input: {}, why: 'a room page names its room' },
  { call: 'room', input: { room: 'Kitchen' }, why: 'ids are lowercase' },
  { call: 'device', input: { device: 'kitchen thermostat' }, why: 'ids have no spaces' },
  { call: 'devices', input: { maker: 'zwave' }, why: 'unknown makers are refused' },
  { call: 'devices', input: { limit: 500 }, why: 'at most 200 rows at a time' },
  { call: 'compare', input: { after: 'not a cursor' }, why: 'a cursor is one the answer gave' },
  { call: 'history', input: { values: [], day: '2026-12-12' }, why: 'at least one value' },
  {
    call: 'history',
    input: { values: ['a.b', 'c.d', 'e.f', 'g.h', 'i.j'], day: '2026-12-12' },
    why: 'at most four values on a chart',
  },
  { call: 'pair.prove', input: { box: HOME_BOX_HANDLE, letters: 'KXQMT' }, why: 'six letters' },
  {
    call: 'pair.prove',
    input: { box: HOME_BOX_HANDLE, letters: 'KXQMTO' },
    why: 'O is not one of the letters',
  },
  { call: 'widget', input: { ref: 'homebox:room' }, why: 'a Room widget names its room' },
  { call: 'widget', input: { ref: 'homebox:energy:kitchen' }, why: 'Energy is the whole home' },
  { call: 'widget', input: { ref: 'server:kitchen' }, why: 'not a Home widget' },
  { call: 'widget', input: { ref: 'homebox:door' }, why: 'a Door widget names its door' },
  {
    call: 'sources.set',
    input: { ...sources.settings, victron: { on: true, address: '203.0.113.7', every: 5 } },
    why: 'a device is on the home network, never on the internet',
  },
  {
    call: 'sources.set',
    input: { ...sources.settings, menerga: { on: true, address: '10.100.20.15', every: 5 } },
    why: 'the ventilation is read at most every 30 seconds',
  },
  {
    call: 'sources.set',
    input: { ...sources.settings, knx: { on: true, interface: '10.100.20.2', write: true } },
    why: 'nothing makes Home send to the bus',
  },
  {
    call: 'import.preview',
    input: { from: { kind: 'github', repo: 'not a repository' } },
    why: 'a repository is owner/name',
  },
  {
    call: 'backup.restore',
    input: { name: 'home-20261212T021000Z.backup', recoveryCode: 'KXQ7-MTR4' },
    why: 'a recovery code is seven groups of four',
  },
  { call: 'compare.map', input: { map: [] }, why: 'at least one value' },
  {
    call: 'control',
    input: { device: 'kitchen-ceiling', control: 'on', value: true },
    why: 'a control has a request id',
  },
  {
    call: 'control',
    input: { device: 'kitchen-ceiling', control: 'on', value: true, request: 'short' },
    why: 'a request id is at least eight characters',
  },
  {
    call: 'control',
    input: {
      device: 'kitchen-ceiling',
      control: 'on',
      value: true,
      request: 'tap-7Qm2xK9a',
      address: '1/1/4',
    },
    why: 'nothing rides along to a device: no address, no register',
  },
  {
    call: 'control',
    input: { device: 'kitchen-ceiling', control: 'kitchen-ceiling.on', value: true, request: 'tap-7Qm2xK9a' },
    why: 'a control is the value’s own word, not its id',
  },
  {
    call: 'control',
    input: { device: 'kitchen-ceiling', control: 'on', value: { on: true }, request: 'tap-7Qm2xK9a' },
    why: 'a value is true or false, a number or a state’s word',
  },
  {
    call: 'control',
    input: { device: 'kitchen-thermostat', control: 'set-to', value: Number.NaN, request: 'tap-7Qm2xK9a' },
    why: 'a number is a number',
  },
  { call: 'pause.set', input: {}, why: 'pause says paused or not' },
  { call: 'pause.set', input: { paused: true, until: AT }, why: 'a pause lasts until an owner lets go' },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
