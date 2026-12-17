import type { DashboardValue, DeviceRow, HomeHistory, Value } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  dashAreas,
  dashDistributionView,
  dashRingArcs,
  dashStatisticsView,
  dashStatsStep,
  dashTimelineEntries,
  dashTimelineMerge,
  dashTimelineView,
} from './dashInsights';

const o = { locale: 'en', now: new Date('2026-12-17T18:00:00+01:00'), timeZone: 'Europe/Amsterdam' };
const TODAY = '2026-12-17';

const value = (id: string, over: Partial<DashboardValue> = {}): DashboardValue => ({
  value: id,
  deviceName: id.split('.')[0] ?? id,
  name: 'Temperature',
  deviceKind: 'sensor',
  room: null,
  reading: { kind: 'number', value: 21.6, unit: '°C' },
  control: null,
  ...over,
});
const watts = (id: string, w: number, over: Partial<DashboardValue> = {}) =>
  value(id, {
    name: 'Power',
    deviceKind: 'power',
    reading: { kind: 'number', value: w, unit: 'W' },
    ...over,
  });
const rooms = [{ room: 'living', name: 'Living room' }];
const view = (values: DashboardValue[], missing: { kind: 'value'; value: string }[] = []) => ({
  values,
  missing,
  rooms,
});

/** Today in hours up to 18:00, with a gap at 03:00 and hourly extremes. */
const day: HomeHistory = {
  day: TODAY,
  start: '2026-12-16T23:00:00Z',
  step: 3600,
  range: 'day',
  series: [
    {
      value: 'lr.temperature',
      unit: '°C',
      home: Array.from({ length: 19 }, (_, h) => (h === 3 ? null : 20 + h / 10)),
      homeAssistant: null,
      min: Array.from({ length: 19 }, (_, h) => (h === 5 ? 17.5 : null)),
      max: Array.from({ length: 19 }, () => null),
    },
  ],
};

describe('statistics', () => {
  const widget = { kind: 'statistics' as const, value: 'lr.temperature' };
  const lr = value('lr.temperature', { room: 'living' });

  it('gives the low from the box’s extremes, the average and high from the samples, and a gap in the tip', () => {
    const v = dashStatisticsView(widget, view([lr]), day, 'day', TODAY, TODAY, o);
    expect(v.state).toBe('shown');
    expect([v.title, v.place, v.unit, v.period]).toEqual(['Temperature', 'Living room', '°C', 'Today']);
    expect(v.stats?.map((s) => s.text)).toEqual(['17.5°', '20.9°', '21.8°']);
    expect(v.plot?.points).toBe(19);
    expect(v.plot?.timeTicks.map((t) => t.label)).toEqual(['00:00', '06:00', '12:00', '18:00']);
    expect(v.plot?.tip(3)).toMatchObject({ gap: true });
    expect(v.plot?.tip(18)).toMatchObject({ when: '18:00', text: '21.8°' });
  });

  it('draws nothing from an answer for another period, and says when the period has no samples', () => {
    expect(dashStatisticsView(widget, view([lr]), day, 'week', TODAY, TODAY, o).plot).toBeNull();
    const empty = { ...day, series: [{ ...day.series[0], home: [null, null] }] } as HomeHistory;
    const v = dashStatisticsView(widget, view([lr]), empty, 'day', TODAY, TODAY, o);
    expect(v.nothing).toBe(true);
    expect(v.stats).toBeNull();
  });

  it('says a reading is gone or isn’t a number', () => {
    const gone = view([lr], [{ kind: 'value', value: 'lr.temperature' }]);
    expect(dashStatisticsView(widget, gone, null, 'day', TODAY, TODAY, o).state).toBe('gone');
    const lamp = value('lr.temperature', { reading: { kind: 'on', on: true } });
    expect(dashStatisticsView(widget, view([lamp]), null, 'day', TODAY, TODAY, o).state).toBe('notNumber');
  });

  it('steps to the period before, and after only up to today', () => {
    expect(dashStatsStep(day, -1, TODAY)).toBe('2026-12-16');
    expect(dashStatsStep(day, 1, TODAY)).toBeNull();
    const week = { ...day, day: '2026-12-04', to: '2026-12-10', range: 'week' as const };
    expect(dashStatsStep(week, 1, TODAY)).toBe('2026-12-11');
  });

  it('closes each run of the line down to the bottom', () => {
    expect(dashAreas(['M0 10 C5 10 5 20 10 20'], 50)).toEqual(['M0 10 C5 10 5 20 10 20 L10 50 L0 50 Z']);
  });
});

describe('power breakdown', () => {
  const ids = ['oven.p', 'washer.p', 'rail.p', 'fridge.p', 'lamp.p', 'solar.p', 'temp.t'];
  const widget = { kind: 'distribution' as const, values: [...ids, 'gone.p'] };
  const values = [
    watts('oven.p', 1240),
    watts('washer.p', 460),
    watts('rail.p', 180, { fresh: false }),
    watts('fridge.p', 74),
    watts('lamp.p', 26),
    watts('solar.p', -900),
    value('temp.t'),
  ];

  it('shows the three largest and Other, the total and who uses the most, and says what it leaves out', () => {
    const v = dashDistributionView(
      widget,
      view(values, [{ kind: 'value', value: 'gone.p' }]),
      'now',
      null,
      o,
    );
    expect(v.state).toBe('shown');
    expect(v.parts.map((p) => [p.name, p.percent])).toEqual([
      ['oven', '63%'],
      ['washer', '23%'],
      ['rail', '9%'],
      ['Other', '5%'],
    ]);
    expect(v.parts[3]?.members).toEqual(['fridge', 'lamp']);
    expect([v.total, v.totalLine]).toEqual(['1.98', 'kW in use']);
    expect(v.most).toContain('1.24 kW');
    expect(v.notes).toHaveLength(4);
  });

  it('uses the period’s averages, waits for them, and says when nothing used power', () => {
    const w2 = { kind: 'distribution' as const, values: ['oven.p', 'washer.p'] };
    const vs = view(values);
    expect(dashDistributionView(w2, vs, 'week', null, o).state).toBe('loading');
    const avg = new Map([
      ['oven.p', 300],
      ['washer.p', 100],
    ]);
    const v = dashDistributionView(w2, vs, 'week', avg, o);
    expect(v.parts.map((p) => p.percent)).toEqual(['75%', '25%']);
    expect(v.totalLine).toBe('W on average');
    const off = view([watts('oven.p', 0), watts('washer.p', 0)]);
    expect(dashDistributionView(w2, off, 'now', null, o).state).toBe('none');
  });

  it('leaves a hair’s gap between the arcs', () => {
    expect(dashRingArcs([75, 25])).toEqual([
      { start: 0, length: 74.15 },
      { start: 75, length: 24.15 },
    ]);
    expect(dashRingArcs([100])).toEqual([{ start: 0, length: 100 }]);
  });
});

describe('activity timeline', () => {
  const val = (id: string, reading: Value['reading'], since: string | null, writable?: boolean): Value => ({
    id,
    name: id.split('.')[1] ?? id,
    reading,
    since,
    compare: 'not_compared',
    ...(writable !== undefined && { writable }),
  });
  const row = (id: string, name: string, main: Value, more: Value[] = []): DeviceRow =>
    ({
      id,
      name,
      room: 'kitchen',
      roomName: 'Kitchen',
      kind: 'light',
      maker: 'knx',
      where: '1/1/1',
      main,
      more,
      compare: 'not_compared',
    }) as DeviceRow;
  const rows = [
    row('lamp', 'Floor lamp', val('lamp.on', { kind: 'on', on: true }, '2026-12-17T16:58:00Z', true), [
      val('lamp.power', { kind: 'number', value: 9, unit: 'W' }, '2026-12-17T16:59:00Z'),
    ]),
    row(
      'win',
      'Kitchen window',
      val('win.open', { kind: 'open', open: true }, '2026-12-17T16:53:00Z', false),
    ),
    row('door', 'Front door', val('door.open', { kind: 'open', open: false }, '2026-12-14T10:00:00Z', false)),
  ];

  it('lists what switched and opened, not measurements, newest first and by kind', () => {
    const log = dashTimelineMerge([], dashTimelineEntries(rows));
    expect(log.map((e) => e.value)).toEqual(['lamp.on', 'win.open', 'door.open']);
    const today = dashTimelineView(log, 'all', 'today', 10, o);
    expect(today.rows.map((r) => [r.time, r.text])).toEqual([
      ['17:58', 'Floor lamp turned on'],
      ['17:53', 'Kitchen window opened'],
    ]);
    expect(dashTimelineView(log, 'sensors', 'today', 10, o).rows).toHaveLength(1);
    expect(dashTimelineView(log, 'all', 'week', 10, o).rows).toHaveLength(3);
    expect(dashTimelineView(log, 'all', 'week', 2, o).more).toBe(1);
    expect(dashTimelineView([], 'all', 'today', 10, o).empty).toBeTruthy();
  });

  it('keeps earlier changes seen while the page is open', () => {
    const first = dashTimelineMerge([], dashTimelineEntries(rows));
    const off = [
      row('lamp', 'Floor lamp', val('lamp.on', { kind: 'on', on: false }, '2026-12-17T17:05:00Z', true)),
    ];
    const log = dashTimelineMerge(first, dashTimelineEntries(off));
    expect(dashTimelineView(log, 'devices', 'today', 10, o).rows.map((r) => r.text)).toEqual([
      'Floor lamp turned off',
      'Floor lamp turned on',
    ]);
    expect(dashTimelineMerge(log, dashTimelineEntries(off))).toBe(log);
  });
});
