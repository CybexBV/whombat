import type { DevicePage, Reading, Value } from '@whombat/home-api';
import { describe, expect, it } from 'vitest';
import {
  type DashComfortValues,
  dashAirView,
  dashAirWidget,
  dashColourLightWidget,
  dashComfortWords,
  dashLampFromView,
  dashLampOn,
  dashLampParts,
  dashSwatches,
  dashWarmthStops,
} from './dashComfort';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-17T17:00:00Z') };
const w = dashComfortWords('en');

const value = (
  id: string,
  reading: Reading | null,
  extra: Partial<DashComfortValues['values'][number]> = {},
) => ({
  value: id,
  deviceName: 'Living room air',
  name: id.split('.')[1] ?? id,
  reading,
  control: null,
  ...extra,
});

const view = (
  values: DashComfortValues['values'],
  missing: DashComfortValues['missing'] = [],
): DashComfortValues => ({
  values,
  lights: [],
  missing,
});

const air = dashAirWidget({
  kind: 'air',
  temperature: 'air.temperature',
  humidity: 'air.humidity',
  fan: 'fan.speed',
} as { kind: string });

describe('air', () => {
  it('reads only an air section', () => {
    expect(dashAirWidget({ kind: 'lights' })).toBeNull();
    expect(air).toEqual({
      title: null,
      temperature: 'air.temperature',
      humidity: 'air.humidity',
      fan: 'fan.speed',
    });
  });

  it('fills the gauges on their scales and offers the fan’s speeds', () => {
    if (!air) throw new Error('air');
    const v = dashAirView(
      air,
      view([
        value('air.temperature', { kind: 'number', value: 21.6, unit: '°C' }),
        value('air.humidity', { kind: 'number', value: 46.4, unit: '%' }),
        value(
          'fan.speed',
          { kind: 'state', state: 'low' },
          { control: { word: 'speed', range: { kind: 'state', states: ['auto', 'low', 'medium', 'high'] } } },
        ),
      ]),
      o,
    );
    expect(v.title).toBe(w.air.title);
    expect(v.temperature).toMatchObject({ figure: '21.6°', progress: 58, state: 'ok', scale: '10–30 °C' });
    expect(v.humidity).toMatchObject({ figure: '46%', progress: 46.4, state: 'ok', scale: '0–100%' });
    expect(v.fan?.target).toEqual({ device: 'fan', control: 'speed', value: 'fan.speed' });
    expect(v.fan?.now).toBe(w.air.speedsLong.low);
    const control = v.fan?.control;
    expect(control?.kind).toBe('choices');
    if (control?.kind !== 'choices') return;
    expect(control.choices.map((c) => [c.value, c.pressed])).toEqual([
      ['auto', false],
      ['low', true],
      ['medium', false],
      ['high', false],
    ]);
  });

  it('says what is gone, unread, out of date or of another kind', () => {
    if (!air) throw new Error('air');
    const v = dashAirView(
      air,
      view([
        value(
          'air.temperature',
          { kind: 'number', value: 19, unit: '°C' },
          {
            fresh: false,
            observed: '2026-12-17T14:05:00Z',
          },
        ),
        value('air.humidity', { kind: 'on', on: true }),
      ]),
      o,
    );
    expect(v.temperature).toMatchObject({ state: 'stale', figure: '19.0°' });
    expect(v.temperature.note).toContain('15:05');
    expect(v.humidity).toMatchObject({ state: 'unsupported', figure: '–', progress: null });
    expect(v.fan).toMatchObject({ state: 'missing', target: null, control: { kind: 'none' } });
    const unread = dashAirView({ ...air, fan: null }, view([value('air.temperature', null)]), o);
    expect(unread.temperature.state).toBe('unknown');
    expect(unread.fan).toBeNull();
  });

  it('keeps the gauges within their arcs', () => {
    if (!air) throw new Error('air');
    const v = dashAirView(
      air,
      view([value('air.temperature', { kind: 'number', value: 34, unit: '°C' })]),
      o,
    );
    expect(v.temperature.progress).toBe(100);
  });

  it('shows a few speeds as segments, many as a slider, on and off as a switch, and nothing it can’t set', () => {
    if (!air) throw new Error('air');
    const fan = (reading: Reading, control: DashComfortValues['values'][number]['control']) =>
      dashAirView(air, view([value('fan.speed', reading, { control })]), o).fan?.control;
    const few = fan(
      { kind: 'number', value: 2, unit: '%' },
      {
        word: 'speed',
        range: { kind: 'number', min: 0, max: 3, step: 1, unit: '%' },
      },
    );
    expect(few?.kind === 'choices' && few.choices.map((c) => [c.value, c.pressed])).toEqual([
      [0, false],
      [1, false],
      [2, true],
      [3, false],
    ]);
    expect(
      fan(
        { kind: 'number', value: 40, unit: '%' },
        {
          word: 'speed',
          range: { kind: 'number', min: 0, max: 100, step: 10, unit: '%' },
        },
      ),
    ).toMatchObject({ kind: 'slider', value: 40, min: 0, max: 100 });
    expect(fan({ kind: 'on', on: true }, { word: 'on', range: { kind: 'on' } })).toEqual({
      kind: 'switch',
      on: true,
    });
    const readOnly = dashAirView(air, view([value('fan.speed', { kind: 'state', state: 'boost' })]), o).fan;
    expect(readOnly).toMatchObject({ control: { kind: 'none' }, target: null, now: w.air.speedsLong.boost });
    expect(readOnly?.note).toBe(w.air.fanReadOnly);
  });

  it('speaks Dutch', () => {
    if (!air) throw new Error('air');
    const v = dashAirView(
      air,
      view([value('air.temperature', { kind: 'number', value: 21.6, unit: '°C' })]),
      {
        ...o,
        locale: 'nl',
      },
    );
    expect(v.temperature.figure).toBe('21,6°');
    expect(v.title).toBe(dashComfortWords('nl').air.title);
  });
});

const pageValue = (id: string, reading: Reading | null, range: Value['range'], writable = true): Value => ({
  id,
  name: id,
  reading,
  since: null,
  compare: 'not_compared',
  writable,
  range,
});

const page = (values: Value[]) =>
  ({ device: { id: 'lamp', name: 'Floor lamp' }, values }) as unknown as DevicePage;

const full = page([
  pageValue('lamp.on', { kind: 'on', on: true }, { kind: 'on' }),
  pageValue(
    'lamp.brightness',
    { kind: 'number', value: 72, unit: '%' },
    {
      kind: 'number',
      min: 1,
      max: 100,
      step: 1,
      unit: '%',
    },
  ),
  pageValue(
    'lamp.colour-temperature',
    { kind: 'number', value: 2700, unit: 'K' },
    {
      kind: 'number',
      min: 2200,
      max: 6500,
      step: 50,
      unit: 'K',
    },
  ),
  pageValue('lamp.colour', { kind: 'colour', hue: 30, saturation: 10 }, { kind: 'colour' }),
  pageValue('lamp.power', { kind: 'number', value: 7, unit: 'W' }, null),
]);

describe('colour light', () => {
  it('reads only a colour light section', () => {
    expect(dashColourLightWidget({ kind: 'air' })).toBeNull();
    expect(dashColourLightWidget({ kind: 'colour_light', light: 'lamp.on' } as { kind: string })).toEqual({
      title: null,
      light: 'lamp.on',
    });
  });

  it('finds each control the device has, by its own word', () => {
    const parts = dashLampParts(full, 'lamp.on');
    expect(parts.name).toBe('Floor lamp');
    expect(parts.power).toMatchObject({
      on: true,
      writable: true,
      target: { device: 'lamp', control: 'on' },
    });
    expect(parts.brightness).toMatchObject({
      value: 72,
      min: 1,
      max: 100,
      target: { control: 'brightness' },
    });
    expect(parts.warmth).toMatchObject({ kelvin: 2700, min: 2200, max: 6500, step: 50 });
    expect(parts.colour).toMatchObject({ hue: 30, saturation: 10, target: { control: 'colour' } });
    expect(dashLampOn(parts)).toBe(true);
  });

  it('leaves out what the device doesn’t have and keeps what it can’t set read only', () => {
    const parts = dashLampParts(
      page([
        pageValue(
          'lamp.level',
          { kind: 'number', value: 0, unit: '%' },
          {
            kind: 'number',
            min: 0,
            max: 100,
            step: 1,
            unit: '%',
          },
        ),
        pageValue('lamp.colour', { kind: 'colour', hue: 220, saturation: 50 }, { kind: 'colour' }, false),
      ]),
      'lamp.level',
    );
    expect(parts.power).toBeNull();
    expect(parts.warmth).toBeNull();
    expect(parts.colour?.writable).toBe(false);
    expect(dashLampOn(parts)).toBe(false);
  });

  it('sends whites as warmth and the rest as colour, and marks the one the light shows', () => {
    const swatches = dashSwatches(dashLampParts(full, 'lamp.on'), w);
    expect(swatches.map((s) => s.key)).toEqual(['amber', 'warm', 'ivory', 'cool', 'blue', 'lilac', 'rose']);
    expect(swatches.find((s) => s.key === 'warm')?.send).toEqual({
      target: { device: 'lamp', control: 'colour-temperature', value: 'lamp.colour-temperature' },
      value: 2700,
    });
    expect(swatches.find((s) => s.key === 'blue')?.send.value).toEqual({ hue: 218, saturation: 50 });
    expect(swatches.filter((s) => s.pressed).map((s) => s.key)).toEqual(['warm']);
  });

  it('prefers a clear colour over the warmth a light keeps beside it', () => {
    const parts = dashLampParts(full, 'lamp.on');
    const blue = { ...parts, colour: parts.colour && { ...parts.colour, hue: 220, saturation: 48 } };
    expect(dashSwatches(blue, w).find((s) => s.pressed)?.key).toBe('blue');
  });

  it('offers only whites to a light with warmth but no colour, within its own range', () => {
    const parts = dashLampParts(full, 'lamp.on');
    const whites = { ...parts, colour: null, warmth: parts.warmth && { ...parts.warmth, max: 5000 } };
    const swatches = dashSwatches(whites, w);
    expect(swatches.map((s) => [s.key, s.send.value])).toEqual([
      ['warm', 2700],
      ['ivory', 4000],
      ['cool', 5000],
    ]);
  });

  it('offers nothing to a light that only switches', () => {
    const parts = dashLampParts(
      page([pageValue('lamp.on', { kind: 'on', on: false }, { kind: 'on' })]),
      'lamp.on',
    );
    expect(dashSwatches(parts, w)).toEqual([]);
  });

  it('starts from the dashboard’s own light before the device page is read', () => {
    const parts = dashLampFromView(
      {
        values: [],
        lights: [
          {
            value: 'lamp.on',
            name: 'Floor lamp',
            on: true,
            control: true,
            level: { value: 'lamp.brightness', percent: 40, control: true },
          },
        ],
        missing: [],
      },
      'lamp.on',
    );
    expect(parts).toMatchObject({
      power: { on: true, target: { control: 'on' } },
      brightness: { value: 40, target: { control: 'brightness' } },
      warmth: null,
      colour: null,
    });
    expect(dashLampFromView(view([]), 'lamp.on')).toBeNull();
  });

  it('paints the warmth track from warm to cool', () => {
    const stops = dashWarmthStops(2200, 6500);
    expect(stops.length).toBeGreaterThan(2);
    expect(stops[0]).not.toBe(stops.at(-1));
  });
});
