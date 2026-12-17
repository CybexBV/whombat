import type { DashboardRoom, DashboardValue, HomeEnergy, HomeHistory } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  type DashCompareWidget,
  type DashGaugeWidget,
  type DashUsageWidget,
  dashChartFigure,
  dashChartTick,
  dashCompareNames,
  dashCompareView,
  dashCurve,
  dashGaugeRangeLabel,
  dashGaugeView,
  dashPointAt,
  dashUsageSpan,
  dashUsageView,
} from './dashChartWidgets';

const o = { locale: 'en', now: new Date('2026-12-17T18:00:00+01:00'), timeZone: 'Europe/Amsterdam' };

const value = (id: string, over: Partial<DashboardValue> = {}): DashboardValue => ({
  value: id,
  deviceName: `${id.split('.')[0]} sensor`,
  name: 'Temperature',
  deviceKind: 'sensor',
  room: null,
  reading: { kind: 'number', value: 21.6, unit: '°C' },
  control: null,
  ...over,
});

const rooms: DashboardRoom[] = [
  { room: 'living', name: 'Living room', floor: null, lightsOn: 0, lightsTotal: 0 },
  { room: 'bedroom', name: 'Bedroom', floor: null, lightsOn: 0, lightsTotal: 0 },
];

const living = value('living-sensor.temperature', { room: 'living' });
const bedroom = value('bedroom-sensor.temperature', {
  room: 'bedroom',
  reading: { kind: 'number', value: 19.4, unit: '°C' },
});

const compare: DashCompareWidget = {
  kind: 'compare',
  values: ['living-sensor.temperature', 'bedroom-sensor.temperature'],
};

/** Today in hours up to 18:00 (19 points), the bedroom missing 03:00–04:00. */
const day: HomeHistory = {
  day: '2026-12-17',
  start: '2026-12-16T23:00:00Z',
  step: 3600,
  range: 'day',
  series: [
    {
      value: 'living-sensor.temperature',
      unit: '°C',
      home: Array.from({ length: 19 }, (_, h) => 20 + h / 10),
      homeAssistant: null,
    },
    {
      value: 'bedroom-sensor.temperature',
      unit: '°C',
      home: Array.from({ length: 19 }, (_, h) => (h === 3 || h === 4 ? null : 18 + h / 10)),
      homeAssistant: null,
    },
  ],
};

describe('chart figures', () => {
  it('write degrees and percentages as the design does', () => {
    expect(dashChartFigure(21.64, '°C', 'en')).toBe('21.6°');
    expect(dashChartFigure(46.4, '%', 'en')).toBe('46%');
    expect(dashChartFigure(1900, 'W', 'en')).toBe('1.9 kW');
    expect(dashChartFigure(21.6, '°C', 'nl')).toBe('21,6°');
    expect(dashChartTick(22, '°C', 'en')).toBe('22°');
    expect(dashChartTick(2.5, 'kWh', 'en')).toBe('2.5');
    expect(dashGaugeRangeLabel(10, 30, '°C', 'en')).toBe('10–30 °C');
    expect(dashGaugeRangeLabel(0, 100, '%', 'en')).toBe('0–100%');
  });
});

describe('Compare readings', () => {
  it('names readings by their rooms, else their devices', () => {
    expect(dashCompareNames([living, bedroom], rooms)).toEqual(['Living room', 'Bedroom']);
    expect(dashCompareNames([value('a.t'), value('b.t')], rooms)).toEqual(['a sensor', 'b sensor']);
    expect(
      dashCompareNames([value('a.t', { deviceName: 'X' }), value('a.u', { deviceName: 'X' })], rooms),
    ).toEqual(['X · Temperature', 'X · Temperature']);
  });

  it('plots each line in its own colour to the newest sample, with the live figures in the legend', () => {
    const view = dashCompareView(compare, { values: [living, bedroom], rooms, missing: [] }, day, 'day', o);
    expect(view.title).toBe('Compare readings');
    expect(view.lines.map((l) => [l.name, l.swatch, l.latest])).toEqual([
      ['Living room', 'chart2', '21.6°'],
      ['Bedroom', 'chart1', '19.4°'],
    ]);
    const plot = view.plot;
    expect(plot).not.toBeNull();
    if (!plot) return;
    expect(plot.points).toBe(19);
    expect(plot.ticks[0]?.at).toBe(1);
    expect(plot.ticks.at(-1)?.at).toBe(0);
    expect(plot.ticks.every((t) => t.label.endsWith('°'))).toBe(true);
    expect(plot.timeTicks.map((t) => t.label)).toEqual(['00:00', '06:00', '12:00', '18:00']);
    expect(plot.timeTicks.at(-1)?.at).toBe(1);
    expect(plot.label).toContain('Living room and Bedroom, today');
  });

  it('leaves a gap where a sample is missing and says so in the tooltip', () => {
    const view = dashCompareView(compare, { values: [living, bedroom], rooms, missing: [] }, day, 'day', o);
    const plot = view.plot;
    if (!plot) throw new Error('no plot');
    expect(plot.tip(3)).toEqual({
      when: '03:00',
      items: [
        expect.objectContaining({ name: 'Living room', text: '20.3°', gap: false }),
        expect.objectContaining({ name: 'Bedroom', text: 'No reading', gap: true }),
      ],
    });
    const curve = dashCurve(view.lines[1]?.samples ?? [], plot, 400, 144);
    expect(curve.paths).toHaveLength(2);
    expect(curve.end?.[0]).toBe(400);
    const lone = dashCurve([1, null, 2, null, 3], { points: 5, min: 0, max: 4 }, 100, 40);
    expect(lone.paths).toEqual([]);
    expect(lone.dots).toHaveLength(3);
    expect(lone.end).toEqual([100, 10]);
  });

  it('finds the nearest point along the plot', () => {
    expect(dashPointAt({ points: 19 }, 0)).toBe(0);
    expect(dashPointAt({ points: 19 }, 0.5)).toBe(9);
    expect(dashPointAt({ points: 19 }, 2)).toBe(18);
  });

  it('says what is gone, in another unit or not current, and keeps the rest', () => {
    const humidity = value('hall.humidity', { reading: { kind: 'number', value: 50, unit: '%' } });
    const stale = { ...living, fresh: false, observed: '2026-12-17T15:42:00Z' };
    const view = dashCompareView(
      { kind: 'compare', values: [...compare.values, 'hall.humidity', 'gone.temperature'] },
      { values: [stale, bedroom, humidity], rooms, missing: [{ kind: 'value', value: 'gone.temperature' }] },
      null,
      'day',
      o,
    );
    expect(view.lines.map((l) => l.name)).toEqual(['Living room', 'Bedroom']);
    expect(view.lines[0]?.stale).toBe('Last read 16:42');
    expect(view.notes).toEqual([
      '1 reading is no longer available.',
      '1 reading is in another unit and isn’t shown.',
    ]);
    expect(view.plot).toBeNull();
    expect(view.nothing).toBe(false);
  });

  it('says nothing was recorded rather than drawing an empty chart', () => {
    const empty: HomeHistory = {
      ...day,
      series: day.series.map((s) => ({ ...s, home: s.home.map(() => null) })),
    };
    const view = dashCompareView(compare, { values: [living, bedroom], rooms, missing: [] }, empty, 'day', o);
    expect(view.plot).toBeNull();
    expect(view.nothing).toBe(true);
  });

  it('plots a one-day answer when Home omits the optional range', () => {
    const { range: _range, ...answer } = day;
    const view = dashCompareView(
      compare,
      { values: [living, bedroom], rooms, missing: [] },
      answer,
      'day',
      o,
    );
    expect(view.plot?.points).toBe(19);
  });

  it('waits for the range asked for, not the one before it', () => {
    const view = dashCompareView(compare, { values: [living, bedroom], rooms, missing: [] }, day, 'week', o);
    expect(view.plot).toBeNull();
    expect(view.nothing).toBe(false);
  });

  it('has nothing to chart when every reading is gone', () => {
    const view = dashCompareView(
      { ...compare, title: 'Bedrooms' },
      { values: [], rooms, missing: compare.values.map((v) => ({ kind: 'value', value: v })) },
      null,
      'day',
      o,
    );
    expect(view.title).toBe('Bedrooms');
    expect(view.noneLeft).toBe(true);
  });
});

const week = (
  over: Partial<NonNullable<HomeEnergy['period']>> = {},
): Pick<HomeEnergy, 'sources' | 'period'> => {
  const bar = (i: number, kwh: number | null) => ({
    start: new Date(Date.UTC(2026, 11, 13, 23) + i * 86_400_000).toISOString(),
    gridImport: kwh,
    gridExport: null,
    solar: null,
    batteryIn: null,
    batteryOut: null,
    car: null,
    gas: null,
    cost: null,
  });
  return {
    sources: {
      grid: { device: 'p1', value: 'p1.import' } as never,
      solar: null,
      battery: null,
      car: null,
      gas: null,
    },
    period: {
      period: 'week',
      day: '2026-12-17',
      from: '2026-12-14',
      to: '2026-12-20',
      bucket: 'day',
      currency: 'EUR',
      bars: [10.2, 11.7, 13.9, 7.9, null, null, null].map((v, i) => bar(i, v)),
      totals: {
        gridImport: 43.7,
        gridExport: null,
        solar: null,
        batteryIn: null,
        batteryOut: null,
        car: null,
        gas: null,
        cost: 12.24,
      },
      ...over,
    },
  };
};

describe('Energy use', () => {
  const widget: DashUsageWidget = { kind: 'usage' };

  it('shows the week’s grid import per day with its total and estimated cost', () => {
    const view = dashUsageView(widget, week(), '2026-12-17', o);
    expect(view).toMatchObject({
      title: 'Energy use',
      total: '43.7',
      cost: { label: 'Est. net cost', text: '€12.24' },
      caption: '14–17 December · Grid import per day',
      nothing: false,
      noMeter: false,
    });
    expect(view?.bars.map((b) => b.tick)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(view?.bars[2]?.tip).toBe('Wed 16 Dec · 13.9 kWh');
    expect(view?.bars[4]).toMatchObject({ height: null, tip: 'Fri 18 Dec · No reading' });
    expect(Math.max(...(view?.bars.map((b) => b.height ?? 0) ?? []))).toBeLessThanOrEqual(1);
  });

  it('leaves the cost out unless the box returns one, and says earnings when export earned more', () => {
    const none = week();
    if (none.period) none.period.totals.cost = null;
    expect(dashUsageView(widget, none, '2026-12-17', o)?.cost).toBeNull();
    const earned = week();
    if (earned.period) earned.period.totals.cost = -3.1;
    expect(dashUsageView(widget, earned, '2026-12-17', o)?.cost).toEqual({
      label: 'Est. net earnings',
      text: '€3.10',
    });
  });

  it('says what it needs without an electricity meter', () => {
    const view = dashUsageView(
      widget,
      { ...week(), sources: { ...week().sources, grid: null } as never },
      '2026-12-17',
      o,
    );
    expect(view?.noMeter).toBe(true);
  });

  it('says nothing was measured in an empty period', () => {
    const empty = week();
    if (empty.period) empty.period.bars = empty.period.bars.map((b) => ({ ...b, gridImport: null }));
    expect(dashUsageView(widget, empty, '2026-12-17', o)?.nothing).toBe(true);
  });

  it('writes a period across months with both', () => {
    expect(dashUsageSpan('2026-11-30', '2026-12-06', o)).toMatch(/30 November\s?–\s?6 December/);
    expect(dashUsageSpan('2026-12-01', '2026-12-17', { locale: 'nl' })).toBe('1–17 december');
  });
});

describe('a gauge', () => {
  const widget: DashGaugeWidget = { kind: 'gauge', value: 'living-sensor.temperature', min: 10, max: 30 };

  it('shows the live reading on the saved range', () => {
    const g = dashGaugeView(widget, { values: [living], missing: [] }, o);
    expect(g).toMatchObject({
      title: 'living-sensor sensor',
      name: 'Temperature',
      figure: '21.6°',
      swatch: 'chart2',
      range: '10–30 °C',
      out: null,
      stale: null,
      gone: false,
    });
    expect(g.progress).toBeCloseTo(0.58);
  });

  it('keeps the arc full above the range and says so', () => {
    const hot = { ...living, reading: { kind: 'number', value: 34, unit: '°C' } as const };
    const g = dashGaugeView({ ...widget, title: 'Sauna' }, { values: [hot], missing: [] }, o);
    expect(g.title).toBe('Sauna');
    expect(g.progress).toBe(1);
    expect(g.out).toBe('Above the range');
  });

  it('says when its reading is gone, old or not a number', () => {
    expect(dashGaugeView(widget, { values: [], missing: [] }, o).gone).toBe(true);
    expect(dashGaugeView(widget, { values: [{ ...living, fresh: false }], missing: [] }, o).stale).toBe(
      'Not current',
    );
    const word = { ...living, reading: { kind: 'state', state: 'comfort' } as const };
    expect(dashGaugeView(widget, { values: [word], missing: [] }, o)).toMatchObject({
      figure: '—',
      progress: 0,
      note: 'This reading isn’t a number, so it can’t show on a gauge.',
    });
    expect(dashGaugeView(widget, { values: [{ ...living, reading: null }], missing: [] }, o).note).toBe(
      'No reading yet',
    );
  });
});
