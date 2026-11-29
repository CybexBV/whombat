import type { OverviewLayout } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  arrangePins,
  arrangeTiles,
  layoutNow,
  OVERVIEW_STARTING_TOP,
  overviewShows,
  setPin,
  setTopFigure,
  showId,
} from './arrange';

const row = (id: string) => ({ row: { id } });
const THINGS = ['connection:con_ha', 'connection:con_plex', 'device:dev_heat', 'server:pve-01'];
const items = THINGS.map(row);
const things = THINGS.map((id) => ({ id }));
const ids = (l: OverviewLayout) => l.tiles.map((t) => `${t.thing.split(':')[1]}${t.hidden ? '-' : ''}`);

describe('the arranged order', () => {
  it('starts with every connection and device as a small tile with its figures, servers left out', () => {
    const { shown, removed } = arrangeTiles(null, items);
    expect(shown.map((s) => s.tile)).toEqual([
      { thing: 'connection:con_ha', size: 's' },
      { thing: 'connection:con_plex', size: 's' },
      { thing: 'device:dev_heat', size: 's' },
    ]);
    expect(removed).toEqual([]);
    expect(layoutNow(null, things).top).toEqual(OVERVIEW_STARTING_TOP);
  });

  it('follows the layout, keeps removed ones apart and puts a new connection last', () => {
    const layout: OverviewLayout = {
      tiles: [
        { thing: 'device:dev_heat', size: 'l', panel: 'water' },
        { thing: 'connection:con_ha', size: 's', hidden: true },
        { thing: 'connection:con_gone', size: 'w' },
      ],
      top: [],
      pins: {},
    };
    const { shown, removed } = arrangeTiles(layout, items);
    expect(shown.map((s) => s.tile.thing)).toEqual(['device:dev_heat', 'connection:con_plex']);
    expect(removed.map((s) => s.tile.thing)).toEqual(['connection:con_ha']);
    // A thing that is gone is dropped when the layout is next saved.
    expect(ids(layoutNow(layout, things))).toEqual(['dev_heat', 'con_plex', 'con_ha-']);
  });
});

describe('edits', () => {
  const start = layoutNow(null, things);

  it('sets a figure at the top and a pinned chart’s width', () => {
    const l = setTopFigure(start, 1, { thing: 'connection:con_ha', panel: 'power' });
    expect(l.top[1]).toEqual({ thing: 'connection:con_ha', panel: 'power' });
    expect(l.top).toHaveLength(4);
    const p = setPin(start, 'wdg_a', { size: 'full' });
    expect(arrangePins(p, [{ id: 'wdg_a' }, { id: 'wdg_b' }]).shown.map((x) => x.size)).toEqual([
      'full',
      'half',
    ]);
    const hidden = setPin(p, 'wdg_b', { hidden: true });
    expect(arrangePins(hidden, [{ id: 'wdg_a' }, { id: 'wdg_b' }]).removed).toEqual([{ id: 'wdg_b' }]);
    expect(setPin(hidden, 'wdg_b', { hidden: undefined }).pins.wdg_b).toBeUndefined();
  });
});

describe('what is read', () => {
  it('reads the same thing, panel and span once for a tile and a figure', () => {
    const l = setTopFigure(layoutNow(null, things), 0, { thing: 'connection:con_ha' });
    const shows = overviewShows(l.tiles, l.top);
    expect(shows).toHaveLength(3);
    expect(shows[0]).toEqual({ thing: 'connection:con_ha' });
    expect(showId({ thing: 'connection:con_ha', panel: 'power' })).toMatch(/^w_[a-z0-9]+$/);
  });
});
