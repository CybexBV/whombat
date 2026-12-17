/**
 * The chart widgets' cards on the web: Compare readings reads the range picked and its tooltip reads each point with
 * a gap where a sample is missing, Energy use shows a bar's day and amount, and a gauge says its range. Their figures
 * are tested in `@whombat/client` (`dashChartWidgets.test.ts`).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashWidgetSection, dashChartsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ChartWidgets } from './ChartWidgets';
import type { DashCtx } from './dashboardSections';

const W = dashChartsWords('en');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-17T18:00:00+01:00') };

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
const energy = (period: string) => ({
  sources: { grid: { device: 'p1', value: 'p1.import' }, solar: null, battery: null, car: null, gas: null },
  period: {
    period,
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
      cost: null,
    },
  },
});

function setup(widget: Record<string, unknown>) {
  const call = vi.fn(async (name: string, input: { range?: string; period?: string }) =>
    name === 'history' ? history(input.range ?? 'day') : energy(input.period ?? 'week'),
  );
  const ctx = {
    view: { values, lights: [], missing: [], rooms, scenes: [] },
    o,
    w: homeDashboardWords('en'),
    app: { call },
    api: { call },
    act: vi.fn(),
    press: null,
    link: () => ({ to: '/', search: {} }),
    canSwitch: true,
    homeLights: null,
  } as unknown as DashCtx;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  render(<ChartWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />, { wrapper: wrap });
  return { call };
}

describe('Compare readings', () => {
  const compare = { kind: 'compare', values: ['living.temperature', 'bedroom.temperature'] };

  it('labels each line with its room and live figure, and reads the range picked', async () => {
    const { call } = setup(compare);
    expect(screen.getByRole('heading', { name: W.compare.title })).toBeTruthy();
    expect(screen.getByText('Living room')).toBeTruthy();
    expect(screen.getByText('19.4°')).toBeTruthy();
    const plot = await screen.findByRole('group', { name: /Living room and Bedroom, today/ });
    expect(call).toHaveBeenCalledWith('history', expect.objectContaining({ range: 'day' }));
    await userEvent.click(screen.getByRole('radio', { name: W.ranges.week }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('history', expect.objectContaining({ range: 'week' })),
    );
    expect(plot).toBeTruthy();
  });

  it('reads the plot point by point with the keys, saying where a sample is missing', async () => {
    setup(compare);
    const plot = await screen.findByRole('group', { name: /today/ });
    fireEvent.focus(plot);
    expect(plot.textContent).toContain('19.4°');
    fireEvent.keyDown(plot, { key: 'Home' });
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    expect(plot.textContent).toContain('01:00');
    expect(plot.textContent).toContain(W.compare.noReading);
  });
});

describe('Energy use', () => {
  it('shows the week’s grid import without a cost the box didn’t return, and a bar’s day', async () => {
    const { call } = setup({ kind: 'usage' });
    expect(await screen.findByText('43.7')).toBeTruthy();
    expect(screen.queryByText(W.usage.cost)).toBeNull();
    expect(screen.getByText('14–17 December · Grid import per day')).toBeTruthy();
    const bars = screen.getByRole('group', { name: /Grid import per day/ });
    fireEvent.focus(bars);
    fireEvent.keyDown(bars, { key: 'Home' });
    expect(bars.textContent).toContain('Mon 14 Dec · 10.2 kWh');
    await userEvent.click(screen.getByRole('radio', { name: W.ranges.month }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('energy', expect.objectContaining({ period: 'month' })),
    );
  });
});

describe('a gauge', () => {
  it('shows the reading on its range', () => {
    setup({ kind: 'gauge', value: 'living.temperature', min: 10, max: 30, title: 'Living room' });
    expect(screen.getByRole('heading', { name: 'Living room' })).toBeTruthy();
    expect(
      screen.getByRole('img', { name: 'Sensor Temperature: 21.6°, on a range of 10 to 30 °C' }),
    ).toBeTruthy();
    expect(screen.getByText('10–30 °C')).toBeTruthy();
  });

  it('says when its reading is gone', () => {
    setup({ kind: 'gauge', value: 'gone.temperature', min: 0, max: 1 });
    expect(screen.getByText(W.gauge.gone)).toBeTruthy();
  });
});
