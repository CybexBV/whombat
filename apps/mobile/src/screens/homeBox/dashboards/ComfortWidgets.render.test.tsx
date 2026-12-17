/**
 * The comfort widgets' cards on the phone: Air and ventilation sends the fan speed the person picks and greys it while
 * control is paused, and a colour light shows the controls its device page has and sends each by its own word. Their
 * figures and choices are tested in `@whombat/client` (`dashComfort.test.ts`).
 */
import { type DashboardSection, dashComfortWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { ComfortWidgets } from './ComfortWidgets';
import type { DashCtx } from './sections';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));

const W = dashComfortWords('en');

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
      id: 'lamp.colour-temperature',
      reading: { kind: 'number', value: 2700, unit: 'K' },
      range: { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' },
    },
  ].map((v) => ({ name: v.id, since: null, compare: 'not_compared', writable: true, ...v })),
};

async function draw(widget: Record<string, unknown>, still = false) {
  const act = vi.fn();
  const call = vi.fn(async () => lampPage);
  const ctx = {
    view: { values, lights: [], missing: [], rooms: [], scenes: [] },
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    w: homeDashboardWords('en'),
    app: {},
    api: { call },
    act,
    press: null,
    open: () => {},
    still,
  } as unknown as DashCtx;
  const phone = await renderOnPhone(
    <ComfortWidgets widget={widget as unknown as DashboardSection} ctx={ctx} />,
  );
  return { phone, act, call };
}

const pressables = (phone: Awaited<ReturnType<typeof renderOnPhone>>, label: string) =>
  phone.all('Pressable').filter((n) => n.props.accessibilityLabel === label);

describe('Air and ventilation on the phone', () => {
  const air = { kind: 'air', temperature: 'air.temperature', humidity: 'air.humidity', fan: 'fan.speed' };

  it('shows both gauges and sends the fan speed picked', async () => {
    const { phone, act: sent } = await draw(air);
    expect(phone.texts()).toEqual(
      expect.arrayContaining([W.air.title, '21.6°', '46%', W.air.speedsLong.low]),
    );
    const medium = pressables(phone, W.air.speeds.medium)[0];
    await act(async () => medium?.props.onPress?.({}));
    expect(sent).toHaveBeenCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'fan', control: 'speed', value: 'fan.speed' },
      value: 'medium',
    });
  });

  it('greys the speeds while control is paused', async () => {
    const { phone } = await draw(air, true);
    expect(pressables(phone, W.air.speeds.high)[0]?.props.disabled).toBe(true);
  });
});

describe('a colour light on the phone', () => {
  it('offers the whites its warmth gives and sends them as colour temperature', async () => {
    const { phone, act: sent, call } = await draw({ kind: 'colour_light', light: 'lamp.on' });
    await phone.settle();
    expect(call).toHaveBeenCalledWith('device', { device: 'lamp' });
    expect(phone.texts()).toEqual(expect.arrayContaining(['Floor lamp', W.light.warmth, '2700 K']));
    expect(phone.texts()).not.toContain(W.light.brightness);
    expect(phone.buttons().map((b) => b.label)).toEqual([
      W.light.swatches.warm,
      W.light.swatches.ivory,
      W.light.swatches.cool,
    ]);
    await phone
      .buttons()
      .find((b) => b.label === W.light.swatches.cool)
      ?.press();
    expect(sent).toHaveBeenLastCalledWith(expect.any(String), {
      kind: 'control',
      target: { device: 'lamp', control: 'colour-temperature', value: 'lamp.colour-temperature' },
      value: 5500,
    });
  });
});
