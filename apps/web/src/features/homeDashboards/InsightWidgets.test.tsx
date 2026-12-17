/**
 * The insight widgets' cards on the web: Statistics reads the period before, Power breakdown says a part's share and
 * reads the week's averages, and the timeline lists what changed by kind. Their figures and words are tested in
 * `@whombat/client` (`dashInsights.test.ts`).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashWidgetSection, dashInsightsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DashCtx } from './dashboardSections';
import { InsightWidgets } from './InsightWidgets';

const W = dashInsightsWords('en');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-17T18:00:00+01:00') };

const values = [
  {
    value: 'lr.temperature',
    room: 'living',
    name: 'Temperature',
    reading: { kind: 'number', value: 21.6, unit: '°C' },
  },
  { value: 'oven.power', deviceName: 'Oven', reading: { kind: 'number', value: 1500, unit: 'W' } },
  { value: 'washer.power', deviceName: 'Washer', reading: { kind: 'number', value: 500, unit: 'W' } },
].map((v) => ({
  deviceName: 'Sensor',
  name: 'Power',
  deviceKind: 'sensor',
  control: null,
  room: null,
  ...v,
}));
const rooms = [{ room: 'living', name: 'Living room', floor: null, lightsOn: 0, lightsTotal: 0 }];

const history = (input: { values: string[]; day: string; range: string }) => ({
  day: input.day,
  start: `${input.day}T00:00:00Z`,
  step: input.range === 'week' ? 3600 : 3600,
  range: input.range,
  ...(input.range === 'week' && { to: input.day }),
  series: input.values.map((value) => ({
    value,
    unit: value.endsWith('temperature') ? '°C' : 'W',
    home: value === 'oven.power' ? [100, 300] : value === 'washer.power' ? [100, 100] : [19, 20, 21],
    homeAssistant: null,
  })),
});

const devices = {
  rows: [
    {
      id: 'lamp',
      name: 'Floor lamp',
      room: 'living',
      roomName: 'Living room',
      kind: 'light',
      maker: 'knx',
      where: '1/1/1',
      main: {
        id: 'lamp.on',
        name: 'On',
        reading: { kind: 'on', on: true },
        since: '2026-12-17T16:58:00Z',
        compare: 'not_compared',
        writable: true,
      },
      more: [],
      compare: 'not_compared',
    },
  ],
  total: 1,
  counts: { all: 1, differs: 0, makers: [] },
  next: null,
};

function setup(widget: Record<string, unknown>) {
  const call = vi.fn(async (name: string, input: never) => (name === 'history' ? history(input) : devices));
  const ctx = {
    view: { values, lights: [], missing: [], rooms, scenes: [] },
    o,
    w: homeDashboardWords('en'),
    app: { call },
    api: { call },
    act: vi.fn(),
    press: null,
    link: () => ({ to: '/', search: {} }),
    homeLights: null,
  } as unknown as DashCtx;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  render(<InsightWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />, { wrapper: wrap });
  return { call };
}

describe('the insight widgets', () => {
  it('shows a reading’s low, average and high and reads the period before', async () => {
    const { call } = setup({ kind: 'statistics', value: 'lr.temperature' });
    expect(screen.getByRole('heading', { name: 'Temperature' })).toBeTruthy();
    expect(screen.getByText('Living room')).toBeTruthy();
    expect(await screen.findByText('19.0°')).toBeTruthy();
    expect(screen.getByText('21.0°')).toBeTruthy();
    expect((screen.getByRole('button', { name: W.statistics.later }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: W.statistics.earlier }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('history', expect.objectContaining({ day: '2026-12-16' })),
    );
  });

  it('shares out the power now, says a part’s share, and reads the week’s averages', async () => {
    const { call } = setup({ kind: 'distribution', values: ['oven.power', 'washer.power'] });
    expect(screen.getByText('2.00')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Oven/ }));
    expect(screen.getByRole('status').textContent).toContain('1.50 kW');
    await userEvent.click(screen.getByRole('radio', { name: W.distribution.periods.week }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('history', expect.objectContaining({ range: 'week' })),
    );
    expect(await screen.findByText('67%')).toBeTruthy();
  });

  it('lists what changed and filters it by kind', async () => {
    setup({ kind: 'timeline' });
    expect(await screen.findByText('Floor lamp turned on')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: W.timeline.filters.sensors }));
    expect(screen.queryByText('Floor lamp turned on')).toBeNull();
    expect(screen.getByText(W.timeline.empty)).toBeTruthy();
  });
});
