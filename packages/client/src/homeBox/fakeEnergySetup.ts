/**
 * The made-up home's energy setup (Home API 2.56): the five calls, starting from a story. Saving, checking and trying
 * change it the way a Home box would answer, so the apps' tests and pictures can press the buttons. No energy manager
 * is copied here: what is missing follows a few plain rules, and what Home does now is written per story.
 *
 * As on a real box of this version, Home steers only what it steered before 2.56: the charger (and in `ess` the battery)
 * of the stories about such a home. Everything an owner sets up here, of any make, only rehearses and isn't tried.
 */
import {
  ENERGY_FUNCTIONS,
  ENERGY_UNIT_ROLES,
  type EnergyFunction,
  EnergyLimits,
  type EnergyMissing,
  type EnergyNeed,
  EnergyNow,
  EnergySetup,
  EnergySetupCheckOutput,
  EnergySetupTestOutput,
  type EnergyUnit,
  type EnergyUnitReading,
  type EnergyUnitRole,
  type HomeCallInput,
  type HomeError,
  type HomeRoute,
} from '@whombat/home-api/v2';

export const FAKE_ENERGY_SETUP_STORIES = [
  'fresh',
  'newowner',
  'half',
  'on',
  'rehearsal',
  'moved',
  'ruled',
  'overload',
  'wrongway',
  'ignores',
  'notstopping',
  'changed',
  'ess',
  'onephase',
  'twochargers',
  'none',
] as const;
export type FakeEnergySetupStory = (typeof FAKE_ENERGY_SETUP_STORIES)[number];

export interface FakeEnergySetupSetup {
  story?: FakeEnergySetupStory;
  /** Every save is refused like this. */
  refuse?: 'expired' | 'busy' | 'invalid';
  /** The device that Home couldn't see stop still says itself that it is on. */
  stillOn?: boolean;
  /** The energy manager is off meanwhile. */
  off?: boolean;
  /** That device is no longer in the setup. */
  left?: boolean;
  /** Control is paused for the whole home. */
  paused?: boolean;
  /** How long each step of a try takes. */
  stepMs?: number;
  /** How a try of a device ends. */
  test?: 'works' | 'no_effect' | 'no_car';
}

type Answer = { ok: true; output: unknown; changed?: boolean } | { ok: false; error: HomeError };

/** `half refuse=expired`: a story with its settings, as the web's fixture key writes them. */
export function fakeEnergySetupSetup(text: string): FakeEnergySetupSetup {
  const [first = '', ...rest] = text.split(/\s+/);
  const setup: Record<string, unknown> = {};
  if ((FAKE_ENERGY_SETUP_STORIES as readonly string[]).includes(first)) setup.story = first;
  for (const part of rest) {
    const [key = '', value = ''] = part.split('=');
    setup[key] =
      key === 'stepMs' ? Number(value) : ['paused', 'stillOn', 'left', 'off'].includes(key) ? true : value;
  }
  return setup as FakeEnergySetupSetup;
}

/** Whether Home really steers this story's charger: only one it steered before 2.56. */
export const fakeEnergySteersCharger = (setup: FakeEnergySetupSetup | undefined): boolean =>
  !['fresh', 'newowner', 'half', 'rehearsal', 'changed', 'none'].includes(setup?.story ?? 'on');

export const FAKE_ENERGY_UNITS = {
  meter: 'eu_meter0000001',
  roof: 'eu_roof00000001',
  charger: 'eu_charger00001',
  garage: 'eu_garage000001',
  tank: 'eu_tank00000001',
  heater: 'eu_heater000001',
  air: 'eu_air000000001',
  battery: 'eu_battery00001',
} as const;
const ID = FAKE_ENERGY_UNITS;
export const FAKE_ENERGY_RULE = 'hr_energymanagerhom';

type Command = EnergyUnit['commands'][number];

const reading = (
  need: EnergyNeed,
  value: string,
  valueName: string,
  now: number | string,
  unit: EnergyUnitReading['unit'],
  more: Partial<EnergyUnitReading> = {},
): EnergyUnitReading => ({
  need,
  required: true,
  value,
  valueName,
  now: typeof now === 'number' ? now : null,
  word: typeof now === 'string' ? now : null,
  unit,
  asOf: null,
  flipped: false,
  check: 'right',
  todo: null,
  options: [],
  ...more,
});
const command = (name: Command['command'], value: string, more: Partial<Command> = {}): Command => ({
  command: name,
  required: true,
  value,
  range: null,
  permission: null,
  proof: 'untested',
  ...more,
});

const base = (
  id: string,
  role: EnergyUnitRole,
  device: string,
  name: string,
  room: string | null,
): Omit<EnergyUnit, 'settings'> => ({
  id,
  role,
  device,
  name,
  room,
  state: 'suggested',
  readings: [],
  commands: [],
  suggested: {},
  steers: 'reads',
  missing: [],
  problem: null,
});

function meter(phases: 1 | 3): EnergyUnit {
  const amps = phases === 3 ? [3, 4, 5] : [9];
  return {
    ...base(ID.meter, 'grid_meter', 'smart-meter', 'Smart meter', null),
    readings: [
      reading('grid_power', 'smart-meter.grid', 'Grid power', -2_310, 'W'),
      ...(phases === 3
        ? amps.map((a, i) =>
            reading(
              `phase_${i + 1}` as EnergyNeed,
              `smart-meter.current-l${i + 1}`,
              `Current, phase ${i + 1}`,
              a,
              'A',
            ),
          )
        : []),
    ],
    settings: { role: 'grid_meter' },
  };
}
const roof = (): EnergyUnit => ({
  ...base(ID.roof, 'solar', 'roof-inverter', 'Roof inverter', null),
  readings: [reading('solar_power', 'roof-inverter.solar-power', 'Solar power', 3_120, 'W')],
  commands: [
    command('production_limit', 'roof-inverter.production-limit', {
      required: false,
      permission: 'allowed',
      range: { min: 0, max: 100, step: 1, unit: '%' },
    }),
  ],
  settings: { role: 'solar', ratedW: null },
  suggested: { ratedW: 4_000 },
  steers: 'rehearsal',
});
const charger = (garage = false): EnergyUnit => {
  const device = garage ? 'garage-charger' : 'car-charger';
  return {
    ...base(
      garage ? ID.garage : ID.charger,
      'car_charger',
      device,
      garage ? 'Garage charger' : 'Car charger',
      garage ? 'Garage' : 'Carport',
    ),
    readings: [
      reading('charger_state', `${device}.state`, 'State', 'connected', null),
      reading('charger_power', `${device}.power`, 'Power', 0, 'W'),
      reading('charger_limit', `${device}.current`, 'Current', 16, 'A'),
      reading('charger_energy', `${device}.last-charge`, 'Last charge', 6.4, 'kWh', { required: false }),
    ],
    commands: [
      command('charge_switch', `${device}.charging`),
      command('charge_current', `${device}.current`, { range: { min: 6, max: 32, step: 1, unit: 'A' } }),
    ],
    settings: {
      role: 'car_charger',
      phases: null,
      line: null,
      carPhases: null,
      minA: null,
      maxA: null,
      order: garage ? 2 : 1,
    },
    suggested: { phases: 3, minA: 6, maxA: 16 },
    steers: 'rehearsal',
  };
};
const tank = (): EnergyUnit => ({
  ...base(ID.tank, 'hot_water', 'heat-pump', 'Heat pump', 'Utility room'),
  readings: [
    reading('water_top', 'heat-pump.hot-water-top', 'Hot water, top', 51.5, '°C', { required: false }),
    reading('water_bottom', 'heat-pump.hot-water-bottom', 'Hot water, bottom', 44, '°C', { required: false }),
    reading('water_program', 'heat-pump.legionella-program', 'Weekly heating', 'on', null, {
      required: false,
    }),
  ],
  commands: [command('water_switch', 'heat-pump.hot-water-boost', { permission: 'ask' })],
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
});
/** A boiler behind a relay, with a thermostat of its own. */
const heater = (): EnergyUnit => ({
  ...base(ID.heater, 'hot_water', 'shelly-heater', 'Shelly heater', 'Utility room'),
  readings: [reading('water_power', 'shelly-heater.power', 'Power', 0, 'W', { required: false })],
  commands: [command('water_switch', 'shelly-heater.on')],
  settings: {
    role: 'hot_water',
    heaterW: null,
    thermostat: null,
    targetC: null,
    hoursPerDay: null,
    readyBy: null,
  },
  suggested: { heaterW: 2_000, thermostat: 'own' },
  steers: 'rehearsal',
});
const air = (): EnergyUnit => ({
  ...base(ID.air, 'air', 'ventilation', 'Ventilation', 'Attic'),
  readings: [
    reading('indoor', 'ventilation.room-air', 'Room air', 21.4, '°C'),
    reading('outdoor', 'ventilation.outside', 'Outside', 8.2, '°C'),
  ],
  commands: [command('air_level', 'ventilation.ventilation-level')],
  settings: { role: 'air', coolToC: null, normalC: null },
  steers: 'rehearsal',
});
const battery = (): EnergyUnit => ({
  ...base(ID.battery, 'battery', 'victron-gx', 'Home battery', 'Utility room'),
  readings: [
    reading('battery_level', 'victron-gx.battery', 'Battery', 64, '%'),
    reading('battery_power', 'victron-gx.battery-power', 'Battery power', 1_450, 'W'),
  ],
  commands: [
    command('grid_target', 'victron-gx.grid-setpoint'),
    command('discharge_limit', 'victron-gx.max-discharge'),
  ],
  settings: { role: 'battery', capacityKwh: null, chargeW: null },
  suggested: { capacityKwh: 15 },
  steers: 'rehearsal',
});

const NEEDS: Record<Exclude<EnergyFunction, 'fuse_guard'>, { role: EnergyUnitRole; prices?: true }> = {
  car_sun: { role: 'car_charger' },
  car_cheap: { role: 'car_charger', prices: true },
  water_sun: { role: 'hot_water' },
  water_cheap: { role: 'hot_water', prices: true },
  legionella: { role: 'hot_water' },
  battery_cheap: { role: 'battery', prices: true },
  battery_peak: { role: 'battery', prices: true },
  negative_price: { role: 'solar', prices: true },
  precool: { role: 'air' },
};
/** These add a load, so the home's fuse has to be known first. */
const ADDS: ReadonlySet<EnergyFunction> = new Set([
  'car_sun',
  'car_cheap',
  'water_sun',
  'water_cheap',
  'legionella',
  'battery_cheap',
  'precool',
]);

const HOUR = 3_600_000;

export function createFakeEnergySetup(options: {
  now: () => Date;
  setup?: FakeEnergySetupSetup | undefined;
  /** False for a home without any of this equipment. */
  here?: boolean;
  /** Whether the home knows its prices and lets Home use them. */
  priced?: () => boolean;
}) {
  const { now, setup = {} } = options;
  const story: FakeEnergySetupStory = options.here === false ? 'none' : (setup.story ?? 'on');
  const priced = options.priced ?? (() => true);
  const stepMs = setup.stepMs ?? 3_000;
  const at = () => now().getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const opened = at();

  const onephase = story === 'onephase';
  let units: EnergyUnit[] =
    story === 'none'
      ? []
      : story === 'ess'
        ? [meter(3), roof(), battery(), charger()]
        : story === 'newowner'
          ? [meter(3), roof(), { ...charger(), name: 'Victron charger' }, heater()]
          : [
              meter(onephase ? 1 : 3),
              roof(),
              charger(),
              ...(story === 'twochargers' ? [charger(true)] : []),
              tank(),
              air(),
            ];
  let limits: EnergyLimits = {
    phases: null,
    fuseA: null,
    contract: null,
    keepFreeA: 0,
    batteryReserve: null,
  };
  const on: Partial<Record<EnergyFunction, boolean>> = {};
  let revision = 0;
  let origin: EnergySetup['origin'] = 'none';
  let running = false;
  let test: { unit: string; from: number } | null = null;
  /** The charger that Home asked to stop and didn't see off since. */
  let stuck = story === 'notstopping';
  const tried = new Map<string, EnergySetupTestOutput>();

  const edit = (id: string, change: (u: EnergyUnit) => Partial<EnergyUnit>) => {
    units = units.map((u) => (u.id === id ? { ...u, ...change(u) } : u));
  };
  const proven = (proof: Command['proof']) => (u: EnergyUnit) => ({
    commands: u.commands.map((c) => ({ ...c, proof })),
  });
  const checked = (needs: Partial<Record<EnergyNeed, Partial<EnergyUnitReading>>>) => (u: EnergyUnit) => ({
    readings: u.readings.map((r) => ({ ...r, ...needs[r.need] })),
  });

  const unset = story === 'fresh' || story === 'newowner';
  if (!unset && story !== 'none') {
    revision = story === 'half' ? 2 : 6;
    origin = story === 'moved' ? 'moved' : 'owner';
    for (const id of [ID.meter, ID.roof, ID.charger, ID.garage, ID.battery])
      edit(id, () => ({ state: 'used' }));
    if (story !== 'half') {
      limits = {
        phases: onephase ? 1 : 3,
        fuseA: onephase ? 35 : 25,
        contract: { kind: 'none' },
        keepFreeA: 2,
        batteryReserve: story === 'ess' ? 20 : null,
      };
      for (const id of [ID.charger, ID.garage])
        edit(id, (u) => ({
          settings: {
            ...(u.settings as Extract<EnergyUnit['settings'], { role: 'car_charger' }>),
            phases: onephase ? 1 : 3,
            carPhases: onephase ? 1 : 3,
            minA: 6,
            maxA: 16,
          },
        }));
      edit(ID.battery, () => ({ settings: { role: 'battery', capacityKwh: 15, chargeW: 5_000 } }));
      for (const id of [ID.charger, ID.battery]) edit(id, proven('works'));
      Object.assign(on, { car_sun: true, car_cheap: true, negative_price: true });
      if (story === 'ess') Object.assign(on, { battery_peak: true, battery_cheap: true });
      running = true;
    } else {
      Object.assign(on, { car_sun: true });
      edit(ID.meter, checked({ grid_power: { check: 'unclear', todo: 'use_power' } }));
    }
  } else if (unset) {
    edit(ID.meter, checked({ grid_power: { check: 'unclear', todo: 'use_power' } }));
    edit(ID.roof, checked({ solar_power: { check: 'unclear', todo: 'wait_for_sun' } }));
    edit(ID.charger, checked({ charger_power: { check: 'unclear', todo: 'charge_car' } }));
  }
  // The home had these before 2.56, and Home goes on steering them.
  if (fakeEnergySteersCharger({ story }))
    for (const id of [ID.charger, ID.battery]) edit(id, () => ({ steers: 'live' }));
  if (story === 'rehearsal') {
    // Everything is answered and checked, and still Home only says what it would do.
    edit(ID.charger, proven('untested'));
    edit(ID.roof, () => ({ settings: { role: 'solar', ratedW: 4_000 } }));
  }
  // What the battery takes doesn't go to the grid.
  if (story === 'ess') edit(ID.meter, checked({ grid_power: { now: -860 } }));
  if (story === 'wrongway') edit(ID.roof, checked({ solar_power: { check: 'other_way', now: -3_120 } }));
  if (story === 'ignores') {
    edit(ID.charger, () => ({ problem: 'ignores' }));
    edit(ID.charger, proven('ignored'));
  }
  if (story === 'changed') {
    edit(ID.charger, () => ({ problem: 'changed' }));
    edit(ID.charger, checked({ charger_power: { check: 'unclear', todo: 'charge_car' } }));
    edit(ID.charger, proven('untested'));
  }

  if (setup.off) running = false;

  /** What one unit still needs. Home can't try what it doesn't steer yet. */
  function missingOf(u: EnergyUnit): EnergyMissing[] {
    const s = u.settings;
    const none = (...keys: string[]): EnergyMissing[] =>
      keys
        .filter((k) => (s as Record<string, unknown>)[k] === null)
        .map((setting) => ({ what: 'setting', setting }));
    const settings =
      s.role === 'solar'
        ? none('ratedW')
        : s.role === 'battery'
          ? none('capacityKwh', 'chargeW')
          : s.role === 'car_charger'
            ? [
                ...none('phases'),
                ...(s.phases === 1 && limits.phases === 3 ? none('line') : []),
                ...none('carPhases', 'minA', 'maxA'),
              ]
            : s.role === 'hot_water'
              ? [
                  ...none('heaterW', 'thermostat'),
                  ...(s.thermostat === 'sensor' ? none('targetC') : []),
                  ...(s.thermostat === 'own' ? none('hoursPerDay', 'readyBy') : []),
                ]
              : s.role === 'air'
                ? none('coolToC')
                : [];
    const refused = u.commands.some((c) => c.permission !== null && c.permission !== 'allowed');
    const steered = u.commands.some((c) => c.value !== null);
    return [
      ...(refused ? [{ what: 'permission' } as const] : []),
      ...u.readings
        .filter((r) => r.required && r.check !== 'right')
        .map((r): EnergyMissing => ({ what: r.check === 'silent' ? 'reading' : 'check', need: r.need })),
      ...settings,
      ...(steered && u.steers === 'live' && u.commands.some((c) => c.required && c.proof !== 'works')
        ? [{ what: 'test' } as const]
        : []),
      ...(u.steers === 'rehearsal' ? [{ what: 'rehearsal' } as const] : []),
    ];
  }

  const used = (role: EnergyUnitRole) => units.filter((u) => u.role === role && u.state === 'used');

  function guardMissing(): EnergyMissing[] {
    const [grid] = used('grid_meter');
    return [
      ...(grid
        ? missingOf(grid).map((m) => ({ ...m, unit: grid.id }))
        : [{ what: 'equipment', role: 'grid_meter' } as const]),
      ...(['phases', 'fuseA', 'contract'] as const)
        .filter((k) => limits[k] === null)
        .map((setting) => ({ what: 'limit', setting }) as const),
    ];
  }

  function rowOf(name: EnergyFunction): EnergySetup['functions'][number] {
    if (name === 'fuse_guard') {
      const missing = guardMissing();
      const ready = missing.length === 0;
      // The box names only the meter here, whatever the guard could switch off.
      const meters = used('grid_meter').map((u) => u.id);
      return {
        function: name,
        on: Object.values(on).some(Boolean),
        ready,
        units: ready ? meters : [],
        missing,
      };
    }
    const { role, prices } = NEEDS[name];
    const found = used(role);
    const blocks = (u: EnergyUnit) => missingOf(u).filter((m) => m.what !== 'rehearsal');
    const good = found.filter((u) => blocks(u).length === 0 && u.problem === null);
    const [first] = found;
    const missing: EnergyMissing[] = [
      ...(ADDS.has(name) ? guardMissing() : []),
      ...(!first
        ? [{ what: 'equipment', role } as const]
        : good.length === 0
          ? blocks(first).map((m) => ({ ...m, unit: first.id }))
          : []),
      ...(prices && !priced() ? [{ what: 'prices' } as const] : []),
      ...(role === 'battery' && found.length > 0 && limits.batteryReserve === null
        ? [{ what: 'limit', setting: 'batteryReserve' } as const]
        : []),
    ];
    const ready = missing.length === 0 && good.length > 0;
    return {
      function: name,
      on: on[name] === true,
      ready,
      units: ready ? good.map((u) => u.id) : [],
      missing: missing.slice(0, 12),
    };
  }

  function stateNow(): EnergySetup['state'] {
    if (!running) return 'off';
    if (setup.paused) return 'paused';
    if (story === 'overload' || stuck || units.some((u) => u.state === 'used' && u.problem !== null))
      return 'attention';
    const steered = units.filter((u) => u.state === 'used' && u.steers !== 'reads');
    return steered.length > 0 && !steered.some((u) => u.steers === 'live') ? 'rehearsal' : 'on';
  }

  const seen = (u: EnergyUnit): EnergyUnitReading[] =>
    u.readings.map((r) => ({ ...r, asOf: r.value === null ? null : iso(at() - 5_000), options: [] }));

  function setupNow(only?: string): EnergySetup {
    return EnergySetup.parse({
      revision,
      origin,
      savedAt: revision === 0 ? null : iso(opened - 2 * HOUR),
      savedBy: revision === 0 || origin === 'moved' ? null : 'Mara',
      on: running,
      state: stateNow(),
      rule: story === 'ruled' ? FAKE_ENERGY_RULE : null,
      units: units
        .filter((u) => only === undefined || u.id === only)
        .map((u) => ({
          ...u,
          readings: seen(u).map((r) => ({ ...r, options: only === undefined ? [] : optionsOf(u, r) })),
          missing: missingOf(u),
        })),
      without: ENERGY_UNIT_ROLES.filter((role) => !units.some((u) => u.role === role)),
      limits,
      functions: ENERGY_FUNCTIONS.map(rowOf),
    });
  }

  /** What else measures the same: another meter of the made-up home. */
  function optionsOf(u: EnergyUnit, r: EnergyUnitReading): EnergyUnitReading['options'] {
    if (r.value === null) return [];
    const own = { value: r.value, deviceName: u.name, valueName: r.valueName ?? r.need, unit: r.unit };
    if (r.unit !== 'W') return [own];
    return [own, { value: 'attic-meter.power', deviceName: 'Attic meter', valueName: 'Power', unit: 'W' }];
  }

  function nowNow(): EnergyNow {
    const state = stateNow();
    const has = (role: EnergyUnitRole) => used(role).length > 0;
    const car = used('car_charger').map((u) => ({
      unit: u.id,
      device: u.device,
      name: u.name,
      steers: u.steers,
    }));
    const row = (
      name: EnergyFunction,
      more: Partial<EnergyNow['doing'][number]> & Pick<EnergyNow['doing'][number], 'state' | 'why'>,
    ): EnergyNow['doing'][number] => ({
      function: name,
      unit: null,
      device: null,
      name: null,
      watts: null,
      amps: null,
      from: null,
      until: null,
      rehearsal: state === 'rehearsal',
      ...more,
    });
    const doing: EnergyNow['doing'] = [];
    if (running && state !== 'paused') {
      const sunny = story !== 'overload';
      for (const [i, c] of car.entries()) {
        if (!on.car_sun && !on.car_cheap) break;
        const { steers, ...who } = c;
        const rehearsal = steers === 'rehearsal';
        if (story === 'overload') doing.push(row('car_sun', { ...who, state: 'held_back', why: 'no_room' }));
        else if (story === 'ignores')
          doing.push(row('car_sun', { ...who, state: 'held_back', why: 'ignores' }));
        else if (story === 'changed')
          doing.push(row('car_sun', { ...who, state: 'held_back', why: 'reading', rehearsal }));
        else if (stuck) doing.push(row('car_sun', { ...who, state: 'held_back', why: 'confirming' }));
        // Nothing is advised about a charger that isn't fully set up yet.
        else if (!rowOf('car_sun').ready && !rowOf('car_cheap').ready) break;
        else if (i > 0)
          doing.push(
            row('car_cheap', {
              ...who,
              state: 'waiting',
              why: 'waits_for_hours',
              from: iso(opened + 7 * HOUR),
              rehearsal,
            }),
          );
        else
          doing.push(
            row('car_sun', { ...who, state: 'active', why: 'spare_sun', watts: 4_140, amps: 6, rehearsal }),
          );
      }
      if (story === 'overload') doing.unshift(row('fuse_guard', { state: 'active', why: 'no_room' }));
      if (on.negative_price && rowOf('negative_price').ready && sunny)
        doing.push(
          row('negative_price', {
            unit: ID.roof,
            device: 'roof-inverter',
            name: 'Roof inverter',
            state: 'waiting',
            why: 'export_costs',
            from: iso(opened + 2 * HOUR),
            rehearsal: true,
          }),
        );
      if (on.water_sun && rowOf('water_sun').ready) {
        const [water] = used('hot_water');
        doing.push(
          row('water_sun', {
            unit: water?.id ?? null,
            device: water?.device ?? null,
            name: water?.name ?? null,
            state: 'waiting',
            why: 'other_first',
            rehearsal: true,
          }),
        );
      }
      if (on.battery_peak && has('battery'))
        doing.push(
          row('battery_peak', {
            unit: ID.battery,
            device: 'victron-gx',
            name: 'Home battery',
            state: 'active',
            why: 'before_peak',
            until: iso(opened + 4 * HOUR),
          }),
        );
    }
    const problem = (
      name: EnergyNow['problems'][number]['problem'],
      u?: EnergyUnit,
    ): EnergyNow['problems'][number] => ({
      problem: name,
      unit: u?.id ?? null,
      device: u?.device ?? null,
      name: u?.name ?? null,
      since: iso(opened - 6 * 60_000),
    });
    const [grid] = used('grid_meter');
    const [first] = used('car_charger');
    const charging = units.find((u) => u.id === ID.charger);
    const amps = grid?.readings.filter((r) => r.need.startsWith('phase_')).map((r) => r.now) ?? [];
    const loads = story === 'overload' ? [26, 17, 12] : amps.length ? amps : [9];
    return EnergyNow.parse({
      asOf: iso(at()),
      state,
      flow: {
        grid: grid?.readings[0]?.now ?? null,
        solar: has('solar') ? 3_120 : null,
        battery: has('battery') ? 1_450 : null,
        home: 810,
        spare: 2_310,
      },
      batteryLevel: has('battery') ? 64 : null,
      fuse:
        limits.fuseA === null || !grid
          ? null
          : {
              fuseA: limits.fuseA,
              phases: loads.map((a, i) => ({ line: i + 1, amps: a })),
              state: story === 'overload' ? 'over' : 'fine',
            },
      doing,
      // A stop that is still open is said whatever the state.
      problems:
        stuck && charging
          ? [{ ...problem('does_not_stop', charging), ...(setup.left && { unit: null }) }]
          : !running || state === 'paused'
            ? []
            : story === 'overload'
              ? [problem('over_fuse')]
              : first?.problem === 'ignores'
                ? [problem('ignores', first)]
                : first?.problem === 'changed'
                  ? [problem('changed', first)]
                  : [],
      recent:
        running && state !== 'rehearsal' && first && first.steers === 'live'
          ? [
              {
                at: iso(opened - 25 * 60_000),
                function: 'car_sun',
                name: first.name,
                did: 'started',
                why: 'spare_sun',
              },
              {
                at: iso(opened - 70 * 60_000),
                function: 'car_sun',
                name: first.name,
                did: 'stopped',
                why: 'little_sun',
              },
              {
                at: iso(opened - 3 * HOUR),
                function: 'car_sun',
                name: first.name,
                did: 'started',
                why: 'spare_sun',
              },
              {
                at: iso(opened - 11 * HOUR),
                function: 'car_cheap',
                name: first.name,
                did: 'stopped',
                why: 'car_full',
              },
            ]
          : [],
    });
  }

  const refuse = (error: HomeError): Answer => ({ ok: false, error });

  function save(input: HomeCallInput<'energy.setup.save'>): Answer {
    if (setup.refuse === 'busy') return refuse({ code: 'busy', until: iso(at() + 30_000) });
    if (setup.refuse === 'invalid')
      return refuse({
        code: 'invalid_input',
        paths: [input.limits ? 'limits.fuseA' : input.units ? 'units.0.settings.maxA' : 'functions'],
      });
    if (setup.refuse === 'expired') {
      // Somebody else saved: the next try carries their revision and goes through.
      setup.refuse = undefined;
      revision += 1;
      return refuse({ code: 'expired' });
    }
    if (input.revision !== revision) return refuse({ code: 'expired' });
    if (input.on !== undefined && story === 'ruled') return refuse({ code: 'invalid_input', paths: ['on'] });
    if (input.on !== undefined && setup.paused)
      return refuse({ code: 'paused', since: iso(opened), by: null });
    if (input.stopped) {
      if (setup.stillOn) return refuse({ code: 'invalid_input', paths: ['stopped.0'] });
      stuck = false;
    }
    // Home first has to see it off.
    const lets = input.on === false || input.units?.some((c) => c.id === ID.charger && c.use === false);
    if (stuck && lets) return refuse({ code: 'busy', until: iso(at() + 30_000) });
    for (const [i, change] of (input.units ?? []).entries()) {
      const unit = units.find((u) => u.id === change.id);
      if (!unit) return refuse({ code: 'not_found', what: 'device' });
      // Its owner says first that Home may use this one.
      if (unit.problem === 'changed' && change.use === undefined)
        return refuse({ code: 'invalid_input', paths: [`units.${i}.use`] });
      edit(change.id, (u) => ({
        ...(change.use !== undefined && { state: change.use ? 'used' : 'left_out' }),
        ...(change.use && u.problem === 'changed' && { problem: null }),
        ...(change.settings && { settings: change.settings }),
        ...(change.values && {
          readings: u.readings.map((r) => {
            const value = change.values?.[r.need];
            if (value === undefined || value === r.value) return r;
            return value === null
              ? { ...r, value: null, valueName: null, now: null, word: null, check: 'silent', todo: null }
              : { ...r, value, valueName: 'Power', check: 'unclear', todo: 'wait' };
          }),
        }),
      }));
    }
    if (input.limits) limits = EnergyLimits.parse(input.limits);
    Object.assign(on, input.functions);
    if (input.on !== undefined) running = input.on;
    revision += 1;
    // Switching a function leaves a home that came along as it was.
    if (origin !== 'moved' || input.units || input.limits) origin = 'owner';
    return { ok: true, output: setupNow(), changed: true };
  }

  function check(input: HomeCallInput<'energy.setup.check'>): Answer {
    const unit = units.find((u) => u.id === input.unit);
    if (!unit) return refuse({ code: 'not_found', what: 'device' });
    const { says } = input;
    if (says) {
      if (says.revision !== revision) return refuse({ code: 'expired' });
      edit(unit.id, (u) => ({
        readings: u.readings.map((r) => {
          if (r.need !== says.need) return r;
          const turned = says.is === 'other_way';
          return {
            ...r,
            check: 'right',
            todo: null,
            flipped: turned ? !r.flipped : r.flipped,
            now: turned && r.now !== null ? -r.now : r.now,
          };
        }),
      }));
      revision += 1;
    }
    const after = units.find((u) => u.id === unit.id) ?? unit;
    const of = (role: EnergyUnitRole, need: EnergyNeed) =>
      used(role)[0]?.readings.find((r) => r.need === need)?.now ?? null;
    const grid = of('grid_meter', 'grid_power');
    const solar = of('solar', 'solar_power');
    const stored = of('battery', 'battery_power');
    const home = grid === null || solar === null ? null : 810;
    return {
      ok: true,
      output: EnergySetupCheckOutput.parse({
        revision,
        asOf: iso(at()),
        readings: seen(after),
        balance: {
          grid,
          solar,
          battery: stored,
          home,
          off: grid === null || solar === null || home === null ? null : grid + solar - home - (stored ?? 0),
        },
      }),
      ...(says && { changed: true }),
    };
  }

  function tryOut(input: HomeCallInput<'energy.setup.test'>, route: HomeRoute | null): Answer {
    const unit = units.find((u) => u.id === input.unit);
    if (!unit) return refuse({ code: 'not_found', what: 'device' });
    const say = (output: EnergySetupTestOutput): Answer => ({
      ok: true,
      output: EnergySetupTestOutput.parse(output),
    });
    const refused = (why: NonNullable<EnergySetupTestOutput['why']>) =>
      say({ unit: unit.id, state: 'refused', step: null, why, at: iso(at()) });
    if (input.start) {
      if (setup.paused) return refuse({ code: 'paused', since: iso(opened), by: null });
      if (route !== null && route !== 'home_network') return refused('not_at_home');
      if (unit.steers !== 'live') return refused('rehearsal');
      if (setup.test === 'no_car') return refused('no_car');
      if (!test) test = { unit: unit.id, from: at() };
    }
    if (test?.unit === unit.id) {
      const step = (['asking', 'watching', 'putting_back'] as const)[Math.floor((at() - test.from) / stepMs)];
      if (step) return say({ unit: unit.id, state: 'running', step, why: null, at: iso(test.from) });
      const works = setup.test !== 'no_effect';
      edit(unit.id, proven(works ? 'works' : 'failed'));
      if (works) edit(unit.id, () => ({ problem: null }));
      tried.set(unit.id, {
        unit: unit.id,
        state: works ? 'works' : 'failed',
        step: null,
        why: works ? null : 'no_effect',
        at: iso(at()),
      });
      test = null;
    }
    return say(tried.get(unit.id) ?? { unit: unit.id, state: 'never', step: null, why: null, at: null });
  }

  /** The answer to one of the setup's calls, or null for any other. The caller checked the role. */
  function answer(
    call: string,
    input: Record<string, unknown>,
    route: HomeRoute | null = null,
  ): Answer | null {
    switch (call) {
      case 'energy.now':
        return { ok: true, output: nowNow() };
      case 'energy.setup': {
        const only = (input as HomeCallInput<'energy.setup'>).unit;
        if (only && !units.some((u) => u.id === only)) return refuse({ code: 'not_found', what: 'device' });
        return { ok: true, output: setupNow(only) };
      }
      case 'energy.setup.save':
        return save(input as HomeCallInput<'energy.setup.save'>);
      case 'energy.setup.check':
        return check(input as HomeCallInput<'energy.setup.check'>);
      case 'energy.setup.test':
        return tryOut(input as HomeCallInput<'energy.setup.test'>, route);
      default:
        return null;
    }
  }
  return { answer };
}
