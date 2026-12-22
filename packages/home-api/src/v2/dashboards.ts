/**
 * Home API 2.14: dashboards, the home's start screen as the household arranges it (Whombat home.md HOM-252).
 *
 * A dashboard is a stored, ordered set of pages the apps draw as the home's start screen; the first page is where it
 * opens. The Home box keeps up to `HOME_DASHBOARDS_MAX` shared ones and, besides them, up to
 * `HOME_PERSONAL_DASHBOARDS_MAX` personal ones for each person. Each is shared with everyone on the Home box or personal
 * to the person who made it (`maker`), whom nobody else sees it for, not even the owner. Each person picks their own start
 * dashboard (`dashboards.start.set`); without one the apps open Home as before.
 *
 * A dashboard names things by reference only (values, rooms, scenes, its own pages), never by a copy of their names or
 * readings: `dashboard` answers it with what it names resolved (`DashboardView`), and the live `values` messages keep
 * the readings current as they do everywhere else. From 2.15 that answer resolves one page, the one asked for
 * (`dashboard-pages.ts`); below 2.15, every page at once. From 2.16 a page holds more lights, each answered with its
 * level on its row, and an “All off” chip (`dashboard-lights.ts`). A reference to something that went away is listed in
 * `missing` and the apps skip it; nothing breaks.
 *
 * Everyone may make personal dashboards and change or delete their own; shared ones are the owner's and admins'.
 * `dashboards.bringIn` copies a Home Assistant dashboard, read only, through a fixed translation (`madeBy:
 * 'bring_in'`), and the AI move proposes others (`madeBy: 'ai'`, `move-ai.ts`). Every save is checked the same way: each
 * reference exists (`not_found`), the dashboard keeps within the limits below, and each `dashboard` answer it can get
 * fits in one message (`too_big`). The limits keep a dashboard as large as a whole house's within the message ceiling
 * (`HOME_MESSAGE_MAX_BYTES`), so `dashboard` never splits an answer. Changes send `changed` with `dashboards` to the sessions that
 * may see the dashboard (a start choice, to that person's). An asker below 2.14 hears nothing of it. From 2.22
 * `ha.dashboards` says which Home Assistant dashboards people open first and Bring in can make a copy their start
 * (`move-in.ts`).
 */
import { z } from 'zod';
import {
  Count,
  DeviceId,
  DeviceKind,
  FloorId,
  Label,
  Name,
  Reading,
  RoomId,
  SceneId,
  Timestamp,
  ValueId,
} from '../common.js';
import { ValueRange, ValueWord } from '../control.js';
import { homeJsonBytes } from '../sizes.js';
import {
  DASHBOARD_FLOOR_ROOMS_MAX,
  DASHBOARD_PAGE_FLOORS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX_2_15,
  DashboardLightLevel,
  DashboardLightsPlace,
} from './dashboard-lights.js';
import {
  DASHBOARD_PAGE_ITEMS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX,
  DASHBOARD_PAGE_ROOMS_MAX,
  DASHBOARD_PAGE_SCENES_MAX,
  DASHBOARD_PAGE_VALUES_MAX,
  DASHBOARD_PAGES_MAX_BYTES,
} from './dashboard-pages.js';
import type { LightsWhere } from './lights.js';
import { PersonId } from './people.js';
import { HOME_PERSONAL_DASHBOARDS_MAX } from './personal-dashboards.js';

/** The minor of major 2 that brings dashboards. */
export const HOME_DASHBOARDS_MINOR = 14;

/* Limits --------------------------------------------------------------------------------------------------------- */

/**
 * The most shared dashboards a Home box keeps; one more is `full` (`dashboards`). Each person keeps up to
 * `HOME_PERSONAL_DASHBOARDS_MAX` personal ones besides them.
 */
export const HOME_DASHBOARDS_MAX = 16;
/**
 * The most dashboards one person's list holds from 2.16: every shared one and their own personal ones. Below 2.16 the
 * list holds `HOME_DASHBOARDS_MAX`.
 */
export const HOME_DASHBOARDS_LIST_MAX = HOME_DASHBOARDS_MAX + HOME_PERSONAL_DASHBOARDS_MAX;
/** The most pages in one dashboard (from 2.15; 2.14 kept `DASHBOARD_WHOLE_PAGES_MAX`). */
export const DASHBOARD_PAGES_MAX = 40;
/** The most pages in a dashboard's bar (the phone's floating bottom bar). */
export const DASHBOARD_BAR_MAX = 5;
/** The most sections on one page. */
export const DASHBOARD_PAGE_SECTIONS_MAX = 24;
/*
 * 2.14's limits on a whole dashboard, all its pages together. With them, `dashboard` answers a dashboard at every limit
 * at once, with ids and names longer than most, within the message ceiling. A dashboard within them
 * (`dashboardFitsWhole`) is valid whatever its pages hold, and is the only kind an asker below 2.15 opens or saves; a
 * larger one keeps to 2.15's limits on each page and on its size (`dashboard-pages.ts`).
 */
/** The most pages. */
export const DASHBOARD_WHOLE_PAGES_MAX = 32;
/** The most sections. */
export const DASHBOARD_SECTIONS_MAX = 64;
/**
 * The most items all sections hold together: chips, tiles, rows, readings, lights, scenes, blinds and switches, and a
 * greeting's or a climate's values.
 */
export const DASHBOARD_ITEMS_MAX = 128;
/**
 * The most values `dashboard` resolves: each value named once, and beside a light's switch or level the other. The
 * values named are checked against it on every save; a save whose lights' other halves take it past is `too_big`.
 */
export const DASHBOARD_VALUES_MAX = 80;
/** The most rooms named (pages for a room and room tiles). */
export const DASHBOARD_ROOMS_MAX = 24;
/** The most scenes named. */
export const DASHBOARD_SCENES_MAX = 24;
/**
 * The most lights a whole dashboard's answer lists (`DashboardView.lights`): those its sections name, those of the
 * rooms it shows and, with an `all_lights` section, the whole home's. A home with more lists the ones on first. With
 * it, a `lights` section of a dashboard within 2.14's limits names at most 48 lights.
 */
export const DASHBOARD_LIGHTS_MAX = 48;

/** The longest short label on a chip or a reading tile. */
export const DASHBOARD_SHORT_LABEL_MAX = 24;
/** The longest page subtitle. */
export const DASHBOARD_SUBTITLE_MAX = 80;
/** The longest note. */
export const DASHBOARD_NOTE_MAX = 280;

/* Words ---------------------------------------------------------------------------------------------------------- */

/** The Home box's own id for a dashboard. */
export const DashboardId = z.string().regex(/^hb_[a-z2-7]{16}$/);
export type DashboardId = z.infer<typeof DashboardId>;

/** A page's key, unique in its dashboard: a slug (`living-room`). Sections name pages by it. */
export const DashboardPageKey = z.string().regex(/^[a-z0-9-]{1,32}$/);
export type DashboardPageKey = z.infer<typeof DashboardPageKey>;

/** A page's icon, by meaning; the apps draw each from their own icon set. */
export const DASHBOARD_ICONS = [
  'home',
  'sofa',
  'kitchen',
  'dining',
  'bed',
  'kids',
  'bath',
  'shower',
  'toilet',
  'office',
  'desk',
  'stairs',
  'hall',
  'door',
  'gate',
  'garage',
  'carport',
  'car',
  'charger',
  'pool',
  'gym',
  'cinema',
  'game',
  'laundry',
  'storage',
  'tools',
  'technical',
  'garden',
  'tree',
  'greenhouse',
  'shed',
  'horse',
  'outdoor',
  'terrace',
  'sun',
  'moon',
  'bolt',
  'battery',
  'plug',
  'solar',
  'thermometer',
  'flame',
  'snowflake',
  'fan',
  'water',
  'drop',
  'light',
  'lamp',
  'spot',
  'strip',
  'blinds',
  'curtain',
  'lock',
  'shield',
  'camera',
  'people',
] as const;
export const DashboardIcon = z.enum(DASHBOARD_ICONS);
export type DashboardIcon = z.infer<typeof DashboardIcon>;

/** A page's accent, from the chart colours of the apps' tokens; `neutral` has none. */
export const DASHBOARD_ACCENTS = ['blue', 'cyan', 'amber', 'green', 'violet', 'rose', 'neutral'] as const;
export const DashboardAccent = z.enum(DASHBOARD_ACCENTS);
export type DashboardAccent = z.infer<typeof DashboardAccent>;

/** Who made a dashboard: a person, Bring in from Home Assistant, or the AI move (accepted by a person). */
export const DASHBOARD_MADE_BY = ['person', 'bring_in', 'ai'] as const;
export const DashboardMadeBy = z.enum(DASHBOARD_MADE_BY);
export type DashboardMadeBy = z.infer<typeof DashboardMadeBy>;

const ShortLabel = z.string().trim().min(1).max(DASHBOARD_SHORT_LABEL_MAX);

/** Each item once: a list that names one thing twice draws it twice and leaves the edit mode guessing. */
const once = <T extends z.ZodType>(item: T, max: number, key: (v: z.output<T>) => string) =>
  z
    .array(item)
    .min(1)
    .max(max)
    .refine((all) => new Set(all.map(key)).size === all.length, 'each once');

/* Sections ------------------------------------------------------------------------------------------------------- */

/** Every section may have a small upper-case label above it; the apps draw none without one. */
const title = {
  title: Label.optional(),
  showWhen: z.enum(['lights_on', 'playing', 'contact', 'health', 'alerts', 'power', 'tile_on']).optional(),
  width: z.enum(['small', 'third', 'half', 'wide', 'full']).optional(),
};

export const HOME_DASHBOARD_WIDGETS_MINOR = 38;

export const HOME_DASHBOARD_LAYOUT_MINOR = 39;

/** The layout carries references and preferences only. Household data lives on the box under the saved
 * dashboard id. A heading starts a section so its children stay in normal reading and keyboard order. */
const layoutSections = [
  z.strictObject({ kind: z.literal('heading'), ...title, title: Label }),
  z.strictObject({ kind: z.literal('clock'), ...title, hour12: z.boolean().optional() }),
  z.strictObject({
    kind: z.literal('tile'),
    ...title,
    value: ValueId,
    icon: z
      .enum(['lamp', 'blinds', 'fan', 'speaker', 'bulb', 'wind', 'music', 'sofa', 'bed', 'switch'])
      .optional(),
    tone: z.enum(['amber', 'blue', 'teal', 'violet', 'rose', 'gold']).optional(),
    tap: z.enum(['control', 'details']).optional(),
  }),
  z
    .strictObject({
      kind: z.literal('alerts'),
      ...title,
      contacts: once(ValueId, 12, (v) => v).optional(),
      humidity: ValueId.optional(),
      limit: z.number().min(0).max(100).optional(),
      minutes: z.int().min(0).max(1440).optional(),
    })
    .refine((s) => !!s.contacts || !!s.humidity, 'choose a contact or humidity reading'),
  z.strictObject({
    kind: z.literal('power_filter'),
    ...title,
    values: once(ValueId, 16, (v) => v),
    watts: z.number().min(0).max(10000000).optional(),
    room: RoomId.optional(),
  }),
  z.strictObject({ kind: z.literal('statistics'), ...title, value: ValueId }),
  z.strictObject({ kind: z.literal('distribution'), ...title, values: once(ValueId, 16, (v) => v) }),
  z.strictObject({ kind: z.literal('timeline'), ...title }),
  z.strictObject({ kind: z.literal('calendar'), ...title }),
  z.strictObject({ kind: z.literal('list'), ...title }),
  z.strictObject({ kind: z.literal('timers'), ...title }),
] as const;
export const DASHBOARD_LAYOUT_KINDS = layoutSections.map((s) => s.shape.kind.value);
export function dashboardNeedsLayout(pages: readonly DashboardPage[]): boolean {
  return pages.some((page) =>
    page.sections.some(
      (s) =>
        s.width !== undefined ||
        s.showWhen === 'alerts' ||
        s.showWhen === 'power' ||
        s.showWhen === 'tile_on' ||
        DASHBOARD_LAYOUT_KINDS.some((k) => k === s.kind),
    ),
  );
}

/** Live views resolve as the viewer. A dashboard never stores the maker's private rows or media. */
const widgetSections = [
  ...layoutSections,
  z.strictObject({ kind: z.literal('open_now'), ...title, contacts: once(ValueId, 24, (v) => v) }),
  z.strictObject({ kind: z.literal('compare'), ...title, values: once(ValueId, 4, (v) => v).min(2) }),
  z
    .strictObject({
      kind: z.literal('air'),
      ...title,
      temperature: ValueId,
      humidity: ValueId,
      fan: ValueId.optional(),
    })
    .refine((s) => new Set([s.temperature, s.humidity, s.fan]).size === 3, 'distinct air readings'),
  z.strictObject({ kind: z.literal('colour_light'), ...title, light: ValueId }),
  z
    .strictObject({ kind: z.literal('gauge'), ...title, value: ValueId, min: z.number(), max: z.number() })
    .refine((s) => s.min < s.max && Number.isFinite(s.max - s.min), 'increasing gauge range'),
  z.strictObject({ kind: z.literal('favourites'), ...title }),
  z.strictObject({ kind: z.literal('health'), ...title }),
  z.strictObject({ kind: z.literal('media'), ...title }),
  z.strictObject({ kind: z.literal('holds'), ...title }),
  z.strictObject({ kind: z.literal('weather'), ...title }),
  z.strictObject({ kind: z.literal('camera'), ...title }),
  z.strictObject({ kind: z.literal('garden'), ...title }),
  z.strictObject({ kind: z.literal('alarm'), ...title }),
  z.strictObject({ kind: z.literal('activity'), ...title }),
  z.strictObject({ kind: z.literal('usage'), ...title }),
] as const;
export const DASHBOARD_WIDGET_KINDS = widgetSections.map((s) => s.shape.kind.value);
export type DashboardWidgetKind = (typeof DASHBOARD_WIDGET_KINDS)[number];

/** From 2.55, whether a page has the section for gates, garage doors and locks. */
export function dashboardNeedsAccess(pages: readonly DashboardPage[]): boolean {
  return pages.some((page) => page.sections.some((s) => s.kind === 'access'));
}

export function dashboardNeedsWidgets(pages: readonly DashboardPage[]): boolean {
  return pages.some((page) =>
    page.sections.some((s) => s.showWhen !== undefined || DASHBOARD_WIDGET_KINDS.some((k) => k === s.kind)),
  );
}

export const DASHBOARD_FORECAST_SOURCE_MAX = 80;
export const DASHBOARD_FORECAST_HOURS_MAX = 6;
export const DashboardForecast = z.strictObject({
  source: Name.max(DASHBOARD_FORECAST_SOURCE_MAX),
  updated: Timestamp,
  hours: z
    .array(
      z.strictObject({
        at: Timestamp,
        temperature: z.number().min(-100).max(80),
        rain: z.number().min(0).max(100),
        sky: z.enum(['clear', 'cloudy', 'rain', 'snow', 'partly_cloudy']),
      }),
    )
    .min(1)
    .max(DASHBOARD_FORECAST_HOURS_MAX),
});
export type DashboardForecast = z.infer<typeof DashboardForecast>;

/**
 * A chip: a value's reading (with a short label of its own), how many lights are on in the home, or (from 2.16) “All
 * off” for the lights of one place.
 */
export const DashboardChip = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('value'),
    value: ValueId,
    label: ShortLabel.optional(),
    /** The page it opens when tapped. */
    page: DashboardPageKey.optional(),
  }),
  z.strictObject({ kind: z.literal('lights_on'), page: DashboardPageKey.optional() }),
  /**
   * From 2.16, “All off”, shown while any light of its place is on: the floor or the room it names, else the whole
   * home. A tap asks first, saying how many are on, then calls `lights.off` there (`dashboardLightsOffWhere`).
   */
  z.strictObject({ kind: z.literal('lights_off'), where: DashboardLightsPlace.optional() }),
]);
export type DashboardChip = z.infer<typeof DashboardChip>;

/** What `lights.off` an “All off” chip calls: its floor or room, or the whole home. */
export function dashboardLightsOffWhere(chip: { where?: DashboardLightsPlace | undefined }): LightsWhere {
  if (!chip.where) return { home: true };
  return 'floor' in chip.where ? { floor: chip.where.floor } : { room: chip.where.room };
}

/** A room's tile: the room's lights on (lit while any is), and up to three readings of its own. */
export const DashboardRoomTile = z.strictObject({
  room: RoomId,
  page: DashboardPageKey.optional(),
  temperature: ValueId.optional(),
  humidity: ValueId.optional(),
  /** One more reading, a word or a number (a window open, the air's quality). */
  status: ValueId.optional(),
});
export type DashboardRoomTile = z.infer<typeof DashboardRoomTile>;

export const DashboardSection = z.discriminatedUnion('kind', [
  /** “Good morning”, the date, outside temperature and wind, and the home's mode as a chip when `mode`. */
  z.strictObject({
    kind: z.literal('greeting'),
    ...title,
    temperature: ValueId.optional(),
    wind: ValueId.optional(),
    mode: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('chips'),
    ...title,
    chips: z.array(DashboardChip).min(1).max(6),
  }),
  /** The household's shared presence (`presence`): home or away for each person who shares it. */
  z.strictObject({ kind: z.literal('people'), ...title }),
  z.strictObject({
    kind: z.literal('rooms'),
    ...title,
    style: z.enum(['tiles', 'rows']),
    rooms: once(DashboardRoomTile, 32, (t) => t.room),
  }),
  /** Rows that open other pages of this dashboard, each with one reading. */
  z.strictObject({
    kind: z.literal('pages'),
    ...title,
    pages: once(z.strictObject({ page: DashboardPageKey, status: ValueId.optional() }), 16, (p) => p.page),
  }),
  /** Stat tiles: a big number with its unit; with `chart`, today's line from `history` under it. */
  z.strictObject({
    kind: z.literal('readings'),
    ...title,
    items: z
      .array(z.strictObject({ value: ValueId, label: ShortLabel.optional(), chart: z.boolean() }))
      .min(1)
      .max(12),
  }),
  /**
   * A switch per light and, for a dimmable one, a dimmer. A light is named by its switch or its level; `dashboard`
   * resolves both, from 2.16 as one row of `lights` with its level. `all` adds an “All lights” row for these. Up to
   * `DASHBOARD_PAGE_LIGHTS_MAX` from 2.16; 48 before (`DASHBOARD_PAGE_LIGHTS_MAX_2_15`).
   */
  z.strictObject({
    kind: z.literal('lights'),
    ...title,
    lights: once(ValueId, DASHBOARD_PAGE_LIGHTS_MAX, (v) => v),
    all: z.boolean(),
  }),
  /** Every light that is on now in the whole home, with “All lights off” (`lights.off`). */
  z.strictObject({ kind: z.literal('all_lights'), ...title }),
  /** Scene buttons (`scenes.apply`). */
  z.strictObject({ kind: z.literal('scenes'), ...title, scenes: once(SceneId, 12, (s) => s) }),
  /** ▲ ■ ▼ rows. */
  z.strictObject({ kind: z.literal('blinds'), ...title, blinds: once(ValueId, 24, (v) => v) }),
  /** One climate: its temperature, and where it has them its set point (− +), humidity, floor and mode. */
  z.strictObject({
    kind: z.literal('climate'),
    ...title,
    temperature: ValueId,
    setpoint: ValueId.optional(),
    humidity: ValueId.optional(),
    floor: ValueId.optional(),
    mode: ValueId.optional(),
  }),
  /** Rows with a switch where the value can be controlled, else its reading (doors, gates, locks, energy switches). */
  z.strictObject({
    kind: z.literal('switches'),
    ...title,
    items: once(z.strictObject({ value: ValueId, label: Label.optional() }), 32, (i) => i.value),
  }),
  /** The home's energy now (sun, grid, battery, house), as the Energy tab has it (`energy`). */
  z.strictObject({ kind: z.literal('energy'), ...title }),
  /** The home's car charger, as the Energy tab has it. */
  z.strictObject({ kind: z.literal('charger'), ...title }),
  /** From 2.55: gates, garage doors and locks with their buttons (`access`). Without `devices`, all of them. */
  z.strictObject({ kind: z.literal('access'), ...title, devices: once(DeviceId, 12, (d) => d).optional() }),
  z.strictObject({
    kind: z.literal('note'),
    ...title,
    text: z.string().trim().min(1).max(DASHBOARD_NOTE_MAX),
  }),
  ...widgetSections,
]);
export type DashboardSection = z.infer<typeof DashboardSection>;
export type DashboardSectionKind = DashboardSection['kind'];
export const DASHBOARD_SECTION_KINDS = DashboardSection.options.map(
  (o) => o.shape.kind.value,
) as readonly DashboardSectionKind[];

/* Pages and dashboards ------------------------------------------------------------------------------------------- */

export const DashboardPage = z.strictObject({
  key: DashboardPageKey,
  title: Name,
  subtitle: z.string().trim().min(1).max(DASHBOARD_SUBTITLE_MAX).optional(),
  icon: DashboardIcon,
  accent: DashboardAccent,
  /** A room's page: its header adds the room's floor and “n of m lights”. */
  room: RoomId.nullable(),
  /** In the dashboard's bar, at most `DASHBOARD_BAR_MAX` pages. */
  bar: z.boolean(),
  sections: z.array(DashboardSection).max(DASHBOARD_PAGE_SECTIONS_MAX),
});
export type DashboardPage = z.infer<typeof DashboardPage>;

/** Everything a dashboard names, each once, in the order its pages name them. */
export interface DashboardRefs {
  /** Every value it names, wherever: what the Home box checks exists. */
  values: string[];
  /** The values its `lights` sections name: from 2.16 the answer lists each as a light, with its level. */
  lights: string[];
  /** The values it names outside its `lights` sections: from 2.16 the answer's `values`. */
  others: string[];
  /** Its own rooms, its tiles', and those its “All off” chips name. */
  rooms: string[];
  /** The floors its “All off” chips name. */
  floors: string[];
  scenes: string[];
  /** The pages its sections open, by key. */
  pages: string[];
  /** How many items its sections hold (`DASHBOARD_ITEMS_MAX`), each mention counted. */
  items: number;
}

/** What a dashboard names: what the Home box checks on a save and resolves in `dashboard`. */
export function dashboardRefs(pages: readonly DashboardPage[]): DashboardRefs {
  const values = new Set<string>();
  const lights = new Set<string>();
  const others = new Set<string>();
  const rooms = new Set<string>();
  const floors = new Set<string>();
  const scenes = new Set<string>();
  const links = new Set<string>();
  let items = 0;
  const value = (v: string | undefined, light = false) => {
    if (v === undefined) return;
    values.add(v);
    (light ? lights : others).add(v);
    items++;
  };
  const link = (p: string | undefined) => {
    if (p !== undefined) links.add(p);
  };
  for (const page of pages) {
    if (page.room !== null) rooms.add(page.room);
    for (const section of page.sections) {
      switch (section.kind) {
        case 'alerts':
          for (const id of section.contacts ?? []) value(id);
          value(section.humidity);
          break;
        case 'power_filter':
          if (section.room) rooms.add(section.room);
          for (const id of section.values) value(id);
          break;
        case 'open_now':
          for (const id of section.contacts) value(id);
          break;
        case 'distribution':
        case 'compare':
          for (const id of section.values) value(id);
          break;
        case 'air':
          value(section.temperature);
          value(section.humidity);
          value(section.fan);
          break;
        case 'colour_light':
          value(section.light);
          break;
        case 'tile':
        case 'statistics':
        case 'gauge':
          value(section.value);
          break;
        case 'greeting':
          value(section.temperature);
          value(section.wind);
          break;
        case 'chips':
          for (const chip of section.chips) {
            if (chip.kind === 'value') value(chip.value);
            else items++;
            if (chip.kind === 'lights_off') {
              if (chip.where && 'room' in chip.where) rooms.add(chip.where.room);
              if (chip.where && 'floor' in chip.where) floors.add(chip.where.floor);
            } else link(chip.page);
          }
          break;
        case 'rooms':
          for (const tile of section.rooms) {
            rooms.add(tile.room);
            items++;
            link(tile.page);
            value(tile.temperature);
            value(tile.humidity);
            value(tile.status);
          }
          break;
        case 'pages':
          for (const row of section.pages) {
            link(row.page);
            items++;
            value(row.status);
          }
          break;
        case 'readings':
          for (const item of section.items) value(item.value);
          break;
        case 'lights':
          for (const v of section.lights) value(v, true);
          break;
        case 'scenes':
          for (const s of section.scenes) scenes.add(s);
          items += section.scenes.length;
          break;
        case 'blinds':
          for (const v of section.blinds) value(v);
          break;
        case 'climate':
          value(section.temperature);
          value(section.setpoint);
          value(section.humidity);
          value(section.floor);
          value(section.mode);
          break;
        case 'switches':
          for (const item of section.items) value(item.value);
          break;
        case 'people':
        case 'all_lights':
        case 'energy':
        case 'charger':
        case 'note':
          break;
      }
    }
  }
  return {
    values: [...values],
    lights: [...lights],
    others: [...others],
    rooms: [...rooms],
    floors: [...floors],
    scenes: [...scenes],
    pages: [...links],
    items,
  };
}

/**
 * What one page's answer resolves (from 2.15): the values, scenes and items its sections name, and the rooms it shows,
 * which are its own, its tiles' and those of the pages it opens (a row for a room's page says that room's lights on).
 * A key the dashboard doesn't have is its first page, as `dashboard` answers it.
 */
export function dashboardPageRefs(pages: readonly DashboardPage[], key: string | undefined): DashboardRefs {
  const page = pages.find((p) => p.key === key) ?? pages[0];
  if (!page)
    return { values: [], lights: [], others: [], rooms: [], floors: [], scenes: [], pages: [], items: 0 };
  const refs = dashboardRefs([page]);
  const rooms = new Set(refs.rooms);
  for (const link of refs.pages) {
    const room = pages.find((p) => p.key === link)?.room;
    if (room) rooms.add(room);
  }
  return { ...refs, rooms: [...rooms] };
}

/** Whether every `lights` section names at most `max` lights. */
const lightsWithin = (pages: readonly DashboardPage[], max: number) =>
  pages.every((p) => p.sections.every((s) => s.kind !== 'lights' || s.lights.length <= max));

/**
 * Whether a dashboard keeps within 2.14's limits on a whole dashboard: answered whole, all its pages at once, to an
 * asker below 2.15, and valid whatever one of its pages holds. Its `lights` sections name at most 48 lights each, as
 * 2.14's did.
 */
export function dashboardFitsWhole(pages: readonly DashboardPage[]): boolean {
  if (pages.length > DASHBOARD_WHOLE_PAGES_MAX) return false;
  if (pages.reduce((n, p) => n + p.sections.length, 0) > DASHBOARD_SECTIONS_MAX) return false;
  if (!lightsWithin(pages, DASHBOARD_LIGHTS_MAX)) return false;
  const refs = dashboardRefs(pages);
  return (
    refs.items <= DASHBOARD_ITEMS_MAX &&
    refs.values.length <= DASHBOARD_VALUES_MAX &&
    refs.rooms.length <= DASHBOARD_ROOMS_MAX &&
    refs.scenes.length <= DASHBOARD_SCENES_MAX
  );
}

/**
 * Whether each page keeps within the limits of a page: from 2.16 its values besides its lights, and its lights
 * (`lights` true); 2.15 counted a `lights` section's lights among the values. Without `report` it only answers.
 */
function pagesWithin(
  pages: readonly DashboardPage[],
  lights: boolean,
  report?: (page: number, message: string) => void,
): boolean {
  let within = true;
  pages.forEach((page, i) => {
    const refs = dashboardPageRefs(pages, page.key);
    const over = (n: number, max: number, what: string) => {
      if (n <= max) return;
      within = false;
      report?.(i, `at most ${max} ${what} on a page`);
    };
    over(refs.items, DASHBOARD_PAGE_ITEMS_MAX, 'items');
    over((lights ? refs.others : refs.values).length, DASHBOARD_PAGE_VALUES_MAX, 'values');
    if (lights) over(refs.lights.length, DASHBOARD_PAGE_LIGHTS_MAX, 'lights');
    over(refs.rooms.length, DASHBOARD_PAGE_ROOMS_MAX, 'rooms');
    over(refs.scenes.length, DASHBOARD_PAGE_SCENES_MAX, 'scenes');
  });
  return within;
}

/**
 * The checks across pages: keys once, the bar, links only to its own pages, the floors each page's “All off” chips
 * name, and the limits: 2.14's on the whole dashboard, or else those on each page (from 2.16 its lights apart from its
 * values) and on the pages' size together.
 */
function checkPages(pages: readonly DashboardPage[], ctx: z.RefinementCtx): void {
  const keys = new Set<string>();
  pages.forEach((page, i) => {
    if (keys.has(page.key)) ctx.addIssue({ code: 'custom', path: [i, 'key'], message: 'each page key once' });
    keys.add(page.key);
    if (dashboardRefs([page]).floors.length > DASHBOARD_PAGE_FLOORS_MAX)
      ctx.addIssue({
        code: 'custom',
        path: [i],
        message: `at most ${DASHBOARD_PAGE_FLOORS_MAX} floors on a page`,
      });
  });
  if (pages.filter((p) => p.bar).length > DASHBOARD_BAR_MAX)
    ctx.addIssue({ code: 'custom', path: [], message: `at most ${DASHBOARD_BAR_MAX} pages in the bar` });
  for (const key of dashboardRefs(pages).pages)
    if (!keys.has(key)) ctx.addIssue({ code: 'custom', path: [], message: `no page ${key}` });
  if (dashboardFitsWhole(pages)) return;
  pagesWithin(pages, true, (i, message) => ctx.addIssue({ code: 'custom', path: [i], message }));
  if (homeJsonBytes(pages) > DASHBOARD_PAGES_MAX_BYTES)
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `at most ${DASHBOARD_PAGES_MAX_BYTES} bytes of pages`,
    });
}

/**
 * A dashboard's pages as an asker below 2.16 hears them: without “All off” chips, and without a chips section left
 * with none. The same array when there is none.
 */
export function dashboardPagesBefore216<P extends DashboardPage>(pages: readonly P[]): readonly P[] {
  const has = (s: DashboardSection) => s.kind === 'chips' && s.chips.some((c) => c.kind === 'lights_off');
  if (!pages.some((p) => p.sections.some(has))) return pages;
  return pages.map((page) => {
    if (!page.sections.some(has)) return page;
    const sections = page.sections.flatMap((s) => {
      if (!has(s) || s.kind !== 'chips') return [s];
      const chips = s.chips.filter((c) => c.kind !== 'lights_off');
      return chips.length > 0 ? [{ ...s, chips }] : [];
    });
    return { ...page, sections };
  });
}

/**
 * Whether an asker below 2.16 reads a dashboard as it is: no “All off” chip, at most 48 lights in each `lights`
 * section, and within 2.14's limits on a whole dashboard or else 2.15's on each page (a `lights` section's lights
 * counted among the values) and on the pages' size. Its pages' links and bar are checked by the schema already.
 */
export function dashboardFitsBefore216(pages: readonly DashboardPage[]): boolean {
  if (dashboardPagesBefore216(pages) !== pages) return false;
  if (!lightsWithin(pages, DASHBOARD_PAGE_LIGHTS_MAX_2_15)) return false;
  if (dashboardFitsWhole(pages)) return true;
  return pagesWithin(pages, false) && homeJsonBytes(pages) <= DASHBOARD_PAGES_MAX_BYTES;
}

/** A dashboard's pages, the first where it opens. */
export const DashboardPages = z
  .array(DashboardPage)
  .min(1)
  .max(DASHBOARD_PAGES_MAX)
  .superRefine((pages, ctx) => checkPages(pages, ctx));

/**
 * A dashboard as a person, Bring in or the AI move saves it: a new one without `id`, or one that replaces the
 * dashboard `id`.
 */
export const DashboardInput = z.strictObject({
  id: DashboardId.optional(),
  name: Name,
  /** True: everyone on the Home box sees it (owners and admins save it). False: only its maker. */
  shared: z.boolean(),
  pages: DashboardPages,
});
export type DashboardInput = z.infer<typeof DashboardInput>;

/** A dashboard as the Home box keeps it. */
export const Dashboard = z.object({
  id: DashboardId,
  name: Name,
  shared: z.boolean(),
  /** The person who made it (who brought it in, or accepted the AI's). Their later edits keep `madeBy`. */
  maker: PersonId,
  madeBy: DashboardMadeBy,
  /** One more with every save; `dashboards.save` with an older `revision` is a `conflict`. */
  revision: z.number().int().min(1),
  changed: Timestamp,
  pages: DashboardPages,
});
export type Dashboard = z.infer<typeof Dashboard>;

/* Calls ---------------------------------------------------------------------------------------------------------- */

export const HomeDashboardsNothing = z.strictObject({});

/** A dashboard as the list shows it. `mine`: the asker made it. */
export const DashboardSummary = z.object({
  id: DashboardId,
  name: Name,
  shared: z.boolean(),
  maker: PersonId,
  mine: z.boolean(),
  madeBy: DashboardMadeBy,
  pages: z.number().int().min(1).max(DASHBOARD_PAGES_MAX),
  changed: Timestamp,
});
export type DashboardSummary = z.infer<typeof DashboardSummary>;

/**
 * The dashboards this person may see, shared ones first, then by name; and their own start dashboard. From 2.16 every
 * one: the shared ones and their own personal ones. Below 2.16 at most `HOME_DASHBOARDS_MAX`: past it, their own and
 * their start stay and the last shared ones are left out (`answerForMinor`).
 */
export const DashboardsList = z.object({
  dashboards: z.array(DashboardSummary).max(HOME_DASHBOARDS_LIST_MAX),
  start: DashboardId.nullable(),
});
export type DashboardsList = z.infer<typeof DashboardsList>;

export const DashboardRef = z.strictObject({ id: DashboardId });

/**
 * Open a dashboard. From 2.15 on `page`, the page to resolve: the first page without one, and without a page of that
 * key (a link to a page that went away still opens the dashboard). Below 2.15 there is no `page`: every page resolves.
 */
export const DashboardViewInput = z.strictObject({ id: DashboardId, page: DashboardPageKey.optional() });
export type DashboardViewInput = z.infer<typeof DashboardViewInput>;

/**
 * A value a dashboard names, as `FavouriteRow`'s `value` gives it, less what the answer has elsewhere: its device is
 * `deviceOfValue(value)` and its room's name is in `rooms` for a room the dashboard shows. Its reading follows the live
 * `values` messages from here.
 */
export const DashboardValue = z.object({
  /** When the box last heard the reading and whether it is still current. Absence proves nothing. */
  /** 2.39. Start of the current state when known, distinct from a repeated observation. */
  changed: Timestamp.optional(),
  observed: Timestamp.optional(),
  fresh: z.boolean().optional(),
  value: ValueId,
  deviceName: Name,
  name: Name,
  deviceKind: DeviceKind,
  room: RoomId.nullable(),
  reading: Reading.nullable(),
  /** How to control it (`control`'s `control` word and range); null when it is only read. */
  control: z.object({ word: ValueWord, range: ValueRange }).nullable(),
});
export type DashboardValue = z.infer<typeof DashboardValue>;

/** A room the dashboard shows: its name, its floor's and its lights now. */
export const DashboardRoom = z.object({
  room: RoomId,
  name: Name,
  /** Its floor's name; null for a room on no floor. */
  floor: Name.nullable(),
  lightsOn: Count,
  lightsTotal: Count,
});
export type DashboardRoom = z.infer<typeof DashboardRoom>;

/**
 * A light, by its switch (or by its level when it has none), with whether it is on now; the apps keep `on` and the
 * rooms' counts current from `values`. From 2.16 a light a `lights` section names carries what draws and controls it,
 * since its switch and level are no values of the answer then: `control` and `level`. Another light may carry them too,
 * while the answer has room: both on a page of all the lights, elsewhere `control`, with the level of a light that has
 * nothing else. A Home box from before this leaves both out.
 */
export const DashboardLight = z.object({
  value: ValueId,
  name: Name,
  room: RoomId.nullable(),
  on: z.boolean(),
  /** From 2.16: whether `value` is set from here; false: it is only read. Absent: the answer doesn't say. */
  control: z.boolean().optional(),
  /**
   * From 2.16: its level, which may be `value` itself; null when it only switches. Absent: the answer doesn't say. A
   * light without a switch is switched by its level, to 100 and 0.
   */
  level: DashboardLightLevel.nullable().optional(),
});
export type DashboardLight = z.infer<typeof DashboardLight>;

/**
 * From 2.16, a floor an “All off” chip names: its name, its rooms (so a light's room says it is on this floor) and its
 * lights now. The apps keep `lightsOn` current from `values` as they do a room's.
 */
export const DashboardFloor = z.object({
  floor: FloorId,
  name: Name,
  rooms: z.array(RoomId).max(DASHBOARD_FLOOR_ROOMS_MAX),
  lightsOn: Count,
  lightsTotal: Count,
});
export type DashboardFloor = z.infer<typeof DashboardFloor>;

export const DashboardScene = z.object({ scene: SceneId, name: Name, room: RoomId.nullable() });
export type DashboardScene = z.infer<typeof DashboardScene>;

/** Something the dashboard names that is gone; the apps skip it. */
export const DashboardMissing = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('value'), value: ValueId }),
  z.object({ kind: z.literal('room'), room: RoomId }),
  z.object({ kind: z.literal('scene'), scene: SceneId }),
  /** From 2.16: a floor an “All off” chip names. */
  z.object({ kind: z.literal('floor'), floor: FloorId }),
]);
export type DashboardMissing = z.infer<typeof DashboardMissing>;

/**
 * A dashboard with everything to draw a page of it: the whole dashboard, every page and section as it is kept, and what
 * the page `page` names resolved (`dashboardPageRefs`). Below 2.15 there is no `page`, and what every page names is
 * resolved.
 */
export const DashboardView = z.object({
  forecast: DashboardForecast.nullable().optional(),
  dashboard: Dashboard,
  mine: z.boolean(),
  /** From 2.15: the page resolved, the one asked for or else the first. */
  page: DashboardPageKey.optional(),
  /**
   * The values it names, with blinds' Stops where the answer has room. From 2.16 those it names outside its `lights`
   * sections; below 2.16 also those, and beside a light's switch or level the other.
   */
  values: z.array(DashboardValue).max(DASHBOARD_VALUES_MAX),
  /** The rooms it names (its own, its tiles', those its pages open and, from 2.16, its “All off” chips'). */
  rooms: z.array(DashboardRoom).max(DASHBOARD_ROOMS_MAX),
  /**
   * From 2.16, every light its `lights` sections name, with `control` and `level`; then those of the rooms it shows, of
   * the floors its chips name and, with `all_lights`, every light of the home, on first, while the answer fits one
   * message. Below 2.16 the lights it names, those of the rooms it shows and, with `all_lights`, every light of the
   * home; on first, at most 48.
   */
  lights: z.array(DashboardLight).max(DASHBOARD_PAGE_LIGHTS_MAX),
  scenes: z.array(DashboardScene).max(DASHBOARD_SCENES_MAX),
  /** From 2.16: the floors its “All off” chips name. */
  floors: z.array(DashboardFloor).max(DASHBOARD_PAGE_FLOORS_MAX).optional(),
  missing: z
    .array(DashboardMissing)
    .max(
      DASHBOARD_PAGE_VALUES_MAX +
        DASHBOARD_PAGE_LIGHTS_MAX +
        DASHBOARD_ROOMS_MAX +
        DASHBOARD_SCENES_MAX +
        DASHBOARD_PAGE_FLOORS_MAX,
    ),
});
export type DashboardView = z.infer<typeof DashboardView>;

/**
 * Save a dashboard: a new one (no `id`), or replace one. With `revision`, only while the dashboard is still at that
 * revision (else `conflict`). A personal dashboard is its maker's to change; a shared one, or making one shared, needs
 * an admin (the Home box checks the stored one too: a shared one stays an admin's even when saved as personal).
 */
export const DashboardsSaveInput = z.strictObject({
  dashboard: DashboardInput,
  revision: z.number().int().min(1).optional(),
});
export type DashboardsSaveInput = z.infer<typeof DashboardsSaveInput>;

/** The least role `dashboards.save` needs for this input: a shared dashboard is an admin's. */
export function dashboardsSaveNeed(input: unknown): 'admin' | 'member' {
  const read = DashboardsSaveInput.safeParse(input);
  return !read.success || read.data.dashboard.shared ? 'admin' : 'member';
}

/** Delete a dashboard: one's own personal one, or (owners and admins) a shared one. Start choices of it go back to none. */
export const DashboardsDeleteOutput = z.object({ deleted: z.literal(true) });

/** Choose this person's own start dashboard, one they may see; null: none, Home opens as before. */
export const DashboardsStartSetInput = z.strictObject({ id: DashboardId.nullable() });
export const DashboardsStartSetOutput = z.object({ start: DashboardId.nullable() });

/* Home Assistant's dashboards ------------------------------------------------------------------------------------ */

/** A Home Assistant dashboard by its url path; `lovelace` is its default one. */
export const HaDashboardPath = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export type HaDashboardPath = z.infer<typeof HaDashboardPath>;

/** The most Home Assistant dashboards `ha.dashboards` lists. */
export const HA_DASHBOARDS_MAX = 64;

/**
 * One of Home Assistant's dashboards, as the Home box read it through its connection: its views and cards, and how many
 * of them are custom cards (which Bring in can't copy and the AI move may). Its title is Home Assistant's text, data
 * to show, never an instruction.
 */
export const HaDashboard = z.object({
  path: HaDashboardPath,
  title: Name,
  views: Count,
  cards: Count,
  customCards: Count,
  /** When Home last brought this one in; null when it never did. */
  broughtIn: Timestamp.nullable(),
});
export type HaDashboard = z.infer<typeof HaDashboard>;

/**
 * From 2.22 (`move-in.ts`): the Home Assistant dashboards people open first, so each finds their own start again.
 * `yours`: the one the asker's own Home Assistant user opens first, by the Home Assistant person Bring in matched to
 * them; `home`: the one Home Assistant opens first for everyone; `matched`: every one someone on the Home box opens
 * first, each once and in path order, never saying whose. Each names a dashboard `dashboards` lists: a person whose Home
 * Assistant opens another page first (Energy, Map) has none here. `files` says whether they come from Home Assistant's
 * folder (everyone's own choices) or only from the Home box's connection (Home Assistant's own and its user's).
 */
export const HaDashboardsRecommended = z.object({
  yours: HaDashboardPath.nullable(),
  home: HaDashboardPath.nullable(),
  matched: z.array(HaDashboardPath).max(HA_DASHBOARDS_MAX),
  /** Unambiguous, nonempty copies the asker may open, by source path. A title alone never identifies one. */
  copies: z
    .array(z.object({ path: HaDashboardPath, id: DashboardId }))
    .max(HA_DASHBOARDS_MAX)
    .optional(),
  files: z.boolean(),
});
export type HaDashboardsRecommended = z.infer<typeof HaDashboardsRecommended>;

export const HaDashboards = z.object({
  dashboards: z.array(HaDashboard).max(HA_DASHBOARDS_MAX),
  /**
   * From 2.22: which of them people open first; null while the Home box knows nothing of it. Absent below 2.22
   * (`answerForMinor`).
   */
  recommended: HaDashboardsRecommended.nullable().optional(),
});
export type HaDashboards = z.infer<typeof HaDashboards>;

/**
 * From 2.22: whose start the copy becomes as it is saved. `me`: the asker's own (as `dashboards.start.set`).
 * `matched`: a shared copy only: the start of everyone on the Home box whose Home Assistant opens that dashboard first
 * (`HaDashboardsRecommended.matched`) and who has chosen no start of their own here, the asker among them; it never
 * says whose. Without it nobody's start changes.
 */
export const DASHBOARD_START_FOR = ['me', 'matched'] as const;
export const DashboardStartFor = z.enum(DASHBOARD_START_FOR);
export type DashboardStartFor = z.infer<typeof DashboardStartFor>;

/**
 * Bring in one Home Assistant dashboard: the Home box reads it (read only), translates it by fixed rules, and saves it
 * as its asker's (`madeBy: 'bring_in'`), named `name` or as Home Assistant titles it.
 */
export const DashboardsBringInInput = z
  .strictObject({
    dashboard: HaDashboardPath,
    name: Name.optional(),
    shared: z.boolean(),
    /** From 2.22: whose start the copy becomes (`DashboardStartFor`); an asker below 2.22 can't send it (`readCall`). */
    startFor: DashboardStartFor.optional(),
  })
  .refine((input) => input.startFor !== 'matched' || input.shared, {
    path: ['startFor'],
    message: 'a matched start needs a shared dashboard',
  });
export type DashboardsBringInInput = z.infer<typeof DashboardsBringInInput>;

/**
 * Why a part of a Home Assistant dashboard wasn't copied: a custom card, an entity without a Home value, a card Home
 * has no section for, or a limit of the dashboard's was reached.
 */
export const DASHBOARD_NOT_COPIED = ['custom_card', 'no_home_value', 'unsupported_card', 'too_many'] as const;
export const DashboardNotCopiedWhy = z.enum(DASHBOARD_NOT_COPIED);
export type DashboardNotCopiedWhy = z.infer<typeof DashboardNotCopiedWhy>;

/** The most parts `dashboards.bringIn` lists as not copied. */
export const DASHBOARD_NOT_COPIED_MAX = 64;

export const DashboardsBringInOutput = z.object({
  dashboard: Dashboard,
  /** What wasn't copied: the card's type or the entity as Home Assistant names it, and why. */
  notCopied: z
    .array(z.object({ what: z.string().trim().min(1).max(120), why: DashboardNotCopiedWhy }))
    .max(DASHBOARD_NOT_COPIED_MAX),
  /** From 2.22: the asker's own start dashboard after the call. Absent below 2.22 (`answerForMinor`). */
  start: DashboardId.nullable().optional(),
});
export type DashboardsBringInOutput = z.infer<typeof DashboardsBringInOutput>;
