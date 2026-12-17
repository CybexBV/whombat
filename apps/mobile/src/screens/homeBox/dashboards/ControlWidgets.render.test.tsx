/**
 * The control widgets on the phone: a tile sends its one action and stays greyed while control is still, Smart alerts
 * lists a window open too long, and the viewer's power filter changes only their own view. What each shows is tested
 * in `@whombat/client` (`dashControls.test.ts`).
 */
import { type DashWidgetSection, dashControlsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { ControlWidgets } from './ControlWidgets';
import type { DashCtx } from './sections';

const W = dashControlsWords('en');

const values = [
  {
    value: 'lamp.on',
    deviceName: 'Floor lamp',
    deviceKind: 'light',
    room: null,
    reading: { kind: 'on', on: false },
    control: { word: 'on', range: { kind: 'on' } },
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
    room: null,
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

async function draw(widget: Record<string, unknown>, still = false) {
  const act = vi.fn();
  const ctx = {
    view: { values, lights: [], missing: [], rooms: [], scenes: [] },
    o: { locale: 'en', timeZone: 'UTC' },
    w: homeDashboardWords('en'),
    app: null,
    api: null,
    act,
    press: null,
    open: () => {},
    still,
  } as unknown as DashCtx;
  const phone = await renderOnPhone(
    <ControlWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />,
  );
  return { phone, act };
}

describe('the control widgets on the phone', () => {
  it('switches a tile’s device, and greys it while control is still', async () => {
    const { phone, act } = await draw({ kind: 'tile', value: 'lamp.on' });
    await phone
      .buttons()
      .find((b) => b.label === 'Floor lamp')
      ?.press();
    expect(act).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ kind: 'control', value: true }),
    );
    const still = await draw({ kind: 'tile', value: 'lamp.on' }, true);
    expect(still.phone.buttons().find((b) => b.label === 'Floor lamp')?.disabled).toBe(true);
  });

  it('lists a window open too long', async () => {
    const { phone } = await draw({ kind: 'alerts', contacts: ['window.open'] });
    expect(phone.texts()).toEqual(expect.arrayContaining([W.alerts.title, 'Kitchen window open']));
    expect(phone.texts()).not.toContain(W.alerts.allClear);
  });

  it('filters power on the viewer’s screen only', async () => {
    const { phone } = await draw({
      kind: 'power_filter',
      values: ['oven.power', 'fridge.power'],
      watts: 100,
    });
    expect(phone.texts()).not.toContain('Fridge');
    await phone
      .buttons()
      .find((b) => b.label === 'Filter: Above 100 W')
      ?.press();
    await phone
      .buttons()
      .find((b) => b.label === W.power.mode.all)
      ?.press();
    await phone
      .buttons()
      .find((b) => b.label === W.power.apply)
      ?.press();
    expect(phone.texts()).toContain('Fridge');
  });
});
