import type { HomeEnergyPeriod, HomeEnergyPlan } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeEnergyPlanTiming, homeEnergyPlanView, homeEnergyPlanWords } from './energyPlan';

const asOf = '2026-03-26T22:15:00Z';
const o = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam', now: new Date(asOf) };
const w = homeEnergyPlanWords(o.locale);
const car: HomeEnergyPeriod = {
  kind: 'ev',
  action: 'charge',
  reason: 'Zon',
  powerW: 3600,
  start: '2026-03-26T22:30:00Z',
  end: '2026-03-26T22:45:00Z',
};
const plan: HomeEnergyPlan = {
  asOf,
  state: 'ready',
  until: '2026-03-27T07:00:00Z',
  baselineEur: 1.1,
  plannedEur: 0.9,
  reasons: ['Zon'],
  periods: [car],
};

describe('the household energy forecast', () => {
  it('orders by instant and groups identical neighbouring slots across overlapping devices without hiding changes', () => {
    const next = { ...car, start: '2026-03-26T23:45:00+01:00', end: '2026-03-26T23:15:00Z' };
    const periods: HomeEnergyPeriod[] = [
      { ...car, start: next.end, end: '2026-03-26T23:30:00Z', powerW: 2400 },
      { ...car, kind: 'battery', action: 'hold', powerW: null, start: '2026-03-26T22:35:00Z' },
      next,
      car,
      { ...car, start: '2026-03-26T23:30:00Z', end: '2026-03-26T23:45:00Z', powerW: 2400, reason: 'Prijs' },
    ];
    const v = homeEnergyPlanView({ ...plan, periods }, o);
    expect(v.horizon).toContain('Europe/Amsterdam');
    expect(v.horizon).toMatch(/26.+23:15.+27.+08:00/);
    expect(v.rows.map((r) => r.kind)).toEqual(['ev', 'battery', 'ev', 'ev']);
    expect(v.rows[0]?.range).toMatch(/23:30.+27.+00:15/);
    expect(v.rows[0]?.power).toContain('3,6');
    expect(v.rows[1]).toMatchObject({ day: null, power: null });
    expect(v.rows[2]?.day).toContain('27');
    expect(v.rows[3]?.reason).toBe('Prijs');
    expect(car.end).toBe('2026-03-26T22:45:00Z');
  });

  it('distinguishes both passes through an autumn hour and labels UTC when the home zone is missing', () => {
    const periods = [{ ...car, start: '2026-10-25T00:15:00Z', end: '2026-10-25T01:15:00Z' }];
    const range = homeEnergyPlanView({ ...plan, periods }, { ...o, locale: 'en' }).rows[0]?.range;
    expect(range).toMatch(/02:15.+\+2.+02:15.+\+1/);
    expect(homeEnergyPlanView(plan, { timeZone: 'Not/A_Zone' }).horizon).toContain('UTC');
    expect(homeEnergyPlanView(plan).rows[0]?.range).toContain('22:30');
  });

  it('compares signed net costs at the displayed precision and never turns a loss into a saving', () => {
    const cost = (baselineEur: number | null, plannedEur: number | null) =>
      homeEnergyPlanView({ ...plan, baselineEur, plannedEur }, o).costs;
    expect(cost(1.1, 0.9)?.difference).toBe('€0,20 minder');
    expect(cost(-2.1, -1.5)).toMatchObject({ planned: '−€1,50', higher: true, difference: '€0,60 meer' });
    expect(cost(-1, 2)?.difference).toBe('€3,00 meer');
    expect(cost(0.001, -0.002)?.difference).toBe(w.same);
    expect(cost(null, 0)).toMatchObject({
      planned: '€0,00',
      baseline: w.unknown,
      difference: w.noComparison,
    });
    expect(cost(0, null)?.planned).toBe(w.unknown);
  });

  it('keeps limitations, hides unavailable estimates and marks old, ended and future-dated plans', () => {
    const partial = { ...plan, state: 'limited' as const, until: null, reasons: ['Prijs'], periods: [] };
    const v = homeEnergyPlanView(partial, o);
    expect(v.reasons).toEqual(['Prijs']);
    expect(v.horizon).toContain(w.noEnd);
    expect(homeEnergyPlanTiming(partial, o.now.getTime()).stale).toBe(false);
    expect(homeEnergyPlanView({ ...plan, state: 'unavailable' }, o)).toMatchObject({ rows: [], costs: null });
    expect(homeEnergyPlanTiming(partial, o.now.getTime() + 15 * 60_000).stale).toBe(true);
    expect(homeEnergyPlanTiming(plan, o.now.getTime() - 120_000).stale).toBe(true);
    expect(homeEnergyPlanTiming(plan, Date.parse('2026-03-27T07:00:00Z')).ended).toBe(true);
  });
});
