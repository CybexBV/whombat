/**
 * Editing a dashboard (Home API 2.14; docs/design-handoff/home-dashboards/ decision 24): the whole dashboard as a draft
 * the person changes page by page (move, remove, the bar), section by section (move, remove, its title, a new one of a
 * kind) and item by item, saved once with the revision they started from. Pure, so the web and the phone edit alike;
 * a change that would break the contract (an empty section, a link to a removed page, a sixth bar page) never happens.
 * From Home API 2.15 the answer the draft starts from resolves one page, so the names of what other pages show come
 * in as the person opens them (`names`); a Home box below 2.15 keeps a dashboard within 2.14's whole limits. From 2.16
 * a chips section may hold “All off” chips for the whole home, a floor or a room, and a `lights` section up to 96 lights;
 * a Home box below it gets neither. From 2.38 (`HOME_DASHBOARD_WIDGETS_MINOR`) there are fifteen more kinds of widget
 * (`DASH_WIDGET_KINDS`) and every widget may say when it shows (`showWhen`); the editor offers neither to a Home box
 * below it, and never saves a draft that has them there. From 2.39 (`HOME_DASHBOARD_LAYOUT_MINOR`) eleven more kinds
 * (`DASH_LAYOUT_KINDS`), among them a heading that starts a section of the page, a width for every widget and three
 * more Show when choices; a Home box below it is offered none of them either.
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
  DASH_LAYOUT_KINDS,
  DASH_WIDGET_KINDS,
  type DashWidgetKind,
  dashChannel,
  dashLight,
  dashLightPart,
  dashLightsMax,
  dashLightsOffKey,
  homeDashboardLayoutSpoken,
  homeDashboardLightsSpoken,
  homeDashboardWidgetsSpoken,
} from './dashboards';

import {
  DASH_ALERT_LIMIT,
  DASH_ALERT_MINUTES,
  DASH_POWER_WATTS,
  DASH_TILE_ICONS,
  DASH_TILE_TONES,
  type DashTileIcon,
  type DashTileTone,
} from './dashControls';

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
  /** The Home box keeps the 2.38 widgets (`DASH_WIDGET_KINDS`) and `showWhen` on every widget. */
  widgets: boolean;
  /** The Home box keeps the 2.39 kinds (`DASH_LAYOUT_KINDS`), widths and the 2.39 Show when choices. */
  layout: boolean;
}

/** The Home API version a draft is for, as far as it changes what a dashboard may hold. */
type DraftApi = Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;

/** When a widget shows, besides always: while a light is on, music plays, a contact or a device needs attention. */
export type DashShowWhen = NonNullable<DashboardSection['showWhen']>;
/** The choices of Show when, in the order the editor lists them after Always. */
export const DASH_SHOW_WHEN: readonly DashShowWhen[] = ['lights_on', 'playing', 'contact', 'health'];
/** Show when choices from Home API 2.39: a smart alert is up, a device is past a power filter, a tile is on. */
export const DASH_SHOW_WHEN_LAYOUT: readonly DashShowWhen[] = ['alerts', 'power', 'tile_on'];

/** The Show when choices a draft's Home box keeps, after Always. */
export function dashShowWhenFor(draft: Pick<DashDraft, 'layout'>): readonly DashShowWhen[] {
  return draft.layout ? [...DASH_SHOW_WHEN, ...DASH_SHOW_WHEN_LAYOUT] : DASH_SHOW_WHEN;
}

/** Offer rules only for sources on this page. A widget can follow its own state. */
function hasSource(sections: readonly DashboardSection[], rule: DashShowWhen) {
  const kind =
    rule === 'alerts' ? 'alerts' : rule === 'power' ? 'power_filter' : rule === 'tile_on' ? 'tile' : null;
  return !kind || sections.some((s) => s.kind === kind);
}
export function dashPageShowWhen(draft: DashDraft) {
  const sections = draft.pages[draft.page]?.sections ?? [];
  return dashShowWhenFor(draft).filter((rule) => hasSource(sections, rule));
}

const WIDGET_KINDS: ReadonlySet<string> = new Set(DASH_WIDGET_KINDS);
const LAYOUT_KINDS: ReadonlySet<string> = new Set(DASH_LAYOUT_KINDS);
const LAYOUT_SHOW_WHEN: ReadonlySet<string> = new Set(DASH_SHOW_WHEN_LAYOUT);

/** Whether a kind is one of the 2.38 widgets, which a Home box below 2.38 doesn't keep. */
export function dashIsWidgetKind(kind: DashboardSectionKind): kind is DashWidgetKind {
  return WIDGET_KINDS.has(kind);
}

/** Whether a kind is one of the 2.39 kinds, which a Home box below 2.39 doesn't keep. */
export function dashIsLayoutKind(kind: DashboardSectionKind): kind is (typeof DASH_LAYOUT_KINDS)[number] {
  return LAYOUT_KINDS.has(kind);
}

/** Whether a section needs a Home box at 2.38: a 2.38 kind, or Show when. */
function needsWidgets(s: DashboardSection): boolean {
  return dashIsWidgetKind(s.kind) || s.showWhen !== undefined;
}

/** Whether a section needs a Home box at 2.39: a 2.39 kind, a width, or one of 2.39's Show when choices. */
function needsLayout(s: DashboardSection): boolean {
  return (
    dashIsLayoutKind(s.kind) || s.width !== undefined || (!!s.showWhen && LAYOUT_SHOW_WHEN.has(s.showWhen))
  );
}

/* Layout (from Home API 2.39) -------------------------------------------------------------------------------------- */

/** How wide a widget is on a larger screen, as the editor lists the choices. */
export type DashWidth = NonNullable<DashboardSection['width']>;
export const DASH_WIDTHS: readonly DashWidth[] = ['small', 'third', 'half', 'wide', 'full'];

/** The widths a kind may take: a tile small, half or full; a heading none, it always spans the page. */
export function dashWidthsFor(kind: DashboardSectionKind): readonly DashWidth[] {
  if (kind === 'heading') return [];
  if (kind === 'tile') return ['small', 'half', 'full'];
  return ['third', 'half', 'wide', 'full'];
}

/**
 * How wide a widget is drawn as far as its section alone says: its own width, else a tile small, a heading and a clock
 * full and any other widget half. The page's own drawing (`dashboardSectionWidth`) knows the older kinds' better.
 */
export function dashWidthOf(s: Pick<DashboardSection, 'kind' | 'width'>): DashWidth {
  if (s.kind === 'heading') return 'full';
  return s.width ?? (s.kind === 'tile' ? 'small' : s.kind === 'clock' ? 'full' : 'half');
}

/** A section of a page: the widgets after a heading up to the next one; `heading` -1 for those before any heading. */
export interface DashGroup {
  heading: number;
  title: string | null;
  members: number[];
}

/** A page's sections as its headings group them, in order; the widgets before the first heading come first. */
export function dashGroups(sections: readonly DashboardSection[]): DashGroup[] {
  const groups: DashGroup[] = [{ heading: -1, title: null, members: [] }];
  sections.forEach((s, i) => {
    if (s.kind === 'heading') groups.push({ heading: i, title: s.title, members: [] });
    else groups[groups.length - 1]?.members.push(i);
  });
  return groups;
}

/** The heading a widget is under, -1 when it is above every heading. */
export function dashGroupOf(sections: readonly DashboardSection[], index: number): number {
  for (let i = Math.min(index, sections.length) - 1; i >= 0; i--)
    if (sections[i]?.kind === 'heading') return i;
  return -1;
}

export type DashTileTap = NonNullable<Extract<DashboardSection, { kind: 'tile' }>['tap']>;
export const DASH_TILE_TAPS: readonly DashTileTap[] = ['control', 'details'];

/** A setting of a 2.39 widget, one at a time: the clock's format, a tile's look and tap, an alert's or filter's limit. */
export type DashSectionSet =
  | { hour12: boolean }
  | { icon: DashTileIcon }
  | { tone: DashTileTone }
  | { tap: DashTileTap }
  | { limit: number }
  | { minutes: number }
  | { watts: number }
  | { room: string | null };

/** The section with one setting changed; the section itself when it doesn't take it or the value is out of range. */
function withSetting(s: DashboardSection, set: DashSectionSet): DashboardSection {
  if (s.kind === 'clock' && 'hour12' in set) return { ...s, hour12: set.hour12 };
  if (s.kind === 'tile') {
    if ('icon' in set && DASH_TILE_ICONS.includes(set.icon)) return { ...s, icon: set.icon };
    if ('tone' in set && DASH_TILE_TONES.includes(set.tone)) return { ...s, tone: set.tone };
    if ('tap' in set && DASH_TILE_TAPS.includes(set.tap)) return { ...s, tap: set.tap };
  }
  if (s.kind === 'alerts') {
    if ('limit' in set && Number.isFinite(set.limit) && set.limit >= 0 && set.limit <= 100)
      return { ...s, limit: set.limit };
    if ('minutes' in set && Number.isInteger(set.minutes) && set.minutes >= 0 && set.minutes <= 1440)
      return { ...s, minutes: set.minutes };
  }
  if (s.kind === 'power_filter') {
    if ('watts' in set && Number.isFinite(set.watts) && set.watts >= 0 && set.watts <= 10_000_000)
      return { ...s, watts: set.watts };
    if ('room' in set) {
      if (set.room) return { ...s, room: set.room };
      const { room: _gone, ...rest } = s;
      return rest;
    }
  }
  return s;
}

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
  ...DASH_WIDGET_KINDS,
];

/** The kinds a draft's Home box keeps, in the library's order. */
export function dashKindsFor(draft: Pick<DashDraft, 'widgets' | 'layout'>): readonly DashboardSectionKind[] {
  return DASH_KINDS.filter(
    (k) => (draft.widgets || !dashIsWidgetKind(k)) && (draft.layout || !dashIsLayoutKind(k)),
  );
}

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
  open_now: 24,
  compare: 4,
  air: 3,
  colour_light: 1,
  gauge: 1,
  tile: 1,
  statistics: 1,
  // Twelve contacts and a humidity reading.
  alerts: 13,
  power_filter: 16,
  distribution: 16,
};

/** How few items a kind must hold: a comparison draws two lines at least. */
export const DASH_KIND_MIN: Partial<Record<DashboardSectionKind, number>> = { compare: 2, air: 2 };

/** How many items a kind may hold in this draft: its lights as many as its Home box takes. */
export function dashKindMax(kind: DashboardSectionKind, draft: Pick<DashDraft, 'lightsMax'>): number {
  if (kind === 'lights') return draft.lightsMax;
  return DASH_KIND_MAX[kind] ?? 32;
}

/**
 * What the person picks for a kind: values, rooms, scenes or pages, a note's words or a heading's; nothing for a kind
 * that names nothing.
 */
export type DashPickKind = 'values' | 'rooms' | 'scenes' | 'pages' | 'note' | 'heading' | null;
export function dashPickKind(kind: DashboardSectionKind): DashPickKind {
  switch (kind) {
    case 'greeting':
    case 'chips':
    case 'readings':
    case 'lights':
    case 'blinds':
    case 'climate':
    case 'switches':
    case 'open_now':
    case 'compare':
    case 'air':
    case 'colour_light':
    case 'gauge':
    case 'tile':
    case 'alerts':
    case 'power_filter':
    case 'statistics':
    case 'distribution':
      return 'values';
    case 'heading':
      return 'heading';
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
    widgets: homeDashboardWidgetsSpoken(api),
    layout: homeDashboardLayoutSpoken(api),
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
    widgets: homeDashboardWidgetsSpoken(api),
    layout: homeDashboardLayoutSpoken(api),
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
 * Whether the draft is a dashboard the Home box takes: the contract's own checks, 2.14's where it answers whole, below
 * 2.16 no “All off” chip and no more lights in a section than it keeps, below 2.38 none of its widgets and no Show
 * when, below 2.39 none of its kinds, widths or Show when choices, a gauge's range low to high, and a comparison's
 * readings all in one unit as far as the draft knows them.
 */
export function dashDraftValid(draft: DashDraft, units: Record<string, string> = {}): boolean {
  return (
    DashboardInput.safeParse(dashDraftSave(draft).dashboard).success &&
    (!draft.whole || dashboardFitsWhole(draft.pages)) &&
    (draft.allOff || dashboardPagesBefore216(draft.pages) === draft.pages) &&
    draft.pages.every((p) =>
      p.sections.every(
        (s) =>
          (s.kind !== 'lights' || s.lights.length <= draft.lightsMax) &&
          (draft.widgets || !needsWidgets(s)) &&
          (draft.layout || !needsLayout(s)) &&
          (s.kind !== 'gauge' || (Number.isFinite(s.min) && Number.isFinite(s.max) && s.min < s.max)) &&
          (s.kind !== 'compare' || new Set(s.values.flatMap((v) => units[v] ?? [])).size <= 1),
      ),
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
    case 'open_now':
      return s.contacts.map((v) => ({ key: v, name: n(v) }));
    case 'compare':
      return s.values.map((v) => ({ key: v, name: n(v) }));
    case 'air':
      return [s.temperature, s.humidity, s.fan]
        .filter((v): v is string => !!v)
        .map((v) => ({ key: v, name: n(v) }));
    case 'colour_light':
      return [{ key: s.light, name: n(s.light) }];
    case 'gauge':
    case 'tile':
    case 'statistics':
      return [{ key: s.value, name: n(s.value) }];
    case 'alerts':
      return [...(s.contacts ?? []), ...(s.humidity ? [s.humidity] : [])].map((v) => ({
        key: v,
        name: n(v),
      }));
    case 'power_filter':
    case 'distribution':
      return s.values.map((v) => ({ key: v, name: n(v) }));
    default:
      return [];
  }
}

/**
 * Whether item `index` of a section stays when the person would take it out: a comparison keeps two readings, and air
 * keeps its temperature and humidity. Pick others for them instead.
 */
export function dashItemFixed(s: DashboardSection, index: number): boolean {
  if (s.kind === 'compare') return s.values.length <= (DASH_KIND_MIN.compare ?? 2);
  if (s.kind === 'air') return index < 2;
  return false;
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
    case 'open_now':
      return s.contacts.length > 1 ? { ...s, contacts: drop(s.contacts) } : null;
    case 'compare':
      return dashItemFixed(s, index) ? s : { ...s, values: drop(s.values) };
    case 'air': {
      if (dashItemFixed(s, index) || index !== 2) return s;
      const { fan: _gone, ...rest } = s;
      return rest;
    }
    case 'colour_light':
    case 'gauge':
    case 'tile':
    case 'statistics':
      return null;
    case 'alerts': {
      const contacts = s.contacts ?? [];
      const next = { ...s };
      if (index < contacts.length) {
        const left = drop(contacts);
        if (left.length > 0) next.contacts = left;
        else delete next.contacts;
      } else if (index === contacts.length && s.humidity) delete next.humidity;
      else return s;
      // At least one source: without any the alert goes.
      return next.contacts || next.humidity ? next : null;
    }
    case 'power_filter':
    case 'distribution':
      return s.values.length > 1 ? { ...s, values: drop(s.values) } : null;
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
    case 'open_now':
      return { ...s, contacts: moved(s.contacts, index, by) };
    case 'compare':
    case 'power_filter':
    case 'distribution':
      return { ...s, values: moved(s.values, index, by) };
    case 'alerts':
      // The contacts move among themselves; the humidity reading stays last.
      return s.contacts ? { ...s, contacts: moved(s.contacts, index, by) } : s;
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
  /** When the widget shows; null: always. Only on a Home box at 2.38. */
  | { type: 'sectionShowWhen'; index: number; when: DashShowWhen | null }
  /** A gauge's range, low to high. */
  | { type: 'sectionRange'; index: number; min: number; max: number }
  /** How wide a widget is on larger screens; null: as its kind is by default. Only on a Home box at 2.39. */
  | { type: 'sectionWidth'; index: number; width: DashWidth | null }
  /** A widget moved to the end of the section heading `heading` starts; -1: to the end of what's above every heading. */
  | { type: 'sectionGroup'; index: number; heading: number }
  /** One setting of a 2.39 widget. */
  | { type: 'sectionSet'; index: number; set: DashSectionSet }
  | { type: 'sectionAdd'; section: DashboardSection; names?: Record<string, string> }
  | { type: 'itemRemove'; section: number; item: number }
  | { type: 'itemMove'; section: number; item: number; by: -1 | 1 }
  /** More items for a section, from the picker's new section of its kind: what it doesn't have yet, up to its most. */
  | { type: 'itemsAdd'; section: number; from: DashboardSection; names?: Record<string, string> }
  /** Names from a page's answer, read as the person opens the page (from 2.15). */
  | { type: 'names'; names: Record<string, string> };

function onPage(draft: DashDraft, change: (sections: DashboardSection[]) => DashboardSection[]): DashDraft {
  const pages = draft.pages.map((p, i) => {
    if (i !== draft.page) return p;
    const sections = change([...p.sections]);
    // Removing the last source makes its dependants always visible, in the same undo step.
    if (sections.length >= p.sections.length) return { ...p, sections };
    return {
      ...p,
      sections: sections.map((s) => {
        if (!s.showWhen || hasSource(sections, s.showWhen)) return s;
        const next = { ...s };
        delete next.showWhen;
        return next;
      }),
    };
  });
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
          // A heading keeps its title: it is what the section is called.
          if (s.kind === 'heading') return title ? { ...s, title } : s;
          const next = { ...s };
          if (title) next.title = title;
          else delete next.title;
          return next;
        }),
      );
    case 'sectionWidth': {
      const at = draft.pages[draft.page]?.sections[e.index];
      if (!draft.layout || !at || (at.width ?? null) === e.width) return draft;
      if (e.width !== null && !dashWidthsFor(at.kind).includes(e.width)) return draft;
      return onPage(draft, (list) =>
        list.map((s, i) => {
          if (i !== e.index) return s;
          const next = { ...s };
          if (e.width) next.width = e.width;
          else delete next.width;
          return next;
        }),
      );
    }
    case 'sectionGroup': {
      const list = draft.pages[draft.page]?.sections ?? [];
      const at = list[e.index];
      if (!at || at.kind === 'heading') return draft;
      if (e.heading !== -1 && list[e.heading]?.kind !== 'heading') return draft;
      if (dashGroupOf(list, e.index) === e.heading) return draft;
      return onPage(draft, (sections) => {
        const rest = sections.filter((_, i) => i !== e.index);
        const heading = e.heading > e.index ? e.heading - 1 : e.heading;
        const after = rest.findIndex((s, i) => i > heading && s.kind === 'heading');
        const to = after === -1 ? rest.length : after;
        return [...rest.slice(0, to), at, ...rest.slice(to)];
      });
    }
    case 'sectionSet': {
      const at = draft.pages[draft.page]?.sections[e.index];
      if (!draft.layout || !at) return draft;
      const next = withSetting(at, e.set);
      return next === at ? draft : onPage(draft, (list) => list.map((s, i) => (i === e.index ? next : s)));
    }
    case 'sectionShowWhen': {
      if (!draft.widgets || (e.when !== null && !dashPageShowWhen(draft).includes(e.when))) return draft;
      const at = draft.pages[draft.page]?.sections[e.index];
      if (!at || (at.showWhen ?? null) === e.when) return draft;
      return onPage(draft, (list) =>
        list.map((s, i) => {
          if (i !== e.index) return s;
          const next = { ...s };
          if (e.when) next.showWhen = e.when;
          else delete next.showWhen;
          return next;
        }),
      );
    }
    case 'sectionRange': {
      if (!Number.isFinite(e.min) || !Number.isFinite(e.max) || e.min >= e.max) return draft;
      const at = draft.pages[draft.page]?.sections[e.index];
      if (at?.kind !== 'gauge' || (at.min === e.min && at.max === e.max)) return draft;
      return onPage(draft, (list) =>
        list.map((s, i) => (i === e.index && s.kind === 'gauge' ? { ...s, min: e.min, max: e.max } : s)),
      );
    }
    case 'sectionAdd': {
      const page = draft.pages[draft.page];
      if (!page || page.sections.length >= DASHBOARD_PAGE_SECTIONS_MAX) return draft;
      const section = forBox(draft, e.section);
      if (!section) return draft;
      const next = onPage(draft, (s) => [...s, section]);
      return e.names ? { ...next, names: { ...draft.names, ...e.names } } : next;
    }
    case 'itemRemove': {
      const at = draft.pages[draft.page]?.sections[e.section];
      // An item that stays (a comparison's second reading, air's temperature) changes nothing.
      if (at && withoutItem(at, e.item) === at) return draft;
      return onPage(draft, (list) => {
        const s = list[e.section];
        if (!s) return list;
        const next = withoutItem(s, e.item);
        return next === null
          ? list.filter((_, i) => i !== e.section)
          : list.map((x, i) => (i === e.section ? next : x));
      });
    }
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
 * A new section as this Home box keeps it: no “All off” chip below 2.16 (a chips section with nothing else is none), a
 * `lights` section's lights up to its most, and below 2.38 none of its widgets and no Show when.
 */
function forBox(
  draft: Pick<DashDraft, 'allOff' | 'lightsMax' | 'widgets' | 'layout'>,
  s: DashboardSection,
): DashboardSection | null {
  if (!draft.widgets && dashIsWidgetKind(s.kind)) return null;
  if (!draft.layout) {
    if (dashIsLayoutKind(s.kind)) return null;
    if (s.width !== undefined) {
      const { width: _gone, ...rest } = s;
      return forBox(draft, rest as DashboardSection);
    }
    if (s.showWhen && LAYOUT_SHOW_WHEN.has(s.showWhen)) {
      const { showWhen: _gone, ...rest } = s;
      return forBox(draft, rest as DashboardSection);
    }
  }
  if (!draft.widgets && s.showWhen !== undefined) {
    const { showWhen: _gone, ...rest } = s;
    return forBox(draft, rest as DashboardSection);
  }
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
    case 'open_now':
      return { ...s, contacts: join(s.contacts, (from as typeof s).contacts, (v) => v, max) };
    case 'compare':
    case 'air':
    case 'colour_light':
      return kept(s, from);
    case 'gauge': {
      const f = from as typeof s;
      // The same reading keeps the range the person set for it.
      return kept(s, f.value === s.value ? { ...f, min: s.min, max: s.max } : f);
    }
    case 'tile': {
      // Another device keeps the tile's look and tap.
      const f = from as typeof s;
      return kept(s, {
        ...f,
        ...(s.icon ? { icon: s.icon } : {}),
        ...(s.tone ? { tone: s.tone } : {}),
        ...(s.tap ? { tap: s.tap } : {}),
      });
    }
    case 'statistics':
      return kept(s, from);
    case 'alerts': {
      const f = from as typeof s;
      const contacts = join(s.contacts ?? [], f.contacts ?? [], (v) => v, 12);
      const humidity = f.humidity ?? s.humidity;
      return {
        ...s,
        ...(contacts.length > 0 ? { contacts } : {}),
        ...(humidity ? { humidity } : {}),
        ...(s.limit === undefined && f.limit !== undefined ? { limit: f.limit } : {}),
        ...(s.minutes === undefined && f.minutes !== undefined ? { minutes: f.minutes } : {}),
      };
    }
    case 'power_filter':
    case 'distribution':
      return { ...s, values: join(s.values, (from as typeof s).values, (v) => v, max) };
    default:
      return s;
  }
}

/** A picked section in place of `s`, keeping what the person set on it: its title, when it shows and its width. */
function kept(s: DashboardSection, from: DashboardSection): DashboardSection {
  return {
    ...from,
    ...(s.title ? { title: s.title } : {}),
    ...(s.showWhen ? { showWhen: s.showWhen } : {}),
    ...(s.width ? { width: s.width } : {}),
  } as DashboardSection;
}

/**
 * Whether the picker for more of a section starts from what it has, and its picks take their place: a comparison, air,
 * a coloured light and a gauge, whose items each have their place.
 */
export function dashPickReplaces(kind: DashboardSectionKind): boolean {
  return (
    kind === 'compare' ||
    kind === 'air' ||
    kind === 'colour_light' ||
    kind === 'gauge' ||
    kind === 'tile' ||
    kind === 'statistics'
  );
}

/** Whether a section's items can be added to: a kind that names things. */
export function dashCanAddItems(s: DashboardSection): boolean {
  const pick = dashPickKind(s.kind);
  return pick !== null && pick !== 'note' && pick !== 'heading';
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
  range: { kind: string; unit?: string; states?: readonly string[]; min?: number; max?: number } | null;
}

/** The word of a value after its device's id (`humidity` of `bath-fan.humidity`). */
const wordOf = (v: Pick<DashPickValue, 'value' | 'device'>) =>
  v.value.startsWith(`${v.device}.`) ? v.value.slice(v.device.length + 1) : v.value;

/** What a value is to an air widget: its temperature, its humidity or its fan; null for anything else. */
export function dashAirSlot(v: DashPickValue): 'temperature' | 'humidity' | 'fan' | null {
  const r = v.reading;
  const word = wordOf(v).toLowerCase();
  const unit = r?.kind === 'number' ? r.unit : v.range?.unit;
  if (unit === '°C' && !v.writable) return 'temperature';
  if (/humid/.test(word) && unit === '%' && !v.writable) return 'humidity';
  if (
    v.deviceKind === 'ventilation' &&
    !/battery|filter|humid/.test(word) &&
    (r?.kind === 'on' ||
      r?.kind === 'state' ||
      unit === '%' ||
      (!r && (v.range?.kind === 'on' || v.range?.kind === 'state')))
  )
    return 'fan';
  return null;
}

/** The unit of a number a value reads, or would read; null for anything else. */
export function dashPickUnit(v: DashPickValue): string | null {
  return v.reading?.kind === 'number' ? v.reading.unit : v.reading === null ? (v.range?.unit ?? null) : null;
}

/** A round number at or above `x`: 1, 2 or 5 times a power of ten. */
function roundUp(x: number): number {
  if (x <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(x));
  return ([1, 2, 5, 10].find((m) => m * p >= x) ?? 10) * p;
}

/**
 * A gauge's first range for a reading: its own range where it has one, 0 to 100 for a percentage, 0 to 40 °C, else 0
 * to a round number past twice its reading now. The person sets it after.
 */
export function dashGaugeRange(v: DashPickValue): { min: number; max: number } {
  const range = v.range;
  if (range?.min !== undefined && range.max !== undefined && range.min < range.max)
    return { min: range.min, max: range.max };
  const unit = dashPickUnit(v);
  if (unit === '%') return { min: 0, max: 100 };
  if (unit === '°C') return { min: 0, max: 40 };
  const now = v.reading?.kind === 'number' ? v.reading.value : 0;
  if (now < 0) return { min: -roundUp(-now * 2), max: roundUp(Math.max(1, -now)) };
  return { min: 0, max: roundUp(Math.max(1, now * 2)) };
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
    // Contacts that say open or closed themselves; a gate's command can't say whether it closed.
    case 'open_now':
      return !v.writable && (r?.kind === 'open' || (r === null && v.deviceKind === 'contact'));
    case 'compare':
    case 'gauge':
      return dashPickUnit(v) !== null;
    case 'air':
      return dashAirSlot(v) !== null;
    case 'colour_light':
      return dashPickFits('lights', v);
    // A device to switch, or one whose state shows on the tile.
    case 'tile':
      return dashPickFits('switches', v) || dashPickFits('lights', v) || dashPickFits('blinds', v);
    case 'alerts':
      return dashPickFits('open_now', v) || dashAirSlot(v) === 'humidity';
    case 'power_filter':
    case 'distribution':
      return dashPickUnit(v) === 'W';
    case 'statistics':
      return dashPickUnit(v) !== null;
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
  /** A gauge's range; without it, `dashGaugeRange` of its reading. */
  range?: { min: number; max: number };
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
    case 'open_now': {
      const contacts = ids.slice(0, DASH_KIND_MAX.open_now);
      return contacts.length > 0 ? { section: { kind, contacts }, names } : null;
    }
    case 'compare': {
      // One unit: the first reading's.
      const unit = values[0] ? dashPickUnit(values[0]) : null;
      const same = values.filter((v) => unit !== null && dashPickUnit(v) === unit).map((v) => v.value);
      return same.length >= (DASH_KIND_MIN.compare ?? 2) ? { section: { kind, values: same }, names } : null;
    }
    case 'air': {
      const slot = (want: 'temperature' | 'humidity' | 'fan') => {
        const own = values.find((v) => dashAirSlot(v) === want);
        if (own) return own;
        // Not picked: the same device's, then the same room's.
        const near = (picks.deviceValues ?? []).filter((v) => dashAirSlot(v) === want);
        return (
          near.find((v) => values.some((p) => p.device === v.device)) ??
          (want === 'fan' ? undefined : near.find((v) => values.some((p) => p.room && p.room === v.room)))
        );
      };
      const temperature = slot('temperature');
      const humidity = slot('humidity');
      const fan = slot('fan');
      if (!temperature || !humidity) return null;
      for (const v of [temperature, humidity, fan]) if (v) names[v.value] = v.name;
      return {
        section: {
          kind,
          temperature: temperature.value,
          humidity: humidity.value,
          ...(fan ? { fan: fan.value } : {}),
        },
        names,
      };
    }
    case 'colour_light': {
      const light = oncePerChannel(values)[0];
      if (!light) return null;
      names[light.device] = light.deviceName;
      return { section: { kind, light: light.value }, names };
    }
    case 'gauge': {
      const v = values[0];
      if (!v) return null;
      const range = picks.range && picks.range.min < picks.range.max ? picks.range : dashGaugeRange(v);
      return { section: { kind, value: v.value, min: range.min, max: range.max }, names };
    }
    case 'heading': {
      const title = (picks.text ?? '').trim().slice(0, 40);
      return title ? { section: { kind, title }, names } : null;
    }
    case 'tile': {
      const v = oncePerChannel(values)[0];
      if (!v) return null;
      if (v.deviceKind === 'light') names[v.device] = v.deviceName;
      return { section: { kind, value: v.value, icon: dashTileIconOf(v) }, names };
    }
    case 'statistics': {
      const v = values[0];
      return v ? { section: { kind, value: v.value }, names } : null;
    }
    case 'alerts': {
      const contacts = values
        .filter((v) => dashPickFits('open_now', v))
        .map((v) => v.value)
        .slice(0, 12);
      const humidity = values.find((v) => dashAirSlot(v) === 'humidity');
      if (contacts.length === 0 && !humidity) return null;
      return {
        section: {
          kind,
          ...(contacts.length > 0 ? { contacts, minutes: DASH_ALERT_MINUTES } : {}),
          ...(humidity ? { humidity: humidity.value, limit: DASH_ALERT_LIMIT } : {}),
        },
        names,
      };
    }
    case 'power_filter':
    case 'distribution': {
      const watts = values.filter((v) => dashPickUnit(v) === 'W').map((v) => v.value);
      if (watts.length === 0) return null;
      return {
        section:
          kind === 'power_filter'
            ? { kind, values: watts, watts: DASH_POWER_WATTS }
            : { kind, values: watts },
        names,
      };
    }
    case 'clock':
    case 'timeline':
    case 'calendar':
    case 'list':
    case 'timers':
    case 'people':
    case 'all_lights':
    case 'energy':
    case 'charger':
    case 'favourites':
    case 'health':
    case 'media':
    case 'holds':
    case 'weather':
    case 'camera':
    case 'garden':
    case 'alarm':
    case 'activity':
    case 'usage':
      return { section: { kind }, names };
  }
}

/** The icon a new tile starts with, from what its device is; the person changes it after. */
export function dashTileIconOf(v: Pick<DashPickValue, 'deviceKind' | 'value' | 'device'>): DashTileIcon {
  const word = wordOf(v).toLowerCase();
  if (v.deviceKind === 'light') return 'lamp';
  if (v.deviceKind === 'blind') return 'blinds';
  if (v.deviceKind === 'ventilation' || /fan/.test(word)) return 'fan';
  if (/speaker|media|music|sonos/.test(word)) return 'speaker';
  return 'switch';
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
    values:
      kind === 'lights' || kind === 'blinds' || kind === 'colour_light' || kind === 'tile'
        ? oncePerChannel(list)
        : list,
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
              ...(range.kind === 'number' ? { min: range.min, max: range.max } : {}),
            }
          : null,
      });
    }
  }
  return out;
}
