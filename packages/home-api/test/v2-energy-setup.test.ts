import { describe, expect, it } from 'vitest';
import { ENERGY_SETUP_CALL_EXAMPLES, ENERGY_SETUP_FRESH, ENERGY_SETUP_REFUSED } from '../src/v2/examples.js';
import {
  askerRefusal,
  ENERGY_FUNCTIONS,
  EnergyLimits,
  EnergyNow,
  EnergySetup,
  EnergySetupSaveInput,
  energySetupSaveNeed,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ENERGY_SETUP_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  homeJsonBytes,
  readCall,
} from '../src/v2/index.js';

const NEW = HOME_ENERGY_SETUP_MINOR;
const CALLS = [
  'energy.now',
  'energy.setup',
  'energy.setup.save',
  'energy.setup.check',
  'energy.setup.test',
] as const;
const setup = EnergySetup.parse(ENERGY_SETUP_CALL_EXAMPLES['energy.setup'].output);

describe('Home API 2.56: the energy setup', () => {
  it('brings five calls, unknown to an older app or box', () => {
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === NEW)).toEqual(CALLS);
    for (const call of CALLS) {
      const { input } = ENERGY_SETUP_CALL_EXAMPLES[call];
      for (const [app, box] of [
        [NEW - 1, NEW],
        [NEW, NEW - 1],
      ] as const)
        expect(readCall('home_box', call, input, app, box)).toEqual({
          ok: false,
          error: { code: 'unknown_call', call },
        });
      expect(readCall('home_box', call, input, NEW, NEW).ok).toBe(true);
    }
  });
  it('lets the household and the assistant read what Home does, and only the owner set it up', () => {
    const person = (role: 'member' | 'admin' | 'owner') => ({ who: 'person', role }) as const;
    const agent = { who: 'agent', role: 'owner', jobs: ['agents'] } as const;
    expect(askerRefusal('energy.now', person('member'), {})).toBeNull();
    expect(askerRefusal('energy.now', agent, {})).toBeNull();
    for (const call of CALLS.slice(1)) {
      const { input } = ENERGY_SETUP_CALL_EXAMPLES[call];
      expect(askerRefusal(call, person('member'), input)).not.toBeNull();
      expect(askerRefusal(call, agent, input)).not.toBeNull();
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input)).not.toBeNull();
      expect(askerRefusal(call, person('owner'), input)).toBeNull();
    }
    const save = (more: object) =>
      askerRefusal('energy.setup.save', person('admin'), { revision: 1, ...more });
    expect(save({ functions: { water_sun: true } })).toBeNull();
    for (const more of [
      { functions: { legionella: false } },
      { limits: setup.limits },
      { on: true },
      { stopped: ['boiler'] },
    ])
      expect(save(more)).toEqual({ code: 'not_allowed', need: 'owner' });
    expect(energySetupSaveNeed({ nonsense: 1 })).toBe('owner');
  });
  it('reads every example and refuses what says too little', () => {
    expect(EnergySetup.safeParse(ENERGY_SETUP_FRESH).error?.issues).toBeUndefined();
    expect(
      EnergyNow.safeParse(ENERGY_SETUP_CALL_EXAMPLES['energy.now'].output).error?.issues,
    ).toBeUndefined();
    for (const { call, input, why } of ENERGY_SETUP_REFUSED)
      expect(readCall('home_box', call, input, NEW, NEW), why).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    expect(EnergyLimits.safeParse({ ...setup.limits, fuseA: null, keepFreeA: 60 }).success).toBe(true);
    expect(EnergySetupSaveInput.safeParse({ revision: 0, on: false }).success).toBe(true);
    expect(EnergySetupSaveInput.safeParse({ revision: 0, stopped: ['boiler'] }).success).toBe(true);
    expect(EnergySetupSaveInput.safeParse({ revision: 0, stopped: [] }).success).toBe(false);
  });
  it('says every function once and in order', () => {
    expect(setup.functions.map((f) => f.function)).toEqual([...ENERGY_FUNCTIONS]);
    expect(EnergySetup.safeParse({ ...setup, functions: setup.functions.slice(1) }).success).toBe(false);
    const [first, ...rest] = setup.functions;
    expect(EnergySetup.safeParse({ ...setup, functions: [...rest, first] }).success).toBe(false);
  });
  it('fits one message with a full house', () => {
    const charger = setup.units.find((u) => u.role === 'car_charger');
    const units = Array.from({ length: 24 }, (_, i) => ({
      ...charger,
      id: `eu_charger${String(i).padStart(5, '0')}`,
    }));
    const full = EnergySetup.safeParse({ ...setup, units });
    expect(homeJsonBytes({ ...setup, units })).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
    expect(full.success).toBe(true);
  });
});
