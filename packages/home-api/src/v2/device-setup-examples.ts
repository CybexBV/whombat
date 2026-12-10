/**
 * Examples of Home API 2.8's Zigbee, Hue and Matter onboarding (`device-setup.ts`), new discovery states, colour and
 * Kelvin controls, new sources and scrubbed Home Assistant summaries, in the made-up home (Linden Lane).
 */
import { CALL_EXAMPLES as CALLS_1, HA_SUMMARY_EXAMPLE } from '../examples.js';

const NOW = '2026-12-12T14:32:00+01:00';
const JOIN_UNTIL = '2026-12-12T14:35:00+01:00';
const SERIAL_ZIGBEE = '/dev/serial/by-id/usb-Silicon_Labs_Sonoff_Zigbee_3.0_USB_Dongle_Plus-if00-port0';
const SERIAL_P1 = '/dev/ttyUSB1';

export const ZIGBEE_STATUS_EXAMPLE = {
  on: true,
  adapterFound: true,
  portPath: SERIAL_ZIGBEE,
  adapter: 'ember',
  channel: 20,
  permitJoinUntil: JOIN_UNTIL,
  devices: 14,
} as const;

export const HUE_LIGHT_ROW = {
  id: 'hue-living-lamp',
  name: 'Living floor lamp',
  room: 'living-room',
  roomName: 'Living room',
  kind: 'light',
  maker: 'hue',
  brand: 'philips-hue',
  where: 'Hue Color Lamp',
  main: {
    id: 'hue-living-lamp.on',
    name: 'Light',
    reading: { kind: 'on', on: true },
    since: NOW,
    compare: 'not_compared',
    writable: true,
    range: { kind: 'on' },
    lastSet: null,
  },
  more: [
    {
      id: 'hue-living-lamp.colour-temp',
      name: 'Colour temperature',
      reading: { kind: 'number', value: 2700, unit: 'K' },
      since: NOW,
      compare: 'not_compared',
      writable: true,
      range: { kind: 'number', min: 2000, max: 6500, step: 50, unit: 'K' },
      lastSet: null,
    },
    {
      id: 'hue-living-lamp.colour',
      name: 'Colour',
      reading: { kind: 'colour', hue: 38, saturation: 65 },
      since: NOW,
      compare: 'not_compared',
      writable: true,
      range: { kind: 'colour' },
      lastSet: null,
    },
  ],
  compare: 'not_compared',
  voice: true,
} as const;

export const MATTER_PLUG_ROW = {
  id: 'matter-desk-plug',
  name: 'Desk plug',
  room: 'study',
  roomName: 'Study',
  kind: 'power',
  maker: 'matter',
  brand: 'matter',
  where: 'Eve Energy',
  main: {
    id: 'matter-desk-plug.on',
    name: 'Power',
    reading: { kind: 'on', on: true },
    since: NOW,
    compare: 'not_compared',
    writable: true,
    range: { kind: 'on' },
    lastSet: null,
  },
  more: [],
  compare: 'not_compared',
  voice: true,
} as const;

export const HUE_PAIR_PRESS_BUTTON = {
  state: 'press_button',
  address: '10.100.20.80',
  bridgeId: '001788fffe123456',
} as const;

export const DEVICE_SETUP_CALL_EXAMPLES = {
  zigbee: {
    input: {},
    output: ZIGBEE_STATUS_EXAMPLE,
  },
  'zigbee.permitJoin': {
    input: { seconds: 180 },
    output: ZIGBEE_STATUS_EXAMPLE,
  },
  'hue.pair': {
    input: { address: '10.100.20.80', bridgeId: '001788fffe123456' },
    output: {
      state: 'paired',
      bridgeId: '001788fffe123456',
      address: '10.100.20.80',
      name: 'Philips Hue Bridge',
      devices: [HUE_LIGHT_ROW],
    },
  },
  'matter.commission': {
    input: {
      code: 'MT:Y.K9042C00KA0648G00',
      name: 'Desk plug',
      room: 'study',
    },
    output: {
      device: MATTER_PLUG_ROW,
    },
  },
} as const;

export const DEVICE_SETUP_LIVE_EXAMPLES = {
  zigbee_permit_join: {
    kind: 'zigbee_permit_join',
    open: true,
    until: JOIN_UNTIL,
  },
  zigbee_joined: {
    kind: 'zigbee_joined',
    device: 'zigbee-hallway-motion',
    ieee: '0x00158d0001a2b3c4',
    name: 'Hallway motion',
    model: 'Aqara P1',
  },
  zigbee_left: {
    kind: 'zigbee_left',
    device: 'zigbee-hallway-motion',
    ieee: '0x00158d0001a2b3c4',
  },
  matter_commissioning: {
    kind: 'matter_commissioning',
    step: 'commissioning',
    device: null,
    problem: null,
  },
} as const;

export const DEVICE_SETUP_ERRORS = {
  matter: { code: 'matter', problem: 'ble_only' },
} as const;

/** Discovered 2.8 candidates (Hue bridge needing link button, HomeWizard needing local API). */
export const DISCOVERED_2_8 = {
  hue: {
    id: 'hue:001788fffe123456',
    category: 'gateway',
    maker: 'hue',
    brand: 'philips-hue',
    name: 'Philips Hue Bridge',
    model: 'BSB002',
    address: '10.100.20.80',
    port: 443,
    via: 'mdns',
    hardwareId: '001788fffe123456',
    state: 'needs_step',
    deviceKind: 'interface',
    needs: 'press_link_button',
    sleeps: false,
    generation: null,
    seenAt: NOW,
    existingDevice: null,
  },
  homewizard: {
    id: 'homewizard:3c39e72a1234',
    category: 'device',
    maker: 'homewizard',
    brand: 'homewizard',
    name: 'HomeWizard P1 Meter',
    model: 'HWE-P1',
    address: '10.100.20.60',
    port: 80,
    via: 'mdns',
    hardwareId: '3c39e72a1234',
    state: 'needs_step',
    deviceKind: 'energy',
    needs: 'enable_local_api',
    sleeps: false,
    generation: null,
    seenAt: NOW,
    existingDevice: null,
  },
} as const;

/** Examples of every new 2.8 `Source` branch (`via: zigbee | hue | matter | homewizard | p1`). */
export const SOURCES_2_8_EXAMPLES = {
  zigbee: {
    via: 'zigbee',
    ieee: '0x00158d0001a2b3c4',
    model: 'IKEA TRADFRI Bulb',
    sends: {
      clusters: [
        { value: 'zigbee-study-bulb.on', endpoint: 1, cluster: 'genOnOff' },
        { value: 'zigbee-study-bulb.colour-temp', endpoint: 1, cluster: 'lightingColorCtrl' },
      ],
    },
  },
  hue: {
    via: 'hue',
    bridgeId: '001788fffe123456',
    address: '10.100.20.80',
    model: 'Hue Color Lamp',
    sends: {
      resources: [
        { value: 'hue-living-lamp.on', resource: 'a1b2c3d4-0001', property: 'on' },
        { value: 'hue-living-lamp.colour', resource: 'a1b2c3d4-0001', property: 'colour' },
      ],
    },
  },
  matter: {
    via: 'matter',
    nodeId: '000000000000002A',
    model: 'Eve Energy',
    sends: {
      clusters: [{ value: 'matter-desk-plug.on', endpoint: 1, cluster: 'OnOff' }],
    },
  },
  homewizard: {
    via: 'homewizard',
    address: '10.100.20.60',
    model: 'HWE-SKT',
    every: 5,
    sends: {
      controls: [{ value: 'hw-coffee-plug.on', target: 'power_on' }],
    },
  },
  p1: {
    via: 'p1',
    portPath: SERIAL_P1,
    model: 'DSMR 5.0',
    sends: 'nothing',
  },
} as const;

/** Older `sources` call with all five 2.8 maker settings and states, stripped for askers below 2.8. */
export const SOURCES_2_8_OLDER_CALL = {
  sources: {
    output: {
      ...CALLS_1.sources.output,
      settings: {
        ...CALLS_1.sources.output.settings,
        zigbee: {
          on: true,
          portPath: SERIAL_ZIGBEE,
          adapter: 'ember',
          channel: 20,
        },
        hue: {
          on: true,
          bridges: [{ bridgeId: '001788fffe123456', address: '10.100.20.80', name: 'Philips Hue Bridge' }],
        },
        matter: { on: true },
        homewizard: {
          devices: [{ address: '10.100.20.60', serial: '3c39e72a1234' }],
        },
        p1: { on: true, portPath: 'auto' },
      },
      state: [
        ...CALLS_1.sources.output.state,
        { maker: 'zigbee', brand: 'zigbee', state: 'reading', devices: 14, lastAt: NOW },
        { maker: 'hue', brand: 'philips-hue', state: 'reading', devices: 6, lastAt: NOW },
        { maker: 'matter', brand: 'matter', state: 'reading', devices: 2, lastAt: NOW },
        { maker: 'homewizard', brand: 'homewizard', state: 'reading', devices: 1, lastAt: NOW },
        { maker: 'p1', brand: 'p1', state: 'reading', devices: 1, lastAt: NOW },
      ],
    },
  },
} as const;

/** Home Assistant summary carrying 2.8's scrubbed `modbus` hubs and per-device `address` + `hardwareId`. */
export const HA_SUMMARY_2_8_EXAMPLE = {
  ...HA_SUMMARY_EXAMPLE,
  devices: [
    ...HA_SUMMARY_EXAMPLE.devices,
    {
      id: 'dev_shelly_study',
      name: 'Shelly Plus 1PM',
      nameByUser: 'Desk lamp',
      manufacturer: 'Shelly',
      model: 'SNSW-001P16EU',
      area: 'study',
      integrations: ['shelly'],
      address: '10.100.20.41',
      hardwareId: 'a8:03:2a:be:12:34',
    },
  ],
  modbus: [
    {
      name: 'Victron Cerbo GX',
      host: '10.100.20.112',
      port: 502,
      unit: 100,
      registers: [
        {
          kind: 'sensor',
          name: 'Grid power L1',
          uniqueId: 'victron_grid_l1',
          address: 820,
          unit: 100,
          inputType: 'holding',
          dataType: 'int16',
          scale: 1,
          unitOfMeasurement: 'W',
        },
      ],
    },
  ],
} as const;

export const DEVICE_SETUP_REFUSED = [
  { call: 'zigbee.permitJoin', input: { seconds: 255 }, why: 'Zigbee permit-join caps at 254 seconds' },
  { call: 'zigbee.permitJoin', input: { seconds: -1 }, why: 'seconds cannot be negative' },
  { call: 'hue.pair', input: { address: '8.8.8.8' }, why: 'Hue bridge must be on the home network' },
  {
    call: 'matter.commission',
    input: { code: '12345' },
    why: 'Matter setup code must be 11/21 digits or MT: QR',
  },
  {
    call: 'matter.commission',
    input: { code: 'MT:lowercase_bad' },
    why: 'Matter QR payload uses uppercase Base38',
  },
] as const;
