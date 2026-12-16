/**
 * A device as a resident checks it: what it reads now and when that last changed, when Home last heard from it, who
 * set it last from Whombat and whether the device confirmed, and today's lowest and highest for what it measures. Only
 * what the Home box says: a value it never read says so, a device it hasn't heard from is marked as possibly out of
 * date and never as live, a saved copy says when it is from, and a device nothing can set has no line about setting.
 * Pure, shared by the web and the phone.
 */
import type { DeviceHealth, DevicePage, LastSet, Reading, Value } from '@whombat/home-api';
import { formatHomeReading } from '../homeBox/format';
import { homeHealthMark } from '../homeBox/health';
import type { HomeHeaderView } from '../homeBox/views';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import type { EverydayReach } from './everydayAccess';
import { homeEverydayWords } from './everydaySetup';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export type EverydayTone = 'ok' | 'wait' | 'warn';

export interface EverydayNowView {
  title: string;
  /** The device's main value now. */
  now: { label: string; name: string; value: string; updated: string | null };
  /** It may be out of date: not heard from lately, or a saved copy. */
  freshness: { text: string; tone: 'warn' } | null;
  /** When Home last heard from it, while that isn't now. */
  lastHeard: string | null;
  /**
   * Who set it last from Whombat, and how that went; `never` when nobody did yet. Null for a device nothing can set
   * from Whombat (a sensor, or a Home box that doesn't say), which has never been set from it either.
   */
  lastSet:
    | { label: string; who: string; outcome: string; tone: EverydayTone }
    | { label: string; never: string }
    | null;
  /**
   * Today's lowest and highest of each charted value; empty when it charts none. A row names what it measures unless it
   * is the only one and measures what Now shows: a presence sensor's humidity is never read as its presence.
   */
  today: { label: string; rows: { name: string | null; range: string }[]; none: string | null } | null;
}

type NumberUnit = Extract<Reading, { kind: 'number' }>['unit'];

/** A day's history as `history` answers it (any range of Home API 2): only what the card reads of it. */
export interface EverydayHistory {
  series: readonly { value: string; unit: NumberUnit; home: readonly (number | null)[] }[];
}

export interface EverydayNowInput {
  page: Pick<DevicePage, 'device' | 'values'> & { health?: DevicePage['health'] };
  /** Today's history of its charted values, when read. */
  history?: EverydayHistory | null;
  reach: EverydayReach;
  /** When the copy shown was read (ms), while `reach` is `saved`. */
  savedAt?: number | null;
}

/** The newest set among a device's values. */
function newestSet(values: readonly Value[]): LastSet | null {
  let best: LastSet | null = null;
  for (const v of values) {
    const set = v.lastSet;
    if (set && (!best || Date.parse(set.at) > Date.parse(best.at))) best = set;
  }
  return best;
}

const outcomeTone = (state: LastSet['state']): EverydayTone =>
  state === 'confirmed' ? 'ok' : state === 'waiting' || state === 'on_its_way' ? 'wait' : 'warn';

/** A number as the device page writes it, with its unit. */
function figure(value: number, unit: NumberUnit, locale?: string | null) {
  return formatHomeReading({ kind: 'number', value, unit }, locale);
}

export function everydayNowView(input: EverydayNowInput, o: HomeViewOptions = {}): EverydayNowView {
  const w = homeEverydayWords(o.locale).now;
  const { page } = input;
  const main = page.device.main ?? page.values[0] ?? null;
  const health = page.health ?? page.device.health;
  const value = main?.reading ? formatHomeReading(main.reading, o.locale) : w.notRead;
  const updated = main?.since ? fill(w.updated, { when: homeSince(main.since, o) }) : null;

  let freshness: EverydayNowView['freshness'] = null;
  if (input.reach === 'saved' && input.savedAt)
    freshness = {
      text: fill(w.saved, { when: homeSince(new Date(input.savedAt).toISOString(), o) }),
      tone: 'warn',
    };
  else if (health?.state === 'not_responding' && health.lastSeen)
    freshness = { text: fill(w.stale, { when: homeSince(health.lastSeen, o) }), tone: 'warn' };

  const lastHeard =
    health?.lastSeen && health.state !== 'ok' && !freshness
      ? fill(w.lastHeard, { when: homeSince(health.lastSeen, o) })
      : null;

  const all = [...(page.device.main ? [page.device.main] : []), ...page.values];
  const set = newestSet(all);
  // Only a value the Home box says may be set: a value from before 1.2 says nothing, so nothing is assumed of it.
  const settable = all.some((v) => v.writable === true);
  const lastSet: EverydayNowView['lastSet'] = set
    ? {
        label: w.lastSet,
        who: fill(w.setBy[set.by.who], {
          name: set.by.who === 'screen' ? '' : (set.by.name ?? ''),
          when: homeSince(set.at, o),
        }),
        outcome: w.outcome[set.state],
        tone: outcomeTone(set.state),
      }
    : settable
      ? { label: w.lastSet, never: w.neverSet }
      : null;

  let today: EverydayNowView['today'] = null;
  if (input.history) {
    const names = new Map(all.map((v) => [v.id, v.name] as const));
    const ranges = input.history.series.flatMap((s) => {
      const name = names.get(s.value);
      const points = s.home.filter((p): p is number => p !== null);
      // A line of none of the device's values can't be named, so it isn't shown as if it were the device's.
      if (name === undefined || !points.length) return [];
      const min = Math.min(...points);
      const max = Math.max(...points);
      const range =
        min === max
          ? figure(min, s.unit, o.locale)
          : fill(w.todayRange, { min: figure(min, s.unit, o.locale), max: figure(max, s.unit, o.locale) });
      return [{ value: s.value, name, range }];
    });
    const plain = ranges.length === 1 && ranges[0]?.value === main?.id;
    const rows = ranges.map((r) => ({ name: plain ? null : r.name, range: r.range }));
    today = { label: w.today, rows, none: rows.length ? null : w.todayNone };
  }

  return {
    title: w.title,
    now: { label: w.now, name: main?.name ?? page.device.name, value, updated },
    freshness,
    lastHeard,
    lastSet,
    today,
  };
}

/**
 * A device page's state after its place: the Home box's own (“Live”, or how old its copy is) while the device answers,
 * and that the device doesn't while the Home box is reached but hasn't heard from it, so it never looks live.
 */
export function everydayDeviceHeader(
  header: HomeHeaderView,
  health: Pick<DeviceHealth, 'state' | 'battery'> | null | undefined,
  o: HomeViewOptions = {},
): HomeHeaderView {
  if (header.tone !== 'ok' || health?.state !== 'not_responding') return header;
  const mark = homeHealthMark(health, o);
  return mark ? { ...header, tone: 'warn', live: mark.label } : header;
}

/** A list of favourites' stamp: live, or the time of the saved copy it shows. */
export function everydayStamp(
  reach: EverydayReach,
  savedAt: number | null | undefined,
  o: HomeViewOptions = {},
): { text: string; live: boolean } | null {
  if (reach === 'live') return null;
  if (!savedAt) return null;
  const w = homeEverydayWords(o.locale).now;
  return { text: fill(w.saved, { when: homeSince(new Date(savedAt).toISOString(), o) }), live: false };
}
