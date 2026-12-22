/** Linden Lane's KNX: a blind that reports its position, a thermostat, a weather station and a keypad by the door. */
const revision = '5a'.repeat(16);
const after = '6b'.repeat(16);
const confirm = 'c7'.repeat(32);
const expires = '2026-12-22T16:05:00Z';

const blind = {
  kind: 'blind',
  name: 'Garden blind',
  room: 'living-room',
  points: [
    { point: 'move', dpt: '1.008', feedback: null, command: '2/0/4' },
    { point: 'stop', dpt: '1.007', feedback: null, command: '2/1/4' },
    { point: 'position', dpt: '5.001', feedback: '2/4/4', command: '2/3/4' },
  ],
} as const;
const keypad = {
  kind: 'button',
  name: 'Keypad by the door',
  room: 'hall',
  keys: [
    { sends: 'press', key: 1, name: 'Top left', address: '6/0/1', release: true },
    { sends: 'switch', key: 2, name: 'Top right', address: '6/0/2' },
    {
      sends: 'scene',
      key: 3,
      name: 'Scenes',
      address: '6/1/1',
      dpt: '17.001',
      scenes: [
        { number: 1, name: 'Dinner' },
        { number: 2, name: 'Film' },
      ],
    },
  ],
} as const;
const listening = { reading: null, since: null } as const;
const saved = {
  ...blind,
  device: 'knx-garden-blind',
  source: 'manual',
  editable: true,
  points: [
    { ...blind.points[0], ...listening, control: 'waiting', proof: 'position' },
    { ...blind.points[1], ...listening, control: 'waiting', proof: 'position' },
    {
      ...blind.points[2],
      control: 'waiting',
      proof: 'feedback',
      reading: { kind: 'number', value: 0, unit: '%' },
      since: '2026-12-22T15:58:10Z',
    },
  ],
} as const;
const moved = { reading: { kind: 'number', value: 45, unit: '%' }, since: '2026-12-22T15:59:40Z' } as const;
const verified = {
  ...saved,
  points: [
    { ...saved.points[0], control: 'verified' },
    { ...saved.points[1], control: 'verified' },
    { ...saved.points[2], ...moved, control: 'verified' },
  ],
} as const;
const add = { kind: 'add', source: 'manual', devices: [blind, keypad] } as const;
const enable = { kind: 'enable', device: saved.device, points: ['move', 'stop', 'position'] } as const;
const nothing = { issues: [], shared: [], used: null } as const;

export const KNX_DEVICES_EXAMPLES = {
  status: {
    input: { action: 'status' },
    output: {
      status: 'status',
      revision,
      interface: '192.168.20.2',
      tunnel: 'connected',
      mapped: 2,
      imported: 1,
      devices: [
        saved,
        {
          kind: 'thermostat',
          device: 'study-thermostat',
          name: 'Thermostat',
          room: 'study',
          source: 'imported',
          editable: true,
          points: [
            {
              point: 'temperature',
              dpt: '9.001',
              feedback: '3/0/5',
              command: null,
              control: 'read_only',
              proof: null,
              reading: { kind: 'number', value: 20.4, unit: '°C' },
              since: '2026-12-22T15:51:00Z',
            },
            {
              point: 'set_to',
              dpt: '9.001',
              feedback: '3/1/5',
              command: '3/2/5',
              control: 'enabled',
              proof: 'feedback',
              reading: { kind: 'number', value: 21, unit: '°C' },
              since: '2026-12-22T06:30:00Z',
            },
          ],
        },
      ],
      next: null,
    },
  },
  add: {
    input: { action: 'preview', revision, change: add },
    output: { status: 'preview', revision, change: add, now: null, ...nothing, confirm, expires },
  },
  /** The keypad's right key sits on a lamp's own address: allowed, and said. */
  shared: {
    input: {
      action: 'preview',
      revision,
      change: { ...add, devices: [{ ...keypad, keys: [{ ...keypad.keys[1], address: '1/0/1' }] }] },
    },
    output: {
      status: 'preview',
      revision,
      change: { ...add, devices: [{ ...keypad, keys: [{ ...keypad.keys[1], address: '1/0/1' }] }] },
      now: null,
      ...nothing,
      shared: [{ index: 0, at: 2, address: '1/0/1', effect: 'drives', devices: ['hall-ceiling'], more: 0 }],
      confirm,
      expires,
    },
  },
  conflict: {
    input: {
      action: 'preview',
      revision,
      change: { ...add, devices: [{ ...blind, points: [{ ...blind.points[2], feedback: '1/0/1' }] }] },
    },
    output: {
      status: 'preview',
      revision,
      change: { ...add, devices: [{ ...blind, points: [{ ...blind.points[2], feedback: '1/0/1' }] }] },
      now: null,
      ...nothing,
      issues: [
        { index: 0, at: 'position', why: 'command_as_feedback', address: '1/0/1', device: 'hall-ceiling' },
      ],
      confirm: null,
      expires: null,
    },
  },
  apply: {
    input: { action: 'apply', revision, confirm },
    output: {
      status: 'applied',
      revision: after,
      devices: [saved, { ...keypad, device: 'knx-keypad', source: 'manual', editable: true }],
    },
  },
  unverified: {
    input: { action: 'preview', revision: after, change: enable },
    output: { status: 'refused', why: 'unverified', revision: after },
  },
  enable: {
    input: { action: 'preview', revision: after, change: enable },
    output: {
      status: 'preview',
      revision: after,
      change: enable,
      now: verified,
      ...nothing,
      confirm,
      expires,
    },
  },
  remove: {
    input: { action: 'preview', revision: after, change: { kind: 'remove', device: saved.device } },
    output: {
      status: 'preview',
      revision: after,
      change: { kind: 'remove', device: saved.device },
      now: saved,
      ...nothing,
      used: { rules: ['hr_bbbbbbbbbbbbbbbb'], scenes: [] },
      confirm,
      expires,
    },
  },
  heard: {
    input: { action: 'heard' },
    output: {
      status: 'listening',
      until: '2026-12-22T16:02:00Z',
      heard: [
        {
          address: '6/1/1',
          from: '1.1.42',
          at: '2026-12-22T16:00:31Z',
          times: 2,
          size: 'byte',
          raw: 1,
          device: null,
        },
      ],
    },
  },
} as const;

export const KNX_DEVICES_CALL_EXAMPLES = { 'knx.devices': KNX_DEVICES_EXAMPLES.status } as const;

export const KNX_DEVICES_REFUSED = [
  {
    call: 'knx.devices',
    input: {
      action: 'preview',
      revision,
      change: {
        kind: 'add',
        source: 'manual',
        devices: [
          {
            kind: 'thermostat',
            name: 'Study',
            room: null,
            points: [{ point: 'heat_cool', dpt: '1.100', feedback: '3/7/1', command: '3/7/2' }],
          },
        ],
      },
    },
    why: 'heating or cooling is only read',
  },
  {
    call: 'knx.devices',
    input: { action: 'apply', revision, confirm, change: add },
    why: 'a preview cannot be edited on apply',
  },
  {
    call: 'knx.devices',
    input: { action: 'preview', revision, change: { ...enable, verified: true } },
    why: 'only the box can prove a point',
  },
  {
    call: 'knx.devices',
    input: {
      action: 'preview',
      revision,
      change: { ...add, devices: [{ ...keypad, keys: [keypad.keys[0], { ...keypad.keys[1], key: 1 }] }] },
    },
    why: 'each key has its own place',
  },
] as const;
