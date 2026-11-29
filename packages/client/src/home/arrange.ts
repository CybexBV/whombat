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
  type OverviewOwnFigure,
  type OverviewRange,
  type OverviewShow,
  type OverviewTileSize,
  overviewShowId,
} from '@whombat/core';
import { clientTranslator, EN } from '../i18n/catalog';
import type { HomeThingRow } from './sections';

/* Words ----------------------------------------------------------------------------------------------------------- */

export const ARRANGE_WORDS = {
  arrange: EN['arrange.arrange'],
  done: EN['arrange.done'],
  arrangeLabel: EN['arrange.arrangeLabel'],
  doneLabel: EN['arrange.doneLabel'],
  barTitle: EN['arrange.barTitle'],
  barBody: EN['arrange.barBody'],
  barBodyPhone: EN['arrange.barBodyPhone'],
  same: EN['arrange.same'],
  add: EN['arrange.add'],
  addLine: (removed: number) => (removed ? `${removed} removed` : 'What you remove waits here'),
  addEmpty: EN['arrange.addEmpty'],
  addTiles: EN['arrange.addTiles'],
  addPins: EN['arrange.addPins'],
  changeTile: (name: string) => `Change the ${name} tile`,
  changeFigure: EN['arrange.changeFigure'],
  changePin: (title: string) => `Change ${title}`,
  figureTitle: EN['arrange.figureTitle'],
  figureSub: (n: number) => `Figure ${n} of 4`,
  pinSub: EN['arrange.pinSub'],
  shows: EN['arrange.shows'],
  span: EN['arrange.span'],
  size: EN['arrange.size'],
  width: EN['arrange.width'],
  place: EN['arrange.place'],
  earlier: EN['arrange.earlier'],
  later: EN['arrange.later'],
  remove: EN['arrange.remove'],
  close: EN['arrange.close'],
  own: EN['arrange.own'],
  shownAlready: EN['arrange.shownAlready'],
  reading: EN['arrange.reading'],
  couldntRead: EN['arrange.couldntRead'],
  couldntSave: EN['arrange.couldntSave'],
  mainFigures: EN['arrange.mainFigures'],
  sizes: { s: EN['arrange.sizes.s'], w: EN['arrange.sizes.w'], l: EN['arrange.sizes.l'] } satisfies Record<
    OverviewTileSize,
    string
  >,
  pinSizes: { half: EN['arrange.pinSizes.half'], full: EN['arrange.pinSizes.full'] },
  ranges: {
    '1h': EN['arrange.ranges.1h'],
    '24h': EN['arrange.ranges.24h'],
    '7d': EN['arrange.ranges.7d'],
  } satisfies Record<OverviewRange, string>,
  ownNames: {
    servers: EN['arrange.ownNames.servers'],
    connections: EN['arrange.ownNames.connections'],
    needsYou: EN['arrange.ownNames.needsYou'],
    doneToday: EN['arrange.ownNames.doneToday'],
  } satisfies Record<OverviewOwnFigure, string>,
} as const;

export function arrangeWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return ARRANGE_WORDS;
  return {
    arrange: tr.t('arrange.arrange'),
    done: tr.t('arrange.done'),
    arrangeLabel: tr.t('arrange.arrangeLabel'),
    doneLabel: tr.t('arrange.doneLabel'),
    barTitle: tr.t('arrange.barTitle'),
    barBody: tr.t('arrange.barBody'),
    barBodyPhone: tr.t('arrange.barBodyPhone'),
    same: tr.t('arrange.same'),
    add: tr.t('arrange.add'),
    addLine: (removed: number) =>
      removed ? tr.t('arrange.addLine', { removed }) : tr.t('arrange.addLineEmpty'),
    addEmpty: tr.t('arrange.addEmpty'),
    addTiles: tr.t('arrange.addTiles'),
    addPins: tr.t('arrange.addPins'),
    changeTile: (name: string) => tr.t('arrange.changeTile', { name }),
    changeFigure: tr.t('arrange.changeFigure'),
    changePin: (title: string) => tr.t('arrange.changePin', { title }),
    figureTitle: tr.t('arrange.figureTitle'),
    figureSub: (n: number) => tr.t('arrange.figureSub', { n }),
    pinSub: tr.t('arrange.pinSub'),
    shows: tr.t('arrange.shows'),
    span: tr.t('arrange.span'),
    size: tr.t('arrange.size'),
    width: tr.t('arrange.width'),
    place: tr.t('arrange.place'),
    earlier: tr.t('arrange.earlier'),
    later: tr.t('arrange.later'),
    remove: tr.t('arrange.remove'),
    close: tr.t('arrange.close'),
    own: tr.t('arrange.own'),
    shownAlready: tr.t('arrange.shownAlready'),
    reading: tr.t('arrange.reading'),
    couldntRead: tr.t('arrange.couldntRead'),
    couldntSave: tr.t('arrange.couldntSave'),
    mainFigures: tr.t('arrange.mainFigures'),
    sizes: {
      s: tr.t('arrange.sizes.s'),
      w: tr.t('arrange.sizes.w'),
      l: tr.t('arrange.sizes.l'),
    },
    pinSizes: {
      half: tr.t('arrange.pinSizes.half'),
      full: tr.t('arrange.pinSizes.full'),
    },
    ranges: {
      '1h': tr.t('arrange.ranges.1h'),
      '24h': tr.t('arrange.ranges.24h'),
      '7d': tr.t('arrange.ranges.7d'),
    },
    ownNames: {
      servers: tr.t('arrange.ownNames.servers'),
      connections: tr.t('arrange.ownNames.connections'),
      needsYou: tr.t('arrange.ownNames.needsYou'),
      doneToday: tr.t('arrange.ownNames.doneToday'),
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

/* Figures --------------------------------------------------------------------------------------------------------- */

export type FigureTone = 'ok' | 'warn' | 'bad' | 'off';

/** A figure as a tile's head or one of the four at the top draws it: “1.4” “kW” “Power now”, a line, a small chart. */
export interface FigureFace {
  value: string;
  unit: string | null;
  label: string;
  line: string | null;
  tone: FigureTone | null;
  /** Points for a small chart, oldest first. */
  spark: number[] | null;
  /** A bar of parts (fine, needs a look, wrong, off), for Whombat's own counts. */
  parts: { tone: FigureTone; n: number }[] | null;
}

/* The summary card and Today -------------------------------------------------------------------------------------- */

export const OVERVIEW_PAGE_WORDS = {
  live: EN['overview.page.live'],
  fine: EN['overview.page.fine'],
  read: (ago: string) => `read ${ago}`,
  justNow: EN['overview.page.justNow'],
  minAgo: (n: number) => `${n} min ago`,
  watching: (assistant: string, servers: number, connections: number) =>
    `${assistant} keeps an eye on ${servers} ${servers === 1 ? 'server' : 'servers'} and ${connections} ${connections === 1 ? 'connection' : 'connections'}.`,
  today: EN['overview.page.today'],
  todayLine: (done: number, planned: number) =>
    planned
      ? `${done} ${done === 1 ? 'thing' : 'things'} so far · ${planned} planned`
      : `${done} ${done === 1 ? 'thing' : 'things'} so far`,
  allActivity: EN['overview.page.allActivity'],
  now: EN['overview.page.now'],
  showAll: (n: number) => `Show all ${n}`,
  showFewer: EN['overview.page.showFewer'],
  failed: EN['overview.page.failed'],
  automation: EN['overview.page.automation'],
} as const;

export function overviewPageWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  if (tr.language === 'en') return OVERVIEW_PAGE_WORDS;
  return {
    live: tr.t('overview.page.live'),
    fine: tr.t('overview.page.fine'),
    read: (ago: string) => tr.t('overview.page.read', { ago }),
    justNow: tr.t('overview.page.justNow'),
    minAgo: (n: number) => tr.t('overview.page.minAgo', { n }),
    watching: (assistant: string, servers: number, connections: number) =>
      tr.t('overview.page.watching', {
        assistant,
        servers: tr.tp('overview.page.serverCount', servers),
        connections: tr.tp('overview.page.connectionCount', connections),
      }),
    today: tr.t('overview.page.today'),
    todayLine: (done: number, planned: number) => {
      const soFar = tr.tp('overview.page.todayLine', done);
      return planned ? tr.t('overview.page.todayPlanned', { soFar, planned }) : soFar;
    },
    allActivity: tr.t('overview.page.allActivity'),
    now: tr.t('overview.page.now'),
    showAll: (n: number) => tr.t('overview.page.showAll', { n }),
    showFewer: tr.t('overview.page.showFewer'),
    failed: tr.t('overview.page.failed'),
    automation: tr.t('overview.page.automation'),
  };
}
