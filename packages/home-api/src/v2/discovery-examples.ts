/**
 * Examples of Home API 2.6's passive network discovery, vendor brands, and direct home management, in the made-up
 * home (Linden Lane, `10.100.20.x`). `examples.ts` merges these with the rest.
 */
import { defaultBrandForMaker } from '../common.js';
import { CALL_EXAMPLES as CALLS_1 } from '../examples.js';

const SEEN = '2026-12-12T14:30:00+01:00';

export const DISCOVERED_SHELLY = {
  id: 'shelly:a8032abe1234',
  category: 'device',
  maker: 'shelly',
  brand: 'shelly',
  name: 'Shelly Plus 1PM',
  model: 'Shelly Plus 1PM',
  address: '10.100.20.41',
  port: 80,
  via: 'mdns',
  hardwareId: 'a8032abe1234',
  state: 'new',
  deviceKind: 'power',
  needs: null,
  sleeps: false,
  generation: 2,
  seenAt: SEEN,
  existingDevice: null,
} as const;

export const DISCOVERED_KNX = {
  id: 'knx:001122334455',
  category: 'gateway',
  maker: 'knx',
  brand: 'knx',
  name: 'KNX/IP Interface',
  model: 'MDT SCN-IP000.03',
  address: '10.100.20.2',
  port: 3671,
  via: 'knx_search',
  hardwareId: '001122334455',
  state: 'needs_step',
  deviceKind: 'interface',
  needs: 'knx_project_or_ha',
  sleeps: false,
  generation: null,
  seenAt: SEEN,
  existingDevice: null,
} as const;

export const DISCOVERED_VICTRON = {
  id: 'victron:venus-10.100.20.112',
  category: 'device',
  maker: 'victron',
  brand: 'victron',
  name: 'Victron Cerbo GX',
  model: 'Cerbo GX',
  address: '10.100.20.112',
  port: 502,
  via: 'mdns',
  hardwareId: 'c0619ab12345',
  state: 'new',
  deviceKind: 'energy',
  needs: null,
  sleeps: false,
  generation: null,
  seenAt: SEEN,
  existingDevice: null,
} as const;

export const DISCOVERED_HA = {
  id: 'ha:6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7',
  category: 'home_assistant',
  maker: null,
  brand: 'home-assistant',
  name: 'Home Assistant',
  model: '2026.12.1',
  address: '10.100.20.10',
  port: 8123,
  via: 'mdns',
  hardwareId: '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7',
  state: 'new',
  deviceKind: null,
  needs: null,
  sleeps: false,
  generation: null,
  seenAt: SEEN,
  existingDevice: null,
} as const;

export const DISCOVERED_UNSUPPORTED = {
  id: 'unsupported:hue-10.100.20.80',
  category: 'unsupported',
  maker: null,
  brand: 'philips-hue',
  name: 'Philips Hue Bridge',
  model: 'Hue Bridge',
  address: '10.100.20.80',
  port: 80,
  via: 'mdns',
  hardwareId: '001788fffe123456',
  state: 'new',
  deviceKind: null,
  needs: null,
  sleeps: false,
  generation: null,
  seenAt: SEEN,
  existingDevice: null,
} as const;

const discoveryList = {
  scanning: false,
  lastScanAt: SEEN,
  shellyPushUrl: 'ws://10.100.20.5:4785/shelly/ws',
  items: [DISCOVERED_HA, DISCOVERED_SHELLY, DISCOVERED_VICTRON, DISCOVERED_KNX, DISCOVERED_UNSUPPORTED],
} as const;

const addedShellyRow = {
  id: 'shelly-a8032abe1234',
  name: 'Desk lamp',
  room: 'study',
  roomName: 'Study',
  kind: 'light',
  maker: 'shelly',
  brand: 'shelly',
  where: 'Shelly Plus 1PM',
  main: null,
  more: [],
  compare: 'not_compared',
} as const;

export const DISCOVERY_CALL_EXAMPLES = {
  place: {
    input: {},
    output: {
      name: 'Linden Lane',
      timeZone: 'Europe/Amsterdam',
      location: { latitude: 52.3676, longitude: 4.9041 },
    },
  },
  'place.set': {
    input: {
      name: 'Linden Lane',
      timeZone: 'Europe/Amsterdam',
      location: { latitude: 52.3676, longitude: 4.9041 },
    },
    output: {
      name: 'Linden Lane',
      timeZone: 'Europe/Amsterdam',
      location: { latitude: 52.3676, longitude: 4.9041 },
    },
  },
  'floors.create': {
    input: { name: 'Garden' },
    output: { floor: 'garden', name: 'Garden' },
  },
  'floors.rename': {
    input: { floor: 'garden', name: 'Outside' },
    output: { floor: 'garden', name: 'Outside' },
  },
  'floors.delete': {
    input: { floor: 'garden' },
    output: { deleted: true },
  },
  'rooms.create': {
    input: { floor: 'ground-floor', name: 'Study', outside: false },
    output: { room: 'study', floor: 'ground-floor', name: 'Study', outside: false },
  },
  'rooms.update': {
    input: { room: 'study', name: 'Office', outside: false },
    output: { room: 'study', floor: 'ground-floor', name: 'Office', outside: false },
  },
  'rooms.delete': {
    input: { room: 'study' },
    output: { deleted: true },
  },
  'devices.update': {
    input: { device: 'shelly-a8032abe1234', name: 'Desk lamp', kind: 'light', room: 'study' },
    output: { device: addedShellyRow },
  },
  'devices.delete': {
    input: { device: 'shelly-a8032abe1234' },
    output: { deleted: true },
  },
  discovery: {
    input: { includeIgnored: false },
    output: discoveryList,
  },
  'discovery.scan': {
    input: { timeoutMs: 4000 },
    output: discoveryList,
  },
  'discovery.add': {
    input: {
      items: [{ id: DISCOVERED_SHELLY.id, name: 'Desk lamp', room: 'study', kind: 'light' }],
    },
    output: {
      added: [addedShellyRow],
      needsAttention: [],
    },
  },
  'discovery.addManual': {
    input: {
      maker: 'menerga',
      address: '10.100.20.15',
      name: 'Ventilation',
      testOnly: false,
    },
    output: {
      reachable: true,
      problem: null,
      detectedModel: 'Menerga HRV',
      detectedGeneration: null,
      device: {
        id: 'ventilation',
        name: 'Ventilation',
        room: null,
        roomName: null,
        kind: 'ventilation',
        maker: 'menerga',
        brand: 'menerga',
        where: 'Menerga',
        main: null,
        more: [],
        compare: 'not_compared',
      },
    },
  },
  'discovery.ignore': {
    input: { id: DISCOVERED_UNSUPPORTED.id, ignored: true },
    output: { id: DISCOVERED_UNSUPPORTED.id, ignored: true },
  },
} as const;

/** Older calls carrying Home API 2.6's additive fields, stripped by `answerForMinor` below 2.6. */
export const DISCOVERY_OLDER_CALLS = {
  devices: {
    output: {
      ...CALLS_1.devices.output,
      rows: CALLS_1.devices.output.rows.map((r) => ({
        ...r,
        brand: defaultBrandForMaker(r.maker),
      })),
    },
  },
  device: {
    output: {
      ...CALLS_1.device.output,
      device: {
        ...CALLS_1.device.output.device,
        brand: defaultBrandForMaker(CALLS_1.device.output.device.maker),
      },
    },
  },
  room: {
    output: {
      ...CALLS_1.room.output,
      groups: CALLS_1.room.output.groups.map((g) => ({
        ...g,
        devices: g.devices.map((d) => ({ ...d, brand: defaultBrandForMaker(d.maker) })),
      })),
    },
  },
  sources: {
    output: {
      ...CALLS_1.sources.output,
      settings: {
        ...CALLS_1.sources.output.settings,
        victron: { ...CALLS_1.sources.output.settings.victron, vebusUnit: 227 },
        shelly: {
          ...CALLS_1.sources.output.settings.shelly,
          devices: [
            ...CALLS_1.sources.output.settings.shelly.devices,
            {
              address: '10.100.20.49',
              generation: 4 as const,
              sleeps: false,
              name: 'Hallway relay',
              id: 'b4e62d112233',
              auth: true,
            },
          ],
        },
      },
      state: CALLS_1.sources.output.state.map((s) => ({
        ...s,
        brand: defaultBrandForMaker(s.maker),
      })),
    },
  },
} as const;

export const DISCOVERY_LIVE = {
  changed: { kind: 'changed' as const, what: ['discovery', 'devices'] as ('discovery' | 'devices')[] },
} as const;
