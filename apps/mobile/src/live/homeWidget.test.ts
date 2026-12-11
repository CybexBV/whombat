import { describe, expect, it } from 'vitest';
import {
  HOME_WIDGET_TILES_MAX,
  type HomeWidgetFavourite,
  homeWidgetCall,
  homeWidgetDoneText,
  homeWidgetSnapshot,
  homeWidgetSpeaks,
  homeWidgetTapOf,
  homeWidgetTapUrl,
  homeWidgetWithValues,
  newHomeWidgetKey,
  parseHomeWidgetTap,
  readHomeWidgetSnapshot,
} from './homeWidget';

const BOX = 'box_kitchen01';
const KEY = 'k'.repeat(43);

const light = (on: boolean): HomeWidgetFavourite => ({
  kind: 'value',
  value: 'dev_lamp.on',
  device: 'dev_lamp',
  deviceName: 'Kitchen lamp',
  name: 'Light',
  roomName: 'Kitchen',
  reading: { kind: 'on', on },
  control: { word: 'on', range: { kind: 'on' } },
});
const door: HomeWidgetFavourite = {
  kind: 'value',
  value: 'dev_gate.open',
  device: 'dev_gate',
  deviceName: 'Gate',
  name: 'Gate',
  roomName: null,
  reading: { kind: 'open', open: true },
  control: { word: 'open', range: { kind: 'open' } },
};
const heating: HomeWidgetFavourite = {
  kind: 'value',
  value: 'dev_heat.setpoint',
  device: 'dev_heat',
  deviceName: 'Heating',
  name: 'Setpoint',
  roomName: 'Living room',
  reading: { kind: 'number', value: 21.5, unit: '°C' },
  control: { word: 'setpoint', range: { kind: 'number' } },
};
const evening: HomeWidgetFavourite = { kind: 'scene', scene: 'scn_evening', name: 'Evening', roomName: null };

const snapshot = (rows: HomeWidgetFavourite[], locale = 'en-GB') =>
  homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows, locale, now: 1_000 });

describe('which Home boxes get the widget', () => {
  it('only major 2 from minor 8', () => {
    expect(homeWidgetSpeaks({ major: 2, minor: 8 })).toBe(true);
    expect(homeWidgetSpeaks({ major: 2, minor: 9 })).toBe(true);
    expect(homeWidgetSpeaks({ major: 2, minor: 7 })).toBe(false);
    expect(homeWidgetSpeaks({ major: 3, minor: 0 })).toBe(false);
    expect(homeWidgetSpeaks(null)).toBe(false);
  });
});

describe('the snapshot', () => {
  it('maps each favourite to what one tap does', () => {
    const s = snapshot([light(true), door, heating, evening]);
    const [lamp, gate, heat, scene] = s.tiles;
    expect(lamp).toMatchObject({ id: 'v:dev_lamp.on', name: 'Kitchen lamp', place: 'Kitchen', on: true });
    expect(lamp?.act).toEqual({
      call: 'control',
      device: 'dev_lamp',
      control: 'on',
      value: false,
      to: 'off',
    });
    expect(gate?.act).toEqual({
      call: 'control',
      device: 'dev_gate',
      control: 'open',
      value: false,
      to: 'closed',
    });
    expect(gate?.on).toBe(true);
    expect(heat?.act).toBeNull();
    expect(heat?.state).toContain('21');
    expect(heat?.url).toBe(s.open);
    expect(scene?.act).toEqual({ call: 'scenes.apply', scene: 'scn_evening' });
    expect(s.lightsOff.act).toEqual({ call: 'lights.off' });
    expect(s.lightsOff.url).toBe(homeWidgetTapUrl(BOX, 'lights', KEY));
  });

  it('switches on what is off, and opens Home when the state is unknown', () => {
    expect(snapshot([light(false)]).tiles[0]?.act).toMatchObject({ value: true, to: 'on' });
    expect(snapshot([{ ...light(false), reading: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
    expect(snapshot([{ ...door, reading: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
  });

  it('opens Home for a value nobody may switch', () => {
    expect(snapshot([{ ...light(true), control: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
  });

  it('names a device twice by its value', () => {
    const second = { ...light(true), value: 'dev_lamp.night', name: 'Night light' } as HomeWidgetFavourite;
    const names = snapshot([light(true), second]).tiles.map((t) => t.name);
    expect(names[0]).toContain('Light');
    expect(names[1]).toContain('Night light');
  });

  it('keeps at most eight, in the person’s order', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...evening, scene: `scn_${i}`, name: `S${i}` }));
    const s = snapshot(rows as HomeWidgetFavourite[]);
    expect(s.tiles).toHaveLength(HOME_WIDGET_TILES_MAX);
    expect(s.tiles[0]?.id).toBe('s:scn_0');
  });

  it('speaks Dutch when the phone does', () => {
    const en = snapshot([evening]);
    const nl = snapshot([evening], 'nl-NL');
    expect(nl.lightsOff.name).not.toBe(en.lightsOff.name);
    expect(nl.empty).not.toBe(en.empty);
  });

  it('reads back what it wrote, and nothing else', () => {
    const s = snapshot([light(true)]);
    expect(readHomeWidgetSnapshot(JSON.stringify(s))).toEqual(s);
    expect(readHomeWidgetSnapshot('{')).toBeNull();
    expect(readHomeWidgetSnapshot(JSON.stringify({ ...s, key: 'short' }))).toBeNull();
    expect(readHomeWidgetSnapshot(null)).toBeNull();
  });
});

describe('a tap', () => {
  const s = snapshot([light(true), heating]);

  it('is read from a link of the widget', () => {
    expect(parseHomeWidgetTap(s.tiles[0]?.url)).toEqual({
      box: BOX,
      id: 'v:dev_lamp.on',
      key: KEY,
      to: 'off',
    });
    expect(parseHomeWidgetTap(`whombat://homebox/${BOX}`)).toBeNull();
    expect(parseHomeWidgetTap(`whombat://homebox/${BOX}?widget=lights`)).toBeNull();
    expect(parseHomeWidgetTap(`whombat://homebox/${BOX}?widget=lights&key=short`)).toBeNull();
    expect(parseHomeWidgetTap(`https://example.com/homebox/${BOX}?widget=lights&key=${KEY}`)).toBeNull();
  });

  it('does only what the saved snapshot says, with its key, box and target state', () => {
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY, to: 'off' })).toBe(s.tiles[0]);
    // Stale tile whose rendered target state no longer matches the saved snapshot opens Home instead of toggling opposite.
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY, to: 'on' })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'lights', key: KEY })).toBe(s.lightsOff);
    expect(homeWidgetTapOf(s, { box: BOX, id: 'lights', key: 'x'.repeat(43) })).toBeNull();
    expect(homeWidgetTapOf(s, { box: 'box_other', id: 'lights', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_heat.setpoint', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_unknown.on', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(null, { box: BOX, id: 'lights', key: KEY })).toBeNull();
  });

  it('becomes the Home API call, with its request', () => {
    expect(homeWidgetCall({ call: 'lights.off' }, 'req_00000001')).toEqual({
      call: 'lights.off',
      input: { where: { home: true }, request: 'req_00000001' },
    });
    expect(homeWidgetCall({ call: 'scenes.apply', scene: 'scn_evening' }, 'req_00000001')).toEqual({
      call: 'scenes.apply',
      input: { scene: 'scn_evening', request: 'req_00000001' },
    });
    expect(
      homeWidgetCall(
        { call: 'control', device: 'dev_lamp', control: 'on', value: false, to: 'off' },
        'req_00000001',
      ),
    ).toEqual({
      call: 'control',
      input: { device: 'dev_lamp', control: 'on', value: false, request: 'req_00000001' },
    });
  });

  it('says how it went, naming what it switched', () => {
    const lamp = s.tiles[0];
    if (!lamp) throw new Error('no tile');
    expect(homeWidgetDoneText(lamp, null)).toContain('Kitchen lamp');
    expect(homeWidgetDoneText(s.lightsOff, { failed: [] })).not.toContain('2');
    expect(homeWidgetDoneText(s.lightsOff, { failed: [{}, {}] })).toContain('2');
  });
});

describe('live readings', () => {
  it('patch the favourite they are about, and leave the rest alone', () => {
    const rows = [light(true), heating];
    const next = homeWidgetWithValues(rows, [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }]);
    expect(next).not.toBe(rows);
    expect(next[0]).toMatchObject({ reading: { kind: 'on', on: false } });
    expect(next[1]).toBe(rows[1]);
    expect(homeWidgetWithValues(rows, [{ value: 'dev_lamp.on', reading: { kind: 'on', on: true } }])).toBe(
      rows,
    );
    expect(homeWidgetWithValues(rows, [{ value: 'dev_other.on', reading: null }])).toBe(rows);
  });
});

it('makes a fresh key a link accepts', () => {
  const a = newHomeWidgetKey();
  expect(a).not.toBe(newHomeWidgetKey());
  expect(parseHomeWidgetTap(homeWidgetTapUrl(BOX, 'lights', a))?.key).toBe(a);
});
