/**
 * What an older app can't read (docs/decisions/desk-display.md, weather-news.md): an app parses a screen's
 * layout, its views and *Add a widget* with the contract it was built with, and refuses a whole answer with a widget type
 * or a view it doesn't know. So its answers leave those out — its editor shows such a widget empty, or not at all, until
 * the app is updated — and a newer app gets everything.
 *
 * - An app at session protocol minor 1 of major 4 had no `photo` or `board` views and no `account:` refs; every app of
 *   major 5 reads them.
 * - An app below `WEATHER_NEWS_MINOR` has no `weather` or `news` widgets and no `weather` view. Its layouts come without
 *   them, and when it saves a layout the widgets it couldn't see are put back where they were (`withHiddenWidgets`).
 * - An app below `SOFTWARE_PAGE_MINOR` has no `software` widget and no `flows` view, the same way.
 * - An app below minor 78 can't parse a `house:` ref, the same way. Whombat House is gone, but a layout saved during its
 *   Beta may still hold one: such an app never sees it, and its save keeps it.
 * - An app below `HOME_SCREENS_MINOR` can't parse a paired Home box's widgets (`homebox:` refs, the `homebox` view), the
 *   same way: its editor doesn't list them and its save keeps them.
 */
import type {
  DeskCatalogGroup,
  DeskGrid,
  DeskLayout,
  DeskScreenDetail,
  DeskWidget,
  DeskWidgetView,
} from '@whombat/core';
import { DESK_PAGE_WIDGETS_MAX, parseDeskShapeKey } from '@whombat/core';
import { HOME_SCREENS_MINOR, SOFTWARE_PAGE_MINOR, WEATHER_NEWS_MINOR } from '@whombat/protocol/session';

const NEW_VIEWS: ReadonlySet<string> = new Set(['photo', 'board']);
/** The widget types and views an app below `WEATHER_NEWS_MINOR` doesn't know. */
const WEATHER_NEWS_TYPES: ReadonlySet<string> = new Set(['weather', 'news']);
const WEATHER_NEWS_VIEWS: ReadonlySet<string> = new Set(['weather']);
/** The widget types and views an app below `SOFTWARE_PAGE_MINOR` doesn't know. */
const SOFTWARE_TYPES: ReadonlySet<string> = new Set(['software']);
const SOFTWARE_VIEWS: ReadonlySet<string> = new Set(['flows']);
/** The first session minor whose apps parse a `house:` ref (the minor Whombat House's own widgets came with). */
const HOUSE_REF_MINOR = 78;

/** The widget types, views and kinds of ref an app at `minor` doesn't know. */
function unknownTo(minor: number | undefined): { types: Set<string>; views: Set<string>; refs: Set<string> } {
  const types = new Set<string>();
  const views = new Set<string>();
  const refs = new Set<string>();
  if (!readsHouseRefs(minor)) refs.add('house');
  if (!readsWeatherNews(minor)) {
    for (const t of WEATHER_NEWS_TYPES) types.add(t);
    for (const v of WEATHER_NEWS_VIEWS) views.add(v);
  }
  if (!readsSoftware(minor)) {
    for (const t of SOFTWARE_TYPES) types.add(t);
    for (const v of SOFTWARE_VIEWS) views.add(v);
  }
  if (!readsHomeWidgets(minor)) {
    refs.add('homebox');
    views.add('homebox');
  }
  return { types, views, refs };
}

/** The kind of a widget's ref (`connection` of `connection:con_…`); empty without one. */
const refKind = (ref: string | undefined) => (ref ? ref.slice(0, ref.indexOf(':')) : '');

/** Whether an app that doesn't know `unknown` can't read a widget: its type or the kind of its ref. */
const unreadable = (
  w: Pick<DeskWidget, 'type' | 'ref'>,
  unknown: { types: Set<string>; refs: Set<string> },
) => unknown.types.has(w.type) || unknown.refs.has(refKind(w.ref));

/**
 * Whether a session at `minor` reads them; outside a session (`undefined`), it does. Every app of session major 5
 * (contracts 4.0) reads them, whatever its minor: the minor counts again from 0 within the new major.
 */
export const readsNewWidgets = (_minor: number | undefined) => true;

/** Whether a session at `minor` reads the `weather` and `news` widgets; outside a session (`undefined`), it does. */
export const readsWeatherNews = (minor: number | undefined) =>
  minor === undefined || minor >= WEATHER_NEWS_MINOR;

/** Whether a session at `minor` reads the `software` widget and its `flows` view; outside a session (`undefined`), it does. */
export const readsSoftware = (minor: number | undefined) =>
  minor === undefined || minor >= SOFTWARE_PAGE_MINOR;

/** Whether a session at `minor` parses a `house:` ref; outside a session (`undefined`), it does. */
export const readsHouseRefs = (minor: number | undefined) => minor === undefined || minor >= HOUSE_REF_MINOR;

/** Whether a session at `minor` reads a Home box's widgets; outside a session (`undefined`), it does. */
export const readsHomeWidgets = (minor: number | undefined) =>
  minor === undefined || minor >= HOME_SCREENS_MINOR;

/** Whether a session at `minor` reads every widget type, view and ref there is. */
const readsAll = (minor: number | undefined) =>
  readsWeatherNews(minor) && readsSoftware(minor) && readsHouseRefs(minor) && readsHomeWidgets(minor);

/** A screen's views as an app at `minor` reads them. */
export function viewsFor<V extends Pick<DeskWidgetView, 'kind'>>(
  views: readonly V[],
  minor: number | undefined,
): V[] {
  const unknown = unknownTo(minor).views;
  return views.filter((v) => (readsNewWidgets(minor) || !NEW_VIEWS.has(v.kind)) && !unknown.has(v.kind));
}

/** *Add a widget* as an app at `minor` reads it: nothing it can't draw or name. */
export function catalogFor(
  groups: readonly DeskCatalogGroup[],
  minor: number | undefined,
): DeskCatalogGroup[] {
  let out = [...groups];
  if (!readsNewWidgets(minor))
    out = out
      .filter((g) => !g.key.startsWith('account:') && !g.thing?.startsWith('account:'))
      .map((g) => ({ ...g, items: g.items.filter((i) => !i.view || !NEW_VIEWS.has(i.view)) }));
  if (!readsAll(minor)) {
    const unknown = unknownTo(minor);
    out = out
      .filter(
        (g) => !unknown.refs.has(refKind(g.thing)) && !(g.key === 'homebox' && !readsHomeWidgets(minor)),
      )
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => !unreadable(i, unknown) && (!i.view || !unknown.views.has(i.view))),
      }));
  }
  return out;
}

/** A layout without the widgets an app at `minor` doesn't know. */
export function layoutFor(layout: DeskLayout, minor: number | undefined): DeskLayout {
  if (readsAll(minor)) return layout;
  const unknown = unknownTo(minor);
  return {
    ...layout,
    pages: layout.pages.map((p) => ({
      ...p,
      layouts: Object.fromEntries(
        Object.entries(p.layouts).map(([shape, widgets]) => [
          shape,
          widgets.filter((w) => !unreadable(w, unknown)),
        ]),
      ),
    })),
  };
}

/** A screen as an app at `minor` reads it. */
export function screenDetailFor(detail: DeskScreenDetail, minor: number | undefined): DeskScreenDetail {
  return readsAll(minor) ? detail : { ...detail, layout: layoutFor(detail.layout, minor) };
}

/**
 * A screen elsewhere's grid as an app at `minor` reads it: its layout without the widgets it doesn't know, and their views
 * left out (a moment's widget, which isn't on a page, keeps its own).
 */
export function gridFor(grid: DeskGrid, minor: number | undefined): DeskGrid {
  if (readsAll(minor)) return grid;
  const unknown = unknownTo(minor);
  const hidden = new Set(
    grid.layout.pages.flatMap((p) =>
      Object.values(p.layouts)
        .flat()
        .filter((w) => unreadable(w, unknown))
        .map((w) => w.id),
    ),
  );
  return {
    ...grid,
    layout: layoutFor(grid.layout, minor),
    views: viewsFor(grid.views, minor).filter((v) => !hidden.has(v.id)),
  };
}

const overlaps = (a: DeskWidget, b: DeskWidget) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * A layout an app at `minor` saves, with the widgets it couldn't see (`stored`'s weather, news, Software, `house:` refs) put back: on the same
 * page and shape, at the same place and size, while that place is free, inside the shape and the page has room. One
 * whose page or shape the app removed, or whose place it filled, is left out.
 */
export function withHiddenWidgets(
  saved: DeskLayout,
  stored: DeskLayout,
  minor: number | undefined,
): DeskLayout {
  if (readsAll(minor)) return saved;
  const unknown = unknownTo(minor);
  const storedPages = new Map(stored.pages.map((p) => [p.id, p]));
  return {
    ...saved,
    pages: saved.pages.map((page) => {
      const before = storedPages.get(page.id);
      if (!before) return page;
      const layouts = Object.fromEntries(
        Object.entries(page.layouts).map(([shape, widgets]) => {
          const hidden = (before.layouts[shape] ?? []).filter((w) => unreadable(w, unknown));
          const size = parseDeskShapeKey(shape);
          const out = [...widgets];
          for (const w of hidden) {
            if (out.length >= DESK_PAGE_WIDGETS_MAX || !size) break;
            const inside = w.x + w.w <= size.cols && w.y + w.h <= size.rows;
            if (!inside || out.some((o) => o.id === w.id || overlaps(o, w))) continue;
            out.push(w);
          }
          return [shape, out];
        }),
      );
      return { ...page, layouts };
    }),
  };
}
