import {
  EnergyPeriodView,
  type EnergySourceAssignment,
  EnergySources,
  EnergyTariffOutput,
  HomeHistory,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import {
  homeEnergyAmount,
  homeEnergyCost,
  homeEnergyEmpty,
  homeEnergyHasNext,
  homeEnergyPeriodView,
  homeEnergyRoleSetting,
  homeEnergyScale,
  homeEnergySourceRows,
  homeEnergySpoken,
  homeEnergyStep,
  homeEnergyTitle,
  homeHistoryAxis,
  homeParsePrice,
  homeTariffForm,
  homeTariffFromForm,
} from './energy';

const bar = (start: string, over: Partial<Record<string, number | null>> = {}) => ({
  start,
  gridImport: 1,
  gridExport: 0.5,
  solar: 2,
  batteryIn: 0.4,
  batteryOut: 0.3,
  car: null,
  gas: null,
  cost: 0.2,
  ...over,
});

const nulls = (n: number): null[] => Array.from({ length: n }, () => null);

const totals = {
  gridImport: 12.4,
  gridExport: 3.1,
  solar: 8,
  batteryIn: 2.1,
  batteryOut: 1.9,
  car: null,
  gas: null,
  cost: 3.62,
};

describe('energy for any home', () => {
  it('is spoken from Home API 2.8', () => {
    expect(homeEnergySpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homeEnergySpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeEnergySpoken({ major: 1, minor: 9 })).toBe(false);
    expect(homeEnergySpoken(null)).toBe(false);
  });

  it('steps a day, a week, a month and a year, over month and year ends', () => {
    expect(homeEnergyStep('day', '2026-03-01', -1)).toBe('2026-02-28');
    expect(homeEnergyStep('week', '2026-12-31', 1)).toBe('2027-01-07');
    expect(homeEnergyStep('month', '2026-01-31', -1)).toBe('2025-12-01');
    expect(homeEnergyStep('month', '2026-12-10', 1)).toBe('2027-01-01');
    expect(homeEnergyStep('year', '2026-06-15', -1)).toBe('2025-01-01');
  });

  it('has a later period only once the one shown is over', () => {
    expect(homeEnergyHasNext({ to: '2026-12-13' }, '2026-12-10')).toBe(false);
    expect(homeEnergyHasNext({ to: '2026-12-10' }, '2026-12-10')).toBe(false);
    expect(homeEnergyHasNext({ to: '2026-12-06' }, '2026-12-10')).toBe(true);
  });

  it('names the period', () => {
    const today = '2026-12-10';
    expect(homeEnergyTitle({ period: 'day', from: today, to: today }, today)).toBe('Today');
    expect(
      homeEnergyTitle({ period: 'day', from: '2026-12-09', to: '2026-12-09' }, today, { locale: 'nl' }),
    ).toBe('Gisteren');
    expect(homeEnergyTitle({ period: 'week', from: '2026-12-07', to: '2026-12-13' }, today)).toBe(
      'This week',
    );
    expect(homeEnergyTitle({ period: 'week', from: '2026-11-30', to: '2026-12-06' }, today)).toBe(
      'Last week',
    );
    expect(homeEnergyTitle({ period: 'week', from: '2026-11-23', to: '2026-11-29' }, today)).toContain('–');
    expect(homeEnergyTitle({ period: 'month', from: '2026-12-01', to: '2026-12-31' }, today)).toContain(
      '2026',
    );
    expect(homeEnergyTitle({ period: 'year', from: '2025-01-01', to: '2025-12-31' }, today)).toBe('2025');
  });

  it('writes costs in euros and amounts with their unit', () => {
    expect(homeEnergyCost(4.123, 'en')).toBe('€4.12');
    expect(homeEnergyCost(4.123, 'nl')).toBe('€4,12');
    expect(homeEnergyCost(-1.2, 'en')).toBe('−€1.20');
    expect(homeEnergyCost(-0.001, 'en')).toBe('€0.00');
    expect(homeEnergyAmount(8.44, 'kWh', 'en')).toBe('8.4 kWh');
    expect(homeEnergyAmount(312.4, 'kWh', 'en')).toBe('312 kWh');
    expect(homeEnergyAmount(3.25, 'm³', 'nl')).toBe('3,3 m³');
  });

  it('shows only the roles that have a source, cost last, and what leaves the home below the line', () => {
    const v = homeEnergyPeriodView(
      {
        sources: {
          grid: { device: 'meter', value: 'meter.import', returnValue: 'meter.export', origin: 'auto' },
          solar: { device: 'inverter', value: 'inverter.energy', returnValue: null, origin: 'auto' },
          battery: { device: 'vic', value: 'vic.in', returnValue: 'vic.out', origin: 'manual' },
          car: null,
          gas: null,
        },
        period: {
          period: 'day',
          day: '2026-12-10',
          from: '2026-12-10',
          to: '2026-12-10',
          bucket: 'hour',
          currency: 'EUR',
          bars: [bar('2026-12-10T00:00:00+01:00'), bar('2026-12-10T01:00:00+01:00')],
          totals,
        },
      },
      '2026-12-10',
      { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-10T00:30:00+01:00') },
    );
    expect(v?.tiles.map((t) => t.id)).toEqual(['gridImport', 'solar', 'batteryIn', 'cost']);
    expect(v?.tiles.at(-1)?.figure.value).toBe('€3.62');
    expect(v?.car).toBeNull();
    expect(v?.gas).toBeNull();
    const keys = v?.electricity?.series.map((s) => s.key);
    expect(keys).toEqual(['gridImport', 'solar', 'batteryOut', 'gridExport', 'batteryIn']);
    expect(v?.electricity?.series.find((s) => s.key === 'gridExport')?.values).toEqual([-0.5, -0.5]);
    expect(v?.electricity?.min).toBeLessThan(0);
    expect(v?.now).toBe(0);
    expect(v?.hasNext).toBe(false);
    expect(v?.barLabel(1)).toBe('01:00');
  });

  it('says earned when export brought in more than the rest cost', () => {
    const v = homeEnergyPeriodView(
      {
        sources: {
          grid: { device: 'p1', value: 'p1.import', returnValue: null, origin: 'auto' },
          solar: null,
          battery: null,
          car: null,
          gas: null,
        },
        period: {
          period: 'year',
          day: '2025-06-01',
          from: '2025-01-01',
          to: '2025-12-31',
          bucket: 'month',
          currency: 'EUR',
          bars: [],
          totals: { ...totals, cost: -12.5 },
        },
      },
      '2026-12-10',
    );
    const cost = v?.tiles.find((t) => t.id === 'cost');
    expect(cost?.label).toBe('Earned');
    expect(cost?.figure.value).toBe('€12.50');
    expect(v?.nothing).toBe(true);
    expect(v?.hasNext).toBe(true);
  });

  it('knows a home without any meter', () => {
    const none = { grid: null, solar: null, battery: null, car: null, gas: null };
    expect(homeEnergyEmpty({ sources: none, victron: null, charger: null, shellys: [] })).toBe(true);
    expect(
      homeEnergyEmpty({
        sources: { ...none, gas: { device: 'p1', value: 'p1.gas', origin: 'auto' } },
        victron: null,
        charger: null,
        shellys: [],
      }),
    ).toBe(false);
  });

  it('scales bars that stack up and down from zero', () => {
    const s = homeEnergyScale(
      [{ values: [1, 3] }, { values: [2, 1] }, { values: [-1.5, -0.5] }],
      new Set(['out']),
      ['in', 'sun', 'out'],
    );
    expect(s.max).toBeGreaterThanOrEqual(4);
    expect(s.min).toBeLessThanOrEqual(-1.5);
    expect(s.ticks).toContain(0);
    const small = homeEnergyScale([{ values: [40] }, { values: [-1] }], new Set(['out']), ['in', 'out']);
    expect(small).toEqual({ min: -10, max: 40, ticks: [-10, 0, 20, 40] });
  });

  it('draws a week of history with its days and its range in words', () => {
    const axis = homeHistoryAxis(
      {
        day: '2026-12-04',
        start: '2026-12-04T00:00:00+01:00',
        step: 3600,
        range: 'week',
        tier: 'hourly',
        to: '2026-12-10',
        series: [{ value: 'a.b', unit: '°C', home: [20, 21, ...nulls(166)], homeAssistant: null }],
      },
      { locale: 'en', timeZone: 'Europe/Amsterdam' },
    );
    expect(axis.points).toBe(168);
    expect(axis.timeTicks).toHaveLength(7);
    expect(axis.now).toBe(1);
    expect(axis.when).toContain('–');
  });

  const AMS = { locale: 'en', timeZone: 'Europe/Amsterdam' };
  const daily = (day: string, to: string, start: string, range: 'month' | 'year', length: number) => ({
    day,
    start,
    step: 86_400,
    range,
    tier: 'daily' as const,
    to,
    series: [{ value: 'a.b', unit: 'kWh' as const, home: nulls(length), homeAssistant: null }],
  });

  it('labels a month’s days by the calendar across the 25-hour day the clocks go back', () => {
    const axis = homeHistoryAxis(
      daily('2026-10-01', '2026-10-31', '2026-10-01T00:00:00+02:00', 'month', 31),
      AMS,
    );
    expect(axis.points).toBe(31);
    expect([24, 25, 30].map(axis.pointLabel)).toEqual(['25 Oct', '26 Oct', '31 Oct']);
    expect(axis.timeTicks.map((t) => t.label)).toEqual(['1 Oct', '8 Oct', '15 Oct', '22 Oct', '29 Oct']);
  });

  it('labels a southern year’s days by the calendar after its clocks go back', () => {
    const axis = homeHistoryAxis(
      daily('2026-01-01', '2026-12-31', '2026-01-01T00:00:00+11:00', 'year', 365),
      {
        locale: 'en',
        timeZone: 'Australia/Sydney',
      },
    );
    expect(axis.points).toBe(365);
    expect([94, 95, 364].map(axis.pointLabel)).toEqual(['5 Apr', '6 Apr', '31 Dec']);
    expect(axis.timeTicks.find((t) => t.label === 'Apr')?.index).toBe(90);
  });

  it('labels a normal month the same as before', () => {
    const axis = homeHistoryAxis(
      daily('2026-12-01', '2026-12-31', '2026-12-01T00:00:00+01:00', 'month', 31),
      AMS,
    );
    expect([0, 30].map(axis.pointLabel)).toEqual(['1 Dec', '31 Dec']);
    expect(axis.timeTicks.map((t) => t.label)).toEqual(['1 Dec', '8 Dec', '15 Dec', '22 Dec', '29 Dec']);
  });

  it('keeps every hour the box sent in the week the clocks go back', () => {
    const axis = homeHistoryAxis(
      {
        day: '2026-10-19',
        start: '2026-10-19T00:00:00+02:00',
        step: 3600,
        range: 'week',
        tier: 'hourly',
        to: '2026-10-25',
        series: [{ value: 'a.b', unit: '°C', home: nulls(169), homeAssistant: null }],
      },
      AMS,
    );
    expect(axis.points).toBe(169);
    expect(axis.pointLabel(168)).toBe('Sun 23:00');
    expect(axis.timeTicks.map((t) => t.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  });
});

describe('energy settings', () => {
  const sources: EnergySourceAssignment[] = [
    {
      role: 'grid',
      ref: { device: 'meter', value: 'meter.import' },
      returnRef: { device: 'meter', value: 'meter.export' },
      origin: 'auto',
      candidates: [
        { device: 'meter', deviceName: 'Smart meter', value: 'meter.import', valueName: 'Import' },
        { device: 'meter', deviceName: 'Smart meter', value: 'meter.export', valueName: 'Export' },
      ],
    },
    {
      role: 'gas',
      ref: { device: 'meter', value: 'meter.gas' },
      returnRef: null,
      origin: 'manual',
      candidates: [{ device: 'meter', deviceName: 'Smart meter', value: 'meter.gas', valueName: 'Gas' }],
    },
  ];

  it('says what Home picked by itself', () => {
    const rows = homeEnergySourceRows(sources, { locale: 'en' });
    expect(rows.map((r) => r.role)).toEqual(['grid', 'gas']);
    expect(rows[0]?.chosen).toBe('auto');
    expect(rows[0]?.choices[0]?.label).toContain('Smart meter · Import');
    expect(rows[1]?.chosen).toBe('meter.gas');
    expect(rows[1]?.back).toBeNull();
  });

  it('turns a choice into a role setting', () => {
    expect(homeEnergyRoleSetting(sources, 'grid', 'auto')).toBe('auto');
    expect(homeEnergyRoleSetting(sources, 'grid', 'none')).toBeNull();
    expect(homeEnergyRoleSetting(sources, 'grid', 'meter.import', 'meter.export')).toEqual({
      device: 'meter',
      value: 'meter.import',
      returnValue: 'meter.export',
    });
    expect(homeEnergyRoleSetting(sources, 'gas', 'meter.gas')).toEqual({
      device: 'meter',
      value: 'meter.gas',
    });
  });

  it('reads prices as people type them', () => {
    expect(homeParsePrice('0,31')).toBe(0.31);
    expect(homeParsePrice('€ 0.25')).toBe(0.25);
    expect(homeParsePrice('abc')).toBeNull();
    expect(homeParsePrice('-1')).toBeNull();
    expect(homeParsePrice('-0,05', -10)).toBe(-0.05);
  });

  it('makes the tariff from the form, and says which field is wrong', () => {
    const form = { ...homeTariffForm(null), importPerKwh: '0,31', exportPerKwh: '0.07' };
    expect(homeTariffFromForm(form)).toEqual({
      ok: true,
      tariff: { currency: 'EUR', importPerKwh: 0.31, exportPerKwh: 0.07, gasPerM3: 0, low: null },
    });
    expect(homeTariffFromForm({ ...form, low: true, lowImport: '0.25', lowStart: '7:00' })).toMatchObject({
      ok: true,
      tariff: { low: { importPerKwh: 0.25, start: '07:00', end: '07:00', weekends: true } },
    });
    expect(homeTariffFromForm({ ...form, low: true, lowImport: '' })).toEqual({
      ok: false,
      field: 'lowImport',
    });
    expect(homeTariffFromForm({ ...form, importPerKwh: '' })).toEqual({ ok: false, field: 'importPerKwh' });
  });

  it('fills the form from a tariff in the person’s language', () => {
    const form = homeTariffForm(
      { currency: 'EUR', importPerKwh: 0.31, exportPerKwh: 0.07, gasPerM3: 1.38, low: null },
      { locale: 'nl' },
    );
    expect(form.importPerKwh).toBe('0,31');
    expect(form.low).toBe(false);
  });
});

describe('the fake Home box keeps to the 2.8 energy contract', () => {
  const now = () => new Date('2026-12-10T14:20:00+01:00');
  const fake = createFakeHomeEnergy({ now });

  it('answers each period in its schema, with nothing after now', () => {
    for (const period of ['day', 'week', 'month', 'year'] as const) {
      const out = fake.energy({}, { period, day: '2026-12-10' }) as { period: unknown };
      const view = EnergyPeriodView.parse(out.period);
      expect(view.bars.length).toBeGreaterThan(0);
      expect(view.totals.gas).toBeNull();
    }
    const day = EnergyPeriodView.parse(
      (fake.energy({}, { period: 'day', day: '2026-12-10' }) as { period: unknown }).period,
    );
    expect(day.bars[20]?.gridImport).toBeNull();
    expect(day.bars[10]?.solar).not.toBeNull();
  });

  it('answers sources, tariff and ranged history in their schemas', () => {
    const set = fake.answer('energy.sources.set', { car: null });
    expect(set?.ok).toBe(true);
    const sources = EnergySources.parse((set as { output: unknown }).output);
    expect(sources.sources.find((s) => s.role === 'car')?.ref).toBeNull();
    EnergyTariffOutput.parse((fake.answer('energy.tariff', {}) as { output: unknown }).output);
    const dayAnswer = { series: [{ value: 'living-thermostat.temp', unit: '°C', home: [20.5, 21] }] };
    for (const range of ['week', 'month', 'year'] as const)
      HomeHistory.parse(
        fake.history(dayAnswer, { values: ['living-thermostat.temp'], day: '2026-12-10', range }),
      );
  });
});
