/**
 * Screens of widgets (3.6; Whombat docs/decisions/desk-display.md DK-126…DK-149). Every screen — the box's own display,
 * a monitor plugged into the box, a tablet or a computer elsewhere — is a grid of widgets the person arranges, on up to
 * six pages, with its own Size, page turning and pop-ups.
 *
 * - **The layout** (`DeskLayout`): pages, each with a layout per grid shape (`"8x5"`): the widgets placed on it
 *   (`DeskWidget`: its type, what it shows, its cell, its size). The grid's shape comes from the screen
 *   (`@whombat/screen`); a page without a layout for a shape is drawn rearranged from its latest one.
 * - **The views** (`DeskWidgetView`): what each placed widget says, resolved by the runtime and free of size — a few
 *   figures, a list, posters, a chart, a camera still, a server — so the screen picks the form for the cells it has.
 *   Whombat's own *How things are*, *What’s going on* and *Servers* read the calm glance (`DeskCalm`) instead.
 * - **What needs the person** (`DeskAttention`): the modal's items and the pill, from the calm planner's order.
 *
 * The shapes are here, not in the desk socket's contract, because the session carries them too (Settings' editor and a
 * screen elsewhere).
 */

import { z } from 'zod';
import { coreTree, type WordTree } from '../i18n/catalog.js';
import { DeskFlowThreadDoing } from './desk-flow-doing.js';
import { DeskFlowNight } from './desk-flow-night.js';
import { DeskShow } from './desk-glance.js';
import { displayLine as line } from './display-text.js';
import { LOOK_FIX_LABEL_MAX, LookResearchState } from './look-research.js';
import { ClockTime, Weekday } from './notify.js';
import { WEATHER_DAYS_MAX, WEATHER_HOURS_MAX, WeatherSymbol } from './weather.js';

/* Text and ids --------------------------------------------------------------------------------------------------- */

const Timestamp = z
  .string()
  .max(40)
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/);
const Count = z.number().int().min(0).max(1_000_000);
const Pct = z.number().int().min(0).max(100);
const AskNumber = z.number().int().min(1).max(1_000_000_000);
const Mark = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
const ServerId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);

/** The box's own display. */
export const DESK_SCREEN_BOX = 'box';
/**
 * A screen: `box` the box's own display, `out_<key>` a monitor plugged into the box (its output's name, lower case),
 * `scr_<id>` a tablet or computer elsewhere.
 */
export const DESK_SCREEN_ID_RE = /^(box|out_[a-z0-9-]{1,40}|scr_[A-Za-z0-9_-]{8,40})$/;
export const DeskScreenId = z.string().regex(DESK_SCREEN_ID_RE);
export type DeskScreenId = z.infer<typeof DeskScreenId>;

/** What a screen is: the box's own display, a monitor on the box, a device elsewhere (DK-128). */
export const DESK_SCREEN_KINDS = ['box', 'output', 'device'] as const;
export const DeskScreenKind = z.enum(DESK_SCREEN_KINDS);
export type DeskScreenKind = z.infer<typeof DeskScreenKind>;

export const DeskPageId = z.string().regex(/^p_[A-Za-z0-9_-]{1,32}$/);
export type DeskPageId = z.infer<typeof DeskPageId>;
export const DeskWidgetId = z.string().regex(/^w_[A-Za-z0-9_-]{1,32}$/);
export type DeskWidgetId = z.infer<typeof DeskWidgetId>;

/** A grid's shape, columns × rows: `"8x5"`. */
export const DESK_SHAPE_RE = /^([1-9]|[1-3][0-9])x([1-9]|[1-3][0-9])$/;
export const DeskShapeKey = z.string().regex(DESK_SHAPE_RE);
export type DeskShapeKey = z.infer<typeof DeskShapeKey>;
/** The most columns or rows a grid has. */
export const DESK_GRID_MAX = 39;

export function deskShapeKey(cols: number, rows: number): DeskShapeKey {
  return `${cols}x${rows}`;
}
export function parseDeskShapeKey(key: string): { cols: number; rows: number } | null {
  const m = DESK_SHAPE_RE.exec(key);
  return m ? { cols: Number(m[1]), rows: Number(m[2]) } : null;
}

/* The widgets (DK-139) ------------------------------------------------------------------------------------------- */

/**
 * What a widget is. Whombat's own: `clock`, `status` (*How things are*), `now` (*What’s going on*), `strip` (*Servers*),
 * `work` (the assistant's work), `coming` (*Coming up*), `done` (*Done today*), `weather` (the forecast where this
 * Whombat is, Whombat weather-news.md), `news` (headlines from the news sites the person turned on) and `software`
 * (software work as live flows: the AI makers, the coding threads, the council and the builds; Whombat
 * software-page.md). Then `server` (a server, `ref`
 * `server:<hosts id>`), `figures` (a connection's or device's figures, `ref` `connection:<id>` / `device:<id>`),
 * `panel` (one panel of its page, `opts.panel` the panel's id; an account's, `ref` `account:<id>`, 3.7) and `widget` (a
 * widget the assistant made for Home, `ref` `widget:<id>`).
 */
export const DESK_OWN_WIDGETS = [
  'clock',
  'status',
  'now',
  'strip',
  'work',
  'coming',
  'done',
  'weather',
  'news',
  'software',
] as const;
export const DESK_WIDGET_TYPES = [...DESK_OWN_WIDGETS, 'server', 'figures', 'panel', 'widget'] as const;
export const DeskWidgetType = z.enum(DESK_WIDGET_TYPES);
export type DeskWidgetType = z.infer<typeof DeskWidgetType>;

/**
 * What a widget shows: a server, a connection, a device (Home's thing ids), a Home widget, one of the person's own
 * accounts (3.7, DK-159): `account:<id>` a Google, Microsoft 365 or Email (IMAP) account the person connected, or
 * `account:github` the Whombat's GitHub, or one of a paired Home box's views (`homebox:<view>` or
 * `homebox:<view>:<id>`, Whombat home.md HOM-17: a `panel` widget, the view in its ref). `house:` is retired (Whombat
 * House's Beta trial): a layout saved then may still name it, so it parses and its widget is kept, showing nothing.
 */
export const DESK_WIDGET_REF_RE =
  /^(server|connection|device|widget|account|house|homebox):[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
/** The ref of the Whombat's GitHub (its repositories and pull requests). */
export const DESK_ACCOUNT_GITHUB = 'account:github';
export const DeskWidgetRef = z.string().regex(DESK_WIDGET_REF_RE);
export type DeskWidgetRef = z.infer<typeof DeskWidgetRef>;

/**
 * A widget's own settings, small strings (DK-144): `panel` the panel's id, `range` a chart's (`1h`, `24h`, `7d`),
 * `lock` what it shows on a locked screen (`show`, `hide`), `limits` whether a widget of limits says what is used or
 * what is left (`used`, `left`; used unless chosen), `builds` the API connection a Software widget reads its build
 * feed from (a connection id), `machines` the servers it shows (their ids, a comma between; without it, where the
 * work runs), `part` the part of a Home widget it draws (`DESK_HOMEBOX_PARTS`). Unknown keys are kept and ignored.
 */
export const DESK_WIDGET_OPTS_MAX = 8;
export const DeskWidgetOpts = z
  .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,23}$/), line(120))
  .refine((r) => Object.keys(r).length <= DESK_WIDGET_OPTS_MAX);
export type DeskWidgetOpts = z.infer<typeof DeskWidgetOpts>;
export const DESK_WIDGET_RANGES = ['1h', '24h', '7d'] as const;
export const DESK_WIDGET_LOCK = ['show', 'hide'] as const;
export const DESK_WIDGET_LIMITS = ['used', 'left'] as const;
export type DeskWidgetLimits = (typeof DESK_WIDGET_LIMITS)[number];
/** What a widget of limits says (`opts.limits`): what is left only when chosen. */
export function deskWidgetLimits(opts: Readonly<Record<string, string>> | undefined): DeskWidgetLimits {
  return opts?.limits === 'left' ? 'left' : 'used';
}

/**
 * What a paired Home box's widget shows (Whombat home.md HOM-17): its view, the `@whombat/home-api` widget views of
 * this major. Its ref is `homebox:<view>`, or `homebox:<view>:<id>` naming a room, a floor or a door; the Home box
 * checks what the id names, so the shape is all this contract keeps.
 */
export const DESK_HOMEBOX_SHOWS = [
  'room',
  'lights',
  'blinds',
  'climate',
  'energy',
  'charger',
  'ventilation',
  'door',
] as const;
export const DeskHomeboxShow = z.enum(DESK_HOMEBOX_SHOWS);
export type DeskHomeboxShow = z.infer<typeof DeskHomeboxShow>;
export const DESK_HOMEBOX_REF_RE = new RegExp(
  `^homebox:(${DESK_HOMEBOX_SHOWS.join('|')})(?::[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)?$`,
);

/**
 * A part of a Home widget drawn on its own (`opts.part`, Whombat's setting): `scenes` is a room's Room widget drawn as
 * its scene buttons, keeping its ref, so the Home box's rule (a screen applies only the scenes of a room whose Room
 * widget it shows) holds and the Home box needs no widget of its own for it.
 */
export const DESK_HOMEBOX_PARTS = ['scenes'] as const;
export const DeskHomeboxPart = z.enum(DESK_HOMEBOX_PARTS);
export type DeskHomeboxPart = z.infer<typeof DeskHomeboxPart>;
const HOMEBOX_ROOM_REF_RE = /^homebox:room:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** The part of its Home widget a widget draws (`opts.part`), null for the whole widget or a part this one doesn't know. */
export function deskHomeboxPart(opts: Readonly<Record<string, string>> | undefined): DeskHomeboxPart | null {
  const parsed = DeskHomeboxPart.safeParse(opts?.part);
  return parsed.success ? parsed.data : null;
}

/** What a widget is and shows, without its place: the editor asks the runtime for views of these. */
export const DeskWidgetSpec = z.object({
  id: DeskWidgetId,
  type: DeskWidgetType,
  ref: DeskWidgetRef.optional(),
  opts: DeskWidgetOpts.default(() => ({})),
});
export type DeskWidgetSpec = z.infer<typeof DeskWidgetSpec>;

/** A widget on a page: its cell (`x`, `y` from the top left, 0-based) and its size in cells. */
export const DeskWidget = DeskWidgetSpec.extend({
  x: z
    .number()
    .int()
    .min(0)
    .max(DESK_GRID_MAX - 1),
  y: z
    .number()
    .int()
    .min(0)
    .max(DESK_GRID_MAX - 1),
  w: z.number().int().min(1).max(DESK_GRID_MAX),
  h: z.number().int().min(1).max(DESK_GRID_MAX),
});
export type DeskWidget = z.infer<typeof DeskWidget>;

/** Why a widget's spec can't be shown: a ref of the wrong kind, a panel without its id. Null: fine. */
export function deskWidgetSpecProblem(w: Pick<DeskWidgetSpec, 'type' | 'ref' | 'opts'>): string | null {
  const kind = w.ref?.slice(0, w.ref.indexOf(':'));
  switch (w.type) {
    case 'server':
      return kind === 'server' ? null : 'a server widget names a server';
    // A retired `house:` ref still passes, so a layout that has one saves as it is.
    case 'figures':
      return kind === 'connection' || kind === 'device' || kind === 'account' || kind === 'house'
        ? null
        : 'figures name a connection, device or account';
    case 'panel':
      // A Home box's widget says in its ref what it shows (`homebox:room:kitchen`): it has no panel of its own.
      if (kind === 'homebox') {
        if (!DESK_HOMEBOX_REF_RE.test(w.ref ?? '')) return 'a Home widget names its view';
        if (w.opts?.part === undefined) return null;
        if (!deskHomeboxPart(w.opts)) return 'a Home widget’s part is one it has';
        return HOMEBOX_ROOM_REF_RE.test(w.ref ?? '') ? null : 'a Home widget’s scenes name a room';
      }
      if (kind !== 'connection' && kind !== 'device' && kind !== 'account' && kind !== 'house')
        return 'a panel names a connection, device or account';
      return w.opts?.panel && /^[a-z][a-z0-9_-]{0,39}$/.test(w.opts.panel) ? null : 'a panel names its panel';
    case 'widget':
      return kind === 'widget' ? null : 'names a Home widget';
    default:
      return w.ref === undefined ? null : 'Whombat’s own widgets name nothing';
  }
}

/* Pages and the layout (DK-132, DK-133) -------------------------------------------------------------------------- */

export const DESK_PAGES_MAX = 6;
export const DESK_PAGE_WIDGETS_MAX = 24;
/** Shapes a page keeps a layout for; the oldest other than `last` goes first. */
export const DESK_PAGE_SHAPES_MAX = 8;
/** Different widgets a screen resolves (DK-148). */
export const DESK_SCREEN_VIEWS_MAX = 64;
/** Screens besides the box's own (DK-148). */
export const DESK_SCREENS_MAX = 8;

/**
 * When a page is in the screen's turning: from `from` to `to` in the person's time zone, on `days` (the day the
 * window starts: `22:00`–`06:00` on `fri` runs into Saturday morning), every day without `days`. `from` = `to` is the
 * whole day. A page without one is always in.
 */
export const DeskPageShow = z.object({
  from: ClockTime,
  to: ClockTime,
  days: z.array(Weekday).min(1).max(7).optional(),
});
export type DeskPageShow = z.infer<typeof DeskPageShow>;

export const DeskPage = z
  .object({
    id: DeskPageId,
    name: line(24),
    /** The widgets for each grid shape this page was arranged on. */
    layouts: z
      .record(DeskShapeKey, z.array(DeskWidget).max(DESK_PAGE_WIDGETS_MAX))
      .refine((r) => Object.keys(r).length >= 1 && Object.keys(r).length <= DESK_PAGE_SHAPES_MAX),
    /** The shape changed last: other shapes without a layout of their own are rearranged from it. */
    last: DeskShapeKey,
    /** Only at these times; always without. */
    show: DeskPageShow.optional(),
  })
  .refine((p) => p.last in p.layouts, { message: 'last names one of the layouts' });
export type DeskPage = z.infer<typeof DeskPage>;

/** How pages turn (DK-133): when someone touches the screen, or by themselves every 30 seconds or every minute. */
export const DESK_TURNS = ['touch', '30s', '60s'] as const;
export const DeskTurn = z.enum(DESK_TURNS);
export type DeskTurn = z.infer<typeof DeskTurn>;
/** The seconds between pages turning by themselves. */
export const DESK_TURN_S: Readonly<Record<DeskTurn, number | null>> = { touch: null, '30s': 30, '60s': 60 };
/** How long a touch counts as recent: a screen in a browser asks more often and locks again after it (DK-138). */
export const DESK_FIRST_PAGE_AFTER_S = 120;

/** Size (DK-130): how big everything is drawn, so how many cells fit. */
export const DESK_SIZES = ['smaller', 'normal', 'larger'] as const;
export const DeskSize = z.enum(DESK_SIZES);
export type DeskSize = z.infer<typeof DeskSize>;
export const DESK_SIZE_ZOOM: Readonly<Record<DeskSize, number>> = { smaller: 0.8, normal: 1, larger: 1.3 };

export const DeskLayout = z.object({
  pages: z.array(DeskPage).min(1).max(DESK_PAGES_MAX),
  turn: DeskTurn.default('touch'),
  size: DeskSize.default('normal'),
});
export type DeskLayout = z.infer<typeof DeskLayout>;

const overlaps = (a: DeskWidget, b: DeskWidget) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Why a layout can't be kept, in a few words; null when it can. Every widget inside its shape and on no other, ids
 * unique on a page (a widget keeps its id across a page's shapes), page ids unique, a page's days each once, every spec
 * sound. Sizes per type are the screen's to enforce (`@whombat/screen`), not the contract's.
 */
export function deskLayoutProblem(layout: DeskLayout): string | null {
  const pageIds = new Set<string>();
  for (const page of layout.pages) {
    if (pageIds.has(page.id)) return `page ${page.id} twice`;
    pageIds.add(page.id);
    const days = page.show?.days ?? [];
    if (new Set(days).size !== days.length) return `a day twice on ${page.name}`;
    for (const [shape, widgets] of Object.entries(page.layouts)) {
      const s = parseDeskShapeKey(shape);
      if (!s) return `shape ${shape}`;
      const ids = new Set<string>();
      for (const [i, w] of widgets.entries()) {
        if (ids.has(w.id)) return `widget ${w.id} twice on ${page.name}`;
        ids.add(w.id);
        if (w.x + w.w > s.cols || w.y + w.h > s.rows) return `${w.id} outside ${shape}`;
        const spec = deskWidgetSpecProblem(w);
        if (spec) return `${w.id}: ${spec}`;
        for (const other of widgets.slice(i + 1)) if (overlaps(w, other)) return `${w.id} on ${other.id}`;
      }
    }
  }
  return null;
}

/** Every different widget of a layout (by id; the first seen wins), what the runtime resolves. */
export function deskLayoutWidgets(layout: DeskLayout): DeskWidgetSpec[] {
  const seen = new Map<string, DeskWidgetSpec>();
  for (const page of layout.pages)
    for (const widgets of Object.values(page.layouts))
      for (const w of widgets)
        if (!seen.has(w.id))
          seen.set(w.id, { id: w.id, type: w.type, ...(w.ref ? { ref: w.ref } : {}), opts: w.opts });
  return [...seen.values()];
}

/** The shape the default layout is drawn for: the Z13's 8 × 5. */
export const DESK_DEFAULT_SHAPE: DeskShapeKey = '8x5';

/**
 * The layout of a screen nobody arranged (DK-127): the calm glance as widgets — the clock and how things are side by
 * side, what's going on under them, the servers along the bottom. Other shapes rearrange it.
 */
export function deskDefaultLayout(pageName: string = DESK_SCREEN_WORDS.firstPage): DeskLayout {
  return {
    pages: [
      {
        id: 'p_first',
        name: pageName,
        layouts: {
          [DESK_DEFAULT_SHAPE]: [
            { id: 'w_clock', type: 'clock', opts: {}, x: 0, y: 0, w: 4, h: 2 },
            { id: 'w_status', type: 'status', opts: {}, x: 4, y: 0, w: 4, h: 2 },
            { id: 'w_now', type: 'now', opts: {}, x: 0, y: 2, w: 8, h: 2 },
            { id: 'w_strip', type: 'strip', opts: {}, x: 0, y: 4, w: 8, h: 1 },
          ],
        },
        last: DESK_DEFAULT_SHAPE,
      },
    ],
    turn: 'touch',
    size: 'normal',
  };
}

/** An empty page, for a screen that starts empty or *+ Page*. */
export function deskEmptyPage(id: string, name: string, shape: DeskShapeKey): DeskPage {
  return { id, name, layouts: { [shape]: [] }, last: shape };
}

/* Pop-ups (DK-135…DK-137) ---------------------------------------------------------------------------------------- */

/** What opens the modal on a screen: questions and problems, problems only, nothing (the pill still shows). */
export const DESK_POPUPS = ['all', 'problems', 'none'] as const;
export const DeskPopups = z.enum(DESK_POPUPS);
export type DeskPopups = z.infer<typeof DeskPopups>;

/**
 * Something that needs the person (DK-135, DK-136), in the calm planner's order: a question or approval (`ask`, its
 * number) or a problem (`look`, its key), with the words the modal shows. `pops` it opens the modal on this screen
 * (an outage or a question, as the screen's pop-ups allow); otherwise it's only in the pill's list. `name` what
 * *Open {name}* opens, `server` a server it opens.
 */
export const DESK_ATTENTION_KINDS = ['ask', 'look'] as const;
export const DeskAttentionKind = z.enum(DESK_ATTENTION_KINDS);
export const DESK_ATTENTION_TONES = ['bad', 'warn'] as const;
export const DeskAttentionTone = z.enum(DESK_ATTENTION_TONES);
export type DeskAttentionTone = z.infer<typeof DeskAttentionTone>;
export const DeskAttentionItem = z.object({
  key: line(120),
  kind: DeskAttentionKind,
  tone: DeskAttentionTone,
  pops: z.boolean(),
  title: line(120),
  detail: line(200).optional(),
  since: Timestamp.optional(),
  name: line(40).optional(),
  ask: AskNumber.optional(),
  look: line(120).optional(),
  server: ServerId.optional(),
  research: LookResearchState.optional(),
  fix: line(LOOK_FIX_LABEL_MAX).optional(),
});
export type DeskAttentionItem = z.infer<typeof DeskAttentionItem>;
export const DESK_ATTENTION_MAX = 12;
/** The modal's and the pill's: the items, how many more, and the pill's colour (absent: nothing needs you). */
export const DeskAttention = z.object({
  items: z.array(DeskAttentionItem).max(DESK_ATTENTION_MAX),
  more: Count,
  tone: DeskAttentionTone.optional(),
});
export type DeskAttention = z.infer<typeof DeskAttention>;

/* The views (DK-142) --------------------------------------------------------------------------------------------- */

/** A widget's colour: fine, something to look at, something wrong, switched off. */
export const DESK_VIEW_TONES = ['ok', 'warn', 'bad', 'off'] as const;
export const DeskViewTone = z.enum(DESK_VIEW_TONES);
export type DeskViewTone = z.infer<typeof DeskViewTone>;

/**
 * A picture the screen loads from the runtime, never from the service: the thing it belongs to and its signed ref
 * (a thing page's `ThingImageRef`); the box's console through the desk socket's `image`, a screen elsewhere through
 * `screen.image`, the apps through their `thing-image` download. `shape` the box it keeps: poster 2:3, wide 16:9,
 * square 1:1.
 */
export const DeskImage = z.object({
  thing: DeskWidgetRef,
  ref: z
    .string()
    .min(16)
    .max(600)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  shape: z.enum(['poster', 'wide', 'square']),
  alt: z.string().max(120).optional(),
});
export type DeskImage = z.infer<typeof DeskImage>;

const viewBase = {
  /** The widget's id. */
  id: DeskWidgetId,
  /** Its title (“Now playing”, “pve-01”), and what it belongs to (“Plex”) when that isn't the title. */
  title: line(60),
  name: line(40).optional(),
  mark: Mark.optional(),
  tone: DeskViewTone.optional(),
  /** It can't show what it shows now: says why instead (“Plex isn’t answering”, “It runs on pve-02, which is down.”). */
  problem: z.object({ text: line(120), detail: line(200).optional() }).optional(),
  /** Left out because the screen is locked (DK-138): the screen says so instead of the content. */
  locked: z.boolean().optional(),
  /** When what it shows was read. */
  at: Timestamp.optional(),
};

/** A figure: “21.4” “°C” “Living room”. */
export const DeskViewFigure = z.object({
  value: line(24),
  unit: line(12).optional(),
  label: line(40),
  tone: DeskViewTone.optional(),
});
export type DeskViewFigure = z.infer<typeof DeskViewFigure>;

/**
 * One of a row's limits or shares, drawn as the server card's blocks: its short name (“5H”, “WEEK”), the blocks lit up to
 * `pct`, its words (“62 % used”, “38 % left”), when it resets (“resets 2 Dec”) and its colour.
 */
export const DeskViewMeter = z.object({
  key: line(8).optional(),
  pct: Pct,
  text: line(24),
  reset: line(24).optional(),
  tone: DeskViewTone.optional(),
});
export type DeskViewMeter = z.infer<typeof DeskViewMeter>;
export const DESK_VIEW_METERS_MAX = 3;

/**
 * A row of a list: “21:00” “The Bear” “S3 E5 · tonight” “1.1 GB”, with a bar, a light's state or a picture. A row of
 * limits (a subscription's 5 hours and week) has its `meters` instead of one bar, its brand's `mark` before the title
 * (Claude's, ChatGPT's) and a `note` under `meta` where the row is wide (“used 2 min ago” under “Working”); `progress`
 * and `detail` still say the same for a screen that doesn't draw meters.
 */
export const DeskViewRow = z.object({
  title: line(120),
  detail: line(120).optional(),
  meta: line(40).optional(),
  note: line(40).optional(),
  time: line(16).optional(),
  tone: DeskViewTone.optional(),
  progress: Pct.optional(),
  meters: z.array(DeskViewMeter).max(DESK_VIEW_METERS_MAX).optional(),
  mark: Mark.optional(),
  state: z.enum(['on', 'off']).optional(),
  image: DeskImage.optional(),
});
export type DeskViewRow = z.infer<typeof DeskViewRow>;

/** A whole degree, Celsius or Fahrenheit as the view's `unit` says. */
const Degrees = z.number().int().min(-150).max(150);
/** Rain in millimetres, to one decimal. */
const RainMm = z.number().min(0).max(1000);

/** An hour of the forecast: when it starts, its temperature, its symbol (MET's `symbol_code`) and its rain. */
export const DeskWeatherHour = z.object({
  at: Timestamp,
  temp: Degrees,
  symbol: WeatherSymbol,
  rainMm: RainMm.optional(),
});
export type DeskWeatherHour = z.infer<typeof DeskWeatherHour>;

/** A day of the forecast (`date` the place's own, `YYYY-MM-DD`): its highest and lowest, its symbol and its rain. */
export const DeskWeatherDay = z.object({
  date: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  high: Degrees,
  low: Degrees,
  symbol: WeatherSymbol,
  rainMm: RainMm.optional(),
});
export type DeskWeatherDay = z.infer<typeof DeskWeatherDay>;

/** A poster or a picture with its words: “Dune: Part Two” “Film · 2024” “John · Living room TV”. */
export const DeskViewPoster = z.object({
  title: line(120),
  detail: line(120).optional(),
  who: line(80).optional(),
  progress: Pct.optional(),
  time: line(40).optional(),
  image: DeskImage.optional(),
});
export type DeskViewPoster = z.infer<typeof DeskViewPoster>;

export const DESK_VIEW_ROWS_MAX = 12;
export const DESK_VIEW_POINTS_MAX = 120;
/** A board's tiles at most (3.7). */
export const DESK_VIEW_TILES_MAX = 48;
/** A photo view's pictures at most, and how often it shows the next one (seconds, 3.7). */
export const DESK_VIEW_PHOTOS_MAX = 12;
export const DESK_PHOTO_EVERY_S = { min: 30, max: 3600, default: 120 } as const;

/** A board's tile: “pve-01” fine, “plex” amber “restarting”, “backup-box” off (3.7). */
export const DeskViewTile = z.object({
  label: line(40),
  tone: DeskViewTone,
  value: line(16).optional(),
});
export type DeskViewTile = z.infer<typeof DeskViewTile>;

/* A Home box's widgets (Whombat home.md HOM-17) ------------------------------------------------------------------ */

const HomeboxDeviceId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
const HomeboxValueWord = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);

/** The Home box value words a light or blind row may set (`control`'s `control`); omitted when read-only. */
export const DeskHomeboxRowControls = z.object({
  on: HomeboxValueWord.optional(),
  level: HomeboxValueWord.optional(),
  closed: HomeboxValueWord.optional(),
});
export type DeskHomeboxRowControls = z.infer<typeof DeskHomeboxRowControls>;

/**
 * A row of a Home widget: a light (“Ceiling” “On · 80 %”), a room's lights (“Kitchen” “3 on”), a blind (“Left” “30 %
 * closed”) or a room's blinds. `lit` is a light's dot, on or off; a row without a light has none. Individual light and
 * blind rows carry their `device` id, numeric `level` or `closed` percent where known, and writable `controls`.
 */
export const DeskHomeboxRow = z.object({
  title: line(60),
  value: line(40),
  lit: z.boolean().optional(),
  device: HomeboxDeviceId.optional(),
  level: z.number().min(0).max(100).optional(),
  closed: z.number().min(0).max(100).optional(),
  controls: DeskHomeboxRowControls.optional(),
});
export type DeskHomeboxRow = z.infer<typeof DeskHomeboxRow>;
export const DESK_HOMEBOX_ROWS_MAX = 24;

/** A Room or Climate widget's heating set point control (thermostat device, value word, current set point and range). */
export const DeskHomeboxSetpoint = z
  .object({
    device: HomeboxDeviceId,
    control: HomeboxValueWord,
    value: z.number().optional(),
    min: z.number(),
    max: z.number(),
    step: z.number().positive(),
    unit: line(12),
  })
  .refine((r) => r.min < r.max, 'min below max')
  .refine((r) => r.step <= r.max - r.min, 'a step fits the range');
export type DeskHomeboxSetpoint = z.infer<typeof DeskHomeboxSetpoint>;

/** A Door widget's open control (device id, value word and current open state); needs the screen unlocked first. */
export const DeskHomeboxDoorControl = z.object({
  device: HomeboxDeviceId,
  open: HomeboxValueWord,
  isOpen: z.boolean().optional(),
});
export type DeskHomeboxDoorControl = z.infer<typeof DeskHomeboxDoorControl>;

/** A room's scene as a button on a screen (Home API 2.1): the Home box's scene id and its name. */
export const DeskHomeboxScene = z.object({
  scene: z.string().regex(/^hs_[a-z2-7]{16}$/),
  name: line(60),
});
export type DeskHomeboxScene = z.infer<typeof DeskHomeboxScene>;
export const DESK_HOMEBOX_SCENES_MAX = 12; // the Home box's own limit

/** What one of Energy now's figures is: the sun, the battery, the grid, what the home uses. */
export const DESK_HOMEBOX_SIGNS = ['sun', 'battery', 'grid', 'using'] as const;
export const DeskHomeboxSign = z.enum(DESK_HOMEBOX_SIGNS);
/** One of Energy now's figures: “Sun” “0.6 kW”. */
export const DeskHomeboxFigure = z.object({ sign: DeskHomeboxSign, label: line(24), value: line(24) });
export type DeskHomeboxFigure = z.infer<typeof DeskHomeboxFigure>;
/** Where what the home uses now comes from, as one bar in parts: “Now from” Sun 26 % · Grid 74 %. */
export const DeskHomeboxShare = z.object({
  label: line(24),
  parts: z
    .array(z.object({ sign: DeskHomeboxSign, label: line(40), pct: Pct }))
    .min(1)
    .max(3),
});
export type DeskHomeboxShare = z.infer<typeof DeskHomeboxShare>;

/** One of a photo view's pictures, with a few words under it: “3 years ago · Texel” (3.7). */
export const DeskViewPhoto = z.object({
  image: DeskImage,
  caption: line(80).optional(),
  time: line(40).optional(),
});
export type DeskViewPhoto = z.infer<typeof DeskViewPhoto>;

/* The Software page's flows (Whombat software-page.md) ----------------------------------------------------------- */

/** The AI makers the page draws a lane for, in the order of their cards (Claude, ChatGPT, Gemini). */
export const DESK_FLOW_MAKERS = ['claude', 'openai', 'gemini'] as const;
export const DeskFlowMakerId = z.enum(DESK_FLOW_MAKERS);
export type DeskFlowMakerId = z.infer<typeof DeskFlowMakerId>;
/** Who answers a thread or a seat: one of the makers, or another one the page draws without a lane. */
export const DeskFlowWho = z.enum([...DESK_FLOW_MAKERS, 'other']);
export type DeskFlowWho = z.infer<typeof DeskFlowWho>;
/** How a build step is: nothing to do, waiting its turn, at work, waiting for someone, done well, failed. */
export const DESK_FLOW_STATES = ['idle', 'queued', 'running', 'waiting', 'passed', 'failed'] as const;
export const DeskFlowState = z.enum(DESK_FLOW_STATES);
export type DeskFlowState = z.infer<typeof DeskFlowState>;
export const DESK_FLOW_THREADS_MAX = 6;
export const DESK_FLOW_MINUTES = 60;

/** Where a maker's output goes: the coding agents (the threads and the council), Whombat itself, another program. */
export const DESK_FLOW_TO = ['code', 'whombat', 'other'] as const;
export const DeskFlowTo = z.enum(DESK_FLOW_TO);
export type DeskFlowTo = z.infer<typeof DeskFlowTo>;
/** One place a maker's output went over the last minute, in tokens a second; another program by its name. */
export const DeskFlowOutlet = z.object({
  to: DeskFlowTo,
  name: line(24).optional(),
  rate: z.number().min(0).max(1_000_000),
});
export type DeskFlowOutlet = z.infer<typeof DeskFlowOutlet>;

/**
 * A maker's tokens flowing into a thread, the council or a sink now, in tokens a second: its share of what the maker
 * sends the coding agents (or Whombat, or other programs). `rate` is absent where nothing measures the tokens (no
 * gateway connected) and the work moved anyway.
 */
export const DeskFlowInflow = z.object({
  from: DeskFlowMakerId,
  rate: z.number().min(0).max(1_000_000).optional(),
});
export type DeskFlowInflow = z.infer<typeof DeskFlowInflow>;
const Inflows = z.array(DeskFlowInflow).max(DESK_FLOW_MAKERS.length);

/** How many of a maker's subscriptions the Software page adds up at most (Fusebox's accounts). */
export const DESK_FLOW_SUBSCRIPTIONS_MAX = 64;

/**
 * A maker's subscriptions' week together: what is left of all of them in percent, so three untouched subscriptions
 * leave 300 and three with one used up 200, of `of` subscriptions. `tone` warns at a fifth or less left, and is bad at
 * nothing left.
 */
export const DeskFlowWeek = z.object({
  left: z
    .number()
    .int()
    .min(0)
    .max(100 * DESK_FLOW_SUBSCRIPTIONS_MAX),
  of: z.number().int().min(1).max(DESK_FLOW_SUBSCRIPTIONS_MAX),
  tone: DeskViewTone.optional(),
});
export type DeskFlowWeek = z.infer<typeof DeskFlowWeek>;

/**
 * An AI maker: the models of it in use, its output now (tokens a second over the last minute) and a minute at a time
 * over the last hour, where that output went (`to`, the most first), what is answering now (`busy`: threads and council
 * seats) and its subscriptions' week: each one's use (`limits`, at most four, for apps before `week`) and what is left
 * of them together (`week`). `rate`, `minutes` and `to` are absent where nothing measures them (no gateway connected,
 * or one that doesn't say who asked).
 */
export const DeskFlowMaker = z.object({
  id: DeskFlowMakerId,
  name: line(24),
  models: line(80).optional(),
  rate: z.number().min(0).max(1_000_000).optional(),
  to: z.array(DeskFlowOutlet).max(4).optional(),
  busy: Count,
  minutes: z.array(z.number().min(0).max(100_000_000)).max(DESK_FLOW_MINUTES).optional(),
  limits: z
    .array(z.object({ label: line(24), pct: Pct, tone: DeskViewTone.optional() }))
    .max(4)
    .optional(),
  week: DeskFlowWeek.optional(),
});
export type DeskFlowMaker = z.infer<typeof DeskFlowMaker>;

/**
 * A coding thread at work: its title and project, who answers it (`who`, `model`), how it is (`working`, `waiting` for
 * the person, `starting`, leading a `council`), what it does now (`step`, `doing`), since when, its helpers at work.
 * `id`, a short key of its own, stays while it works, so the screen keeps its row in place.
 */
export const DeskFlowThread = DeskFlowThreadDoing.extend({
  id: z.string().regex(/^[A-Za-z0-9_-]{4,24}$/),
  title: line(120),
  project: line(40).optional(),
  who: DeskFlowWho,
  model: line(40).optional(),
  state: z.enum(['working', 'waiting', 'starting', 'council']),
  step: line(120).optional(),
  since: Timestamp.optional(),
  helpers: Count.optional(),
  /** Started by the assistant rather than by the person. */
  assistant: z.boolean().optional(),
  /** The makers' tokens flowing into it now: its own while it moves, and its helpers' makers' while they do. */
  inflow: Inflows.optional(),
});
export type DeskFlowThread = z.infer<typeof DeskFlowThread>;

/** The council card's painted elders and their poses (`@whombat/avatars` elders). */
export const DESK_FLOW_ELDERS = ['scholar', 'tinker', 'weaver', 'wanderer'] as const;
export const DESK_FLOW_POSES = ['waiting', 'thinking', 'answered', 'agrees', 'doubts'] as const;

/** A council seat: its name, model and maker, the elder its seat has on the council card, its pose, score and start time. */
export const DeskFlowSeat = z.object({
  name: line(24),
  model: line(40),
  who: DeskFlowWho,
  elder: z.enum(DESK_FLOW_ELDERS),
  pose: z.enum(DESK_FLOW_POSES),
  score: z.number().int().min(0).max(10).optional(),
  /** When this seat started working in the current round. */
  since: Timestamp.optional(),
});
export type DeskFlowSeat = z.infer<typeof DeskFlowSeat>;

/** The most active councils the Software page sends at once. */
export const DESK_FLOW_COUNCILS_MAX = 4;

/** The council at work, one for Whombat's and T3 Code's: what it is about, its round, when it started and its seats. */
export const DeskFlowCouncil = z.object({
  topic: line(120),
  /** The project its lead thread works in; absent on a locked screen. */
  project: line(40).optional(),
  /** The thread leading this council (a `DeskFlowThread`'s id), when the Whombat found it. */
  thread: z
    .string()
    .regex(/^[A-Za-z0-9_-]{4,24}$/)
    .optional(),
  round: z.number().int().min(1).max(99).optional(),
  rounds: z.number().int().min(1).max(99).optional(),
  since: Timestamp.optional(),
  /** True once every seat in the current round has answered and the lead is wrapping up. */
  wrapping: z.boolean().optional(),
  seats: z.array(DeskFlowSeat).min(1).max(4),
  /** The tokens of its seats' makers flowing into it now, while those seats work. */
  inflow: Inflows.optional(),
});
export type DeskFlowCouncil = z.infer<typeof DeskFlowCouncil>;

/** Summary of the most recently finished council, shown while the chamber rests. */
export const DeskFlowCouncilLast = z.object({
  topic: line(120),
  project: line(40).optional(),
  at: Timestamp,
  /** True when every verdicted seat agreed, false when changes were requested, absent when unscored. */
  agreed: z.boolean().optional(),
  /** Final-round scores with each seat's maker, in seat order. */
  scores: z
    .array(z.object({ who: DeskFlowWho, score: z.number().int().min(0).max(10) }))
    .max(4)
    .optional(),
});
export type DeskFlowCouncilLast = z.infer<typeof DeskFlowCouncilLast>;

/**
 * A build step: who or what does it (`label`: “The Dragon”, “Buildbot”, a release's id), on what (`what`: a branch), how
 * it is, what it does now (`step`), how far it is, estimated seconds left (`etaS`) and since when (at work) or when it
 * ended (done).
 */
export const DeskFlowJob = z.object({
  label: line(40),
  what: line(120).optional(),
  state: DeskFlowState,
  step: line(120).optional(),
  progress: Pct.optional(),
  etaS: z.number().int().min(0).max(86_400).optional(),
  at: Timestamp.optional(),
});
export type DeskFlowJob = z.infer<typeof DeskFlowJob>;

/** A release in a channel: its version and when it got there. */
const DeskFlowRelease = z.object({ version: line(24), at: Timestamp.optional() });

/**
 * Where a change is on its way to people: its checks (`check`), joining its project's main version (`join`), the next
 * release (`release`), or out (`out`: in Beta, or joined where the project has no release here).
 */
export const DESK_FLOW_STOPS = ['check', 'join', 'release', 'out'] as const;
/**
 * How a change is at its stop: `running`, `waiting` (its turn, a free slot, the next release), `fixing` (back with its
 * agent: a check didn't pass, `cause` saying when the machine was at fault, or joining stopped; nothing reached anyone)
 * or `passed` (done there).
 */
export const DESK_FLOW_CHANGE_STATES = ['running', 'waiting', 'fixing', 'passed'] as const;

/**
 * A change on its way (Whombat software-page.md): one branch of a project, from its checks to a release. The build
 * feed says where it is; the Whombat names it after the thread at work on it (`title`, `thread`) when it finds that
 * thread, else after the branch. A locked screen sees neither its title, its branch nor its project.
 */
export const DeskFlowChange = z.object({
  /** Its own key, the same from one read to the next. */
  id: z.string().regex(/^[A-Za-z0-9_-]{4,24}$/),
  project: line(40).optional(),
  branch: line(120).optional(),
  title: line(120).optional(),
  /** The thread at work on it (a `DeskFlowThread`'s id), when the Whombat found it. */
  thread: z
    .string()
    .regex(/^[A-Za-z0-9_-]{4,24}$/)
    .optional(),
  stop: z.enum(DESK_FLOW_STOPS),
  state: z.enum(DESK_FLOW_CHANGE_STATES),
  /** Its checks' parts done and planned, while it is checked (also while joining checks it again). */
  done: Count.optional(),
  of: Count.optional(),
  /** Estimated seconds until its stop is done. */
  etaS: z.number().int().min(0).max(86_400).optional(),
  /** The machine it is checked on (“The Beast”). */
  where: line(40).optional(),
  /** Changes ahead of it in the queue to join. */
  ahead: Count.optional(),
  /**
   * Why a check sent it back: the machine couldn't run it, so nothing is known about the change yet. Without, the check
   * found something. A cause this version doesn't know says nothing.
   */
  cause: z.enum(['machine']).optional().catch(undefined),
  /** Whether its project's releases come through this feed: without, `out` means joined. */
  ships: z.boolean().optional(),
  /** Since when it is at its stop (at work), or when it got there (done). */
  at: Timestamp.optional(),
});
export type DeskFlowChange = z.infer<typeof DeskFlowChange>;

/**
 * Everything after the code: the tests, the queue to land on main, CI, the release (a candidate, then Beta, then
 * Production) and the phone apps' builds, each with the version it builds and where it goes (“Downloads”, “TestFlight”).
 * A newer feed also says each change on its way (`changes`), the day's counts (`today`) and how the last night's full
 * check of the main versions went (`night`); a screen that has `changes` draws them instead of the tests, land and CI.
 */
export const DeskFlowShip = z.object({
  tests: z.array(DeskFlowJob).max(4),
  land: z.object({ now: DeskFlowJob.optional(), queue: z.array(line(60)).max(8) }),
  ci: z.array(DeskFlowJob).max(4),
  release: z.object({
    candidate: DeskFlowJob.optional(),
    beta: DeskFlowRelease.optional(),
    production: DeskFlowRelease.optional(),
  }),
  apps: z
    .array(
      z.object({
        platform: z.enum(['android', 'ios']),
        version: line(24).optional(),
        to: line(40).optional(),
        job: DeskFlowJob,
      }),
    )
    .max(2),
  changes: z.array(DeskFlowChange).max(8).optional(),
  /**
   * Today so far: changes checked (check runs), problems the checks found (runs that failed), changes joined to their
   * project's main version, and releases put in Beta.
   */
  today: z.object({ checked: Count, caught: Count, joined: Count, released: Count }).optional(),
  night: DeskFlowNight.optional(),
});
export type DeskFlowShip = z.infer<typeof DeskFlowShip>;

/**
 * A change as a build feed says it: also the T3 Code thread whose agent ran its last check or join (`t3Thread`, T3 Code's
 * own thread id), which the Whombat turns into the card it links (`thread`) and never passes on. One that doesn't fit is
 * left out rather than refusing the whole feed.
 */
export const DeskBuildFeedChange = DeskFlowChange.extend({
  t3Thread: z.string().min(1).max(300).optional().catch(undefined),
});
export type DeskBuildFeedChange = z.infer<typeof DeskBuildFeedChange>;

/** The builds as a build feed says them: a `DeskFlowShip` whose changes may name their agent's thread. */
export const DeskBuildFeedShip = DeskFlowShip.extend({
  changes: z.array(DeskBuildFeedChange).max(8).optional(),
});
export type DeskBuildFeedShip = z.infer<typeof DeskBuildFeedShip>;

/**
 * A build feed (Whombat software-page.md): what a program on the build machine says about the builds, read by a Software
 * widget through an API connection (`opts.builds`). `v` its version; an unknown one is refused.
 */
export const DeskBuildFeed = z.object({
  v: z.literal(1),
  at: Timestamp,
  ship: DeskBuildFeedShip,
});
export type DeskBuildFeed = z.infer<typeof DeskBuildFeed>;

/**
 * Where the makers' tokens go outside the coding threads and the council, each only while tokens flow there: Whombat's
 * own client keys (`whombat`), and every other client, with the coding agents' tokens no thread here takes
 * (`elsewhere`).
 */
export const DeskFlowSinks = z.object({ whombat: Inflows, elsewhere: Inflows });
export type DeskFlowSinks = z.infer<typeof DeskFlowSinks>;

/** What Whombat's own assistant is doing right now; `what` is absent on a locked screen. */
export const DeskFlowWhombat = z.object({
  what: line(120).optional(),
  active: z.boolean(),
});
export type DeskFlowWhombat = z.infer<typeof DeskFlowWhombat>;

/** A coding thread finished today, shown in the calm state; absent on a locked screen. */
export const DeskFlowDone = z.object({
  title: line(120),
  who: DeskFlowWho,
  at: Timestamp.optional(),
});
export type DeskFlowDone = z.infer<typeof DeskFlowDone>;

/** What the Software page can't read now because nothing is connected for it. */
export const DESK_FLOW_SOURCES = ['models', 'code', 'builds'] as const;

/** The most machines the Software page shows, side by side under the work. */
export const DESK_FLOW_MACHINES_MAX = 2;
/** The points of a machine's line over the last hour. */
export const DESK_FLOW_MACHINE_POINTS = 60;

/**
 * Something of the page's at work on a machine now: a build step that runs there (`tests`, `land`, `ci`, the release's
 * `candidate`, a phone `app`'s build; `what` its branch or version, `label` its own name where it has one: “Nightly
 * full suite”), or the coding threads its T3 Code runs (`code`: `n` threads, `helpers` their helpers).
 */
export const DeskFlowMachineWork = z.object({
  kind: z.enum(['tests', 'land', 'ci', 'candidate', 'app', 'code']),
  label: line(60).optional(),
  what: line(120).optional(),
  step: line(120).optional(),
  state: DeskFlowState,
  platform: z.enum(['android', 'ios']).optional(),
  n: Count.optional(),
  helpers: Count.optional(),
  etaS: z.number().int().min(0).max(86_400).optional(),
});
export type DeskFlowMachineWork = z.infer<typeof DeskFlowMachineWork>;

/**
 * A machine the software is made on, from the servers Whombat watches: its name and system's mark, how it is (as a
 * server card), its processor (`model`, `threads`) and how busy it is now (`cpu`, `memory` in %, `memoryUsedGb` of
 * `memoryGb`, `diskPct` storage in use), its hottest sensor (`tempC`, `hot` at or over its limit), how long it's been
 * up, its processor and memory over the last hour (oldest first), and what of the page is at work on it now (`work`, at
 * most three). `busyWith` names what keeps it busy when nothing of the page does: its containers and machines that use
 * the most of it.
 */
export const DeskFlowMachine = z.object({
  id: line(64),
  name: line(60),
  mark: Mark.optional(),
  state: z.enum(['ok', 'warn', 'bad', 'off']),
  model: line(80).optional(),
  threads: z.number().int().min(1).max(100_000).optional(),
  cpu: Pct.optional(),
  memory: Pct.optional(),
  memoryUsedGb: z.number().min(0).max(1_000_000).optional(),
  memoryGb: z.number().min(0).max(1_000_000).optional(),
  diskPct: Pct.optional(),
  tempC: z.number().min(-100).max(400).optional(),
  hot: z.boolean().optional(),
  upS: z.number().int().min(0).optional(),
  cpuLine: z.array(Pct).max(DESK_FLOW_MACHINE_POINTS).optional(),
  memoryLine: z.array(Pct).max(DESK_FLOW_MACHINE_POINTS).optional(),
  work: z.array(DeskFlowMachineWork).max(3).optional(),
  busyWith: z.array(line(60)).max(2).optional(),
});
export type DeskFlowMachine = z.infer<typeof DeskFlowMachine>;

/**
 * The newest thing that happened on the page, for its line at the top, said by the screen in its words: a thread
 * `started`, is `done` or `waits` for the person (`what` its title); the council sits (`council`), starts a `round`
 * (`i` of `n`) or ends (`councilDone`; `what` its topic); a branch `passed` or `failed` its tests on a machine
 * (`where`), or `landed`; a release is in Beta (`beta`, `what` its version); a phone `app` is out (`what` its version,
 * `where` where it went). `what` is absent on a locked screen.
 */
export const DESK_FLOW_NEWS = [
  'started',
  'done',
  'waits',
  'council',
  'round',
  'councilDone',
  'passed',
  'failed',
  'landed',
  'beta',
  'app',
] as const;
export const DeskFlowNews = z.object({
  kind: z.enum(DESK_FLOW_NEWS),
  at: Timestamp,
  what: line(120).optional(),
  where: line(60).optional(),
  platform: z.enum(['android', 'ios']).optional(),
  i: z.number().int().min(1).max(99).optional(),
  n: z.number().int().min(1).max(99).optional(),
});
export type DeskFlowNews = z.infer<typeof DeskFlowNews>;

/**
 * What a widget says, without its size (DK-142):
 * - `figures` one to four figures, a line under them, a small line over time (`spark`) or a bar (`progress`);
 * - `list` a big line (`head`: “3 left · about 20 min”) and rows;
 * - `posters` pictures with their words (what's playing, recently added);
 * - `chart` a figure and lines over time with facts under them;
 * - `camera` a camera's latest still;
 * - `server` a server: its processor, memory and disk, its line over time;
 * - `text` a few plain sentences;
 * - `photo` (3.7) one big picture filling the widget, the next one every `every` seconds, its words under it;
 * - `board` (3.7) many small named tiles, each a colour and maybe a short value: everything fine at a glance where a
 *   list would stop at twelve rows (every container, every device, every repository's main branch);
 * - `weather` the forecast where this Whombat is (Whombat weather-news.md): the place, now, today's highest and lowest,
 *   the next hours, the days ahead, sunrise and sunset, and MET Norway's credit, which every form that has room shows.
 *   Without a forecast (`problem`), `now` and `today` are absent and the hours and days empty.
 * - `flows` (Whombat software-page.md) software work as live flows: the AI makers and their output, the coding threads
 *   at work (`more` not shown, `done` finished today), the council at work, and the builds (`ship`, from a build feed).
 *   `missing` names what nothing is connected for, `down` what is connected and didn't answer just now. `sinks`, with
 *   the threads' and the council's `inflow`, says where the tokens flow now; a view without it (an older runtime) leaves
 *   the screen to share each maker's `to` over its work as before. `machines` are the machines the software is made
 *   on, with their load now and over the hour; without them `machinesState` says why (`none`: no server to show,
 *   `down`: the servers couldn't be read just now). `news` is the newest thing that happened.
 *
 * - `homebox` (Whombat home.md HOM-17) one of a paired Home box's widgets, as the runtime words it from the Home box's
 *   answer: which view it is (`show`), a few words beside its title (`side`: “Someone here”, “8 on”, “Ground floor”),
 *   one big value (`big`: “21.8” “°C” with “49 %” after it; “Connected”; “Closed”), a line under it, Energy now's
 *   figures and where the power comes from (`share`), and rows (the lights, the blinds, a room each). `asOf` says when
 *   it was read while the Home box can't be reached, its last values kept. `part: scenes` draws a Room widget as the
 *   room's scene buttons (`scenes`, Home API 2.1), the room's name beside its title; a Room widget carries none.
 *
 * A screen or an app that doesn't know a kind leaves its widget empty; the runtime sends `photo` and `board` only to
 * sessions at protocol minor 2 or later (DK-161), `weather` only to those at `WEATHER_NEWS_MINOR` or later, `flows`
 * only to those at `SOFTWARE_PAGE_MINOR` or later, and `homebox` only to those at `HOME_SCREENS_MINOR` or later.
 */
export const DeskWidgetView = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('figures'),
    ...viewBase,
    items: z.array(DeskViewFigure).min(1).max(4),
    line: line(120).optional(),
    spark: z.array(z.number()).max(DESK_VIEW_POINTS_MAX).optional(),
    progress: Pct.optional(),
  }),
  z.object({
    kind: z.literal('list'),
    ...viewBase,
    head: line(80).optional(),
    progress: Pct.optional(),
    rows: z.array(DeskViewRow).max(DESK_VIEW_ROWS_MAX),
    /** How many there are in all (“2 new”), when more than the rows. */
    count: Count.optional(),
    empty: line(120).optional(),
  }),
  z.object({
    kind: z.literal('posters'),
    ...viewBase,
    head: line(80).optional(),
    items: z.array(DeskViewPoster).max(DESK_VIEW_ROWS_MAX),
    shape: z.enum(['poster', 'wide', 'square']),
    empty: line(120).optional(),
  }),
  z.object({
    kind: z.literal('chart'),
    ...viewBase,
    figure: z
      .object({ value: line(40), rest: line(60).optional(), tone: DeskViewTone.optional() })
      .optional(),
    stats: z.array(line(80)).max(2).optional(),
    series: z
      .array(
        z.object({
          label: line(40).optional(),
          points: z.array(z.number().nullable()).max(DESK_VIEW_POINTS_MAX),
          tone: DeskViewTone.optional(),
        }),
      )
      .min(1)
      .max(3),
    unit: line(12).optional(),
    /** A dashed line where it gets serious. */
    limit: z.number().optional(),
    foot: z
      .array(z.object({ label: line(30), value: line(40) }))
      .max(4)
      .optional(),
  }),
  z.object({
    kind: z.literal('camera'),
    ...viewBase,
    image: DeskImage.optional(),
    event: line(80).optional(),
  }),
  z.object({
    kind: z.literal('server'),
    ...viewBase,
    /** “Proxmox · 16 cores”. */
    line: line(80).optional(),
    state: z.enum(['ok', 'warn', 'bad', 'off']),
    /** Why it isn't fine, a few words. */
    say: line(40).optional(),
    cpu: Pct.optional(),
    memory: Pct.optional(),
    disk: Pct.optional(),
    /** Its processor over `range`, whole percent, oldest first. */
    spark: z.array(Pct).max(DESK_VIEW_POINTS_MAX).optional(),
    range: z.enum(DESK_WIDGET_RANGES).optional(),
    stats: z.array(line(80)).max(2).optional(),
    uptime: line(40).optional(),
    server: ServerId,
  }),
  z.object({
    kind: z.literal('text'),
    ...viewBase,
    body: z.string().min(1).max(600),
  }),
  z.object({
    kind: z.literal('photo'),
    ...viewBase,
    items: z.array(DeskViewPhoto).max(DESK_VIEW_PHOTOS_MAX),
    every: z.number().int().min(DESK_PHOTO_EVERY_S.min).max(DESK_PHOTO_EVERY_S.max).optional(),
    empty: line(120).optional(),
  }),
  z.object({
    kind: z.literal('board'),
    ...viewBase,
    head: line(80).optional(),
    items: z.array(DeskViewTile).max(DESK_VIEW_TILES_MAX),
    /** How many there are in all, when more than the tiles. */
    count: Count.optional(),
    empty: line(120).optional(),
  }),
  z.object({
    kind: z.literal('weather'),
    ...viewBase,
    /** Where it is for (“Amsterdam”). */
    place: line(80).optional(),
    unit: z.enum(['C', 'F']),
    now: z
      .object({
        temp: Degrees,
        symbol: WeatherSymbol,
        /** What the symbol says (“Partly cloudy”). */
        text: line(60),
        /** “4 m/s SW”. */
        wind: line(24).optional(),
        feels: Degrees.optional(),
      })
      .optional(),
    today: z
      .object({ high: Degrees, low: Degrees, rainMm: RainMm.optional(), rainChance: Pct.optional() })
      .optional(),
    /** The next hours, from the one now on. */
    hours: z.array(DeskWeatherHour).max(WEATHER_HOURS_MAX),
    /** Today and the days after it. */
    days: z.array(DeskWeatherDay).max(WEATHER_DAYS_MAX),
    /** Today's sunrise and sunset; neither, and `polar`, when the sun stays up or down all day. */
    sun: z
      .object({
        rise: Timestamp.optional(),
        set: Timestamp.optional(),
        polar: z.enum(['day', 'night']).optional(),
      })
      .optional(),
    /** “Data from MET Norway”. */
    credit: line(60),
  }),
  z.object({
    kind: z.literal('flows'),
    ...viewBase,
    makers: z.array(DeskFlowMaker).max(DESK_FLOW_MAKERS.length),
    threads: z.array(DeskFlowThread).max(DESK_FLOW_THREADS_MAX),
    more: Count.optional(),
    done: Count.optional(),
    doneList: z.array(DeskFlowDone).max(4).optional(),
    council: DeskFlowCouncil.optional(),
    /** All active councils when more than one sits at once (newest first; index 0 matches `council`). */
    councils: z.array(DeskFlowCouncil).min(1).max(DESK_FLOW_COUNCILS_MAX).optional(),
    /** Most recently finished council, shown while the chamber rests. */
    councilLast: DeskFlowCouncilLast.optional(),
    /** How many councils ran today (shown while the chamber rests). */
    councilsToday: Count.optional(),
    ship: DeskFlowShip.optional(),
    sinks: DeskFlowSinks.optional(),
    whombat: DeskFlowWhombat.optional(),
    machines: z.array(DeskFlowMachine).max(DESK_FLOW_MACHINES_MAX).optional(),
    machinesState: z.enum(['none', 'down']).optional(),
    news: DeskFlowNews.optional(),
    missing: z.array(z.enum(DESK_FLOW_SOURCES)).max(DESK_FLOW_SOURCES.length).optional(),
    down: z.array(z.enum(DESK_FLOW_SOURCES)).max(DESK_FLOW_SOURCES.length).optional(),
  }),
  z.object({
    kind: z.literal('homebox'),
    ...viewBase,
    show: DeskHomeboxShow,
    side: line(40).optional(),
    big: z.object({ value: line(24), unit: line(12).optional(), rest: line(40).optional() }).optional(),
    line: line(120).optional(),
    figures: z.array(DeskHomeboxFigure).max(4).optional(),
    share: DeskHomeboxShare.optional(),
    rows: z.array(DeskHomeboxRow).max(DESK_HOMEBOX_ROWS_MAX).optional(),
    empty: line(120).optional(),
    asOf: line(40).optional(),
    paused: z.boolean().optional(),
    setpoint: DeskHomeboxSetpoint.optional(),
    door: DeskHomeboxDoorControl.optional(),
    part: DeskHomeboxPart.optional(),
    scenes: z.array(DeskHomeboxScene).max(DESK_HOMEBOX_SCENES_MAX).optional(),
  }),
]);
export type DeskWidgetView = z.infer<typeof DeskWidgetView>;
export type DeskWidgetViewKind = DeskWidgetView['kind'];

/* A screen's grid as the screen draws it ------------------------------------------------------------------------- */

/** Why a widget takes over a screen for a moment: the doorbell rang. */
export const DESK_SPOTLIGHT_REASONS = ['doorbell'] as const;
export const DeskSpotlightReason = z.enum(DESK_SPOTLIGHT_REASONS);
export type DeskSpotlightReason = z.infer<typeof DeskSpotlightReason>;
/** How long a moment takes over a screen; a new one starts the time again. */
export const DESK_SPOTLIGHT_S = 60;

/**
 * A widget that takes over the screen for a moment: drawn big over the dashboard until `until`, its view among
 * the grid's `views`. `id` is this moment's: *Back* hides it on that screen until the next one.
 */
export const DeskSpotlight = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  widget: DeskWidgetSpec,
  until: Timestamp,
  reason: DeskSpotlightReason,
});
export type DeskSpotlight = z.infer<typeof DeskSpotlight>;

/**
 * What a screen draws under its top bar (the desk socket's `DeskGlance.grid`, a screen elsewhere's `screen.state`):
 * its layout, the views of its widgets, what needs the person, its pop-ups, until when it shows Settings' draft
 * (*Try on the screen*, DK-143), and a widget taking over for a moment (`spotlight`).
 */
export const DeskGrid = z.object({
  screen: DeskScreenId,
  layout: DeskLayout,
  views: z.array(DeskWidgetView).max(DESK_SCREEN_VIEWS_MAX),
  attention: DeskAttention,
  popups: DeskPopups,
  trying: z.object({ until: Timestamp }).optional(),
  spotlight: DeskSpotlight.optional(),
});
export type DeskGrid = z.infer<typeof DeskGrid>;

/* Screens in Settings (DK-128, DK-146, DK-147) ------------------------------------------------------------------- */

/** A screen's size in logical pixels, as it last said. */
export const DeskScreenSize = z.object({
  width: z.number().int().min(200).max(16_384),
  height: z.number().int().min(200).max(16_384),
});
export type DeskScreenSize = z.infer<typeof DeskScreenSize>;

/** What a screen does when the doorbell rings: shows the doorbell big for a minute, or nothing. */
export const DESK_DOORBELL = ['big', 'off'] as const;
export const DeskDoorbell = z.enum(DESK_DOORBELL);
export type DeskDoorbell = z.infer<typeof DeskDoorbell>;

/**
 * A screen in Settings → Screens: what it is, its name (“Kitchen tablet”, “DELL U2720Q”), its pop-ups, what it does
 * when the doorbell rings (absent from an older runtime), its size as it last said (null before it did), how many pages,
 * whether it's showing now, when it was last seen, and for a device what it is (“iPad · Safari”).
 */
export const DeskScreenSummary = z.object({
  id: DeskScreenId,
  kind: DeskScreenKind,
  name: line(40),
  popups: DeskPopups,
  doorbell: DeskDoorbell.optional(),
  size: DeskScreenSize.nullable(),
  pages: z.number().int().min(1).max(DESK_PAGES_MAX),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  device: line(80).optional(),
});
export type DeskScreenSummary = z.infer<typeof DeskScreenSummary>;

/**
 * `desk.screens`: every screen, the box's own first, whether another can be added, whether the Whombat follows a
 * doorbell (`doorbell`: Settings offers *When the doorbell rings*), and *Screens in the app* (`inApp`: the apps' menu
 * has Screens, a page that draws them as they show now). `inApp` is absent from a box that has no such page, so an
 * app offers the switch only where it is given.
 */
export const DeskScreensList = z.object({
  screens: z.array(DeskScreenSummary).max(DESK_SCREENS_MAX + 4),
  canAdd: z.boolean(),
  doorbell: z.boolean().optional(),
  inApp: z.boolean().optional(),
});
export type DeskScreensList = z.infer<typeof DeskScreensList>;

/** `desk.screen.get`: a screen with its layout and its choices for *What’s going on* and *Servers* (DK-144). */
export const DeskScreenDetail = DeskScreenSummary.extend({
  layout: DeskLayout,
  show: DeskShow,
});
export type DeskScreenDetail = z.infer<typeof DeskScreenDetail>;

/**
 * Something *Add a widget* lists (DK-139): its type and what it shows (`ref`, `opts`), its name and a line about it,
 * the size it starts at and its smallest and largest (cells), and the view it draws (`view`) where known.
 */
export const DeskCatalogItem = z.object({
  type: DeskWidgetType,
  ref: DeskWidgetRef.optional(),
  opts: DeskWidgetOpts.default(() => ({})),
  name: line(60),
  line: line(120),
  mark: Mark.optional(),
  view: z
    .enum([
      'figures',
      'list',
      'posters',
      'chart',
      'camera',
      'server',
      'text',
      'photo',
      'board',
      'weather',
      'flows',
      'homebox',
    ])
    .optional(),
  /** It shows what a locked screen leaves out unless chosen (DK-138): the editor offers *On a locked screen*. */
  private: z.boolean().optional(),
  /** Its bars are limits (Fusebox's subscriptions): the editor offers *Limits*, what is used or what is left. */
  limits: z.boolean().optional(),
});
export type DeskCatalogItem = z.infer<typeof DeskCatalogItem>;

/**
 * A group of *Add a widget*: Whombat's own, each server, each connection or device (`thing`) with its panels, then
 * the person's own accounts (`thing` `account:<id>`, 3.7). `partial` the thing has more than listed (its page couldn't
 * be read just now).
 */
export const DeskCatalogGroup = z.object({
  key: line(120),
  label: line(80),
  mark: Mark.optional(),
  thing: DeskWidgetRef.optional(),
  items: z.array(DeskCatalogItem).max(48),
  partial: z.boolean().optional(),
});
export type DeskCatalogGroup = z.infer<typeof DeskCatalogGroup>;
export const DeskCatalog = z.object({ groups: z.array(DeskCatalogGroup).max(200) });
export type DeskCatalog = z.infer<typeof DeskCatalog>;

/** A screen elsewhere's six letters (DK-146): from the letters the claim and the box's screen use, no I or O. */
export const DESK_SCREEN_CODE_RE = /^[A-HJ-NP-Z]{6}$/;
export const DeskScreenCode = z.string().regex(DESK_SCREEN_CODE_RE);
/** How long a screen elsewhere's letters work. */
export const DESK_SCREEN_CODE_TTL_S = 600;
/** A screen elsewhere unlocked with the PIN locks again after this long untouched (DK-138). */
export const DESK_SCREEN_UNLOCK_IDLE_S = 120;

/* Words ---------------------------------------------------------------------------------------------------------- */

const DESK_SCREEN_WORDS_SHAPE = {
  firstPage: 0,
  newPage: 0,
  box: 0,
  output: 0,
  device: 0,
  own: {
    clock: {
      name: 0,
      line: 0,
    },
    status: {
      name: 0,
      line: 0,
    },
    now: {
      name: 0,
      line: 0,
    },
    strip: {
      name: 0,
      line: 0,
    },
    work: {
      name: 0,
      line: 0,
    },
    coming: {
      name: 0,
      line: 0,
    },
    done: {
      name: 0,
      line: 0,
    },
    weather: {
      name: 0,
      line: 0,
    },
    news: {
      name: 0,
      line: 0,
    },
    software: {
      name: 0,
      line: 0,
    },
  },
  groups: {
    own: 0,
    servers: 0,
    widgets: 0,
    accounts: 0,
  },
  figures: {
    name: 0,
    line: 0,
  },
  server: {
    line: 0,
  },
  popups: {
    all: 0,
    problems: 0,
    none: 0,
  },
  sizes: {
    smaller: 0,
    normal: 0,
    larger: 0,
  },
  turns: {
    touch: 0,
    '30s': 0,
    '60s': 0,
  },
  pill: {
    one: 0,
    many: 0,
  },
  locked: {
    ask: 0,
    hidden: 0,
  },
  doorbell: {
    big: 0,
    off: 0,
  },
  spotlight: {
    doorbell: 0,
  },
} as const;

/** Words the runtime and Settings use for screens; the screen's own are `@whombat/screen`'s (kept equal by a test). */
export function deskScreenWords(locale?: string | null): WordTree<typeof DESK_SCREEN_WORDS_SHAPE> {
  return coreTree(locale, 'desk.screens', DESK_SCREEN_WORDS_SHAPE);
}

export const DESK_SCREEN_WORDS = deskScreenWords('en');
