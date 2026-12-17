/**
 * Examples of Home API 2.37: the owner's review of a fixed device missing its pin (`equipment.review`) and a rule's
 * `burst`. Made up: the profile ids and model ids are the built-in catalogue's, the serials and revisions invented.
 */
import type { HomeCallName } from './calls.js';

const TOKEN = 'c3'.repeat(32);
const LATER = '7e'.repeat(32);

const EVCS_32A = {
  profile: 'victron-evcs-32a-v2',
  models: ['49187', '49189', 'EVCS 32A V2', 'AC22E', 'Victron EVCS'],
  identity: ['model', 'serial', 'firmware'],
  writes: ['charging', 'current'],
} as const;

const EVCS_16A = {
  profile: 'victron-evcs-16a-limited',
  models: ['49187', '49188', '49189', '49190', '49191'],
  identity: ['model', 'serial', 'firmware'],
  writes: ['charging', 'current'],
} as const;

/** The charger, as an owner types it from its display. */
export const EQUIPMENT_REQUEST = {
  device: 'car-charger',
  revision: 41,
  profile: 'victron-evcs-32a-v2',
  identity: { model: '49187', serial: 'HQ2231XYZ7Q', firmware: '1.27' },
  writes: ['charging', 'current'],
} as const;

/** Every answer of `equipment.review`, with the input that asks it. */
export const EQUIPMENT_REVIEW_EXAMPLES = {
  list: {
    input: { action: 'list' },
    output: {
      status: 'list',
      revision: 41,
      devices: [
        {
          device: 'victron-gx',
          status: 'pinned',
          profile: 'victron-gx-multiplus-ii-3000',
          model: 'MultiPlus-II 48/3000/35-32',
          writes: ['min-soc', 'grid-setpoint'],
        },
        { device: 'car-charger', status: 'missing', choices: [EVCS_32A, EVCS_16A] },
        { device: 'ventilation', status: 'preserved' },
      ],
    },
  },
  preview: {
    input: { action: 'preview', ...EQUIPMENT_REQUEST },
    output: {
      status: 'preview',
      device: 'car-charger',
      revision: 41,
      profile: 'victron-evcs-32a-v2',
      identity: { model: '49187', serial: { tail: '7Q', length: 11 }, firmware: '1.27' },
      writes: [
        { word: 'charging', bounds: { kind: 'boolean' }, independent: true },
        {
          word: 'current',
          bounds: { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' },
          independent: true,
        },
      ],
      keptOff: [],
      confirm: TOKEN,
      expires: '2026-12-17T10:05:00+01:00',
    },
  },
  /** Only the charging switch stays allowed; the current is kept off. */
  narrow: {
    input: { action: 'preview', ...EQUIPMENT_REQUEST, writes: ['charging'] },
    output: {
      status: 'preview',
      device: 'car-charger',
      revision: 41,
      profile: 'victron-evcs-32a-v2',
      identity: { model: '49187', serial: { tail: '7Q', length: 11 }, firmware: '1.27' },
      writes: [{ word: 'charging', bounds: { kind: 'boolean' }, independent: true }],
      keptOff: ['current'],
      confirm: LATER,
      expires: '2026-12-17T10:06:00+01:00',
    },
  },
  confirm: {
    input: { action: 'confirm', ...EQUIPMENT_REQUEST, confirm: TOKEN },
    output: {
      status: 'saved',
      revision: 42,
      entry: {
        device: 'car-charger',
        status: 'pinned',
        profile: 'victron-evcs-32a-v2',
        model: '49187',
        writes: ['charging', 'current'],
      },
    },
  },
  /** The Victron GX already has the operator's pin: the owner never replaces it. */
  notMissing: {
    input: {
      action: 'preview',
      device: 'victron-gx',
      revision: 41,
      profile: 'victron-gx-ess-standard',
      identity: { model: 'Cerbo GX', serial: 'HQ1940ABCDE', firmware: null },
      writes: [],
    },
    output: { status: 'refused', why: 'not_missing', revision: 41 },
  },
  /** Something changed after the preview: the owner reads the list again. */
  stale: {
    input: { action: 'confirm', ...EQUIPMENT_REQUEST, confirm: TOKEN },
    output: { status: 'refused', why: 'stale', revision: 43 },
  },
  identityRequired: {
    input: {
      action: 'preview',
      ...EQUIPMENT_REQUEST,
      identity: { ...EQUIPMENT_REQUEST.identity, serial: null },
    },
    output: { status: 'refused', why: 'identity_required', revision: 41 },
  },
} as const;

export const EQUIPMENT_CALL_EXAMPLES = {
  'equipment.review': EQUIPMENT_REVIEW_EXAMPLES.list,
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

const preview = (over: Record<string, unknown>) => ({ action: 'preview', ...EQUIPMENT_REQUEST, ...over });

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const EQUIPMENT_REVIEW_REFUSED = [
  { call: 'equipment.review', input: preview({ device: 'boiler' }), why: 'only the three fixed devices' },
  { call: 'equipment.review', input: preview({ register: 2901 }), why: 'no register is ever entered' },
  {
    call: 'equipment.review',
    input: preview({ writes: [{ word: 'current', max: 40 }] }),
    why: 'a write is its word, never a bound',
  },
  {
    call: 'equipment.review',
    input: preview({ host: 'charger.example.com' }),
    why: 'no address rides along',
  },
  {
    call: 'equipment.review',
    input: preview({ identity: { model: '49187', firmware: '1.27' } }),
    why: 'the serial is stated, even as none',
  },
  {
    call: 'equipment.review',
    input: { action: 'preview', ...EQUIPMENT_REQUEST, writes: undefined },
    why: 'writes are named',
  },
  { call: 'equipment.review', input: preview({ writes: ['current', 'current'] }), why: 'each write once' },
  {
    call: 'equipment.review',
    input: preview({ identity: { ...EQUIPMENT_REQUEST.identity, model: ' 49187' } }),
    why: 'the model exactly',
  },
  {
    call: 'equipment.review',
    input: { action: 'confirm', ...EQUIPMENT_REQUEST },
    why: 'a confirmation names its token',
  },
  { call: 'equipment.review', input: { action: 'confirm', confirm: TOKEN }, why: 'and repeats the request' },
  { call: 'equipment.review', input: { action: 'pin', ...EQUIPMENT_REQUEST }, why: 'no other action' },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];

/** A rule whose one run can send more commands to one device within a second than routines may. */
export const RULE_BURST_EXAMPLE = {
  part: 'do',
  commands: 40,
  max: 36,
  windowMs: 1000,
  perDevice: true,
} as const;
