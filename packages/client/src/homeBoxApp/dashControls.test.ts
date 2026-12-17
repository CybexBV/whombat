import { describe, expect, it } from 'vitest';
import {
  type DashControlsValue,
  type DashControlsView,
  type DashTileWidget,
  dashAlertsActive,
  dashAlertsView,
  dashAlertsWidget,
  dashControlsWords,
  dashPowerActive,
  dashPowerFilterStart,
  dashPowerFilterWidget,
  dashPowerView,
  dashPowerWatts,
  dashTileOn,
  dashTileView,
  dashTileWidget,
} from './dashControls';

const W = dashControlsWords('en');
const NOW = new Date('2026-12-17T18:00:00Z');
const tile = (w: Record<string, unknown>) =>
  dashTileWidget({ kind: 'tile', ...w } as { kind: string }) as DashTileWidget;
const o = { locale: 'en', timeZone: 'UTC', now: NOW };
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

function value(id: string, extra: Partial<DashControlsValue>): DashControlsValue {
  return {
    value: id,
    deviceName: id.split('.')[0] as string,
    name: 'state',
    deviceKind: 'sensor',
    room: null,
    reading: null,
    control: null,
    ...extra,
  };
}

function view(...values: DashControlsValue[]): DashControlsView {
  return { values, rooms: [{ room: 'kitchen', name: 'Kitchen' }] };
}

describe('a tile', () => {
  const lamp = value('lamp.on', {
    deviceName: 'Floor lamp',
    deviceKind: 'light',
    room: 'kitchen',
    reading: { kind: 'on', on: true },
    control: { word: 'on', range: { kind: 'on' } },
  });

  it('switches the device the other way and says its state and room', () => {
    const t = dashTileView(tile({ value: 'lamp.on' }), view(lamp), o);
    expect(t).toMatchObject({ title: 'Floor lamp', on: true, icon: 'bulb', tone: 'amber', tap: 'control' });
    expect(t.line).toBe('On · Kitchen');
    expect(t.send).toMatchObject({ value: false, action: 'turnOff', ask: null });
    expect(t.send?.target).toEqual({ device: 'lamp', control: 'on', value: 'lamp.on' });
  });

  it('keeps the person’s label, icon, colour and tap', () => {
    const widget = tile({ value: 'lamp.on', title: 'Reading', icon: 'sofa', tone: 'rose', tap: 'details' });
    const t = dashTileView(widget as never, view(lamp), o);
    expect(t).toMatchObject({ title: 'Reading', icon: 'sofa', tone: 'rose', tap: 'details' });
  });

  it('avoids acting on a stale switch or treating a temperature as an on/off control', () => {
    expect(dashTileView(tile({ value: 'lamp.on' }), view({ ...lamp, fresh: false }), o).send).toBeNull();
    const heat = value('heat.target', {
      reading: { kind: 'number', value: 21, unit: '°C' },
      control: { word: 'target', range: { kind: 'number', min: 10, max: 30, step: 1, unit: '°C' } },
    });
    expect(dashTileView(tile({ value: 'heat.target' }), view(heat), o).send).toBeNull();
  });

  it('opens and closes a blind by how far closed it is', () => {
    const blind = value('blind.closed', {
      deviceKind: 'blind',
      reading: { kind: 'number', value: 100, unit: '%' },
      control: { word: 'closed', range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } },
    });
    const t = dashTileView(tile({ value: 'blind.closed' }), view(blind), o);
    expect(t).toMatchObject({ on: false, status: 'Closed', glyph: 'open' });
    expect(t.send).toMatchObject({ value: 0, action: 'open', ask: null });
  });

  it('asks before it unlocks a lock', () => {
    const lock = value('door.lock', {
      deviceName: 'Front door',
      reading: { kind: 'state', state: 'locked' },
      control: { word: 'lock', range: { kind: 'state', states: ['locked', 'unlocked'] } },
    });
    const t = dashTileView(tile({ value: 'door.lock' }), view(lock), o);
    expect(t.send).toMatchObject({ value: 'unlocked', action: 'unlock' });
    expect(t.send?.ask).toContain('Front door');
  });

  it('offers no switch when the state is unknown, out of date or only read', () => {
    const unread = { ...lamp, reading: null };
    expect(dashTileView(tile({ value: 'lamp.on' }), view(unread), o)).toMatchObject({
      send: null,
      tap: 'details',
      state: 'unknown',
    });
    const readOnly = { ...lamp, control: null };
    expect(dashTileView(tile({ value: 'lamp.on' }), view(readOnly), o).note).toBe(W.tile.readOnly);
    const gone = dashTileView(tile({ value: 'gone.on' }), view(lamp), o);
    expect(gone).toMatchObject({ state: 'missing', send: null });
  });

  it('answers Show when only from a current reading', () => {
    expect(dashTileOn({ kind: 'tile', value: 'lamp.on' } as never, view(lamp))).toBe(true);
    expect(
      dashTileOn({ kind: 'tile', value: 'lamp.on' } as never, view({ ...lamp, fresh: false })),
    ).toBeNull();
    expect(dashTileOn({ kind: 'tile', value: 'gone.on' } as never, view(lamp))).toBeNull();
  });
});

describe('Smart alerts', () => {
  const widget = {
    kind: 'alerts',
    contacts: ['window.open'],
    humidity: 'bath.humidity',
    limit: 65,
    minutes: 5,
  };
  const window = (open: boolean, extra: Partial<DashControlsValue> = {}) =>
    value('window.open', { deviceName: 'Kitchen window', reading: { kind: 'open', open }, ...extra });
  const humidity = (n: number) =>
    value('bath.humidity', {
      deviceName: 'Bathroom sensor',
      reading: { kind: 'number', value: n, unit: '%' },
    });

  it('alerts for a window open too long and humidity above the limit', () => {
    const v = view(window(true, { changed: ago(7) }), humidity(72));
    const a = dashAlertsView(dashAlertsWidget(widget as never) as never, v, o);
    expect(a.active).toBe(2);
    expect(a.rows.map((r) => r.kind)).toEqual(['contact', 'humidity']);
    expect(a.rows[0]?.line).toContain('17:53');
    expect(a.foot).toContain('2 rules');
    expect(dashAlertsActive(widget as never, v, o)).toBe(true);
  });

  it('is all clear only when every sensor answered', () => {
    const v = view(window(false), humidity(50));
    expect(dashAlertsView(dashAlertsWidget(widget as never) as never, v, o).empty).toBe(W.alerts.allClear);
    expect(dashAlertsActive(widget as never, v, o)).toBe(false);
  });

  it('never calls unknown data clear', () => {
    for (const v of [
      view(window(true), humidity(50)), // open since nobody knows when
      view(window(false, { fresh: false, observed: ago(90) }), humidity(50)),
      view(humidity(50)), // the window is gone
      view(window(false), value('bath.humidity', {})),
    ]) {
      const a = dashAlertsView(dashAlertsWidget(widget as never) as never, v, o);
      expect(a.empty).toBeNull();
      expect(a.unknown).toBe(1);
      expect(dashAlertsActive(widget as never, v, o)).toBeNull();
    }
  });

  it('waits for the minutes before a window counts', () => {
    const v = view(window(true, { changed: ago(2) }), humidity(50));
    expect(dashAlertsActive(widget as never, v, o)).toBe(false);
  });
});

describe('Using power', () => {
  const plug = (id: string, watts: number | null, room: string | null) =>
    value(id, {
      deviceName: id,
      deviceKind: 'power',
      room,
      reading: watts === null ? null : { kind: 'number', value: watts, unit: 'W' },
    });
  const v = view(plug('oven', 1240, 'kitchen'), plug('fridge', 74, 'kitchen'), plug('washer', 460, null));
  const widget = { kind: 'power_filter', values: ['oven', 'fridge', 'washer'], watts: 100, room: 'kitchen' };
  const p = dashPowerFilterWidget(widget as never);

  it('shows the devices above the limit in its room, most first, and the viewer may filter otherwise', () => {
    if (!p) throw new Error('no widget');
    const above = dashPowerView(p, v, dashPowerFilterStart(p), o);
    expect(above.rows.map((r) => r.key)).toEqual(['oven']);
    expect(above.chip).toBe('Above 100 W');
    expect(above.foot).toBe('1 of 3 devices · 1.24 kW shown');
    const all = dashPowerView(p, v, { mode: 'all', watts: 100 }, o);
    expect(all.rows.map((r) => r.key)).toEqual(['oven', 'washer', 'fridge']);
    expect(all.rows[1]?.fill).toBeCloseTo(37.1, 1);
    expect(dashPowerView(p, v, { mode: 'room', watts: 100 }, o).chip).toBe('Kitchen');
  });

  it('answers Show when, and an unread device is never under the limit', () => {
    expect(dashPowerActive(widget as never, v)).toBe(true);
    const quiet = view(
      plug('oven', 20, 'kitchen'),
      plug('fridge', null, 'kitchen'),
      plug('washer', 460, null),
    );
    expect(dashPowerActive(widget as never, quiet)).toBeNull();
    const calm = view(plug('oven', 20, 'kitchen'), plug('fridge', 70, 'kitchen'), plug('washer', null, null));
    expect(dashPowerActive(widget as never, calm)).toBe(false);
  });

  it('takes a power limit only as whole watts in range', () => {
    expect(dashPowerWatts('250')).toBe(250);
    expect(dashPowerWatts('-5')).toBeNull();
    expect(dashPowerWatts('lots')).toBeNull();
  });
});
