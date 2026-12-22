/**
 * Reads a calendar file (iCalendar, `.ics`) in the app and keeps only when something is on. Titles, places, guests and
 * notes never leave this function: the Home box gets start, end and a short key that says nothing of what it is
 * (Home API 2.60, `CalendarTime`). The key comes from the event's own id, so a moved event is still the same one.
 *
 * Repeats are worked out in the calendar's own wall time and only then turned into moments, so a weekly event at eight
 * stays at eight when the clocks change. An odd repeat this can't work out is left out and counted, never guessed.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { CALENDAR_AHEAD_DAYS, CALENDAR_TIMES_MAX } from '@whombat/home-api/v2';

export const ICS_MAX_BYTES = 5 * 1024 * 1024;
const DAY = 86_400_000;
const MINUTE = 60_000;
/** Enough for a daily event that began decades ago; more means a broken rule. */
const PERIODS_MAX = 40_000;

export interface IcsTimes {
  times: { start: string; end: string; key: string }[];
  /** These times are complete until then: the file has to be read again before it. */
  until: string;
  /** Events whose repeat this can't work out. */
  skipped: number;
  /** There was more than one calendar takes, so it stops earlier. */
  cut: boolean;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}
/** Wall time as if it were UTC, so days and weeks count without a time zone. */
interface Wall {
  at: number;
  day: boolean;
  utc: boolean;
  zone: string | null;
}
type Zones = Map<string, (wall: number) => number>;

function properties(text: string): Prop[] {
  const out: Prop[] = [];
  for (const line of text
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')) {
    const m =
      /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/.exec(line);
    if (!m) continue;
    const params: Record<string, string> = {};
    for (const p of m[2]?.matchAll(/;([A-Za-z0-9-]+)=("[^"]*"|[^";:]*)/g) ?? [])
      params[(p[1] as string).toUpperCase()] = (p[2] as string).replace(/^"|"$/g, '');
    out.push({ name: (m[1] as string).toUpperCase(), params, value: m[3] as string });
  }
  return out;
}

function wallOf(value: string, params: Record<string, string>): Wall | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, s = 0] = m
    .slice(1, 7)
    .map((x) => (x === undefined ? undefined : Number(x)));
  const at = Date.UTC(y as number, (mo as number) - 1, d as number, h, mi, Math.min(s, 59));
  return Number.isNaN(at) ? null : { at, day: !m[4], utc: !!m[7], zone: params.TZID ?? null };
}

/** `PT1H30M`, `P2D`, `-PT15M`, in milliseconds. */
function durationOf(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m) return null;
  const [w = 0, d = 0, h = 0, mi = 0, s = 0] = m.slice(2).map((x) => Number(x ?? 0));
  return (m[1] === '-' ? -1 : 1) * ((w * 7 + d) * DAY + h * 60 * MINUTE + mi * MINUTE + s * 1000);
}

/* Time zones ----------------------------------------------------------------------------------------------------- */

/** How far a zone's wall time is ahead of UTC at a wall time. In the hour that comes twice, the first one counts. */
function intlZone(timeZone: string): ((wall: number) => number) | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return null;
  }
  const ahead = (utc: number) => {
    const p: Record<string, number> = {};
    for (const part of format.formatToParts(utc)) p[part.type] = Number(part.value);
    return (
      Date.UTC(
        p.year as number,
        (p.month as number) - 1,
        p.day,
        (p.hour as number) % 24,
        p.minute,
        p.second,
      ) - utc
    );
  };
  return (wall) => {
    const before = ahead(wall - DAY);
    const after = ahead(wall + DAY);
    if (before === after) return before;
    // Around a change: the offset that brings the moment back to this wall time, else the one before (a skipped hour).
    if (ahead(wall - before) === before) return before;
    return ahead(wall - after) === after ? after : before;
  };
}

/** The file's own rules for a zone the device doesn't know by name (“W. Europe Standard Time”). */
function fileZone(
  parts: { start: Wall; to: number; rule: string | null }[],
): ((wall: number) => number) | null {
  if (!parts.length) return null;
  return (wall) => {
    let best: { at: number; to: number } | null = null;
    for (const p of parts) {
      let at = p.start.at;
      if (p.rule) {
        const rule = ruleOf(p.rule);
        if (rule) for (const next of repeats(p.start.at, rule, wall)) at = next;
      }
      if (at <= wall && (!best || at > best.at)) best = { at, to: p.to };
    }
    return best?.to ?? (parts[0]?.to as number);
  };
}

/* Repeats --------------------------------------------------------------------------------------------------------- */

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: Wall | null;
  byDay: { nth: number; day: number }[];
  byMonthDay: number[];
  byMonth: number[];
  setPos: number[];
  weekStart: number;
}
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function ruleOf(value: string): Rule | null {
  const parts = new Map(
    value
      .toUpperCase()
      .split(';')
      .filter(Boolean)
      .map((p) => p.split('=') as [string, string]),
  );
  const known = new Set('FREQ INTERVAL COUNT UNTIL BYDAY BYMONTHDAY BYMONTH BYSETPOS WKST'.split(' '));
  const freq = parts.get('FREQ');
  if (!freq || !/^(DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(freq) || [...parts.keys()].some((k) => !known.has(k)))
    return null;
  const numbers = (key: string) => (parts.get(key)?.split(',') ?? []).map(Number);
  const byDay = (parts.get('BYDAY')?.split(',') ?? []).map((d) => {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
    return m ? { nth: Number(m[1] ?? 0), day: DAYS.indexOf(m[2] as string) } : null;
  });
  const lists = [numbers('BYMONTHDAY'), numbers('BYMONTH'), numbers('BYSETPOS')] as const;
  const interval = Number(parts.get('INTERVAL') ?? 1);
  const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : null;
  const until = parts.has('UNTIL') ? wallOf(parts.get('UNTIL') as string, {}) : null;
  if (
    byDay.includes(null) ||
    lists.some((l) => l.some((n) => !Number.isInteger(n) || n === 0)) ||
    !(Number.isInteger(interval) && interval > 0) ||
    (count !== null && !(Number.isInteger(count) && count > 0)) ||
    (parts.has('UNTIL') && !until)
  )
    return null;
  const days = byDay as Rule['byDay'];
  // “The 20th Monday of the year” is nothing a household calendar has.
  if (days.some((d) => d.nth) && (freq === 'DAILY' || freq === 'WEEKLY')) return null;
  if (freq === 'YEARLY' && days.length && !lists[1].length) return null;
  return {
    freq: freq as Rule['freq'],
    interval,
    count,
    until: until?.day ? { ...until, at: until.at + DAY - 1000 } : until,
    byDay: days,
    byMonthDay: lists[0],
    byMonth: lists[1],
    setPos: lists[2],
    weekStart: Math.max(0, DAYS.indexOf(parts.get('WKST') ?? 'MO')),
  };
}

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

/** The days of one month a rule names, in order. */
function monthDays(rule: Rule, year: number, month: number, own: number): number[] {
  const last = daysIn(year, month);
  const all = Array.from({ length: last }, (_, i) => i + 1);
  if (!rule.byMonthDay.length && !rule.byDay.length) return own <= last ? [own] : [];
  return all.filter((d) => {
    if (rule.byMonthDay.length && !rule.byMonthDay.some((n) => (n > 0 ? n : last + 1 + n) === d))
      return false;
    if (!rule.byDay.length) return true;
    const week = new Date(Date.UTC(year, month, d)).getUTCDay();
    return rule.byDay.some(
      ({ nth, day }) =>
        day === week &&
        (nth === 0 || (nth > 0 ? Math.ceil(d / 7) === nth : Math.ceil((last - d + 1) / 7) === -nth)),
    );
  });
}

/** Each wall time of a repeat, from its first, up to `end`. */
function* repeats(start: number, rule: Rule, end: number): Generator<number> {
  const first = new Date(start);
  const clock = start - Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth();
  const own = first.getUTCDate();
  const midnight = start - clock;
  const week = midnight - ((first.getUTCDay() - rule.weekStart + 7) % 7) * DAY;
  let left = rule.count ?? Number.POSITIVE_INFINITY;
  for (let i = 0; i < PERIODS_MAX; i++) {
    const step = i * rule.interval;
    let days: number[] = [];
    let from: number;
    if (rule.freq === 'DAILY') {
      from = midnight + step * DAY;
      days = [from];
    } else if (rule.freq === 'WEEKLY') {
      from = week + step * 7 * DAY;
      const wanted = rule.byDay.length ? rule.byDay.map((d) => d.day) : [first.getUTCDay()];
      days = Array.from({ length: 7 }, (_, d) => from + d * DAY).filter((d) =>
        wanted.includes(new Date(d).getUTCDay()),
      );
    } else if (rule.freq === 'MONTHLY') {
      const m = month + step;
      const y = year + Math.floor(m / 12);
      from = Date.UTC(y, m % 12, 1);
      days = monthDays(rule, y, m % 12, own).map((d) => Date.UTC(y, m % 12, d));
    } else {
      const y = year + step;
      from = Date.UTC(y, 0, 1);
      const months = rule.byMonth.length
        ? [...rule.byMonth].sort((a, b) => a - b).map((n) => n - 1)
        : [month];
      days = months.flatMap((m) => monthDays(rule, y, m, own).map((d) => Date.UTC(y, m, d)));
    }
    if (from > end) return;
    days = days.filter((d) => {
      const at = new Date(d);
      if (rule.byMonth.length && !rule.byMonth.includes(at.getUTCMonth() + 1)) return false;
      if (rule.freq !== 'DAILY') return true;
      return (
        (!rule.byDay.length || rule.byDay.some((x) => x.day === at.getUTCDay())) &&
        (!rule.byMonthDay.length ||
          rule.byMonthDay.some(
            (n) => (n > 0 ? n : daysIn(at.getUTCFullYear(), at.getUTCMonth()) + 1 + n) === at.getUTCDate(),
          ))
      );
    });
    if (rule.setPos.length)
      days = days.filter((_, n) => rule.setPos.some((p) => (p > 0 ? p - 1 : days.length + p) === n));
    for (const d of days) {
      const at = d + clock;
      if (at < start) continue;
      if (at > end || left <= 0) return;
      left--;
      yield at;
    }
    if (left <= 0) return;
  }
}

/* The file -------------------------------------------------------------------------------------------------------- */

interface Event {
  uid: string;
  start: Wall;
  /** How long it lasts in wall time. */
  lasts: number;
  rule: string | null;
  extra: Wall[];
  without: Wall[];
  /** The occurrence this one replaces. */
  replaces: Wall | null;
  cancelled: boolean;
}

function eventOf(props: Prop[]): Event | null {
  const one = (name: string) => props.find((p) => p.name === name);
  const wall = (p: Prop | undefined) => (p ? wallOf(p.value, p.params) : null);
  const list = (name: string) =>
    props
      .filter((p) => p.name === name)
      .flatMap((p) => p.value.split(',').map((v) => wallOf(v.split('/')[0] as string, p.params)))
      .filter((w): w is Wall => w !== null);
  const start = wall(one('DTSTART'));
  if (!start) return null;
  const end = wall(one('DTEND'));
  const length = one('DURATION');
  const lasts = end ? end.at - start.at : length ? durationOf(length.value) : null;
  return {
    uid: one('UID')?.value ?? `${start.at}`,
    start,
    // No end: a whole day, or a moment, which still has to be on for a while.
    lasts: Math.max(lasts ?? 0, start.day ? DAY : MINUTE),
    rule: one('RRULE')?.value ?? null,
    extra: list('RDATE'),
    without: list('EXDATE'),
    replaces: wall(one('RECURRENCE-ID')),
    cancelled: one('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
  };
}

/** The file's events and time zones; null when it isn't a calendar at all. */
function readFile(text: string): { events: Event[]; zones: Zones } | null {
  if (!/^\uFEFF?BEGIN:VCALENDAR/im.test(text.slice(0, 2000))) return null;
  const events: Event[] = [];
  const zones: Zones = new Map();
  const open: { name: string; props: Prop[] }[] = [];
  let zone: { id: string; parts: { start: Wall; to: number; rule: string | null }[] } | null = null;
  for (const p of properties(text)) {
    if (p.name === 'BEGIN') {
      open.push({ name: p.value.trim().toUpperCase(), props: [] });
      if (p.value.trim().toUpperCase() === 'VTIMEZONE') zone = { id: '', parts: [] };
      continue;
    }
    const here = open.at(-1);
    if (p.name !== 'END') {
      here?.props.push(p);
      if (here?.name === 'VTIMEZONE' && p.name === 'TZID' && zone) zone.id = p.value.trim();
      continue;
    }
    open.pop();
    if (here?.name === 'VEVENT') {
      const event = eventOf(here.props);
      if (event) events.push(event);
    } else if ((here?.name === 'STANDARD' || here?.name === 'DAYLIGHT') && zone) {
      const get = (name: string) => here.props.find((x) => x.name === name);
      const start = wallOf(get('DTSTART')?.value ?? '', {});
      const to = /^([+-])(\d{2})(\d{2})/.exec(get('TZOFFSETTO')?.value.trim() ?? '');
      if (start && to)
        zone.parts.push({
          start,
          to: (to[1] === '-' ? -1 : 1) * (Number(to[2]) * 60 + Number(to[3])) * MINUTE,
          rule: get('RRULE')?.value ?? null,
        });
    } else if (here?.name === 'VTIMEZONE' && zone) {
      const own = fileZone(zone.parts);
      if (own && zone.id) zones.set(zone.id, own);
      zone = null;
    }
  }
  return { events, zones };
}

const iso = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The times in a calendar file from now on, for the next 400 days. `timeZone` is the home's: it counts for whole days
 * and for events that name no zone. Null when the text isn't a calendar.
 */
export function icsTimes(
  text: string,
  { now = new Date(), timeZone }: { now?: Date; timeZone: string },
): IcsTimes | null {
  const file = readFile(text);
  if (!file) return null;
  const home = intlZone(timeZone) ?? intlZone('UTC');
  const found = new Map<string, ((wall: number) => number) | null>();
  const utcOf = (w: Pick<Wall, 'utc' | 'day' | 'zone'>, wall: number) => {
    if (w.utc) return wall;
    let zone = home;
    if (w.zone && !w.day) {
      if (!found.has(w.zone)) found.set(w.zone, intlZone(w.zone) ?? file.zones.get(w.zone) ?? null);
      zone = found.get(w.zone) ?? home;
    }
    return wall - (zone?.(wall) ?? 0);
  };
  const from = now.getTime();
  const horizon = from + CALENDAR_AHEAD_DAYS * DAY;
  const replaced = new Map<string, Set<number>>();
  for (const e of file.events)
    if (e.replaces) {
      const set = replaced.get(e.uid) ?? new Set();
      replaced.set(e.uid, set.add(utcOf(e.replaces, e.replaces.at)));
    }
  const times = new Map<string, { start: number; end: number; key: string }>();
  const add = (e: Event, wall: number, original: number) => {
    const start = utcOf(e.start, wall);
    const end = Math.max(utcOf(e.start, wall + e.lasts), start + MINUTE);
    if (end <= from || start >= horizon) return;
    const key = bytesToHex(sha256(utf8ToBytes(`${e.uid}\n${original}`))).slice(0, 16);
    times.set(`${key}${start}`, { start, end, key });
  };
  let skipped = 0;
  for (const e of file.events) {
    if (e.cancelled) continue;
    if (e.replaces) {
      add(e, e.start.at, utcOf(e.replaces, e.replaces.at));
      continue;
    }
    const gone = replaced.get(e.uid);
    // Some calendars leave out a day of a timed event by its date alone.
    const days = new Set(e.without.filter((w) => w.day && !e.start.day).map((w) => w.at));
    const without = new Set(e.without.map((w) => utcOf(w, w.at)));
    const occurs = (wall: number) => {
      const at = utcOf(e.start, wall);
      if (gone?.has(at) || without.has(at) || days.has(wall - (wall % DAY))) return;
      add(e, wall, at);
    };
    if (e.rule) {
      const rule = ruleOf(e.rule);
      if (!rule) {
        skipped++;
        continue;
      }
      const { until } = rule;
      for (const wall of repeats(e.start.at, rule, horizon + DAY)) {
        if (until && (until.utc ? utcOf(e.start, wall) : wall) > until.at) break;
        occurs(wall);
      }
    } else occurs(e.start.at);
    for (const extra of e.extra) occurs(extra.at);
  }
  const sorted = [...times.values()].sort((a, b) => a.start - b.start || a.key.localeCompare(b.key));
  const cut = sorted.length > CALENDAR_TIMES_MAX;
  const next = sorted[CALENDAR_TIMES_MAX];
  return {
    times: sorted
      .slice(0, CALENDAR_TIMES_MAX)
      .map((t) => ({ start: iso(t.start), end: iso(t.end), key: t.key })),
    until: iso(cut && next ? next.start : horizon),
    skipped,
    cut,
  };
}
