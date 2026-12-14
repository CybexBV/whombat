import { Energy, type History, type Value } from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import { dashChargerView, dashEnergyHours, dashEnergyView } from './dashboardEnergy';
import { homeDashboardWords } from './dashboards';

const energy = Energy.parse(CALL_EXAMPLES.energy.output);
const o = { locale: 'en', now: new Date('2026-12-14T09:20:00+01:00'), timeZone: 'Europe/Amsterdam' };
const W = homeDashboardWords('en');

describe('the energy section', () => {
  it('draws sun, grid, battery and house, with the measured plugs and the charted lines', () => {
    const view = dashEnergyView(energy, o);
    expect(view.none).toBe(false);
    expect(view.tiles.map((t) => t.key)).toEqual(['sun', 'grid', 'battery', 'house']);
    expect(view.battery?.percent).toBe(64);
    // 400 W into the battery is charging it.
    expect(view.battery?.sub.startsWith(W.energy.charging.split('{')[0] ?? '')).toBe(true);
    expect(view.measured).toEqual([
      expect.objectContaining({ device: 'utility-room-heat-pump', name: 'Heat pump' }),
    ]);
    expect(view.charted).toEqual(['victron-gx.sun', 'victron-gx.using', 'victron-gx.battery']);
  });

  it('has no battery tile without a battery, and says when it gives power back to the grid', () => {
    const view = dashEnergyView({ ...energy, now: { ...energy.now, battery: null, grid: -300 } }, o);
    expect(view.tiles.map((t) => t.key)).toEqual(['sun', 'grid', 'house']);
    expect(view.tiles.find((t) => t.key === 'grid')?.sub).toBe(W.energy.toGrid);
    expect(view.battery).toBeNull();
  });

  it('bars today’s hours up to now, with the sun’s share of each', () => {
    const hours = (fill: (h: number) => number | null) => Array.from({ length: 24 }, (_, h) => fill(h));
    const day: History = {
      day: '2026-12-14',
      start: '2026-12-14T00:00:00+01:00',
      step: 3600,
      series: [
        {
          value: 'victron-gx.using',
          unit: 'W',
          home: hours((h) => (h <= 9 ? 1000 + h * 100 : null)),
          homeAssistant: null,
        },
        { value: 'victron-gx.sun', unit: 'W', home: hours((h) => (h === 9 ? 950 : 0)), homeAssistant: null },
      ],
    };
    const bars = dashEnergyHours(energy, day, o);
    expect(bars).toHaveLength(24);
    expect(bars?.[10]).toEqual({ later: true });
    expect(bars?.[9]).toMatchObject({ later: false, height: 1, sun: 0.5 });
    expect(bars?.[0]).toMatchObject({ later: false, sun: 0 });
    // Without the line it charts, there is nothing to bar.
    expect(dashEnergyHours(energy, undefined, o)).toBeNull();
  });
});

describe('the charger section', () => {
  const value = (id: string, reading: Value['reading'], extra: Partial<Value> = {}): Value => ({
    id,
    name: id,
    reading,
    since: null,
    compare: 'not_compared',
    ...extra,
  });

  it('says a car is in and when it last charged, without switches the charger hasn’t got', () => {
    const charger = energy.charger;
    if (!charger) throw new Error('no charger in the example');
    const view = dashChargerView(charger, [], o);
    expect(view.state).toBe(W.charger.connected);
    expect(view.carIn).toBe(true);
    expect(view.bar).toBe(0);
    expect(view.last?.line.startsWith(W.charger.last)).toBe(true);
    expect(view.charging).toBeNull();
    expect(view.current).toBeNull();
  });

  it('offers its own charging switch and reads its current', () => {
    const charger = { ...energy.charger, device: 'car-charger', state: 'charging' as const, watts: 5520 };
    const view = dashChargerView(
      charger as NonNullable<Energy['charger']>,
      [
        value('car-charger.charging', { kind: 'on', on: true }, { writable: true, range: { kind: 'on' } }),
        value(
          'car-charger.current',
          { kind: 'number', value: 16, unit: 'A' },
          { range: { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' } },
        ),
      ],
      o,
    );
    expect(view.state).toBe(W.charger.charging);
    expect(view.charging).toEqual({
      on: true,
      target: { device: 'car-charger', control: 'charging', value: 'car-charger.charging' },
    });
    expect(view.current).toContain('16');
    // 5.5 kW of the 32 A the charger can give.
    expect(view.bar).toBeCloseTo(5520 / (32 * 230));
  });
});
