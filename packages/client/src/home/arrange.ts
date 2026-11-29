/**
 * Arranging the Overview (Whombat docs/decisions/archive/overview-arranged.md): the tiles in their arranged order with what each
 * shows and its size, the four figures at the top, the pinned charts' widths, the edits Arrange makes to them, the
 * desk-screen widgets `overview.views` reads for them, and the words. Pure; the web and the phone arrange the same.
 */
import {
  OVERVIEW_THING_RE,
  type OverviewLayout,
  type OverviewLayoutPin,
  type OverviewLayoutTile,
  type OverviewLayoutTop,
  type OverviewShow,
  type OverviewTileSize,
  overviewShowId,
} from '@whombat/core';
import { clientTranslator, EN } from '../i18n/catalog';
import type { HomeThingRow } from './sections';

/* Words ----------------------------------------------------------------------------------------------------------- */

export const ARRANGE_WORDS = {
  shows: EN['arrange.shows'],
  reading: EN['arrange.reading'],
  couldntRead: EN['arrange.couldntRead'],
  sizes: { s: EN['arrange.sizes.s'], w: EN['arrange.sizes.w'], l: EN['arrange.sizes.l'] } satisfies Record<
    OverviewTileSize,
    string
  >,
} as const;

export function arrangeWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return ARRANGE_WORDS;
  return {
    shows: tr.t('arrange.shows'),
    reading: tr.t('arrange.reading'),
    couldntRead: tr.t('arrange.couldntRead'),
    sizes: {
      s: tr.t('arrange.sizes.s'),
      w: tr.t('arrange.sizes.w'),
      l: tr.t('arrange.sizes.l'),
    },
  };
}

/* The starting layout and the arranged order ---------------------------------------------------------------------- */

/** The figures at the top of an Overview nobody arranged. */
export const OVERVIEW_STARTING_TOP: readonly OverviewLayoutTop[] = [
  { own: 'servers' },
  { own: 'connections' },
  { own: 'needsYou' },
  { own: 'doneToday' },
];

/** Whether a thing of Home can be a tile (a connection, a device or an account; servers have their own section). */
export const isTileThing = (id: string) => OVERVIEW_THING_RE.test(id);

export interface ArrangedTile<T> {
  tile: OverviewLayoutTile;
  item: T;
}

/**
 * The tiles in their arranged order and the removed ones (for *Add to Overview*). Without a layout every thing is a small
 * tile with its figures, in the order it came (Overview's, worst first); a thing connected after the layout was saved is
 * a small one at the end. A layout's entry for a thing that is gone is left out.
 */
export function arrangeTiles<T extends { row: Pick<HomeThingRow, 'id'> }>(
  layout: OverviewLayout | null | undefined,
  items: readonly T[],
): { shown: ArrangedTile<T>[]; removed: ArrangedTile<T>[] } {
  const own = items.filter((i) => isTileThing(i.row.id));
  if (!layout)
    return { shown: own.map((item) => ({ tile: { thing: item.row.id, size: 's' }, item })), removed: [] };
  const byId = new Map(own.map((i) => [i.row.id, i]));
  const shown: ArrangedTile<T>[] = [];
  const removed: ArrangedTile<T>[] = [];
  const placed = new Set<string>();
  for (const tile of layout.tiles) {
    const item = byId.get(tile.thing);
    if (!item || placed.has(tile.thing)) continue;
    placed.add(tile.thing);
    (tile.hidden ? removed : shown).push({ tile, item });
  }
  for (const item of own)
    if (!placed.has(item.row.id)) shown.push({ tile: { thing: item.row.id, size: 's' }, item });
  return { shown, removed };
}

/**
 * The whole layout as the page shows it now — every tile written down in its place — which an edit changes and
 * `overview.arrange` saves.
 */
export function layoutNow(
  layout: OverviewLayout | null | undefined,
  things: readonly Pick<HomeThingRow, 'id'>[],
): OverviewLayout {
  const { shown, removed } = arrangeTiles(
    layout,
    things.map((row) => ({ row })),
  );
  return {
    tiles: [...shown, ...removed].map((x) => x.tile),
    top: layout?.top?.length ? [...layout.top] : [...OVERVIEW_STARTING_TOP],
    pins: { ...(layout?.pins ?? {}) },
  };
}

/** One of the four figures at the top. */
export function setTopFigure(layout: OverviewLayout, index: number, top: OverviewLayoutTop): OverviewLayout {
  const next = [...layout.top];
  while (next.length <= index) next.push(OVERVIEW_STARTING_TOP[next.length] ?? { own: 'servers' });
  next[index] = top;
  return { ...layout, top: next.slice(0, 4) };
}

/** A pinned chart's width, or whether it is removed from the Overview. */
export function setPin(layout: OverviewLayout, id: string, patch: OverviewLayoutPin): OverviewLayout {
  const was = layout.pins[id] ?? {};
  const merged: OverviewLayoutPin = { ...was, ...patch };
  if (patch.hidden === undefined && 'hidden' in patch) delete merged.hidden;
  const pins = { ...layout.pins, [id]: merged };
  if (!merged.size && !merged.hidden) delete pins[id];
  return { ...layout, pins };
}

/** The pinned charts in their order, those removed from the Overview apart. */
export function arrangePins<T extends { id: string }>(
  layout: OverviewLayout | null | undefined,
  pins: readonly T[],
): { shown: (T & { size: 'half' | 'full' })[]; removed: T[] } {
  const shown: (T & { size: 'half' | 'full' })[] = [];
  const removed: T[] = [];
  for (const p of pins) {
    const own = layout?.pins?.[p.id];
    if (own?.hidden) removed.push(p);
    else shown.push({ ...p, size: own?.size ?? 'half' });
  }
  return { shown, removed };
}

/* The widgets `overview.views` reads ------------------------------------------------------------------------------ */

/** The widget id of what a tile or figure shows: the same thing, panel and span read once for both. */
export const showId = overviewShowId;

/** What to read for the tiles shown and the thing figures at the top, each once (`overview.views`' `show`). */
export function overviewShows(
  tiles: readonly OverviewLayoutTile[],
  top: readonly OverviewLayoutTop[],
): (OverviewShow & { thing: string })[] {
  const out = new Map<string, OverviewShow & { thing: string }>();
  const add = (x: OverviewShow & { thing: string }) => {
    const id = showId(x);
    if (!out.has(id) && isTileThing(x.thing))
      out.set(id, {
        thing: x.thing,
        ...(x.panel ? { panel: x.panel } : {}),
        ...(x.range ? { range: x.range } : {}),
      });
  };
  for (const t of tiles) if (!t.hidden) add(t);
  for (const f of top) if ('thing' in f) add(f);
  return [...out.values()];
}
