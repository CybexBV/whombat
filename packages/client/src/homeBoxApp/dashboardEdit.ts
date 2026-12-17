/**
 * Editing a dashboard (Home API 2.14; docs/design-handoff/home-dashboards/ decision 24): the whole dashboard as a draft
 * the person changes page by page (move, remove, the bar), section by section (move, remove, its title, a new one of a
 * kind) and item by item, saved once with the revision they started from. Pure, so the web and the phone edit alike;
 * a change that would break the contract (an empty section, a link to a removed page, a sixth bar page) never happens.
 * From Home API 2.15 the answer the draft starts from resolves one page, so the names of what other pages show come
 * in as the person opens them (`names`); a Home box below 2.15 keeps a dashboard within 2.14's whole limits. From 2.16
 * a chips section may hold “All off” chips for the whole home, a floor or a room, and a `lights` section up to 96 lights;
 * a Home box below it gets neither.
 */

import type { DeviceRow, Reading } from '@whombat/home-api';
import {
  DASHBOARD_BAR_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX,
  DASHBOARD_PAGE_SECTIONS_MAX,
  DASHBOARD_PAGES_MAX,
  DASHBOARD_WHOLE_PAGES_MAX,
  type Dashboard,
  type DashboardChip,
  type DashboardIcon,
  DashboardInput,
  type DashboardLightsPlace,
  type DashboardPage,
  type DashboardSection,
  type DashboardSectionKind,
  type DashboardsSaveInput,
  type DashboardView,
  dashboardFitsWhole,
  dashboardLightsOffWhere,
  dashboardPagesBefore216,
  deviceOfValue,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import {
  dashChannel,
  dashLight,
  dashLightPart,
  dashLightsMax,
  dashLightsOffKey,
  homeDashboardLightsSpoken,
} from './dashboards';

export interface DashDraft {
  id: string | undefined;
  name: string;
  shared: boolean;
  /** The revision the person started from; null for a new dashboard. */
  revision: number | null;
  pages: DashboardPage[];
  /** The page whose sections are shown. */
  page: number;
  /** Names of what the draft names, for the item chips: from the answers read, and from what the person picked. */
  names: Record<string, string>;
  /** The Home box answers a dashboard whole (below Home API 2.15), so it keeps one within 2.14's whole limits. */
  whole: boolean;
  /** The most lights one `lights` section names on this Home box: 96 from Home API 2.16, 48 below it. */
  lightsMax: number;
  /** The Home box keeps “All off” chips (from Home API 2.16). */
  allOff: boolean;
}

/** The Home API version a draft is for, as far as it changes what a dashboard may hold. */
type DraftApi = Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;

/** The kinds a section can be, in the order “What kind?” lists them. */
export const DASH_KINDS: readonly DashboardSectionKind[] = [
  'greeting',
  'chips',
  'people',
  'rooms',
  'pages',
  'readings',
  'lights',
  'all_lights',
  'scenes',
  'blinds',
  'climate',
  'switches',
  'energy',
  'charger',
  'note',
];

/** How many items each kind may hold. */
export const DASH_KIND_MAX: Partial<Record<DashboardSectionKind, number>> = {
  chips: 6,
  rooms: 32,
  pages: 16,
  readings: 12,
  lights: DASHBOARD_PAGE_LIGHTS_MAX,
  scenes: 12,
  blinds: 24,
  switches: 32,
};

/** How many items a kind may hold in this draft: its lights as many as its Home box takes. */
export function dashKindMax(kind: DashboardSectionKind, draft: Pick<DashDraft, 'lightsMax'>): number {
  if (kind === 'lights') return draft.lightsMax;
  return DASH_KIND_MAX[kind] ?? 32;
}

/** What the person picks for a kind: values, rooms, scenes or pages; nothing for a kind that names nothing. */
export type DashPickKind = 'values' | 'rooms' | 'scenes' | 'pages' | 'note' | null;
export function dashPickKind(kind: DashboardSectionKind): DashPickKind {
  switch (kind) {
    case 'greeting':
    case 'chips':
    case 'readings':
    case 'lights':
    case 'blinds':
    case 'climate':
    case 'switches':
      return 'values';
    case 'rooms':
      return 'rooms';
    case 'scenes':
      return 'scenes';
    case 'pages':
      return 'pages';
    case 'note':
      return 'note';
    default:
      return null;
  }
}

/**
 * The names a dashboard's answer gives what it names: values (a light as the dashboard draws it, each channel of a
 * device with several by its own name), rooms, scenes.
 */
export function dashNames(view: DashboardView): Record<string, string> {
  const names: Record<string, string> = {};
  for (const v of view.values)
    names[v.value] =
      (v.deviceKind === 'light' && dashLightPart(v.value, v) ? dashLightName(view, v.value) : null) ??
      (v.name === v.deviceName ? v.deviceName : `${v.deviceName} · ${v.name}`);
  for (const l of view.lights) {
    names[l.value] = l.name;
    // From 2.16 a light's row names its level too, by which a section may name the light.
    if (l.level) names[l.level.value] ??= l.name;
  }
  for (const r of view.rooms) names[`room:${r.room}`] = r.name;
  for (const f of view.floors ?? []) names[`floor:${f.floor}`] = f.name;
  for (const s of view.scenes) names[`scene:${s.scene}`] = s.name;
  return names;
}

/** A draft of a stored dashboard, opened on its first page (or `page`), for a Home box at `api`. */
export function dashDraftOf(view: DashboardView, page = 0, api: DraftApi = null): DashDraft {
  const d: Dashboard = view.dashboard;
  return {
    id: d.id,
    name: d.name,
    shared: d.shared,
    revision: d.revision,
    pages: structuredClone(d.pages) as DashboardPage[],
    page: Math.min(Math.max(0, page), d.pages.length - 1),
    names: dashNames(view),
    whole: view.page === undefined,
    lightsMax: dashLightsMax(api),
    allOff: homeDashboardLightsSpoken(api),
  };
}

/** A new dashboard: one page, empty but for a greeting. */
export function dashDraftNew(
  name: string,
  firstPage: string,
  shared: boolean,
  api: DraftApi = null,
): DashDraft {
  return {
    id: undefined,
    name,
    shared,
    revision: null,
    pages: [
      {
        key: 'home',
        title: firstPage,
        icon: 'home',
        accent: 'blue',
        room: null,
        bar: true,
        sections: [{ kind: 'greeting', mode: true }],
      },
    ],
    page: 0,
    names: {},
    whole: false,
    lightsMax: dashLightsMax(api),
    allOff: homeDashboardLightsSpoken(api),
  };
}

/** The save the draft makes: the whole dashboard, with the revision it was edited from. */
export function dashDraftSave(draft: DashDraft): DashboardsSaveInput {
  const dashboard = {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name,
    shared: draft.shared,
    pages: draft.pages,
  };
  return { dashboard, ...(draft.revision !== null ? { revision: draft.revision } : {}) };
}

/**
 * Whether the draft is a dashboard the Home box takes: the contract's own checks, 2.14's where it answers whole, and
 * below 2.16 no “All off” chip and no more lights in a section than it keeps.
 */
export function dashDraftValid(draft: DashDraft): boolean {
  return (
    DashboardInput.safeParse(dashDraftSave(draft).dashboard).success &&
    (!draft.whole || dashboardFitsWhole(draft.pages)) &&
    (draft.allOff || dashboardPagesBefore216(draft.pages) === draft.pages) &&
    draft.pages.every((p) =>
      p.sections.every((s) => s.kind !== 'lights' || s.lights.length <= draft.lightsMax),
    )
  );
}

/* Items ---------------------------------------------------------------------------------------------------------- */

/** One thing a section names, as the editor shows it: a chip with its name. */
export interface DashItem {
  key: string;
  name: string;
}

/** What the editor calls an “All off” chip: “All off · Kitchen”, the whole home in its own words. */
export interface DashOffWords {
  item: string;
  home: string;
}

/** Where an “All off” chip is, by its name in the draft: its floor's or room's, or the whole home. */
function offPlace(
  draft: Pick<DashDraft, 'names'>,
  where: DashboardLightsPlace | undefined,
  words: DashOffWords,
): string {
  if (!where) return words.home;
  const ref = 'floor' in where ? `floor:${where.floor}` : `room:${where.room}`;
  return draft.names[ref] ?? ('floor' in where ? where.floor : where.room);
}

function nameOf(draft: Pick<DashDraft, 'names' | 'pages'>, ref: string): string {
  if (ref.startsWith('page:')) {
    const key = ref.slice(5);
    return draft.pages.find((p) => p.key === key)?.title ?? key;
  }
  return draft.names[ref] ?? draft.names[deviceOfValue(ref)] ?? ref;
}

/**
 * A section's items, in order; empty for a kind that names nothing. `lightsOn` names the lights-on chip, `off` an “All
 * off” chip with its place.
 */
export function dashItems(
  draft: Pick<DashDraft, 'names' | 'pages'>,
  s: DashboardSection,
  lightsOn: string,
  off: DashOffWords = { item: 'All off · {place}', home: 'Whole home' },
): DashItem[] {
  const n = (ref: string) => nameOf(draft, ref);
  switch (s.kind) {
    case 'greeting':
      return [s.temperature, s.wind].filter((v): v is string => !!v).map((v) => ({ key: v, name: n(v) }));
    case 'chips':
      return s.chips.map((c, i) =>
        c.kind === 'value'
          ? { key: `${i}:${c.value}`, name: c.label ?? n(c.value) }
          : c.kind === 'lights_off'
            ? {
                key: `${i}:off:${dashLightsOffKey(dashboardLightsOffWhere(c))}`,
                name: off.item.replace('{place}', offPlace(draft, c.where, off)),
              }
            : { key: `${i}:lights`, name: lightsOn },
      );
    case 'rooms':
      return s.rooms.map((t) => ({ key: t.room, name: n(`room:${t.room}`) }));
    case 'pages':
      return s.pages.map((p) => ({ key: p.page, name: n(`page:${p.page}`) }));
    case 'readings':
      return s.items.map((it) => ({ key: it.value, name: it.label ?? n(it.value) }));
    case 'lights':
      return s.lights.map((v) => ({ key: v, name: n(v) }));
    case 'scenes':
      return s.scenes.map((sc) => ({ key: sc, name: n(`scene:${sc}`) }));
    case 'blinds':
      return s.blinds.map((v) => ({ key: v, name: n(v) }));
    case 'climate':
      return [s.temperature, s.setpoint, s.humidity, s.floor, s.mode]
        .filter((v): v is string => !!v)
        .map((v) => ({ key: v, name: n(v) }));
    case 'switches':
      return s.items.map((it) => ({ key: it.value, name: it.label ?? n(it.value) }));
    default:
      return [];
  }
}

/** The section without its item `index`; null when that was its last (the section goes, it can't be empty). */
function withoutItem(s: DashboardSection, index: number): DashboardSection | null {
  const drop = <T>(list: readonly T[]): T[] => list.filter((_, i) => i !== index);
  switch (s.kind) {
    case 'greeting': {
      const items = [s.temperature, s.wind].filter((v): v is string => !!v);
      const gone = items[index];
      const next = { ...s };
      if (gone === s.temperature) delete next.temperature;
      else if (gone === s.wind) delete next.wind;
      return next;
    }
    case 'chips':
      return s.chips.length > 1 ? { ...s, chips: drop(s.chips) } : null;
    case 'rooms':
      return s.rooms.length > 1 ? { ...s, rooms: drop(s.rooms) } : null;
    case 'pages':
      return s.pages.length > 1 ? { ...s, pages: drop(s.pages) } : null;
    case 'readings':
      return s.items.length > 1 ? { ...s, items: drop(s.items) } : null;
    case 'lights':
      return s.lights.length > 1 ? { ...s, lights: drop(s.lights) } : null;
    case 'scenes':
      return s.scenes.length > 1 ? { ...s, scenes: drop(s.scenes) } : null;
    case 'blinds':
      return s.blinds.length > 1 ? { ...s, blinds: drop(s.blinds) } : null;
    case 'switches':
      return s.items.length > 1 ? { ...s, items: drop(s.items) } : null;
    case 'climate': {
      const keys = (['temperature', 'setpoint', 'humidity', 'floor', 'mode'] as const).filter((k) => s[k]);
      const key = keys[index];
      if (key === 'temperature') return null;
      const next = { ...s };
      if (key) delete next[key];
      return next;
    }
    default:
      return s;
  }
}

function moved<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item as T);
  return next;
}

function itemsMoved(s: DashboardSection, index: number, by: -1 | 1): DashboardSection {
  switch (s.kind) {
    case 'chips':
      return { ...s, chips: moved(s.chips, index, by) };
    case 'rooms':
      return { ...s, rooms: moved(s.rooms, index, by) };
    case 'pages':
      return { ...s, pages: moved(s.pages, index, by) };
    case 'readings':
      return { ...s, items: moved(s.items, index, by) };
    case 'lights':
      return { ...s, lights: moved(s.lights, index, by) };
    case 'scenes':
      return { ...s, scenes: moved(s.scenes, index, by) };
    case 'blinds':
      return { ...s, blinds: moved(s.blinds, index, by) };
    case 'switches':
      return { ...s, items: moved(s.items, index, by) };
    default:
      return s;
  }
}

/** Every link to page `key` taken out of the sections: chips and tiles stay without it, a page row goes. */
function unlinked(sections: readonly DashboardSection[], key: string): DashboardSection[] {
  const out: DashboardSection[] = [];
  for (const s of sections) {
    if (s.kind === 'chips')
      out.push({
        ...s,
        chips: s.chips.map((c) => {
          if (c.kind === 'lights_off' || c.page !== key) return c;
          const { page: _gone, ...rest } = c;
          return rest as typeof c;
        }),
      });
    else if (s.kind === 'rooms')
      out.push({
        ...s,
        rooms: s.rooms.map((t) => {
          if (t.page !== key) return t;
          const { page: _gone, ...rest } = t;
          return rest;
        }),
      });
    else if (s.kind === 'pages') {
      const pages = s.pages.filter((p) => p.page !== key);
      if (pages.length > 0) out.push({ ...s, pages });
    } else out.push(s);
  }
  return out;
}

/** A page key from a title, unique in the dashboard: `living-room`, `living-room-2`. */
export function dashPageKey(title: string, taken: readonly string[]): string {
  const base =
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'page';
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}-${n}`;
  return key;
}

/* Changes -------------------------------------------------------------------------------------------------------- */

export type DashEdit =
  | { type: 'page'; index: number }
  | { type: 'pageMove'; index: number; by: -1 | 1 }
  | { type: 'pageRemove'; index: number }
  | { type: 'pageAdd'; title: string; icon?: DashboardIcon; room?: string | null }
  | { type: 'pageBar'; index: number }
  | { type: 'pageTitle'; index: number; title: string }
  | { type: 'name'; name: string }
  | { type: 'sectionMove'; index: number; by: -1 | 1 }
  | { type: 'sectionRemove'; index: number }
  | { type: 'sectionOptions'; index: number; option: boolean | string }
  | { type: 'sectionTitle'; index: number; title: string }
  | { type: 'sectionAdd'; section: DashboardSection; names?: Record<string, string> }
  | { type: 'itemRemove'; section: number; item: number }
  | { type: 'itemMove'; section: number; item: number; by: -1 | 1 }
  /** More items for a section, from the picker's new section of its kind: what it doesn't have yet, up to its most. */
  | { type: 'itemsAdd'; section: number; from: DashboardSection; names?: Record<string, string> }
  /** Names from a page's answer, read as the person opens the page (from 2.15). */
  | { type: 'names'; names: Record<string, string> };

function onPage(draft: DashDraft, change: (sections: DashboardSection[]) => DashboardSection[]): DashDraft {
  const pages = draft.pages.map((p, i) =>
    i === draft.page ? { ...p, sections: change([...p.sections]) } : p,
  );
  return { ...draft, pages };
}

/** One change to the draft; one the dashboard can't take leaves it as it was. */
export function dashEdit(draft: DashDraft, e: DashEdit): DashDraft {
  switch (e.type) {
    case 'page':
      return e.index >= 0 && e.index < draft.pages.length ? { ...draft, page: e.index } : draft;
    case 'pageMove': {
      const pages = moved(draft.pages, e.index, e.by);
      const current = draft.pages[draft.page]?.key;
      return {
        ...draft,
        pages,
        page: Math.max(
          0,
          pages.findIndex((p) => p.key === current),
        ),
      };
    }
    case 'pageRemove': {
      const gone = draft.pages[e.index];
      if (!gone || draft.pages.length <= 1) return draft;
      const pages = draft.pages
        .filter((_, i) => i !== e.index)
        .map((p) => ({ ...p, sections: unlinked(p.sections, gone.key) }));
      const current = draft.pages[draft.page]?.key;
      const at = pages.findIndex((p) => p.key === current);
      return { ...draft, pages, page: at >= 0 ? at : 0 };
    }
    case 'pageAdd': {
      if (draft.pages.length >= (draft.whole ? DASHBOARD_WHOLE_PAGES_MAX : DASHBOARD_PAGES_MAX)) return draft;
      const title = e.title.trim() || 'Page';
      const key = dashPageKey(
        title,
        draft.pages.map((p) => p.key),
      );
      const page: DashboardPage = {
        key,
        title: title.slice(0, 80),
        icon: e.icon ?? 'home',
        accent: 'neutral',
        room: e.room ?? null,
        bar: false,
        sections: [],
      };
      return { ...draft, pages: [...draft.pages, page], page: draft.pages.length };
    }
    case 'pageBar': {
      const page = draft.pages[e.index];
      if (!page) return draft;
      if (!page.bar && draft.pages.filter((p) => p.bar).length >= DASHBOARD_BAR_MAX) return draft;
      return { ...draft, pages: draft.pages.map((p, i) => (i === e.index ? { ...p, bar: !p.bar } : p)) };
    }
    case 'pageTitle': {
      const title = e.title.trim().slice(0, 80);
      if (!title || !draft.pages[e.index] || title === draft.pages[e.index]?.title) return draft;
      return {
        ...draft,
        pages: draft.pages.map((p, i) => (i === e.index ? { ...p, title } : p)),
      };
    }
    case 'name': {
      const name = e.name.trim();
      return name ? { ...draft, name: name.slice(0, 80) } : draft;
    }
    case 'sectionMove':
      return onPage(draft, (s) => moved(s, e.index, e.by));
    case 'sectionRemove':
      return onPage(draft, (s) => s.filter((_, i) => i !== e.index));
    case 'sectionOptions':
      return onPage(draft, (list) =>
        list.map((s, i) => {
          if (i !== e.index) return s;
          const option = e.option;
          if (s.kind === 'rooms' && (option === 'tiles' || option === 'rows')) return { ...s, style: option };
          if (s.kind === 'note' && typeof option === 'string' && option.trim())
            return { ...s, text: option.trim().slice(0, 280) };
          if (typeof option !== 'boolean') return s;
          if (s.kind === 'lights') return { ...s, all: option };
          if (s.kind === 'readings')
            return { ...s, items: s.items.map((item) => ({ ...item, chart: option })) };
          if (s.kind === 'greeting') return { ...s, mode: option };
          return s;
        }),
      );
    case 'sectionTitle':
      return onPage(draft, (list) =>
        list.map((s, i) => {
          if (i !== e.index) return s;
          const title = e.title.trim().slice(0, 40);
          const next = { ...s };
          if (title) next.title = title;
          else delete next.title;
          return next;
        }),
      );
    case 'sectionAdd': {
      const page = draft.pages[draft.page];
      if (!page || page.sections.length >= DASHBOARD_PAGE_SECTIONS_MAX) return draft;
      const section = forBox(draft, e.section);
      if (!section) return draft;
      const next = onPage(draft, (s) => [...s, section]);
      return e.names ? { ...next, names: { ...draft.names, ...e.names } } : next;
    }
    case 'itemRemove':
      return onPage(draft, (list) => {
        const s = list[e.section];
        if (!s) return list;
        const next = withoutItem(s, e.item);
        return next === null
          ? list.filter((_, i) => i !== e.section)
          : list.map((x, i) => (i === e.section ? next : x));
      });
    case 'itemMove':
      return onPage(draft, (list) => list.map((s, i) => (i === e.section ? itemsMoved(s, e.item, e.by) : s)));
    case 'itemsAdd': {
      const from = forBox(draft, e.from);
      if (!from) return draft;
      const next = onPage(draft, (list) =>
        list.map((s, i) => (i === e.section ? (itemsAdded(s, from, draft) ?? s) : s)),
      );
      return e.names ? { ...next, names: { ...draft.names, ...e.names } } : next;
    }
    case 'names': {
      // Only what the draft doesn't name yet: a picked name stays, and a page read again changes nothing.
      const fresh = Object.entries(e.names).filter(([key]) => !(key in draft.names));
      return fresh.length > 0 ? { ...draft, names: { ...draft.names, ...Object.fromEntries(fresh) } } : draft;
    }
  }
}

/**
 * A new section as this Home box keeps it: no “All off” chip below 2.16 (a chips section with nothing else is none) and
 * a `lights` section's lights up to its most.
 */
function forBox(
  draft: Pick<DashDraft, 'allOff' | 'lightsMax'>,
  s: DashboardSection,
): DashboardSection | null {
  if (s.kind === 'chips' && !draft.allOff) {
    const chips = s.chips.filter((c) => c.kind !== 'lights_off');
    if (chips.length === 0) return null;
    return chips.length === s.chips.length ? s : { ...s, chips };
  }
  if (s.kind === 'lights' && s.lights.length > draft.lightsMax)
    return { ...s, lights: s.lights.slice(0, draft.lightsMax) };
  return s;
}

/** The key a chip is told apart by: its value, the lights-on count, or “All off” and its place. */
const chipKey = (c: DashboardChip) =>
  c.kind === 'value'
    ? c.value
    : c.kind === 'lights_off'
      ? `off:${dashLightsOffKey(dashboardLightsOffWhere(c))}`
      : 'lights_on';

/** Items of `from` appended to `s` where they are new, up to the kind's most; null when the kinds differ. */
function itemsAdded(
  s: DashboardSection,
  from: DashboardSection,
  draft: Pick<DashDraft, 'lightsMax'>,
): DashboardSection | null {
  const join = <T>(a: readonly T[], b: readonly T[], key: (x: T) => string, max: number): T[] => {
    const seen = new Set(a.map(key));
    return [...a, ...b.filter((x) => !seen.has(key(x)))].slice(0, max);
  };
  const max = dashKindMax(s.kind, draft);
  if (s.kind !== from.kind) return null;
  switch (s.kind) {
    case 'greeting': {
      const f = from as typeof s;
      return {
        ...s,
        ...(f.temperature ? { temperature: f.temperature } : {}),
        ...(f.wind ? { wind: f.wind } : {}),
      };
    }
    case 'chips':
      return {
        ...s,
        chips: join(s.chips, (from as typeof s).chips, chipKey, max),
      };
    case 'rooms':
      return { ...s, rooms: join(s.rooms, (from as typeof s).rooms, (r) => r.room, max) };
    case 'pages':
      return { ...s, pages: join(s.pages, (from as typeof s).pages, (p) => p.page, max) };
    case 'readings':
      return { ...s, items: join(s.items, (from as typeof s).items, (r) => r.value, max) };
    case 'lights':
      return { ...s, lights: join(s.lights, (from as typeof s).lights, (v) => v, max) };
    case 'scenes':
      return { ...s, scenes: join(s.scenes, (from as typeof s).scenes, (v) => v, max) };
    case 'blinds':
      return { ...s, blinds: join(s.blinds, (from as typeof s).blinds, (v) => v, max) };
    case 'switches':
      return { ...s, items: join(s.items, (from as typeof s).items, (r) => r.value, max) };
    case 'climate':
      return { ...(from as typeof s), ...(s.title ? { title: s.title } : {}) };
    default:
      return s;
  }
}

/** Whether a section's items can be added to: a kind that names things. */
export function dashCanAddItems(s: DashboardSection): boolean {
  return dashPickKind(s.kind) !== null && s.kind !== 'note';
}

/* What the person picks ------------------------------------------------------------------------------------------ */

/** A value the picker offers: from the home's devices, with its room and reading now. */
export interface DashPickValue {
  value: string;
  /** What the editor's chip calls it. */
  name: string;
  device: string;
  deviceName: string;
  deviceKind: string;
  room: string | null;
  roomName: string | null;
  reading: Reading | null;
  writable: boolean;
  range: { kind: string; unit?: string; states?: readonly string[] } | null;
}

/** Whether a value suits a kind's picker. */
export function dashPickFits(kind: DashboardSectionKind, v: DashPickValue): boolean {
  const r = v.reading;
  const number = r?.kind === 'number';
  switch (kind) {
    case 'readings':
    case 'chips':
      return number;
    case 'greeting':
      return number && (r.unit === '°C' || r.unit === 'm/s');
    case 'lights':
      return v.deviceKind === 'light' && dashLightPart(v.value, pickLightPartOf(v)) !== null;
    case 'blinds':
      return (
        v.deviceKind === 'blind' &&
        v.writable &&
        (v.range?.kind === 'number' ||
          v.range?.kind === 'open' ||
          // A blind that only moves: ▲ and ▼ on the dashboard.
          (v.range?.kind === 'state' &&
            !!v.range.states?.includes('up') &&
            !!v.range.states.includes('down')))
      );
    case 'climate':
      return number && r.unit === '°C';
    case 'switches':
      return r?.kind === 'on' || r?.kind === 'open' || r?.kind === 'state' || r?.kind === 'presence';
    default:
      return false;
  }
}

/** What `dashLightPart` reads of a picked value: its control only where the person may set it. */
const pickLightPartOf = (v: DashPickValue) => ({
  deviceKind: v.deviceKind,
  control: v.writable && v.range ? { range: v.range } : null,
});

/**
 * A light picked twice (by its switch and its level), or a blind by its position and its Stop, counts once: one value
 * per channel of a device, so each light or blind of a device with several stays its own.
 */
function oncePerChannel(values: readonly DashPickValue[]): DashPickValue[] {
  const seen = new Set<string>();
  return values.filter((v) => {
    const key = `${v.device}:${dashChannel(v.value)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What the person picked for a new section of a kind. */
export interface DashPicks {
  values?: readonly DashPickValue[];
  /** Every value of the picked values' devices, for a climate's set point, humidity and mode. */
  deviceValues?: readonly DashPickValue[];
  rooms?: readonly { room: string; name: string; page?: string }[];
  /** “All off” chips, each for the whole home (`where` null), a floor or a room, with its place's name. */
  offs?: readonly { where: DashboardLightsPlace | null; name: string }[];
  scenes?: readonly { scene: string; name: string }[];
  pages?: readonly string[];
  text?: string;
  chart?: boolean;
  all?: boolean;
  lightsOn?: boolean;
  style?: 'tiles' | 'rows';
}

/** A new section of `kind` from the person's picks, with the names its chips show; null when it would be empty. */
export function dashSectionOf(
  kind: DashboardSectionKind,
  picks: DashPicks,
): { section: DashboardSection; names: Record<string, string> } | null {
  const names: Record<string, string> = {};
  const values = (picks.values ?? []).slice(0, DASH_KIND_MAX[kind] ?? 32);
  for (const v of values) names[v.value] = v.name;
  for (const r of picks.rooms ?? []) names[`room:${r.room}`] = r.name;
  for (const s of picks.scenes ?? []) names[`scene:${s.scene}`] = s.name;
  for (const off of picks.offs ?? [])
    if (off.where)
      names['floor' in off.where ? `floor:${off.where.floor}` : `room:${off.where.room}`] = off.name;
  const ids = values.map((v) => v.value);
  switch (kind) {
    case 'greeting': {
      const temperature = values.find((v) => v.reading?.kind === 'number' && v.reading.unit === '°C');
      const wind = values.find((v) => v.reading?.kind === 'number' && v.reading.unit === 'm/s');
      return {
        section: {
          kind,
          mode: true,
          ...(temperature ? { temperature: temperature.value } : {}),
          ...(wind ? { wind: wind.value } : {}),
        },
        names,
      };
    }
    case 'chips': {
      const chips: Extract<DashboardSection, { kind: 'chips' }>['chips'] = [
        ...(picks.lightsOn ? [{ kind: 'lights_on' as const }] : []),
        ...(picks.offs ?? []).map((off) => ({
          kind: 'lights_off' as const,
          ...(off.where ? { where: off.where } : {}),
        })),
        ...ids.map((value) => ({ kind: 'value' as const, value })),
      ].slice(0, 6);
      return chips.length > 0 ? { section: { kind, chips }, names } : null;
    }
    case 'readings':
      return ids.length > 0
        ? { section: { kind, items: ids.map((value) => ({ value, chart: picks.chart ?? true })) }, names }
        : null;
    case 'lights': {
      const lights = oncePerChannel(values).map((v) => v.value);
      for (const v of values) names[v.device] = v.deviceName;
      return lights.length > 0
        ? { section: { kind, lights, all: picks.all ?? lights.length > 1 }, names }
        : null;
    }
    case 'blinds': {
      const blinds = oncePerChannel(values).map((v) => v.value);
      return blinds.length > 0 ? { section: { kind, blinds }, names } : null;
    }
    case 'switches':
      return ids.length > 0 ? { section: { kind, items: ids.map((value) => ({ value })) }, names } : null;
    case 'climate': {
      const t = values[0];
      if (!t) return null;
      const same = (picks.deviceValues ?? []).filter((v) => v.device === t.device && v.value !== t.value);
      const setpoint = same.find((v) => v.writable && v.range?.kind === 'number' && v.range.unit === '°C');
      const humidity = same.find(
        (v) => v.reading?.kind === 'number' && v.reading.unit === '%' && !v.writable,
      );
      const mode = same.find(
        (v) => v.writable && v.range?.kind === 'state' && !v.range.states?.includes('stop'),
      );
      const floor = same.find(
        (v) => v !== setpoint && v.reading?.kind === 'number' && v.reading.unit === '°C',
      );
      for (const v of [setpoint, humidity, mode, floor]) if (v) names[v.value] = v.name;
      return {
        section: {
          kind,
          temperature: t.value,
          ...(setpoint ? { setpoint: setpoint.value } : {}),
          ...(humidity ? { humidity: humidity.value } : {}),
          ...(floor ? { floor: floor.value } : {}),
          ...(mode ? { mode: mode.value } : {}),
        },
        names,
      };
    }
    case 'rooms': {
      const rooms = (picks.rooms ?? [])
        .slice(0, 32)
        .map((r) => ({ room: r.room, ...(r.page ? { page: r.page } : {}) }));
      return rooms.length > 0 ? { section: { kind, style: picks.style ?? 'tiles', rooms }, names } : null;
    }
    case 'scenes': {
      const scenes = (picks.scenes ?? []).slice(0, 12).map((s) => s.scene);
      return scenes.length > 0 ? { section: { kind, scenes }, names } : null;
    }
    case 'pages': {
      const pages = (picks.pages ?? []).slice(0, 16).map((page) => ({ page }));
      return pages.length > 0 ? { section: { kind, pages }, names } : null;
    }
    case 'note': {
      const text = (picks.text ?? '').trim().slice(0, 280);
      return text ? { section: { kind, text }, names } : null;
    }
    case 'people':
    case 'all_lights':
    case 'energy':
    case 'charger':
      return { section: { kind }, names };
  }
}

/**
 * Whether the picker's Find keeps a row: what was typed is in the row's words, in any case. Every row it lists goes by
 * it, a value as much as Lights on or an All off (by “All off” and its place).
 */
export function dashPickFound(find: string, ...words: readonly (string | null | undefined)[]): boolean {
  const q = find.trim().toLocaleLowerCase();
  return !q || words.filter(Boolean).join(' ').toLocaleLowerCase().includes(q);
}

/** The values of the home's devices the picker offers, grouped by room in the devices' order. */
export function dashPickGroups(
  kind: DashboardSectionKind,
  values: readonly DashPickValue[],
  find: string,
  noRoom: string,
): { room: string; values: DashPickValue[] }[] {
  const groups = new Map<string, DashPickValue[]>();
  for (const v of values) {
    if (!dashPickFits(kind, v)) continue;
    if (!dashPickFound(find, v.name, v.deviceName, v.roomName)) continue;
    const room = v.roomName ?? noRoom;
    groups.set(room, [...(groups.get(room) ?? []), v]);
  }
  return [...groups].map(([room, list]) => ({
    room,
    values: kind === 'lights' || kind === 'blinds' ? oncePerChannel(list) : list,
  }));
}

/** A light's name as the dashboard draws it: its device's, or its own channel's on a device with several. */
export function dashLightName(view: DashboardView, value: string): string | null {
  return dashLight(view, value, {})?.name ?? null;
}

/**
 * The values the picker offers, from the home's devices (`devices`): each device's main value and the ones after it. A
 * light goes by its device's name, each light of a device with several by its own name too.
 */
export function dashPickValues(rows: readonly DeviceRow[]): DashPickValue[] {
  const out: DashPickValue[] = [];
  for (const row of rows) {
    const values = [row.main, ...row.more].filter((v): v is NonNullable<typeof v> => !!v);
    const lightPart = (v: (typeof values)[number]) =>
      dashLightPart(v.id, {
        deviceKind: row.kind,
        control: v.writable && v.range ? { range: v.range } : null,
      });
    const channels = new Set(values.filter((v) => lightPart(v)).map((v) => dashChannel(v.id)));
    for (const v of values) {
      const range = v.range ?? null;
      const lightName = row.kind === 'light' && !!lightPart(v) && channels.size < 2;
      out.push({
        value: v.id,
        name: lightName || v.name === row.name ? row.name : `${row.name} · ${v.name}`,
        device: row.id,
        deviceName: row.name,
        deviceKind: row.kind,
        room: row.room,
        roomName: row.roomName,
        reading: v.reading,
        writable: v.writable ?? false,
        range: range
          ? {
              kind: range.kind,
              ...('unit' in range && range.unit ? { unit: range.unit } : {}),
              ...('states' in range ? { states: range.states } : {}),
            }
          : null,
      });
    }
  }
  return out;
}
