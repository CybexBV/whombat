/**
 * Examples of `energy-setup.ts` (2.56): a made-up terraced home with a smart meter, an inverter, a car charger, a heat
 * pump with a tank and a ventilation unit, no home battery. The meter, inverter and charger are in use. The rest is
 * found and not used yet.
 */
const at = '2026-12-10T13:30:00+01:00';
const seen = '2026-12-10T13:29:55+01:00';

const reading = (
  need: string,
  value: string | null,
  valueName: string | null,
  now: number | null,
  unit: string | null,
  more: Record<string, unknown> = {},
) => ({
  need,
  required: true,
  value,
  valueName,
  now,
  word: null,
  unit,
  asOf: value === null ? null : seen,
  flipped: false,
  check: value === null ? 'silent' : 'right',
  todo: null,
  options: [],
  ...more,
});
const command = (name: string, value: string | null, range: unknown, more: Record<string, unknown> = {}) => ({
  command: name,
  required: true,
  value,
  range,
  permission: null,
  proof: 'works',
  ...more,
});

const meter = {
  id: 'eu_meter0000001',
  role: 'grid_meter',
  device: 'smart-meter',
  name: 'Smart meter',
  room: null,
  state: 'used',
  readings: [
    reading('grid_power', 'smart-meter.grid', 'Grid power', -2_310, 'W'),
    reading('phase_1', 'smart-meter.current-l1', 'Current, phase 1', 3, 'A'),
    reading('phase_2', 'smart-meter.current-l2', 'Current, phase 2', 4, 'A'),
    reading('phase_3', 'smart-meter.current-l3', 'Current, phase 3', 5, 'A'),
  ],
  commands: [],
  settings: { role: 'grid_meter' },
  suggested: {},
  steers: 'reads',
  missing: [],
  problem: null,
};
const roof = {
  id: 'eu_roof00000001',
  role: 'solar',
  device: 'roof-inverter',
  name: 'Roof inverter',
  room: null,
  state: 'used',
  readings: [reading('solar_power', 'roof-inverter.solar-power', 'Solar power', 3_120, 'W')],
  commands: [
    command(
      'production_limit',
      'roof-inverter.production-limit',
      { min: 0, max: 100, step: 1, unit: '%' },
      { required: false, permission: 'allowed' },
    ),
  ],
  settings: { role: 'solar', ratedW: null },
  suggested: { ratedW: 4_000 },
  steers: 'rehearsal',
  missing: [{ what: 'setting', setting: 'ratedW' }, { what: 'rehearsal' }],
  problem: null,
};
const charger = {
  id: 'eu_charger00001',
  role: 'car_charger',
  device: 'car-charger',
  name: 'Car charger',
  room: 'Driveway',
  state: 'used',
  readings: [
    reading('charger_state', 'car-charger.state', 'State', null, null, { word: 'connected' }),
    reading('charger_power', 'car-charger.power', 'Power', 0, 'W'),
    reading('charger_limit', 'car-charger.current', 'Current', 16, 'A'),
    reading('charger_energy', 'car-charger.last-charge', 'Last charge', 6.4, 'kWh', { required: false }),
    reading('charger_program', 'car-charger.mode', 'Mode', null, null, { required: false, word: 'manual' }),
  ],
  commands: [
    command('charge_switch', 'car-charger.charging', null),
    command('charge_current', 'car-charger.current', { min: 6, max: 32, step: 1, unit: 'A' }),
  ],
  settings: { role: 'car_charger', phases: 3, line: null, carPhases: 3, minA: 6, maxA: 16, order: 1 },
  suggested: { phases: 3, maxA: 16 },
  steers: 'live',
  missing: [],
  problem: null,
};
const tank = {
  id: 'eu_tank00000001',
  role: 'hot_water',
  device: 'heat-pump',
  name: 'Heat pump',
  room: 'Utility room',
  state: 'suggested',
  readings: [
    reading('water_top', 'heat-pump.hot-water-top', 'Hot water, top', 51.5, '°C', { required: false }),
    reading('water_bottom', 'heat-pump.hot-water-bottom', 'Hot water, bottom', 44, '°C', { required: false }),
    reading('water_program', 'heat-pump.legionella-program', 'Weekly heating', null, null, {
      required: false,
      word: 'on',
    }),
  ],
  commands: [
    command('water_switch', 'heat-pump.hot-water-boost', null, { permission: 'ask', proof: 'untested' }),
  ],
  settings: {
    role: 'hot_water',
    heaterW: null,
    thermostat: null,
    targetC: null,
    hoursPerDay: null,
    readyBy: null,
  },
  suggested: { heaterW: 2_000, thermostat: 'sensor', targetC: 55 },
  steers: 'rehearsal',
  missing: [
    { what: 'permission' },
    { what: 'setting', setting: 'heaterW' },
    { what: 'test' },
    { what: 'rehearsal' },
  ],
  problem: null,
};

const row = (name: string, on: boolean, ready: boolean, units: string[], missing: unknown[] = []) => ({
  function: name,
  on,
  ready,
  units,
  missing,
});
const none = (role: string) => [{ what: 'equipment', role }];

const setup = {
  revision: 3,
  origin: 'owner',
  savedAt: '2026-12-10T13:12:00+01:00',
  savedBy: 'Robin',
  on: true,
  state: 'on',
  rule: null,
  units: [meter, roof, charger, tank],
  without: ['battery', 'heat_pump', 'air'],
  limits: { phases: 3, fuseA: 25, contract: { kind: 'none' }, keepFreeA: 2, batteryReserve: null },
  functions: [
    row('fuse_guard', true, true, [meter.id, charger.id]),
    row('car_sun', true, true, [charger.id]),
    row('car_cheap', true, true, [charger.id]),
    row('water_sun', false, false, [], [{ what: 'permission', unit: tank.id, role: 'hot_water' }]),
    row('water_cheap', false, false, [], [{ what: 'permission', unit: tank.id, role: 'hot_water' }]),
    row('legionella', false, false, [], [{ what: 'permission', unit: tank.id, role: 'hot_water' }]),
    row('battery_cheap', false, false, [], none('battery')),
    row('battery_peak', false, false, [], none('battery')),
    row('negative_price', true, false, [], [{ what: 'setting', unit: roof.id, setting: 'ratedW' }]),
    row('precool', false, false, [], none('air')),
  ],
};

export const ENERGY_SETUP_CALL_EXAMPLES = {
  'energy.now': {
    input: {},
    output: {
      asOf: at,
      state: 'on',
      flow: { grid: -2_310, solar: 3_120, battery: null, home: 810, spare: 2_310 },
      batteryLevel: null,
      fuse: {
        fuseA: 25,
        phases: [
          { line: 1, amps: 3 },
          { line: 2, amps: 4 },
          { line: 3, amps: 5 },
        ],
        state: 'fine',
      },
      doing: [
        {
          function: 'car_sun',
          unit: charger.id,
          device: 'car-charger',
          name: 'Car charger',
          state: 'waiting',
          why: 'little_sun',
          watts: 0,
          amps: null,
          from: null,
          until: null,
          rehearsal: false,
        },
      ],
      problems: [],
      recent: [
        {
          at: '2026-12-10T12:52:00+01:00',
          function: 'car_sun',
          name: 'Car charger',
          did: 'stopped',
          why: 'little_sun',
        },
        {
          at: '2026-12-10T11:20:00+01:00',
          function: 'car_sun',
          name: 'Car charger',
          did: 'started',
          why: 'spare_sun',
        },
      ],
    },
  },
  'energy.setup': { input: {}, output: setup },
  'energy.setup.save': {
    input: {
      revision: 2,
      units: [
        {
          id: charger.id,
          use: true,
          settings: { role: 'car_charger', phases: 3, line: null, carPhases: 3, minA: 6, maxA: 16, order: 1 },
        },
      ],
      limits: setup.limits,
      functions: { car_sun: true, car_cheap: true },
    },
    output: setup,
  },
  'energy.setup.check': {
    input: { unit: meter.id },
    output: {
      revision: 3,
      asOf: at,
      readings: meter.readings,
      balance: { grid: -2_310, solar: 3_120, battery: null, home: 810, off: 0 },
    },
  },
  'energy.setup.test': {
    input: { unit: charger.id, start: true },
    output: { unit: charger.id, state: 'running', step: 'asking', why: null, at },
  },
} as const;

/** A home nobody set up yet: everything is a suggestion and nothing can be on. */
export const ENERGY_SETUP_FRESH = {
  ...setup,
  revision: 0,
  origin: 'none',
  savedAt: null,
  savedBy: null,
  on: false,
  state: 'off',
  units: setup.units.map((u) => ({ ...u, state: 'suggested' })),
  limits: { phases: null, fuseA: null, contract: null, keepFreeA: 0, batteryReserve: null },
  functions: setup.functions.map((f) => ({
    ...f,
    on: false,
    ready: false,
    units: [],
    missing: f.missing.length ? f.missing : [{ what: 'limit', setting: 'fuseA' }],
  })),
} as const;

export const ENERGY_SETUP_REFUSED = [
  { call: 'energy.setup.save', input: { revision: 3 }, why: 'nothing was changed' },
  {
    call: 'energy.setup.save',
    input: { revision: 3, functions: { fuse_guard: false } },
    why: 'the guard is no choice',
  },
  {
    call: 'energy.setup.save',
    input: { revision: 3, limits: { ...setup.limits, fuseA: 500 } },
    why: 'a home has no such fuse',
  },
  {
    call: 'energy.setup.save',
    input: { revision: 3, limits: { ...setup.limits, keepFreeA: 24 } },
    why: 'it leaves nothing to use',
  },
  {
    call: 'energy.setup.save',
    input: {
      revision: 3,
      units: [
        { id: meter.id, use: true },
        { id: meter.id, use: false },
      ],
    },
    why: 'a unit is changed once',
  },
  { call: 'energy.setup.test', input: { unit: 'car-charger', start: true }, why: 'a unit has its own id' },
] as const;
