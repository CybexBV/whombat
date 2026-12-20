import { describe, expect, it } from 'vitest';
import { allSearchScope, allSearchView, askDeviceOf, type BoxSearchRead } from './allSearch';

const whombats = [
  { device: 'work', name: 'Work', accent: null },
  { device: 'shared', name: 'Home', accent: null },
];
const rooms = [{ id: 'kitchen', name: 'Kitchen', floor: 'Ground floor' }];
const homes = [
  { box: 'shared', name: 'Home', rooms },
  { box: 'linden', name: 'Linden Lane', rooms },
];
const reads = new Map<string, BoxSearchRead<string>>([
  ['work', { device: 'work', results: [], things: [], loading: false, failed: true }],
  ['shared', { device: 'shared', results: [], things: ['device'], loading: false, failed: false }],
]);

function search(source: string | null, q: string, locale = 'en') {
  const scope = allSearchScope({ source, whombats, homes, locale });
  const result = allSearchView({
    q,
    order: scope.devices,
    reads,
    keyOf: String,
    homes: scope.homes,
    browseHome: scope.selected?.kind === 'home',
    locale,
  });
  return { scope, result, ask: askDeviceOf(scope.devices, 'work', 'work') };
}

describe('unified search filters', () => {
  it('keeps the home and Whombat separate even when their names and keys coincide', () => {
    const all = search(null, 'device');
    expect(all.result.total).toBe(3);
    expect(all.result.homes.map((r) => r.box)).toEqual(['shared', 'linden']);
    const box = search('whombat:shared', 'device');
    expect(box.scope.devices).toEqual(['shared']);
    expect(box.result.total).toBe(1);
    expect(box.result.failed).toEqual([]);
    expect(box.ask).toBe('shared');
    const home = search('home:shared', 'device');
    expect(home.scope.devices).toEqual([]);
    expect(home.ask).toBeNull();
    expect(home.result.total).toBe(1);
    expect(home.result.homes[0]).toMatchObject({ box: 'shared', page: 'devices' });
    expect(home.result.failed).toEqual([]);
    expect(home.scope.selected?.label).not.toEqual(box.scope.selected?.label);
  });

  it('matches room, floor and home together, keeping a separate key per home', () => {
    const all = search(null, 'KiTcHen  floor');
    expect(new Set(all.result.homes.map((r) => r.key)).size).toBe(2);
    expect(search(null, 'Linden kitchen').result.homes).toMatchObject([{ box: 'linden', room: 'kitchen' }]);
    expect(search(null, 'Linden').result.homes).toMatchObject([{ box: 'linden', page: 'home' }]);
    expect(search('home:linden', 'en').result.homes.map((r) => r.title)).toEqual([
      'Linden Lane',
      'Energy',
      'Kitchen',
    ]);
  });

  it('uses the home name alone when a room has no floor', () => {
    const result = allSearchView({
      q: 'garden',
      order: [],
      reads,
      keyOf: String,
      homes: [{ box: 'linden', name: 'Linden Lane', rooms: [{ id: 'outside', name: 'Garden', floor: '' }] }],
    });
    expect(result.homes).toMatchObject([{ room: 'outside', line: 'Linden Lane' }]);
  });

  it('offers the home’s pages in Dutch before typing and matches their translated names', () => {
    expect(search('home:linden', '', 'nl').result.homes.map((r) => r.page)).toEqual([
      'rooms',
      'energy',
      'devices',
    ]);
    expect(search('home:linden', 'apparaat', 'nl').result.homes).toMatchObject([{ page: 'devices' }]);
    expect(search(null, '', 'nl').result.state).toBe('empty');
  });

  it.each(['whombat:removed', 'home:removed', 'unknown', ''])('never falls back to all from %s', (source) => {
    const { result, scope, ask } = search(source, 'device');
    expect(scope.selected).toBeUndefined();
    expect(scope.devices).toEqual([]);
    expect(result.total).toBe(0);
    expect(ask).toBeNull();
  });
});
