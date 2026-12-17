/**
 * The comfort widgets' cards on the web: Air and ventilation sends the fan speed the person picks, and a colour light
 * shows the controls its device page has and sends each by its own word. Their figures and choices are tested in
 * `@whombat/client` (`dashComfort.test.ts`).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashboardSection, dashComfortWords, homeDashboardWords } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ComfortWidgets } from './ComfortWidgets';
import type { DashCtx } from './dashboardSections';

const W = dashComfortWords('en');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };

const values = [
  { value: 'air.temperature', reading: { kind: 'number', value: 21.6, unit: '°C' }, control: null },
  { value: 'air.humidity', reading: { kind: 'number', value: 46, unit: '%' }, control: null },
  {
    value: 'fan.speed',
    reading: { kind: 'state', state: 'low' },
    control: { word: 'speed', range: { kind: 'state', states: ['auto', 'low', 'medium', 'high'] } },
  },
  { value: 'lamp.on', reading: { kind: 'on', on: true }, control: { word: 'on', range: { kind: 'on' } } },
].map((v) => ({ deviceName: 'Device', name: v.value, deviceKind: 'other', room: null, ...v }));

const lampPage = {
  device: { id: 'lamp', name: 'Floor lamp' },
  values: [
    { id: 'lamp.on', reading: { kind: 'on', on: true }, range: { kind: 'on' } },
    {
      id: 'lamp.brightness',
      reading: { kind: 'number', value: 72, unit: '%' },
      range: { kind: 'number', min: 1, max: 100, step: 1, unit: '%' },
    },
    {
      id: 'lamp.colour-temperature',
      reading: { kind: 'number', value: 3850, unit: 'K' },
      range: { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' },
    },
    { id: 'lamp.colour', reading: { kind: 'colour', hue: 30, saturation: 10 }, range: { kind: 'colour' } },
  ].map((v) => ({ name: v.id, since: null, compare: 'not_compared', writable: true, ...v })),
};

function setup(widget: Record<string, unknown>, canSwitch = true) {
  const act = vi.fn();
  const call = vi.fn(async () => lampPage);
  const ctx = {
    view: { values, lights: [], missing: [], rooms: [], scenes: [] },
    o,
    w: homeDashboardWords('en'),
    app: {},
    api: { call },
    act,
    press: null,
    link: () => ({ to: '/', search: {} }),
    canSwitch,
    homeLights: null,
  } as unknown as DashCtx;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  render(<ComfortWidgets widget={widget as unknown as DashboardSection} ctx={ctx} />, { wrapper: wrap });
  return { act, call };
}

describe('Air and ventilation', () => {
  const air = { kind: 'air', temperature: 'air.temperature', humidity: 'air.humidity', fan: 'fan.speed' };

  it('shows both gauges and sends the fan speed picked', async () => {
    const { act } = setup(air);
    expect(screen.getByRole('heading', { name: W.air.title })).toBeTruthy();
    expect(screen.getByRole('img', { name: /21\.6 °C/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: /46 %/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: W.air.speeds.low }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: W.air.speeds.medium }));
    expect(act).toHaveBeenCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'fan', control: 'speed', value: 'fan.speed' },
      value: 'medium',
    });
    expect(screen.getByRole('button', { name: W.air.speeds.medium }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('keeps the speeds disabled while the person can’t switch', () => {
    setup(air, false);
    expect((screen.getByRole('button', { name: W.air.speeds.high }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('a colour light', () => {
  it('reads the light’s device page and sends each control by its own word', async () => {
    const { act, call } = setup({ kind: 'colour_light', light: 'lamp.on' });
    await waitFor(() => expect(screen.getByRole('slider', { name: W.light.warmth })).toBeTruthy());
    expect(call).toHaveBeenCalledWith('device', { device: 'lamp' });
    expect(screen.getByRole('heading', { name: 'Floor lamp' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: W.light.brightness }).getAttribute('aria-valuenow')).toBe('72');
    expect(screen.getByText('3850 K')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: W.light.swatches.blue }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'lamp', control: 'colour', value: 'lamp.colour' },
      value: { hue: 218, saturation: 50 },
    });
    await userEvent.click(screen.getByRole('switch', { name: /Floor lamp/ }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'lamp', control: 'on', value: 'lamp.on' },
      value: false,
    });
  });
});
