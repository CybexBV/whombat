/**
 * The control widgets' cards on the web: a tile sends its one action, asks first for a lock and stays greyed in a
 * preview; Smart alerts opens an alert's details; the viewer's power filter changes only their own view. What each
 * shows is tested in `@whombat/client` (`dashControls.test.ts`).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DashWidgetSection, dashControlsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { ControlWidgets } from './ControlWidgets';
import type { DashCtx } from './dashboardSections';

const W = dashControlsWords('en');
const o = { locale: 'en', timeZone: 'UTC' };

const values = [
  {
    value: 'lamp.on',
    deviceName: 'Floor lamp',
    deviceKind: 'light',
    room: 'living',
    reading: { kind: 'on', on: false },
    control: { word: 'on', range: { kind: 'on' } },
  },
  {
    value: 'door.lock',
    deviceName: 'Front door',
    deviceKind: 'sensor',
    room: null,
    reading: { kind: 'state', state: 'locked' },
    control: { word: 'lock', range: { kind: 'state', states: ['locked', 'unlocked'] } },
  },
  {
    value: 'window.open',
    deviceName: 'Kitchen window',
    deviceKind: 'contact',
    room: null,
    reading: { kind: 'open', open: true },
    control: null,
    changed: new Date(Date.now() - 10 * 60_000).toISOString(),
  },
  {
    value: 'oven.power',
    deviceName: 'Oven',
    deviceKind: 'power',
    room: 'living',
    reading: { kind: 'number', value: 1240, unit: 'W' },
    control: null,
  },
  {
    value: 'fridge.power',
    deviceName: 'Fridge',
    deviceKind: 'power',
    room: null,
    reading: { kind: 'number', value: 74, unit: 'W' },
    control: null,
  },
].map((v) => ({ name: 'state', ...v }));

function setup(
  widget: Record<string, unknown>,
  extra: Partial<DashCtx> & { configureWidget?: () => void } = {},
) {
  const act = vi.fn();
  const ctx = {
    view: { values, lights: [], missing: [], rooms: [{ room: 'living', name: 'Living room' }], scenes: [] },
    o,
    w: homeDashboardWords('en'),
    app: {},
    api: {},
    act,
    press: null,
    link: () => ({ to: '/', search: {} }),
    canSwitch: true,
    homeLights: null,
    ...extra,
  } as unknown as DashCtx;
  render(<ControlWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />);
  return { act };
}

describe('a tile', () => {
  it('switches its device and opens its details', async () => {
    const configureWidget = vi.fn();
    const { act } = setup({ kind: 'tile', value: 'lamp.on' }, { configureWidget });
    await userEvent.click(screen.getByRole('button', { name: 'Floor lamp' }));
    expect(act).toHaveBeenCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'lamp', control: 'on', value: 'lamp.on' },
      value: true,
    });
    await userEvent.click(screen.getByRole('button', { name: /Floor lamp details/ }));
    await userEvent.click(await screen.findByRole('button', { name: W.tile.customise }));
    expect(configureWidget).toHaveBeenCalled();
  });

  it('asks before it unlocks a door', async () => {
    const { act } = setup({ kind: 'tile', value: 'door.lock' });
    await userEvent.click(screen.getByRole('button', { name: 'Front door' }));
    expect(act).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: W.tile.action.unlock }));
    expect(act).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ value: 'unlocked' }));
  });

  it('stays greyed in a preview', () => {
    setup({ kind: 'tile', value: 'lamp.on' }, { canSwitch: false });
    expect((screen.getByRole('button', { name: 'Floor lamp' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Smart alerts', () => {
  it('lists a window open too long and opens its details', async () => {
    setup({ kind: 'alerts', contacts: ['window.open'] });
    await userEvent.click(screen.getByRole('button', { name: /Kitchen window open/ }));
    expect(await screen.findByRole('dialog', { name: 'Kitchen window' })).toBeTruthy();
  });
});

describe('Using power', () => {
  it('filters on the viewer’s screen only', async () => {
    setup({ kind: 'power_filter', values: ['oven.power', 'fridge.power'], watts: 100 });
    expect(screen.queryByText('Fridge')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Filter: Above 100 W/ }));
    await userEvent.selectOptions(await screen.findByLabelText(W.power.show), 'all');
    await userEvent.click(screen.getByRole('button', { name: W.power.apply }));
    expect(screen.getByText('Fridge')).toBeTruthy();
  });
});
