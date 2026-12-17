/**
 * The control widgets of a Home dashboard, the part the web and the phone share: a tile for one device (its state,
 * its one quick action and its details), Smart alerts (windows and doors left open too long, humidity above a limit)
 * and Using power (the devices drawing power, filtered by the viewer for now). Pure: the cards draw what this says.
 *
 * Nothing here claims more than the Home said. A sensor that is gone, unread, out of date, or open since a time nobody
 * knows is never counted as clear; a tile whose state isn't known offers no switch, since it can't know which way to
 * switch. A door, gate or lock asks before it moves.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import { type ControlValue, deviceOfValue, type Reading, type ValueRange } from '@whombat/home-api';
import { formatHomeReading, formatHomeStateWord } from '../homeBox/format';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import {
  DASH_CONTROLS_WORDS,
  type DashControlsWords,
  dashControlsWords,
} from '../i18n/messages/dashControls';
import type { DashTarget } from './dashboards';
import { fillWords } from './words';

export { DASH_CONTROLS_WORDS, type DashControlsWords, dashControlsWords };

/* What the widgets name ----------------------------------------------------------------------------------------- */

export const DASH_TILE_ICONS = [
  'lamp',
  'blinds',
  'fan',
  'speaker',
  'bulb',
  'wind',
  'music',
  'sofa',
  'bed',
  'switch',
] as const;
export type DashTileIcon = (typeof DASH_TILE_ICONS)[number];

export const DASH_TILE_TONES = ['amber', 'blue', 'teal', 'violet', 'rose', 'gold'] as const;
export type DashTileTone = (typeof DASH_TILE_TONES)[number];

/** The theme colour each tone paints with: a chart colour, or a status colour for rose and gold. */
export const DASH_TILE_TONE_TOKENS: Record<
  DashTileTone,
  'chart1' | 'chart2' | 'chart3' | 'chart4' | 'bad' | 'warn'
> = {
  amber: 'chart2',
  blue: 'chart1',
  teal: 'chart3',
  violet: 'chart4',
  rose: 'bad',
  gold: 'warn',
};

/** Defaults the editor and the cards share. */
export const DASH_ALERT_LIMIT = 65;
export const DASH_ALERT_MINUTES = 5;
export const DASH_POWER_WATTS = 100;
/** The highest power limit the viewer's own filter takes. */
export const DASH_POWER_WATTS_MAX = 100_000;

export interface DashTileWidget {
  title: string | null;
  value: string | null;
  icon: DashTileIcon | null;
  tone: DashTileTone | null;
  tap: 'control' | 'details';
}

export interface DashAlertsWidget {
  title: string | null;
  contacts: readonly string[];
  humidity: string | null;
  /** Humidity above this percent is an alert. */
  limit: number;
  /** A contact open this many minutes or longer is an alert. */
  minutes: number;
}

export interface DashPowerFilterWidget {
  title: string | null;
  values: readonly string[];
  watts: number;
  room: string | null;
}

type Loose = { kind?: unknown } & Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const positive = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null =>
  typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : null;

/** A `tile` section as it is kept, field by field; a section of another kind gives null. */
export function dashTileWidget(widget: { kind: string }): DashTileWidget | null {
  const w = widget as Loose;
  if (w.kind !== 'tile') return null;
  return {
    title: text(w.title),
    value: text(w.value),
    icon: oneOf(DASH_TILE_ICONS, w.icon),
    tone: oneOf(DASH_TILE_TONES, w.tone),
    tap: w.tap === 'details' ? 'details' : 'control',
  };
}

export function dashAlertsWidget(widget: { kind: string }): DashAlertsWidget | null {
  const w = widget as Loose;
  if (w.kind !== 'alerts') return null;
  return {
    title: text(w.title),
    contacts: [...new Set(strings(w.contacts))],
    humidity: text(w.humidity),
    limit: positive(w.limit, DASH_ALERT_LIMIT),
    minutes: positive(w.minutes, DASH_ALERT_MINUTES),
  };
}

export function dashPowerFilterWidget(widget: { kind: string }): DashPowerFilterWidget | null {
  const w = widget as Loose;
  if (w.kind !== 'power_filter') return null;
  return {
    title: text(w.title),
    values: [...new Set(strings(w.values))],
    watts: positive(w.watts, DASH_POWER_WATTS),
    room: text(w.room),
  };
}

/* What the dashboard's answer has ------------------------------------------------------------------------------ */

/** A value as the dashboard's answer has it: enough of `DashboardValue` for these widgets. */
export interface DashControlsValue {
  value: string;
  deviceName: string;
  name: string;
  deviceKind: string;
  room: string | null;
  reading: Reading | null;
  control: { word: string; range: ValueRange } | null;
  /** When the box last heard the reading and whether it is still current. Absence proves nothing. */
  observed?: string;
  fresh?: boolean;
  /** When its state last changed, if the Home knows. */
  changed?: string;
}

export interface DashControlsView {
  values: readonly DashControlsValue[];
  rooms: readonly { room: string; name: string }[];
}

/** How the widgets read the time and the rooms: the home's clock, and room names beyond the dashboard's own tiles. */
export interface DashControlsOptions extends HomeViewOptions {
  rooms?: readonly { room: string; name: string }[];
}

const findValue = (view: DashControlsView, id: string | null) =>
  id ? (view.values.find((v) => v.value === id) ?? null) : null;

function roomNameOf(view: DashControlsView, o: DashControlsOptions, room: string | null): string | null {
  if (!room) return null;
  return view.rooms.find((r) => r.room === room)?.name ?? o.rooms?.find((r) => r.room === room)?.name ?? null;
}

const wordOf = (id: string) => id.slice(deviceOfValue(id).length + 1);
const nowOf = (o: HomeViewOptions) => (o.now ?? new Date()).getTime();

function whole(n: number, o: HomeViewOptions): string {
  return new Intl.NumberFormat(formatLocaleOf(o.locale), { maximumFractionDigits: 0 }).format(
    Math.round(n) || 0,
  );
}

const percentText = (n: number, o: HomeViewOptions) => `${whole(n, o)}%`;

/** A value's name as a tile or a row says it: its device's, unless the value has a name of its own. */
function nameOf(v: DashControlsValue): string {
  return v.name === v.deviceName ||
    /^(on|state|open|switch|power|closed|position|level|brightness)$/i.test(v.name)
    ? v.deviceName
    : v.name;
}

/* A tile ------------------------------------------------------------------------------------------------------- */

export type DashTileAction = 'turnOn' | 'turnOff' | 'open' | 'close' | 'play' | 'pause' | 'lock' | 'unlock';
/** What the small mark beside the tile's icon shows: a switch, or the action a tap does. */
export type DashTileGlyph = 'switch' | 'play' | 'pause' | 'open' | 'close' | 'lock' | 'unlock';
export type DashTileState = 'ok' | 'missing' | 'unknown' | 'stale';

export interface DashTileSend {
  target: DashTarget;
  value: ControlValue;
  action: DashTileAction;
  /** `Turn off`, `Close`. */
  label: string;
  /** The question asked before it is sent (a door, a gate, a lock); null sends straight away. */
  ask: string | null;
}

export interface DashControlTileView {
  key: string;
  title: string;
  icon: DashTileIcon;
  tone: DashTileTone;
  room: string | null;
  state: DashTileState;
  /** On, open or playing; null while that isn't known. */
  on: boolean | null;
  /** `72%`, `Off`, `No reading yet`. */
  status: string;
  /** Under the name: `72% · Living room`. */
  line: string;
  /** Why it is shown as it is: out of date, gone, only read here. */
  note: string | null;
  glyph: DashTileGlyph;
  /** The one quick action, when the device takes it from here and its state is known. */
  send: DashTileSend | null;
  /** What a tap on the tile does: send its action, or open its details. */
  tap: 'control' | 'details';
  spoken: string;
}

type Family = 'blind' | 'media' | 'lock' | 'door' | 'plain';

const ON_STATES = new Set(['on', 'open', 'opening', 'playing', 'unlocked', 'heating', 'cooling', 'running']);
const OFF_STATES = new Set(['off', 'closed', 'closing', 'paused', 'idle', 'stopped', 'standby', 'locked']);
const STATE_PAIRS: readonly [on: string, off: string][] = [
  ['playing', 'paused'],
  ['unlocked', 'locked'],
  ['open', 'closed'],
  ['on', 'off'],
];

function familyOf(v: DashControlsValue): Family {
  const r = v.reading;
  const range = v.control?.range;
  const states = range?.kind === 'state' ? range.states : r?.kind === 'state' ? [r.state] : [];
  if (v.deviceKind === 'blind' || wordOf(v.value) === 'closed') return 'blind';
  if (states.some((s) => s === 'locked' || s === 'unlocked')) return 'lock';
  if (states.some((s) => s === 'playing' || s === 'paused')) return 'media';
  if (range?.kind === 'open' || r?.kind === 'open') return 'door';
  return 'plain';
}

function onOf(v: DashControlsValue, family: Family): boolean | null {
  const r = v.reading;
  if (!r) return null;
  switch (r.kind) {
    case 'on':
      return r.on;
    case 'open':
      return r.open;
    case 'presence':
      return r.present;
    case 'number': {
      if (family === 'blind') return r.value < 100;
      const range = v.control?.range;
      return r.value > (range?.kind === 'number' ? range.min : 0);
    }
    case 'state':
      return ON_STATES.has(r.state) ? true : OFF_STATES.has(r.state) ? false : null;
    default:
      return null;
  }
}

function statusOf(v: DashControlsValue, family: Family, w: DashControlsWords, o: HomeViewOptions): string {
  const r = v.reading;
  const s = w.tile.state;
  if (!r) return w.tile.unknown;
  switch (r.kind) {
    case 'on':
      return r.on ? s.on : s.off;
    case 'open':
      return r.open ? s.open : s.closed;
    case 'presence':
      return r.present ? s.present : s.empty;
    case 'number':
      if (family === 'blind' && r.unit === '%') {
        if (r.value <= 0) return s.open;
        if (r.value >= 100) return s.closed;
        return fillWords(s.closedPct, { p: percentText(r.value, o) });
      }
      return r.unit === '%' ? percentText(r.value, o) : formatHomeReading(r, o.locale);
    case 'state':
      return Object.hasOwn(s, r.state)
        ? (s[r.state as keyof typeof s] as string)
        : formatHomeStateWord(r.state, o.locale);
    default:
      return formatHomeReading(r, o.locale);
  }
}

function glyphOf(family: Family, on: boolean | null): DashTileGlyph {
  switch (family) {
    case 'blind':
    case 'door':
      return on ? 'close' : 'open';
    case 'media':
      return on ? 'pause' : 'play';
    case 'lock':
      return on ? 'lock' : 'unlock';
    default:
      return 'switch';
  }
}

/** The action that turns it the other way, from what the device takes; null when it takes none of those. */
function sendOf(
  v: DashControlsValue,
  family: Family,
  on: boolean,
  name: string,
  w: DashControlsWords,
): DashTileSend | null {
  const control = v.control;
  if (!control) return null;
  const range = control.range;
  const target: DashTarget = { device: deviceOfValue(v.value), control: control.word, value: v.value };
  let value: ControlValue;
  let action: DashTileAction;
  if (range.kind === 'on') {
    value = !on;
    action = on ? 'turnOff' : 'turnOn';
  } else if (range.kind === 'open') {
    value = !on;
    action = on ? 'close' : 'open';
  } else if (range.kind === 'number') {
    // A blind's number is how far closed: all the way up opens it, all the way down closes it.
    if (family === 'blind') {
      value = on ? range.max : range.min;
      action = on ? 'close' : 'open';
    } else if (v.deviceKind === 'light' && range.unit === '%' && range.min === 0) {
      value = on ? range.min : range.max;
      action = on ? 'turnOff' : 'turnOn';
    } else return null; // A set point, for example temperature, has no safe on/off action.
  } else if (range.kind === 'state') {
    const pair = STATE_PAIRS.find(([a, b]) => range.states.includes(a) && range.states.includes(b));
    if (!pair) return null;
    value = on ? pair[1] : pair[0];
    action =
      pair[0] === 'playing'
        ? on
          ? 'pause'
          : 'play'
        : pair[0] === 'unlocked'
          ? on
            ? 'lock'
            : 'unlock'
          : pair[0] === 'open'
            ? on
              ? 'close'
              : 'open'
            : on
              ? 'turnOff'
              : 'turnOn';
  } else return null;
  const risky =
    family === 'lock' ||
    family === 'door' ||
    (family !== 'blind' && (action === 'open' || action === 'close'));
  const askWords = w.tile.ask as Record<string, string>;
  const ask =
    risky && Object.hasOwn(askWords, action) ? fillWords(askWords[action] as string, { name }) : null;
  return { target, value, action, label: w.tile.action[action], ask };
}

function defaultIcon(v: DashControlsValue | null, family: Family): DashTileIcon {
  if (!v) return 'switch';
  if (family === 'blind') return 'blinds';
  if (family === 'media') return 'speaker';
  switch (v.deviceKind) {
    case 'light':
      return 'bulb';
    case 'ventilation':
      return 'fan';
    case 'climate':
      return 'wind';
    default:
      return 'switch';
  }
}

function defaultTone(v: DashControlsValue | null, family: Family): DashTileTone {
  if (!v) return 'gold';
  if (family === 'blind') return 'blue';
  if (family === 'media') return 'violet';
  if (v.deviceKind === 'light') return 'amber';
  if (v.deviceKind === 'ventilation' || v.deviceKind === 'climate') return 'teal';
  return 'gold';
}

/** A tile from the dashboard's answer. */
export function dashTileView(
  widget: DashTileWidget,
  view: DashControlsView,
  o: DashControlsOptions,
): DashControlTileView {
  const w = dashControlsWords(o.locale);
  const v = findValue(view, widget.value);
  if (!v) {
    const title = widget.title ?? w.tile.missing;
    return {
      key: widget.value ?? '-',
      title,
      icon: widget.icon ?? 'switch',
      tone: widget.tone ?? 'gold',
      room: null,
      state: 'missing',
      on: null,
      status: w.tile.missing,
      line: w.tile.missing,
      note: w.tile.missing,
      glyph: 'switch',
      send: null,
      tap: 'details',
      spoken: [title, w.tile.missing].join(', '),
    };
  }
  const family = familyOf(v);
  const title = widget.title ?? nameOf(v);
  const room = roomNameOf(view, o, v.room);
  const state: DashTileState = !v.reading ? 'unknown' : v.fresh === false ? 'stale' : 'ok';
  const on = state === 'unknown' ? null : onOf(v, family);
  const status = statusOf(v, family, w, o);
  const send = state !== 'ok' || on === null ? null : sendOf(v, family, on, title, w);
  let note: string | null = null;
  if (state === 'stale')
    note = v.observed ? fillWords(w.tile.stale, { when: homeSince(v.observed, o) }) : w.tile.unknown;
  else if (!v.control) note = w.tile.readOnly;
  else if (on === null) note = w.tile.unknownOn;
  else if (!send) note = w.tile.noAction;
  return {
    key: v.value,
    title,
    icon: widget.icon ?? defaultIcon(v, family),
    tone: widget.tone ?? defaultTone(v, family),
    room,
    state,
    on,
    status,
    line: room ? fillWords(w.tile.line, { state: status, room }) : status,
    note,
    glyph: glyphOf(family, on),
    send,
    tap: widget.tap === 'control' && send ? 'control' : 'details',
    spoken: [title, status, room].filter(Boolean).join(', '),
  };
}

/**
 * Whether a tile's device is on, open or playing now, for Show when: null while the Home can't say (gone, unread, out
 * of date or a state it can't read as on or off).
 */
export function dashTileOn(widget: { kind: string }, view: DashControlsView): boolean | null {
  const tile = dashTileWidget(widget);
  const v = tile ? findValue(view, tile.value) : null;
  if (!v?.reading || v.fresh === false) return null;
  return onOf(v, familyOf(v));
}

/* Smart alerts ------------------------------------------------------------------------------------------------- */

export interface DashAlertRow {
  key: string;
  kind: 'contact' | 'humidity';
  /** An alert now, or a sensor that can't be checked (never counted as clear). */
  state: 'active' | 'unknown';
  name: string;
  line: string | null;
  /** Unchecked rows are drawn quiet. */
  tone: DashTileTone | null;
  /** Its details: a title and what the Home knows. */
  detailTitle: string;
  detail: string;
  spoken: string;
}

export interface DashAlertsView {
  title: string;
  /** Alerts first, then what can't be checked. */
  rows: readonly DashAlertRow[];
  active: number;
  unknown: number;
  rules: number;
  /** `All clear` only when every sensor answered and none alerts; `No alert rules yet.` without rules. */
  empty: string | null;
  /** `Watching 2 rules · 1 active` */
  foot: string | null;
  /** The rules in words, for the Rules sheet. */
  ruleLines: readonly string[];
}

type Check = { row: DashAlertRow | null; state: 'active' | 'unknown' | 'clear' };

function unknownRow(
  kind: DashAlertRow['kind'],
  key: string,
  name: string,
  line: string,
  w: DashControlsWords,
): Check {
  return {
    state: 'unknown',
    row: {
      key,
      kind,
      state: 'unknown',
      name,
      line,
      tone: null,
      detailTitle: name,
      detail: [line, w.alerts.detail.unknown].join('. '),
      spoken: [name, line].join(', '),
    },
  };
}

function checkContact(
  id: string,
  widget: DashAlertsWidget,
  view: DashControlsView,
  now: number,
  w: DashControlsWords,
  o: HomeViewOptions,
): Check {
  const a = w.alerts;
  const v = findValue(view, id);
  if (!v) return unknownRow('contact', id, a.missing, a.missing, w);
  const name = nameOf(v);
  const r = v.reading;
  if (!r) return unknownRow('contact', id, name, a.unknown, w);
  if (r.kind !== 'open') return unknownRow('contact', id, name, a.unsupported, w);
  if (v.fresh === false)
    return unknownRow(
      'contact',
      id,
      name,
      v.observed ? fillWords(a.stale, { when: homeSince(v.observed, o) }) : a.unknown,
      w,
    );
  if (!r.open) return { state: 'clear', row: null };
  const openName = fillWords(a.open, { name });
  const since = v.changed ? Date.parse(v.changed) : Number.NaN;
  if (!Number.isFinite(since) || !v.changed) {
    return {
      state: 'unknown',
      row: {
        key: id,
        kind: 'contact',
        state: 'unknown',
        name: openName,
        line: a.openHowLong,
        tone: null,
        detailTitle: name,
        detail: a.detail.openHowLong,
        spoken: [openName, a.openHowLong].join(', '),
      },
    };
  }
  if (now - since < widget.minutes * 60_000) return { state: 'clear', row: null };
  const time = homeSince(v.changed, o);
  const line = fillWords(a.openSince, { time, minutes: whole(widget.minutes, o) });
  return {
    state: 'active',
    row: {
      key: id,
      kind: 'contact',
      state: 'active',
      name: openName,
      line,
      tone: 'amber',
      detailTitle: name,
      detail: fillWords(a.detail.open, { time }),
      spoken: [openName, line].join(', '),
    },
  };
}

function checkHumidity(
  id: string,
  widget: DashAlertsWidget,
  view: DashControlsView,
  w: DashControlsWords,
  o: DashControlsOptions,
): Check {
  const a = w.alerts;
  const v = findValue(view, id);
  if (!v) return unknownRow('humidity', id, a.missing, a.missing, w);
  const name = nameOf(v);
  const r = v.reading;
  if (!r) return unknownRow('humidity', id, name, a.unknown, w);
  if (r.kind !== 'number' || r.unit !== '%') return unknownRow('humidity', id, name, a.unsupported, w);
  if (v.fresh === false)
    return unknownRow(
      'humidity',
      id,
      name,
      v.observed ? fillWords(a.stale, { when: homeSince(v.observed, o) }) : a.unknown,
      w,
    );
  if (r.value <= widget.limit) return { state: 'clear', row: null };
  const value = percentText(r.value, o);
  const limit = percentText(widget.limit, o);
  const room = roomNameOf(view, o, v.room);
  const title = room
    ? fillWords(a.humidityRoom, { room, value })
    : fillWords(a.humidityName, { name, value });
  const line = fillWords(a.above, { limit });
  return {
    state: 'active',
    row: {
      key: id,
      kind: 'humidity',
      state: 'active',
      name: title,
      line,
      tone: 'blue',
      detailTitle: name,
      detail: fillWords(a.detail.humidity, { value, limit }),
      spoken: [title, line].join(', '),
    },
  };
}

function alertChecks(widget: DashAlertsWidget, view: DashControlsView, o: DashControlsOptions) {
  const w = dashControlsWords(o.locale);
  const now = nowOf(o);
  const checks = widget.contacts.map((id) => checkContact(id, widget, view, now, w, o));
  if (widget.humidity) checks.push(checkHumidity(widget.humidity, widget, view, w, o));
  return checks;
}

/** Smart alerts from the dashboard's answer, at the home's `o.now`. */
export function dashAlertsView(
  widget: DashAlertsWidget,
  view: DashControlsView,
  o: DashControlsOptions,
): DashAlertsView {
  const w = dashControlsWords(o.locale);
  const a = w.alerts;
  const checks = alertChecks(widget, view, o);
  const rows = checks.flatMap((c) => (c.row ? [c.row] : []));
  const active = rows.filter((r) => r.state === 'active');
  const unknown = rows.filter((r) => r.state === 'unknown');
  const rules = (widget.contacts.length ? 1 : 0) + (widget.humidity ? 1 : 0);
  const ruleLines: string[] = [];
  if (widget.contacts.length)
    ruleLines.push(
      a.ruleContacts(widget.contacts.length, {
        count: String(widget.contacts.length),
        minutes: whole(widget.minutes, o),
      }),
    );
  if (widget.humidity) {
    const v = findValue(view, widget.humidity);
    ruleLines.push(
      fillWords(a.ruleHumidity, { name: v ? nameOf(v) : a.missing, limit: percentText(widget.limit, o) }),
    );
  }
  const foot = rules
    ? [
        a.watching(rules, { count: String(rules) }),
        fillWords(a.active, { count: String(active.length) }),
        unknown.length ? a.unchecked(unknown.length, { count: String(unknown.length) }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  return {
    title: widget.title ?? a.title,
    rows: [...active, ...unknown],
    active: active.length,
    unknown: unknown.length,
    rules,
    empty: !rules ? a.noRules : rows.length ? null : a.allClear,
    foot,
    ruleLines,
  };
}

/**
 * Whether Smart alerts has an alert now, for Show when: true for any, false only when every sensor answered and none
 * alerts, null when one can't be checked and none alerts.
 */
export function dashAlertsActive(
  widget: { kind: string },
  view: DashControlsView,
  o: DashControlsOptions = {},
): boolean | null {
  const alerts = dashAlertsWidget(widget);
  if (!alerts) return null;
  const checks = alertChecks(alerts, view, o);
  if (checks.some((c) => c.state === 'active')) return true;
  if (checks.some((c) => c.state === 'unknown')) return null;
  return false;
}

/* Using power -------------------------------------------------------------------------------------------------- */

export type DashPowerMode = 'above' | 'room' | 'all';

/** The viewer's own filter, kept on their screen only: which devices, and the limit for `above`. */
export interface DashPowerFilter {
  mode: DashPowerMode;
  watts: number;
}

export function dashPowerFilterStart(widget: DashPowerFilterWidget): DashPowerFilter {
  return { mode: 'above', watts: widget.watts };
}

/** A power limit typed by the viewer, in whole watts; null for anything that isn't one. */
export function dashPowerWatts(input: string): number | null {
  const t = input.trim();
  if (!/^\d+(?:[.,]\d+)?$/.test(t)) return null;
  const n = Math.round(Number(t.replace(',', '.')));
  return Number.isFinite(n) && n >= 0 && n <= DASH_POWER_WATTS_MAX ? n : null;
}

export interface DashPowerRow {
  key: string;
  name: string;
  room: string | null;
  watts: number;
  /** `1,240 W` */
  figure: string;
  /** The meter's length, against the row using most: 0 to 100. */
  fill: number;
  tone: DashTileTone;
  /** For its details: `1,240 W now · 63.1% of current load`. */
  detail: string;
  spoken: string;
}

export interface DashPowerView {
  title: string;
  filter: DashPowerFilter;
  /** The chip: `Above 100 W`, `Kitchen`, `All devices`. */
  chip: string;
  chipSpoken: string;
  /** The modes the filter sheet offers; `room` only when the widget names a room. */
  modes: readonly { mode: DashPowerMode; label: string }[];
  rows: readonly DashPowerRow[];
  empty: string | null;
  /** `3 of 8 devices · 1.88 kW shown`, and how many aren't read. */
  foot: string;
  /** Devices without a current reading: never counted as under the limit. */
  unknown: number;
}

const ROW_TONES: readonly DashTileTone[] = ['amber', 'blue', 'teal', 'violet', 'gold'];

type PowerReading = { v: DashControlsValue; watts: number | null };

function powerReadings(widget: DashPowerFilterWidget, view: DashControlsView) {
  const known: PowerReading[] = [];
  const unknown: (DashControlsValue | null)[] = [];
  for (const id of widget.values) {
    const v = findValue(view, id);
    const r = v?.reading;
    if (!v || !r || r.kind !== 'number' || r.unit !== 'W' || v.fresh === false) unknown.push(v);
    else known.push({ v, watts: r.value });
  }
  return { known, unknown };
}

function matches(
  widget: DashPowerFilterWidget,
  filter: DashPowerFilter,
  v: DashControlsValue,
  watts: number,
) {
  const inRoom = !widget.room || v.room === widget.room;
  if (filter.mode === 'all') return true;
  if (filter.mode === 'room') return inRoom;
  return inRoom && watts > filter.watts;
}

function wattsText(n: number, o: HomeViewOptions) {
  return `${whole(n, o)} W`;
}

/** Using power from the dashboard's answer, through the viewer's own filter. */
export function dashPowerView(
  widget: DashPowerFilterWidget,
  view: DashControlsView,
  filter: DashPowerFilter,
  o: DashControlsOptions,
): DashPowerView {
  const w = dashControlsWords(o.locale).power;
  const room = roomNameOf(view, o, widget.room);
  // Without the widget's room on this screen, there is no room filter to offer.
  const mode: DashPowerMode = filter.mode === 'room' && !widget.room ? 'all' : filter.mode;
  const f: DashPowerFilter = { mode, watts: filter.watts };
  const { known, unknown } = powerReadings(widget, view);
  const load = known.reduce((sum, k) => sum + Math.max(0, k.watts ?? 0), 0);
  const shown = known
    .filter((k) => matches(widget, f, k.v, k.watts ?? 0))
    .sort((a, b) => (b.watts ?? 0) - (a.watts ?? 0));
  const top = Math.max(0, shown[0]?.watts ?? 0);
  const share = new Intl.NumberFormat(formatLocaleOf(o.locale), {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const rows = shown.map(({ v, watts }, i): DashPowerRow => {
    const n = watts ?? 0;
    const figure = wattsText(n, o);
    const roomName = roomNameOf(view, o, v.room);
    const name = nameOf(v);
    return {
      key: v.value,
      name,
      room: roomName,
      watts: n,
      figure,
      fill: top > 0 ? Math.round((Math.max(0, n) / top) * 1000) / 10 : 0,
      tone: ROW_TONES[i % ROW_TONES.length] as DashTileTone,
      detail: fillWords(w.now, { watts: figure, share: share.format(load > 0 ? Math.max(0, n) / load : 0) }),
      spoken: [name, figure, roomName].filter(Boolean).join(', '),
    };
  });
  const chip =
    mode === 'above'
      ? fillWords(w.above, { watts: wattsText(f.watts, o) })
      : mode === 'room'
        ? (room ?? w.noRoom)
        : w.all;
  const total = widget.values.length;
  const kw = new Intl.NumberFormat(formatLocaleOf(o.locale), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rows.reduce((sum, r) => sum + Math.max(0, r.watts), 0) / 1000);
  const foot = [
    w.foot(total, { shown: String(rows.length), count: String(total), kw }),
    unknown.length ? w.notRead(unknown.length, { count: String(unknown.length) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const modes: { mode: DashPowerMode; label: string }[] = [{ mode: 'above', label: w.mode.above }];
  if (widget.room) modes.push({ mode: 'room', label: fillWords(w.mode.room, { room: room ?? w.noRoom }) });
  modes.push({ mode: 'all', label: w.mode.all });
  return {
    title: widget.title ?? w.title,
    filter: f,
    chip,
    chipSpoken: fillWords(w.filterSpoken, { filter: chip }),
    modes,
    rows,
    empty: rows.length ? null : w.empty,
    foot,
    unknown: unknown.length,
  };
}

/**
 * Whether a device of Using power is above the widget's own limit (in its room, when it names one), for Show when:
 * null when none is but one isn't read now.
 */
export function dashPowerActive(widget: { kind: string }, view: DashControlsView): boolean | null {
  const power = dashPowerFilterWidget(widget);
  if (!power) return null;
  const filter = dashPowerFilterStart(power);
  const { known, unknown } = powerReadings(power, view);
  if (known.some((k) => matches(power, filter, k.v, k.watts ?? 0))) return true;
  // A device gone from the Home has no room to place it by, so it counts as unread wherever the filter looks.
  if (unknown.some((v) => !v || !power.room || v.room === power.room)) return null;
  return false;
}

/** The press keys of these widgets' controls, the same on both platforms. */
export function dashControlsKey(
  widget: 'tile' | 'alerts' | 'power_filter',
  of: string | null,
  part: string,
): string {
  return `${widget}:${of ?? '-'}:${part}`;
}
