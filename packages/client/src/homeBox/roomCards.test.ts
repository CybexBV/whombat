import { describe, expect, it } from 'vitest';
import { upgradeFakeHomeToControl } from './fakeControl';
import { buildRoomPage, createFakeHomeState } from './fakeHome';
import type { DeviceRow, RoomPage } from './index';
import { homeRoomArrange, homeRoomOrder, homeRoomSorted } from './roomCards';
import { homeRoomPageView } from './views';

const now = new Date('2026-12-12T14:32:00+01:00');
const en = { locale: 'en-GB', now };
const ctx = { switching: true, paused: false, reachable: true };
function kitchen() {
  const home = createFakeHomeState(() => now);
  upgradeFakeHomeToControl(home, 'Mara');
  const page = buildRoomPage(home, 'kitchen');
  if ('code' in page) throw new Error(page.code);
  return page;
}

function device(page: RoomPage, kind: DeviceRow['kind']) {
  const row = page.groups.flatMap((g) => g.devices).find((d) => d.kind === kind);
  if (!row?.main) throw new Error(kind);
  return { row, main: row.main };
}

describe('room cards', () => {
  it('shows every device once, puts the active thermostat and blind first, and keeps valves separate', () => {
    const page = kitchen();
    const { cards } = homeRoomPageView(page, en, ctx);
    expect(cards.map((c) => c.kind).slice(0, 3)).toEqual(['thermostat', 'blinds', 'lights']);
    expect(cards.flatMap((c) => c.rows.map((r) => r.id)).sort()).toEqual(
      page.groups.flatMap((g) => g.devices.map((d) => d.id)).sort(),
    );
    expect(cards.find((c) => c.kind === 'climate')?.rows.map((r) => r.kind)).toEqual(['valve']);
    const dial = cards[0]?.rows[0]?.dial;
    expect(dial).toMatchObject({
      temperature: '21.8',
      min: '5°',
      max: '30°',
      target: 0.66,
      heating: 'Heating · 12 %',
    });
    expect(dial?.current).toBeCloseTo((21.8 - 5) / 25);
    expect(homeRoomPageView(page, { locale: 'nl-NL' }, ctx).cards[0]?.rows[0]?.dial?.temperature).toBe(
      '21,8',
    );
  });
  it('keeps the measured value during a request, avoids the wrong zone and never infers heating from the target', () => {
    const page = kitchen();
    const { row, main } = device(page, 'climate');
    const target = row.more.find((v) => v.id.endsWith('.set-to'));
    if (!target) throw new Error('missing target');
    row.more = [{ ...target, id: `${target.id}-2` }, target];
    main.reading = { kind: 'number', value: 3.1, unit: '°C' };
    target.lastSet = {
      request: 'tap-test-18',
      by: { who: 'person', name: 'Mara' },
      at: now.toISOString(),
      state: 'waiting',
      wanted: { kind: 'number', value: 23, unit: '°C' },
    };
    const card = () => homeRoomPageView(page, en, ctx).cards[0]?.rows[0];
    expect(card()?.dial).toMatchObject({ temperature: '3.1', current: 0, target: 0.66, heating: null });
    expect(card()?.controls?.slot).toMatchObject({ kind: 'stepper', target: { value: target.id }, want: 23 });
    row.more = [{ ...target, id: `${target.id}-2` }];
    expect(card()?.controls?.slot).toBeFalsy();
    row.more = [target];
    target.reading = null;
    expect(card()?.dial?.target).toBeNull();
    expect(card()?.controls?.slot).toBeFalsy();
    expect(card()?.controls?.line?.busy).toBe(true);
    main.reading = null;
    expect(card()?.dial).toBeNull();
  });
  it('offers an explicit new target when the thermostat has never reported one', () => {
    const page = kitchen();
    const { row } = device(page, 'climate');
    const target = row.more.find((v) => v.id.endsWith('.set-to'));
    if (!target) throw new Error('missing target');
    target.reading = null;
    const dial = (c = ctx) => homeRoomPageView(page, en, c).cards[0]?.rows[0]?.dial;
    expect(dial()?.target).toBeNull();
    expect(dial()?.draft).toMatchObject({ initial: 22, disabled: false, target: { value: target.id } });
    expect(dial({ ...ctx, paused: true })?.draft?.disabled).toBe(true);
    expect(dial({ ...ctx, reachable: false })?.draft?.disabled).toBe(true);
    expect(dial({ ...ctx, switching: false })?.draft).toBeUndefined();
    target.writable = false;
    expect(dial()?.draft).toBeUndefined();
  });

  it('uses the actual blind position and only offers supported directions and Stop on its own channel', () => {
    const page = kitchen();
    const { row, main } = device(page, 'blind');
    const [move] = row.more;
    if (!move) throw new Error('missing move');
    main.reading = { kind: 'number', value: 38, unit: '%' };
    row.more = [{ ...move, id: `${move.id}-2` }, move];
    const blind = (c = ctx) =>
      homeRoomPageView(page, en, c).cards.find((card) => card.kind === 'blinds')?.rows[0];
    expect(blind()?.blind).toMatchObject({ closed: 38, open: { value: 0 }, close: { value: 100 } });
    expect(blind()?.controls?.stop?.target.value).toBe(move.id);
    main.writable = false;
    expect(blind()?.blind?.close).toMatchObject({ target: { value: move.id }, value: 'down' });
    expect(blind({ ...ctx, paused: true })?.blind?.close?.disabled).toBe(true);
    expect(blind({ ...ctx, reachable: false })?.controls?.stop?.disabled).toBe(true);
    expect(blind({ ...ctx, switching: false })?.blind).toEqual({ closed: 38, open: null, close: null });
    main.reading = null;
    row.more = row.more.slice(0, 1);
    expect(blind()?.blind).toEqual({ closed: null, open: null, close: null });
    expect(blind()?.controls).toBeNull();
  });
  it('only names a complete set of lights and honours read-only, paused and offline states', () => {
    const page = kitchen();
    const status = (c = ctx) =>
      homeRoomPageView(page, en, c).cards.find((card) => card.kind === 'lights')?.lights;
    expect(status()?.names).toHaveLength(page.tiles.lights?.on ?? -1);
    expect(status()?.allOff).toBe('enabled');
    expect(status({ ...ctx, switching: false })?.allOff).toBe('hidden');
    expect(status({ ...ctx, paused: true })?.allOff).toBe('disabled');
    expect(status({ ...ctx, reachable: false })?.allOff).toBe('disabled');
    device(page, 'light').main.reading = null;
    expect(status()?.names).toEqual([]);
    page.groups.find((g) => g.group === 'lights')?.devices.pop();
    expect(status()?.names).toEqual([]);
  });
  it('keeps meter history attached to the measured device and humidity visible alongside presence', () => {
    const page = kitchen();
    const cards = homeRoomPageView(page, en, ctx).cards;
    expect(cards.flatMap((c) => c.rows).find((r) => r.kind === 'power')?.meter).toBe(
      device(page, 'power').main.id,
    );
    expect(cards.find((c) => c.kind === 'readings')?.readings).toContainEqual({
      label: 'Humidity',
      value: `${page.tiles.humidity} %`,
    });
  });
  it('keeps readings in a room with no controls and draws no empty sections', () => {
    const page = kitchen();
    page.groups = [];
    page.tiles = { lights: null, power: null, humidity: 43, temperature: null };
    page.room.name = 'Slaapkamer';
    const v = homeRoomPageView(page, en);
    expect(v.art).toBe('bedroom');
    expect(v.cards).toMatchObject([{ kind: 'readings', readings: [{ value: '43 %' }] }]);
    page.tiles.humidity = null;
    expect(homeRoomPageView(page, en).cards).toEqual([]);
  });
  it('recovers the order, pins first and moves past only visible cards without losing hidden kinds', () => {
    const cards = homeRoomPageView(kitchen(), en, ctx).cards.filter(
      (c) => c.kind === 'thermostat' || c.kind === 'lights',
    );
    const initial = homeRoomOrder(null);
    expect(homeRoomOrder('{')).toEqual(initial);
    const pinned = homeRoomOrder('["lights","lights","unknown",1]');
    expect(pinned).toEqual(homeRoomArrange(initial, 'lights', 'pin', cards));
    const order = homeRoomArrange(initial, 'lights', 'up', cards);
    expect(homeRoomSorted(cards, order).map((c) => c.kind)).toEqual(['lights', 'thermostat']);
    expect(order.indexOf('blinds')).toBe(initial.indexOf('blinds'));
    expect(homeRoomArrange(order, 'lights', 'down', cards)).toEqual(initial);
    expect(homeRoomArrange(order, 'lights', 'up', cards)).toEqual(order);
  });
});
