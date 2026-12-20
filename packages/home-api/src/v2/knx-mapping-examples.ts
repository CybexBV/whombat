/** A switch at Linden Lane. An existing import, a new read-only mapping and a separate review
 * to enable it after Home sees a change from the actuator. */
const revision = '4c'.repeat(16);
const after = '8d'.repeat(16);
const confirm = 'ae'.repeat(32);
const expires = '2026-12-20T14:05:00Z';
const light = { name: 'Reading lamp', room: 'study', dpt: '1.001', command: '7/0/1', feedback: '7/1/1' };
const add = { kind: 'add', source: 'manual', lights: [light] };
const saved = { ...light, source: 'manual', device: 'knx-reading-lamp' };
const enable = { kind: 'enable', device: saved.device };

export const KNX_MAPPING_EXAMPLES = {
  status: {
    input: { action: 'status' },
    output: {
      status: 'status',
      revision,
      interface: '192.168.20.2',
      tunnel: 'connected',
      mapped: 1,
      imported: 1,
      lights: [
        {
          device: 'hall-ceiling',
          name: 'Ceiling',
          room: 'hall',
          source: 'imported',
          command: '1/0/1',
          feedback: '1/3/1',
          dpt: '1.001',
          control: 'enabled',
        },
      ],
      next: null,
    },
  },
  preview: {
    input: { action: 'preview', revision, change: add },
    output: { status: 'preview', revision, change: add, enable: null, conflicts: [], confirm, expires },
  },
  conflict: {
    input: {
      action: 'preview',
      revision,
      change: { ...add, source: 'ets', lights: [{ ...light, command: '1/0/1' }] },
    },
    output: {
      status: 'preview',
      revision,
      change: { ...add, source: 'ets', lights: [{ ...light, command: '1/0/1' }] },
      enable: null,
      confirm: null,
      expires: null,
      conflicts: [{ index: 0, why: 'in_use', address: '1/0/1', device: 'hall-ceiling' }],
    },
  },
  apply: {
    input: { action: 'apply', revision, confirm },
    output: { status: 'applied', revision: after, lights: [{ ...saved, control: 'waiting' }] },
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
      enable: { ...saved, control: 'verified' },
      conflicts: [],
      confirm: 'b6'.repeat(32),
      expires,
    },
  },
  enabled: {
    input: { action: 'apply', revision: after, confirm: 'b6'.repeat(32) },
    output: { status: 'applied', revision: 'ce'.repeat(16), lights: [{ ...saved, control: 'enabled' }] },
  },
} as const;

export const KNX_MAPPING_CALL_EXAMPLES = { 'knx.mapping': KNX_MAPPING_EXAMPLES.status } as const;

export const KNX_MAPPING_REFUSED = [
  { call: 'knx.mapping', input: { action: 'apply', confirm }, why: 'apply names the revision shown' },
  {
    call: 'knx.mapping',
    input: { action: 'apply', revision, confirm, change: add },
    why: 'a preview cannot be edited on apply',
  },
  {
    call: 'knx.mapping',
    input: { action: 'preview', revision, change: { ...add, lights: [{ ...light, feedback: '1/8/1' }] } },
    why: 'a KNX group address has a middle group from 0 to 7',
  },
  {
    call: 'knx.mapping',
    input: { action: 'preview', revision, change: { ...enable, verified: true } },
    why: 'only the box can verify feedback',
  },
] as const;
