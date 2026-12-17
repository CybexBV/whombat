import { Energy, type History, type Value } from '@whombat/home-api';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import { homeEnergyView } from '../homeBox/views';
import { dashChargerView, dashEnergyLines, dashEnergyView } from './dashboardEnergy';
import { homeDashboardWords } from './dashboards';

const energy = Energy.parse(CALL_EXAMPLES.energy.output);
const o = { locale: 'en', now: new Date('2026-12-14T09:20:00+01:00'), timeZone: 'Europe/Amsterdam' };
const W = homeDashboardWords('en');

describe('the energy section', () => {
  it('is Home’s Energy tab: sun, battery, grid and using now, with the measured plugs and the charted values', () => {
    const view = dashEnergyView(energy, o);
    const home = homeEnergyView(energy, {}, o);
    expect(view.none).toBe(false);
    expect(view.tiles.map((t) => t.key)).toEqual(['sun', 'battery', 'grid', 'using']);
    // The same figures and words as Home's own Energy tab.
    expect(view.tiles.map((t) => [t.label, t.figure, t.sub])).toEqual(
      home.tiles.map((t) => [t.label, t.figure.value, t.sub]),
    );
    expect(view.measured).toEqual([
      expect.objectContaining({ device: 'utility-room-heat-pump', name: 'Heat pump' }),
    ]);
    expect(view.measuredSub).toBe(home.shellys.sub);
    expect(view.chart).toEqual({
      using: 'victron-gx.using',
      sun: 'victron-gx.sun',
      battery: 'victron-gx.battery',
    });
  });

  it('has no battery tile without a battery', () => {
    const view = dashEnergyView({ ...energy, now: { ...energy.now, battery: null, grid: -300 } }, o);
    expect(view.tiles.map((t) => t.key)).toEqual(['sun', 'grid', 'using']);
  });

  it('charts today’s using and sun in kW', () => {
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
    const lines = dashEnergyLines(energy, day);
    expect(lines.map((l) => l.which)).toEqual(['using', 'sun']);
    expect(lines[0]?.values[9]).toBeCloseTo(1.9);
    expect(lines[0]?.values[10]).toBeNull();
    expect(lines[1]?.values[9]).toBeCloseTo(0.95);
    expect(dashEnergyLines(energy, undefined)).toEqual([]);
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
    expect(view.tiles.map((t) => t.label)).toEqual([W.charger.now, W.charger.last]);
    expect(view.tiles[0]?.sub).toBe(W.charger.connected);
    expect(view.charging).toBeNull();
    expect(view.current).toBeNull();
  });

  it('offers its own charging switch and its current, with what it may be set to', () => {
    const charger = { ...energy.charger, device: 'car-charger', state: 'charging' as const, watts: 5520 };
    const view = dashChargerView(
      charger as NonNullable<Energy['charger']>,
      [
        value('car-charger.charging', { kind: 'on', on: true }, { writable: true, range: { kind: 'on' } }),
        value(
          'car-charger.current',
          { kind: 'number', value: 16, unit: 'A' },
          { writable: true, range: { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' } },
        ),
      ],
      o,
    );
    expect(view.state).toBe(W.charger.charging);
    expect(view.charging).toEqual({
      on: true,
      target: { device: 'car-charger', control: 'charging', value: 'car-charger.charging' },
    });
    expect(view.tiles.map((t) => t.key)).toEqual(['now', 'last', 'current']);
    expect(view.tiles[0]).toMatchObject({ figure: '5.5', unit: 'kW', sub: 'Charging · max 7.4 kW' });
    expect(view.tiles[2]).toMatchObject({ figure: '16', unit: 'A', sub: 'From 6 to 32 A' });
    expect(view.current).toMatchObject({ value: 16, min: 6, max: 32, step: 1 });
  });
});
