/**
 * What Home does with the energy, in words (Home API 2.56): a sentence for every code in both languages, advice that
 * never reads as control, the one next thing, and the forms that turn answers into what the box takes.
 */
import {
  ENERGY_CHECK_TODOS,
  ENERGY_COMMANDS,
  ENERGY_FUNCTIONS,
  ENERGY_MISSING,
  ENERGY_NEEDS,
  ENERGY_PROBLEMS,
  ENERGY_PROOFS,
  ENERGY_STATES,
  ENERGY_TEST_WHY,
  ENERGY_UNIT_PROBLEMS,
  ENERGY_UNIT_ROLES,
  ENERGY_WHYS,
  type EnergyNow,
  EnergySetup,
  HOME_ENERGY_SETUP_MINOR,
} from '@whombat/home-api/v2';
import { ENERGY_SETUP_CALL_EXAMPLES, ENERGY_SETUP_FRESH } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  createFakeEnergySetup,
  FAKE_ENERGY_SETUP_STORIES,
  type FakeEnergySetupSetup,
} from '../homeBox/fakeEnergySetup';
import {
  type EnergyUnit,
  energyBalanceText,
  energyCardShown,
  energyChargerOffer,
  energyCheckRows,
  energyMissingText,
  energyNext,
  energyNowView,
  energyPower,
  energySetupView,
  energyTestView,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
} from './energySetup';
import {
  energyLimitsForm,
  energyLimitsFromForm,
  energyNumber,
  energyRefusedField,
  energySuggestion,
  energyUnitFields,
  energyUnitForm,
  energyUnitFromForm,
} from './energySetupForm';

const NOW = new Date('2026-12-10T12:30:00Z');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: NOW };
const example = EnergySetup.parse(ENERGY_SETUP_CALL_EXAMPLES['energy.setup'].output);
const fresh = EnergySetup.parse(ENERGY_SETUP_FRESH);

function story(setup: FakeEnergySetupSetup) {
  const fake = createFakeEnergySetup({ now: () => NOW, setup });
  const ask = <T>(call: string, input: Record<string, unknown> = {}): T => {
    const out = fake.answer(call, input, 'home_network');
    if (!out?.ok) throw new Error(`refused: ${JSON.stringify(out)}`);
    return out.output as T;
  };
  return {
    fake,
    ask,
    setup: () => ask<EnergySetup>('energy.setup'),
    now: () => ask<EnergyNow>('energy.now'),
  };
}
const unitOf = (setup: EnergySetup, role: EnergyUnit['role']): EnergyUnit => {
  const unit = setup.units.find((u) => u.role === role);
  if (!unit) throw new Error(`no ${role}`);
  return unit;
};

describe('the words', () => {
  it('knows only boxes from 2.56', () => {
    expect(homeEnergySetupSpoken({ major: 2, minor: HOME_ENERGY_SETUP_MINOR })).toBe(true);
    expect(homeEnergySetupSpoken({ major: 2, minor: HOME_ENERGY_SETUP_MINOR - 1 })).toBe(false);
    expect(homeEnergySetupSpoken(null)).toBe(false);
  });

  it.each(['en', 'nl'])('has a word for every code in %s', (locale) => {
    const w = homeEnergySetupWords(locale);
    const lists: [readonly string[], object][] = [
      [ENERGY_STATES, w.state],
      [ENERGY_STATES, w.stateSub],
      [ENERGY_UNIT_ROLES, w.roles],
      [ENERGY_NEEDS, w.needs],
      [ENERGY_COMMANDS, w.commands],
      [ENERGY_FUNCTIONS, w.functions],
      [ENERGY_MISSING, w.missing],
      [ENERGY_UNIT_PROBLEMS, w.problem],
      [ENERGY_CHECK_TODOS, w.check.todo],
      [ENERGY_PROOFS, w.check.proof],
      [ENERGY_TEST_WHY, w.check.testWhy],
      [ENERGY_WHYS, w.now.why],
      [ENERGY_PROBLEMS, w.now.problem],
    ];
    for (const [codes, words] of lists) for (const code of codes) expect(words).toHaveProperty(code);
    expect(Object.keys(w.now.would)).toEqual(Object.keys(w.now.doing));
  });

  it.each(['en', 'nl'])('leaves no hole in a sentence about what is missing in %s', (locale) => {
    for (const setup of [example, fresh])
      for (const m of [
        ...setup.functions.flatMap((f) => f.missing),
        { what: 'check', unit: setup.units[0]?.id, need: 'grid_power' } as const,
      ]) {
        const text = energyMissingText(m, setup, locale);
        expect(text).toBeTruthy();
        expect(text).not.toMatch(/[{}]/);
      }
  });

  it('says power in watts below a kilowatt', () => {
    expect(energyPower(999, 'en')).toBe('999\u00a0W');
    expect(energyPower(2_310, 'nl')).toBe('2,3\u00a0kW');
  });
});

describe('at a glance', () => {
  it('names what Home does and what it only advises apart', () => {
    const { setup } = story({ story: 'twochargers' });
    const view = energySetupView(setup(), 'owner', o);
    const w = homeEnergySetupWords('en');
    expect(view.glance.does.names).toContain(w.functions.car_sun.name);
    expect(view.state.tone).toBe('ok');
  });

  it('never says a home that only gets advice is steered', () => {
    const { setup, now } = story({ story: 'rehearsal' });
    const w = homeEnergySetupWords('en');
    const view = energySetupView(setup(), 'owner', o);
    expect(view.switch).toBe(w.onAdvice);
    expect(view.state.tone).toBe('advice');
    expect(view.glance.does.names).toEqual([]);
    expect(view.glance.advises).toContain(w.functions.car_sun.name);
    expect(view.functions.filter((f) => f.says?.tone === 'ok')).toEqual([]);
    // Nothing promises what only control brings: Sun isn't on the card of a charger Home doesn't steer.
    const subs = view.functions.filter((f) => f.kind === 'advises').map((f) => f.sub);
    expect(subs).not.toContain(w.functions.car_sun.sub);
    expect(subs).not.toContain(w.functions.fuse_guard.sub);
    const card = energyNowView(now(), o);
    expect(card.live).toEqual([]);
    expect(card.advice.every((r) => r.tone === 'advice')).toBe(true);
    expect(card.advice[0]?.title).toBe('Would charge the car now');
    expect(card.earlier).toEqual([]);
  });

  it('gives a rehearsing unit no try, whatever its list of missing things says', () => {
    const tank = { ...unitOf(example, 'hot_water'), state: 'used' as const };
    const setup = { ...example, units: example.units.map((u) => (u.id === tank.id ? tank : u)) };
    const view = energySetupView(setup, 'owner', o).groups.find((g) => g.role === 'hot_water')?.units[0];
    const keys = view?.todos.map((t) => t.place.part);
    expect(keys).toEqual(['permissions', 'equipment']);
  });

  it('asks for one thing at a time, in the order someone solves it', () => {
    expect(energyNext(fresh, 'owner', 'en')?.place.part).toBe('equipment');
    const { setup, ask } = story({ story: 'half' });
    const next = () => energyNext(setup(), 'owner', 'en');
    const meter = unitOf(setup(), 'grid_meter');
    expect(next()?.place).toEqual({ part: 'check', unit: meter.id, field: null });
    ask('energy.setup.check', {
      unit: meter.id,
      says: { revision: setup().revision, need: 'grid_power', is: 'right' },
    });
    expect(next()?.place).toEqual({ part: 'limits', unit: null, field: 'phases' });
    expect(energyNext(setup(), 'admin', 'en')?.owners).toBe(true);
    expect(energyNext(story({ story: 'moved' }).setup(), 'owner', 'en')?.text).toBe(
      homeEnergySetupWords('en').glance.goThrough,
    );
    expect(energyNext(story({ story: 'changed' }).setup(), 'owner', 'en')?.place.part).toBe('check');
  });

  it('lets an admin switch functions, but not the weekly heating', () => {
    const may = (role: 'owner' | 'admin' | 'member') =>
      energySetupView(example, role, o)
        .functions.filter((f) => f.may)
        .map((f) => f.function);
    expect(may('admin')).not.toContain('legionella');
    expect(may('admin')).toContain('car_sun');
    expect(may('owner')).toContain('legionella');
    expect(may('owner')).not.toContain('fuse_guard');
    expect(may('member')).toEqual([]);
  });
});

describe('what Home does now', () => {
  it.each(FAKE_ENERGY_SETUP_STORIES)('says it in both languages: %s', (name) => {
    const { now, setup } = story({ story: name });
    for (const locale of ['en', 'nl']) {
      const view = energyNowView(now(), { ...o, locale });
      const page = energySetupView(setup(), 'owner', { ...o, locale });
      expect(
        JSON.stringify([view, page.glance, page.functions, page.groups.map((g) => g.title)]),
      ).not.toMatch(/\{\w+\}|undefined/);
    }
  });

  it('puts what happens first and shows the phases only when the fuse is strained', () => {
    const over = energyNowView(story({ story: 'overload' }).now(), o);
    expect(over.problems).toHaveLength(1);
    expect(over.fuse?.phases.map((p) => p.tone)).toEqual(['warn', 'plain', 'plain']);
    expect(over.live[0]?.state).toBe('active');
    expect(energyNowView(story({ story: 'on' }).now(), o).fuse?.phases).toEqual([]);
  });

  it('keeps a row whose reason it doesn’t know', () => {
    const now = story({ story: 'on' }).now();
    const later = {
      ...now,
      doing: now.doing.map((d) => ({ ...d, why: 'moon_is_full' })),
    } as unknown as EnergyNow;
    expect(energyNowView(later, o).live[0]).toMatchObject({ why: null });
  });

  it('says the weekday of something days ahead', () => {
    const now = story({ story: 'twochargers' }).now();
    const later = {
      ...now,
      doing: now.doing.map((d) => ({ ...d, from: '2026-12-13T02:00:00Z', until: null })),
    };
    expect(energyNowView(later, o).live[0]?.detail).toContain('Sunday 03:00');
  });

  it('shows the household no card while Home does nothing', () => {
    const off = story({ story: 'fresh' }).now();
    expect(energyCardShown(off, 'member')).toBe(false);
    expect(energyCardShown(off, 'owner')).toBe(true);
    expect(energyCardShown(story({ story: 'on' }).now(), 'member')).toBe(true);
  });
});

describe('checking', () => {
  it('says which way a reading goes and offers only what may be answered', () => {
    const setup = story({ story: 'fresh' }).setup();
    const [grid] = energyCheckRows(unitOf(setup, 'grid_meter').readings, true, 'en');
    expect(grid?.says).toBe('Your home sends 2.3\u00a0kW to the grid.');
    expect(grid?.may).toEqual(['right', 'other_way']);
    expect(energyCheckRows(unitOf(setup, 'grid_meter').readings, false, 'en')[0]?.may).toEqual([]);
    const wrong = unitOf(story({ story: 'wrongway' }).setup(), 'solar');
    expect(energyCheckRows(wrong.readings, true, 'en')[0]?.may).toEqual(['turn']);
  });

  it('says whether it adds up only when every part is there', () => {
    const balance = { grid: -2_310, solar: 3_120, battery: null, home: 810, off: 0 };
    expect(energyBalanceText(balance, 'en')?.tone).toBe('ok');
    expect(energyBalanceText({ ...balance, off: 190 }, 'en')?.tone).toBe('ok');
    expect(energyBalanceText({ ...balance, off: -900 }, 'en')?.tone).toBe('warn');
    expect(energyBalanceText({ ...balance, off: null }, 'en')).toBeNull();
  });

  it('names the device in what went wrong with a try', () => {
    const unit = unitOf(example, 'car_charger');
    const view = energyTestView(
      unit,
      { unit: unit.id, state: 'failed', step: null, why: 'no_effect', at: NOW.toISOString() },
      'en',
    );
    expect(view.result).toMatchObject({ tone: 'warn' });
    expect(view.result?.text).toContain('Car charger');
  });
});

describe('the forms', () => {
  it('asks only what still follows from the other answers', () => {
    const setup = story({ story: 'half' }).setup();
    const unit = unitOf(setup, 'car_charger');
    const keys = (form: Record<string, string>) =>
      energyUnitFields(setup, unit, form, 'en').map((f) => f.key);
    expect(keys({})).toEqual(['phases', 'carPhases', 'minA', 'maxA']);
    expect(keys({ phases: '1' })).toEqual(['phases', 'line', 'minA', 'maxA']);
    const onephase = story({ story: 'onephase' }).setup();
    expect(energyUnitFields(onephase, unitOf(onephase, 'car_charger'), {}, 'en').map((f) => f.key)).toEqual([
      'minA',
      'maxA',
    ]);
  });

  it('never fills in what Home thinks by itself', () => {
    const setup = story({ story: 'half' }).setup();
    const unit = unitOf(setup, 'car_charger');
    const form = energyUnitForm(unit, 'en');
    expect(form.maxA).toBe('');
    const field = energyUnitFields(setup, unit, form, 'en').find((f) => f.key === 'maxA');
    expect(field && energySuggestion(unit, field, form, 'en')?.value).toBe('16');
    expect(field && energySuggestion(unit, field, { ...form, maxA: '16' }, 'en')).toBeNull();
  });

  it('reads kilowatts with a comma and settles what follows', () => {
    const setup = story({ story: 'half' }).setup();
    expect(energyNumber('4,6')).toBe(4.6);
    const roof = unitOf(setup, 'solar');
    expect(energyUnitFromForm(setup, roof, { ratedW: '4,6' }, 'nl')).toEqual({
      ok: true,
      value: { role: 'solar', ratedW: 4_600 },
    });
    const car = energyUnitFromForm(
      setup,
      unitOf(setup, 'car_charger'),
      { phases: '1', line: '2', carPhases: '3', minA: '6', maxA: '16' },
      'en',
    );
    expect(car).toMatchObject({ ok: true, value: { phases: 1, line: 2, carPhases: 1 } });
  });

  it('refuses a highest current below the lowest at its own field', () => {
    const setup = story({ story: 'half' }).setup();
    expect(
      energyUnitFromForm(setup, unitOf(setup, 'car_charger'), { phases: '3', minA: '10', maxA: '8' }, 'en'),
    ).toMatchObject({ ok: false, field: 'maxA' });
  });

  it('keeps an unanswered limit unanswered, and says when nothing is left to use', () => {
    const form = energyLimitsForm(fresh.limits, 'en');
    expect(form).toMatchObject({ phases: '', fuseA: '', contract: '' });
    expect(energyLimitsFromForm(fresh.limits, false, form, 'en')).toEqual({ ok: true, value: fresh.limits });
    expect(
      energyLimitsFromForm(fresh.limits, false, { ...form, fuseA: '25', keepFreeA: '24' }, 'en'),
    ).toMatchObject({ ok: false, field: 'keepFreeA' });
    expect(
      energyLimitsFromForm(fresh.limits, false, { ...form, contract: 'watts', contractWatts: '6' }, 'en'),
    ).toMatchObject({ ok: true, value: { contract: { kind: 'watts', watts: 6_000 } } });
  });

  it('finds the field a refusal is about', () => {
    expect(energyRefusedField(['units.0.settings.maxA'])).toBe('maxA');
    expect(energyRefusedField(['limits.contract.watts'])).toBe('contractWatts');
    expect(energyRefusedField([])).toBeNull();
  });
});

describe('the charger’s card', () => {
  it('offers the setup, or says it is only advice', () => {
    const blocked = { device: 'car-charger', blocked: 'not_linked' };
    expect(energyChargerOffer(story({ story: 'fresh' }).setup(), blocked)?.kind).toBe('set_up');
    expect(energyChargerOffer(story({ story: 'rehearsal' }).setup(), blocked)?.kind).toBe('advice');
    expect(
      energyChargerOffer(story({ story: 'fresh' }).setup(), { ...blocked, blocked: 'paused' }),
    ).toBeNull();
    expect(energyChargerOffer(story({ story: 'none' }).setup(), blocked)).toBeNull();
  });
});
