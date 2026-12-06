import type { DevicesList } from '@whombat/client/home-box';
import { describe, expect, it } from 'vitest';
import {
  homeChartPlan,
  homeCompareLines,
  homeDeviceLines,
  homeDevicesInput,
  homeDevicesPages,
  homeEndLabels,
  homeTabOf,
} from './homeSection';

const list = (ids: string[], next: string | null, total = 5): DevicesList =>
  ({
    rows: ids.map((id) => ({ id })),
    total,
    counts: { all: total, makers: [], differs: 0 },
    next,
  }) as unknown as DevicesList;

describe('Whombat Home on the phone: what the phone adds to the shared views', () => {
  it('opens the tab a link names, Rooms for anything else', () => {
    expect(homeTabOf('energy')).toBe('energy');
    expect(homeTabOf('compare')).toBe('compare');
    expect(homeTabOf('connections')).toBe('rooms');
    expect(homeTabOf(undefined)).toBe('rooms');
  });

  it('asks for Devices as the hooks key it: the maker or Differs, what is typed, and the page after', () => {
    expect(homeDevicesInput({ kind: 'all' }, '  ')).toEqual({});
    expect(homeDevicesInput({ kind: 'maker', maker: 'knx' }, ' hall ')).toEqual({
      maker: 'knx',
      find: 'hall',
    });
    expect(homeDevicesInput({ kind: 'differs' }, '', 'c2')).toEqual({ differs: true, after: 'c2' });
    expect(String(homeDevicesInput({ kind: 'all' }, 'x'.repeat(200)).find).length).toBe(80);
  });

  it('joins the pages read so far: every row once, and the last page’s way on', () => {
    expect(homeDevicesPages([undefined])).toBeNull();
    const joined = homeDevicesPages([list(['a', 'b'], 'c1'), list(['b', 'c'], 'c2')]);
    expect(joined?.rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(joined?.next).toBe('c2');
    // A page still on its way: what was read stands, with the way on to it.
    expect(homeDevicesPages([list(['a'], 'c1'), undefined])?.next).toBe('c1');
  });

  it('draws watts in kilowatts once a line reaches 1 kW, from 0, and a percentage on 0 to 100', () => {
    const power = homeChartPlan(
      [{ key: 'using', name: 'Using', values: [400, 1900, null], swatch: 'chart1' }],
      'W',
      'en',
    );
    expect(power.unit).toBe('kW');
    expect(power.scale.min).toBe(0);
    expect(power.lines[0]?.values).toEqual([0.4, 1.9, null]);
    expect(power.value(1.9)).toBe('1.9 kW');
    const battery = homeChartPlan(
      [{ key: 'b', name: 'Battery', values: [41, 64], swatch: 'chart3' }],
      '%',
      'en',
    );
    expect(battery.scale).toEqual({ min: 0, max: 100, ticks: [0, 50, 100] });
    expect(battery.value(64)).toBe('64 %');
    expect(homeChartPlan([{ key: 't', name: 'T', values: [400], swatch: 'chart1' }], 'W', 'en').unit).toBe(
      'W',
    );
  });

  it('says one word for Home’s and Home Assistant’s lines when they end on the same figure', () => {
    const lines = homeCompareLines(
      { unit: '°C', home: [21.2, 21.8, null], homeAssistant: [21.2, 21.8, null] },
      { home: 'Home', homeAssistant: 'Home Assistant' },
    );
    expect(lines.map((l) => [l.key, l.swatch, !!l.dash])).toEqual([
      ['ha', 'mut', true],
      ['home', 'chart1', false],
    ]);
    const both = homeEndLabels(homeChartPlan(lines, '°C', 'en'), 'Both');
    expect(both).toEqual([expect.objectContaining({ name: 'Both', value: '21.8 °C', index: 1 })]);
    lines[0]?.values.splice(1, 1, 21.4);
    expect(homeEndLabels(homeChartPlan(lines, '°C', 'en'), 'Both').map((e) => e.name)).toEqual([
      'Home Assistant',
      'Home',
    ]);
  });

  it('draws one value beside Home Assistant’s, several values in the chart colours', () => {
    const names = [
      { id: 'a', name: 'Supply air' },
      { id: 'b', name: 'Exhaust air' },
    ];
    const words = { home: 'Home', homeAssistant: 'Home Assistant' };
    const one = homeDeviceLines([{ value: 'a', unit: '°C', home: [1], homeAssistant: [1] }], names, words);
    expect(one?.beside).toBe(true);
    const two = homeDeviceLines(
      [
        { value: 'a', unit: '°C', home: [1], homeAssistant: null },
        { value: 'b', unit: '°C', home: [2], homeAssistant: null },
      ],
      names,
      words,
    );
    expect(two?.beside).toBe(false);
    expect(two?.lines.map((l) => [l.name, l.swatch])).toEqual([
      ['Supply air', 'chart1'],
      ['Exhaust air', 'chart2'],
    ]);
    expect(homeDeviceLines([], names, words)).toBeNull();
  });
});
