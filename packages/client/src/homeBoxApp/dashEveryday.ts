/**
 * The everyday dashboard widgets (Home API 2.38; docs/design/dashboard-widgets.md in whombat-home): My favourites, Open
 * now and Device health. Pure, so the web and the phone show the same thing.
 *
 * - My favourites draws the viewer's own list (`favourites`), never one stored in the dashboard: each person sees
 *   theirs, even on a shared dashboard.
 * - Open now trusts only an explicit open or closed reading the Home box calls fresh. A contact that is gone, stale,
 *   unverified (no `fresh`), without a reading or reading something else counts as unknown, and keeps its last known
 *   open state and age where it has them. “All closed” shows only when every contact reads closed now.
 * - Device health puts devices that stopped responding first, then low batteries, and folds to one line when clear.
 */
import type { Reading } from '@whombat/home-api';
import {
  type DashboardValue,
  type DashboardView,
  deviceOfValue,
  type FavouriteRow,
  type HealthCounts,
  type HealthIssueState,
  type HealthList,
} from '@whombat/home-api/v2';
import { formatHomePercent, type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { dashEverydayWords } from '../i18n/messages/dashEveryday';
import { type FavouriteAction, type FavouriteIcon, favouriteTile } from './quickAccess';

export { dashEverydayWords };

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const lower = (text: string) => text.replace(/^./, (c) => c.toLocaleLowerCase());

/** The everyday widgets as saved, read by shape so the apps can hand over any dashboard section. */
export interface DashEverydayWidget {
  kind: string;
  title?: string | undefined;
  /** Open now's door, gate and window contacts, in the order the editor saved them. */
  contacts?: readonly string[] | undefined;
}

/** The kinds this module draws. */
export const DASH_EVERYDAY_KINDS = ['favourites', 'open_now', 'health'] as const;
export type DashEverydayKind = (typeof DASH_EVERYDAY_KINDS)[number];

export function isDashEverydayKind(kind: string): kind is DashEverydayKind {
  return (DASH_EVERYDAY_KINDS as readonly string[]).includes(kind);
}

/** A card's title: the one the dashboard gave it, else the widget's own. */
export function dashEverydayTitle(widget: DashEverydayWidget, o: HomeViewOptions = {}): string {
  const custom = widget.title?.trim();
  if (custom) return custom;
  const w = dashEverydayWords(o.locale);
  if (widget.kind === 'open_now') return w.openNow.title;
  if (widget.kind === 'health') return w.health.title;
  return w.favourites.title;
}

/**
 * How long ago, as a line under a name says it: “just now”, “18 min ago”, then “at 16:42” today and the weekday or date
 * before that.
 */
export function dashAgo(iso: string, o: HomeViewOptions = {}): string {
  const w = dashEverydayWords(o.locale).common;
  const at = new Date(iso);
  const now = o.now ?? new Date();
  const seconds = (now.getTime() - at.getTime()) / 1000;
  if (Number.isNaN(seconds)) return '';
  if (seconds < 60) return w.justNow;
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    return w.minutesAgo(minutes, { count: minutes });
  }
  if (homeDayKey(at, o) === homeDayKey(now, o)) return fill(w.at, { time: homeClock(at, o) });
  return homeSince(iso, o);
}

/* My favourites ------------------------------------------------------------------------------------------------- */

/** One favourite as the widget's tile draws it. */
export interface DashFavouriteTile {
  key: string;
  title: string;
  /** Under the title: “72 %”, “Off”, “Scene”, “21.0 °C”. */
  sub: string;
  /** On, or open: the tile is lit. */
  on: boolean;
  icon: FavouriteIcon;
  /** Draw a switch: one tap turns it on or off (a light, a plug, an open/closed control). */
  switch: boolean;
  /** A scene: a play mark instead of a switch. */
  scene: boolean;
  action: FavouriteAction;
  /** What a tap does, for a screen reader: “Switch off Floor lamp, On”. */
  label: string;
}

/** The viewer's favourites as tiles, in their own order. */
export function dashFavouriteTiles(
  rows: readonly FavouriteRow[],
  o: HomeViewOptions = {},
): DashFavouriteTile[] {
  const w = dashEverydayWords(o.locale).favourites;
  return rows.map((row) => {
    const tile = favouriteTile(row, o.locale);
    const scene = row.kind === 'scene';
    const range = row.kind === 'value' ? row.control?.range.kind : undefined;
    const sub = scene ? w.scene : tile.state;
    return {
      key: tile.key,
      title: tile.title,
      sub,
      on: tile.on,
      icon: tile.icon,
      switch: tile.action.kind === 'control' && (range === 'on' || range === 'open'),
      scene,
      action: tile.action,
      label: `${tile.label}, ${sub}`,
    };
  });
}

/* Open now ------------------------------------------------------------------------------------------------------- */

/** A dashboard value with what 2.38 adds: when its reading was last heard, and whether the Home box calls it current. */
export type DashFreshValue = DashboardValue & {
  observed?: string | null | undefined;
  fresh?: boolean | undefined;
};

export type DashContactState = 'open' | 'closed' | 'unknown';

/** Why a contact is unknown. */
export type DashContactWhy = 'removed' | 'stale' | 'no_reading' | 'not_contact';

export interface DashContactRow {
  key: string;
  /** The value, and its device (null when it was removed). */
  value: string;
  device: string | null;
  name: string;
  /** Its room's name; null when the answer doesn't name it. */
  room: string | null;
  state: DashContactState;
  why: DashContactWhy | null;
  /** “Open”, “Closed”, “Unknown”. */
  stateText: string;
  /** Under the name: “Kitchen · Updated 18 min ago”, “Last seen at 16:42”. */
  line: string;
  /** Last heard; null when unknown. */
  observed: string | null;
  /** The last reading said open, though it is no longer current. */
  lastOpen: boolean;
  /** A longer word on why it is unknown, for its detail sheet. */
  explain: string | null;
  spoken: string;
}

export interface DashOpenNowView {
  /** What needs attention: open contacts by room, then the unknown ones. */
  attention: DashContactRow[];
  /** Every contact: open, unknown, then closed, each by room. */
  all: DashContactRow[];
  closed: number;
  monitored: number;
  /** “All 6 closed”, only when every contact reads closed now. */
  allClosed: { title: string; line: string | null } | null;
  /** “4 closed · 6 monitored”. */
  foot: string;
  /** Whether anything needs attention (open or unknown): for Show when. */
  needsAttention: boolean;
}

type ViewPart = Pick<DashboardView, 'missing'> & {
  rooms: readonly { room: string; name: string }[];
  values: readonly DashFreshValue[];
};

/** A value's name, as the device's when the value has no name of its own (`Open`, `Contact`). */
function contactName(v: DashboardValue): string {
  return v.name === v.deviceName || /^(on|state|open|contact|door|window)$/i.test(v.name)
    ? v.deviceName
    : `${v.deviceName} · ${v.name}`;
}

const order: Record<DashContactState, number> = { open: 0, unknown: 1, closed: 2 };

function byRoom(a: DashContactRow, b: DashContactRow): number {
  if (order[a.state] !== order[b.state]) return order[a.state] - order[b.state];
  // Contacts in no room go after the rooms.
  if (a.room !== b.room) {
    if (a.room === null) return 1;
    if (b.room === null) return -1;
    return a.room.localeCompare(b.room);
  }
  return a.name.localeCompare(b.name);
}

function contactRow(
  id: string,
  view: ViewPart,
  gone: ReadonlySet<string>,
  o: HomeViewOptions,
): DashContactRow {
  const w = dashEverydayWords(o.locale).openNow;
  const v = gone.has(id) ? undefined : view.values.find((x) => x.value === id);
  if (!v) {
    return {
      key: id,
      value: id,
      device: null,
      name: w.removed,
      room: null,
      state: 'unknown',
      why: 'removed',
      stateText: w.unknown,
      line: w.removedLine,
      observed: null,
      lastOpen: false,
      explain: w.why.removed,
      spoken: [w.removed, w.unknown, w.removedLine].join(', '),
    };
  }
  const name = contactName(v);
  const room = v.room === null ? null : (view.rooms.find((r) => r.room === v.room)?.name ?? null);
  const reading: Reading | null = v.reading;
  const observed = v.observed ?? null;
  const isContact = reading?.kind === 'open';
  const lastOpen = reading?.kind === 'open' && reading.open;
  let state: DashContactState;
  let why: DashContactWhy | null = null;
  if (reading === null) why = 'no_reading';
  else if (!isContact) why = 'not_contact';
  else if (v.fresh !== true) why = 'stale';
  if (why) state = 'unknown';
  else state = lastOpen ? 'open' : 'closed';
  const ago = observed ? dashAgo(observed, o) : null;
  let line: string;
  if (state === 'unknown') {
    if (why === 'not_contact') line = w.notContact;
    else if (why === 'stale' && ago) line = fill(lastOpen ? w.lastSeenOpen : w.lastSeen, { when: ago });
    else line = w.noReading;
  } else {
    const updated = ago ? fill(w.updated, { when: ago }) : null;
    line = room && updated ? `${room} · ${lower(updated)}` : (room ?? updated ?? '');
  }
  const stateText = state === 'open' ? w.open : state === 'closed' ? w.closed : w.unknown;
  const explain =
    why === 'stale'
      ? w.why.stale
      : why === 'no_reading'
        ? w.why.noReading
        : why === 'not_contact'
          ? w.why.notContact
          : null;
  return {
    key: id,
    value: id,
    device: deviceOfValue(id),
    name,
    room,
    state,
    why,
    stateText,
    line,
    observed,
    lastOpen,
    explain,
    spoken: [name, stateText, line].filter(Boolean).join(', '),
  };
}

/**
 * Open now for a dashboard's answer, kept current by the live readings. Every contact the widget names is counted;
 * one the answer lists as gone or doesn't carry is unknown, never closed.
 */
export function dashOpenNow(
  contacts: readonly string[],
  view: ViewPart,
  o: HomeViewOptions = {},
): DashOpenNowView {
  const w = dashEverydayWords(o.locale).openNow;
  const gone = new Set(view.missing.flatMap((m) => (m.kind === 'value' ? [m.value] : [])));
  const ids = [...new Set(contacts)];
  const all = ids.map((id) => contactRow(id, view, gone, o)).sort(byRoom);
  const attention = all.filter((r) => r.state !== 'closed');
  const closed = all.length - attention.length;
  const monitored = all.length;
  let allClosed: DashOpenNowView['allClosed'] = null;
  if (monitored > 0 && attention.length === 0) {
    // The oldest reading says how current “all closed” is.
    const times = all.map((r) => (r.observed ? Date.parse(r.observed) : Number.NaN));
    const oldest = times.some(Number.isNaN) ? null : Math.min(...times);
    allClosed = {
      title: w.allClosed(monitored, { count: monitored }),
      line: oldest === null ? null : fill(w.checked, { when: dashAgo(new Date(oldest).toISOString(), o) }),
    };
  }
  return {
    attention,
    all,
    closed,
    monitored,
    allClosed,
    foot: fill(w.foot, { closed, count: monitored }),
    needsAttention: attention.length > 0,
  };
}

/* Device health -------------------------------------------------------------------------------------------------- */

export interface DashHealthRow {
  device: string;
  name: string;
  state: HealthIssueState;
  room: string | null;
  /** “No signal since 16:42”, or the room for a low battery. */
  line: string;
  /** A low battery's percent (“12 %”); null otherwise. */
  tail: string | null;
  spoken: string;
}

export interface DashHealthView {
  offline: number;
  lowBattery: number;
  /** Rows for the room chosen (or all), not responding first. */
  rows: DashHealthRow[];
  /** The rooms with a device needing a look, for the room filter. */
  rooms: { room: string; name: string }[];
  /** Nothing needs a look (in the room chosen): one line instead of rows. */
  clear: string | null;
  /** “36 of 38 devices healthy”, with how many the Home box can't tell. */
  foot: string;
  /** Whether anything needs a look at all: for Show when. */
  needsLook: boolean;
}

/** The most rows the card itself shows; View all has the rest. */
export const DASH_HEALTH_CARD_ROWS = 4;

/** Device health from `health`'s answer (its pages so far), optionally for one room. */
export function dashHealth(
  list: Pick<HealthList, 'rows' | 'counts'>,
  room: string | null = null,
  o: HomeViewOptions = {},
): DashHealthView {
  const words = dashEverydayWords(o.locale);
  const w = words.health;
  const c: HealthCounts = list.counts;
  const total = c.ok + c.notResponding + c.batteryLow + c.unknown;
  const sorted = [
    ...list.rows.filter((r) => r.state === 'not_responding'),
    ...list.rows.filter((r) => r.state === 'battery_low'),
  ];
  const rooms = new Map<string, string>();
  for (const r of sorted) if (r.room && r.roomName) rooms.set(r.room, r.roomName);
  const rows = sorted
    .filter((r) => room === null || r.room === room)
    .map((r): DashHealthRow => {
      const place = r.roomName ?? words.common.notInRoom;
      const offline = r.state === 'not_responding';
      const line = offline ? fill(w.noSignal, { since: homeSince(r.lastSeen ?? r.since, o) }) : place;
      const tail = !offline && r.battery !== null ? formatHomePercent(r.battery, o.locale) : null;
      return {
        device: r.device,
        name: r.name,
        state: r.state,
        room: r.roomName,
        line,
        tail,
        spoken: [r.name, offline ? place : null, line, tail ?? (offline ? null : w.lowBattery)]
          .filter(Boolean)
          .join(', '),
      };
    });
  const needsLook = c.notResponding + c.batteryLow > 0;
  let clear: string | null = null;
  if (rows.length === 0) {
    const name = room ? rooms.get(room) : undefined;
    clear = name
      ? fill(w.roomClear, { room: name })
      : total === 0
        ? w.noDevices
        : needsLook
          ? null
          : w.allHealthy(total, { count: total });
  }
  const foot = [
    fill(w.foot, { ok: c.ok, count: total }),
    c.unknown > 0 ? w.unknown(c.unknown, { count: c.unknown }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    offline: c.notResponding,
    lowBattery: c.batteryLow,
    rows,
    rooms: [...rooms].map(([id, name]) => ({ room: id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    clear,
    foot,
    needsLook,
  };
}
