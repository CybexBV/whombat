/**
 * The chart widgets' cards on the phone: Compare readings reads the range picked and a finger reads a point with a
 * gap where a sample is missing, Energy use shows the week's grid import, and a gauge says its range. Their figures
 * are tested in `@whombat/client` (`dashChartWidgets.test.ts`).
 */
import { type DashWidgetSection, dashChartsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { ChartWidgets } from './ChartWidgets';
import type { DashCtx } from './sections';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));

const W = dashChartsWords('en');

const values = [
  { value: 'living.temperature', room: 'living', reading: { kind: 'number', value: 21.6, unit: '°C' } },
  { value: 'bedroom.temperature', room: 'bedroom', reading: { kind: 'number', value: 19.4, unit: '°C' } },
].map((v) => ({ deviceName: 'Sensor', name: 'Temperature', deviceKind: 'sensor', control: null, ...v }));
const rooms = [
  { room: 'living', name: 'Living room', floor: null, lightsOn: 0, lightsTotal: 0 },
  { room: 'bedroom', name: 'Bedroom', floor: null, lightsOn: 0, lightsTotal: 0 },
];

const history = (range: string) => ({
  day: '2026-12-17',
  start: '2026-12-16T23:00:00Z',
  step: 3600,
  range,
  series: [
    { value: 'living.temperature', unit: '°C', home: [20, 20.5, 21, 21.6], homeAssistant: null },
    { value: 'bedroom.temperature', unit: '°C', home: [18, null, 19, 19.4], homeAssistant: null },
  ],
});

const energy = {
  sources: { grid: { device: 'p1', value: 'p1.import' }, solar: null, battery: null, car: null, gas: null },
  period: {
    period: 'week',
    day: '2026-12-17',
    from: '2026-12-14',
    to: '2026-12-20',
    bucket: 'day',
    currency: 'EUR',
    bars: [10.2, 11.7, 13.9, 7.9, null, null, null].map((v, i) => ({
      start: new Date(Date.UTC(2026, 11, 13, 23) + i * 86_400_000).toISOString(),
      gridImport: v,
      gridExport: null,
      solar: null,
      batteryIn: null,
      batteryOut: null,
      car: null,
      gas: null,
      cost: null,
    })),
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
  },
};

async function draw(widget: Record<string, unknown>) {
  const call = vi.fn(async (name: string, input: { range?: string }) =>
    name === 'history' ? history(input.range ?? 'day') : energy,
  );
  const ctx = {
    view: { values, lights: [], missing: [], rooms, scenes: [] },
    o: { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-17T18:00:00+01:00') },
    w: homeDashboardWords('en'),
    app: { call },
    api: { call },
    act: vi.fn(),
    press: null,
    open: () => {},
    still: false,
  } as unknown as DashCtx;
  const phone = await renderOnPhone(
    <ChartWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />,
  );
  await phone.settle();
  return { phone, call };
}

const labelled = (phone: Awaited<ReturnType<typeof renderOnPhone>>, type: string, label: RegExp | string) =>
  phone
    .all(type)
    .find((n: ReactTestInstance) =>
      typeof label === 'string'
        ? n.props.accessibilityLabel === label
        : label.test(String(n.props.accessibilityLabel ?? '')),
    );

describe('Compare readings on the phone', () => {
  const compare = { kind: 'compare', values: ['living.temperature', 'bedroom.temperature'] };

  it('labels the lines, reads the range picked and a point under the finger', async () => {
    const { phone, call } = await draw(compare);
    expect(phone.texts()).toEqual(expect.arrayContaining([W.compare.title, 'Living room', '21.6°', '19.4°']));
    const plot = labelled(phone, 'View', /Living room and Bedroom, today/);
    expect(plot).toBeTruthy();
    await act(async () => {
      plot?.props.onLayout({ nativeEvent: { layout: { width: 300 } } });
    });
    await act(async () => {
      plot?.props.onResponderGrant({ nativeEvent: { locationX: 100 } });
    });
    expect(phone.texts()).toEqual(expect.arrayContaining(['01:00', '20.5°', W.compare.noReading]));
    await act(async () => {
      plot?.props.onResponderRelease();
    });
    expect(phone.texts()).not.toContain(W.compare.noReading);
    const week = labelled(phone, 'Pressable', W.ranges.week);
    await act(async () => week?.props.onPress?.({}));
    await phone.settle();
    expect(call).toHaveBeenCalledWith('history', expect.objectContaining({ range: 'week' }));
  });
});

describe('Energy use on the phone', () => {
  it('shows the week’s grid import and estimated cost', async () => {
    const { phone } = await draw({ kind: 'usage' });
    expect(phone.texts()).toEqual(
      expect.arrayContaining([W.usage.title, W.usage.gridImport, W.usage.cost, '€12.24', 'Mon', 'Sun']),
    );
    expect(phone.texts()).toContain('14–17 December · Grid import per day');
  });
});

describe('a gauge on the phone', () => {
  it('shows the reading on its range, or says it is gone', async () => {
    const { phone } = await draw({ kind: 'gauge', value: 'living.temperature', min: 10, max: 30 });
    expect(phone.texts()).toEqual(expect.arrayContaining(['21.6°', 'Temperature', '10–30 °C']));
    const gone = await draw({ kind: 'gauge', value: 'gone.temperature', min: 0, max: 1 });
    expect(gone.phone.texts()).toContain(W.gauge.gone);
  });
});
