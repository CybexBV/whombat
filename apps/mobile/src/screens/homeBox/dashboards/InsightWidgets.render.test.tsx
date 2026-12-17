/**
 * The insight widgets on the phone: Statistics shows the period's low, average and high, Power breakdown its parts and
 * total, and the timeline what changed. Their figures and words are tested in `@whombat/client`
 * (`dashInsights.test.ts`).
 */
import { type DashWidgetSection, dashInsightsWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../../test/render';
import { InsightWidgets } from './InsightWidgets';
import type { DashCtx } from './sections';

const W = dashInsightsWords('en');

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

const devices = {
  rows: [
    {
      id: 'win',
      name: 'Kitchen window',
      room: 'kitchen',
      roomName: 'Kitchen',
      kind: 'contact',
      maker: 'knx',
      where: '1/1/1',
      main: {
        id: 'win.open',
        name: 'Open',
        reading: { kind: 'open', open: true },
        since: '2026-12-17T16:53:00Z',
        compare: 'not_compared',
        writable: false,
      },
      more: [],
      compare: 'not_compared',
    },
  ],
  total: 1,
  counts: { all: 1, differs: 0, makers: [] },
  next: null,
};

async function draw(widget: Record<string, unknown>) {
  const call = vi.fn(async (name: string, input: { values: string[]; day: string; range: string }) =>
    name === 'history'
      ? {
          day: input.day,
          start: `${input.day}T00:00:00Z`,
          step: 3600,
          range: input.range,
          series: input.values.map((value) => ({
            value,
            unit: '°C',
            home: [19, 20, 21],
            homeAssistant: null,
          })),
        }
      : devices,
  );
  const ctx = {
    view: {
      values,
      lights: [],
      missing: [],
      rooms: [{ room: 'living', name: 'Living room', floor: null, lightsOn: 0, lightsTotal: 0 }],
      scenes: [],
    },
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
    <InsightWidgets widget={widget as unknown as DashWidgetSection} ctx={ctx} />,
  );
  await phone.settle();
  return phone;
}

describe('the insight widgets on the phone', () => {
  it('shows a reading’s low, average and high for today', async () => {
    const phone = await draw({ kind: 'statistics', value: 'lr.temperature' });
    expect(phone.texts()).toEqual(
      expect.arrayContaining(['Temperature', 'Living room', W.statistics.today, '19.0°', '20.0°', '21.0°']),
    );
  });

  it('shares out the power in use now', async () => {
    const phone = await draw({ kind: 'distribution', values: ['oven.power', 'washer.power'] });
    expect(phone.texts()).toEqual(
      expect.arrayContaining([W.distribution.title, '2.00', 'Oven', '75%', '25%']),
    );
  });

  it('lists what changed today', async () => {
    const phone = await draw({ kind: 'timeline' });
    expect(phone.texts()).toEqual(expect.arrayContaining(['17:53', 'Kitchen window opened', 'Kitchen']));
  });
});
