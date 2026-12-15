/**
 * The one-Whombat shell's times (app docs/decisions/one-whombat-shell.md AP-1264): how long a Needs you item has waited
 * (`3 days ago`, or the clock today), when a change was made (`10:12`, `Fri`), what an automation did today (`ran 08:00`,
 * `runs 22:00`), and the moments the buttons pick (“Remind me tomorrow” at 09:00, “Tonight at 03:00”). Pure; web and
 * phone share it.
 */
import type { AutomationToday } from '@whombat/core';
import { zonedInstant } from '@whombat/core';
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  daysAgo,
  formatAgo,
  formatClock,
  formatDate,
  formatShortWeekday,
  shortWeekdayName,
  toDate,
  zonedParts,
} from '@whombat/core/text';
import { clientTranslator } from '../i18n/catalog';

const DAY_MS = 86_400_000;
const DST_BOUNDARY_MARGIN_MS = 2 * 3_600_000;
const MAX_POOLED_DTF = 64;
const pooledDtf = new Map<string, Intl.DateTimeFormat>();

function getPooledDtf(
  cacheKey: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  let dtf = pooledDtf.get(cacheKey);
  if (!dtf) {
    if (pooledDtf.size >= MAX_POOLED_DTF) {
      const oldest = pooledDtf.keys().next().value;
      if (oldest !== undefined) pooledDtf.delete(oldest);
    }
    dtf = new Intl.DateTimeFormat(locale, options);
    pooledDtf.set(cacheKey, dtf);
  }
  return dtf;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`);

function locShortWeekday(at: string | Date | number, timeZone: string, locale?: string | null): string {
  if (!locale) return formatShortWeekday(at, timeZone);
  const fmtLocale = formatLocaleOf(locale);
  return getPooledDtf(`wd|${fmtLocale}|${timeZone}`, fmtLocale, { weekday: 'short', timeZone })
    .format(toDate(at))
    .replace(/\.$/, '');
}

function locDate(
  at: string | Date | number,
  timeZone: string,
  now: Date | number,
  locale?: string | null,
): string {
  if (!locale) return formatDate(at, timeZone, { now: toDate(now) });
  const d = toDate(at);
  const sameYear = zonedParts(d, timeZone).year === zonedParts(now, timeZone).year;
  const fmtLocale = formatLocaleOf(locale);
  return getPooledDtf(`dt|${fmtLocale}|${timeZone}|${sameYear ? '1' : '0'}`, fmtLocale, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone,
  })
    .format(d)
    .replace(/\.$/, '');
}

interface DayBoundary {
  ms: number;
  weekday: number;
  exactMidnight: boolean;
}

interface DayBucket {
  startMs: number;
  endMs: number;
  isRegular24h: boolean;
  weekdayLabel: string;
}

/**
 * Reusable DST-safe `doneWhen` formatter for one `(now, timeZone, locale)` render pass.
 * Computes calendar-day epoch boundaries lazily via `zonedInstant`; any bucket whose span is not
 * exactly 24 hours or whose midnight is shifted by a DST gap/overlap falls back to pooled
 * `Intl.DateTimeFormat` so wall-clock times, weekdays and dates match `doneWhen` across every clock change.
 */
export class DoneWhenFormatter {
  readonly #nowDate: Date;
  readonly #timeZone: string;
  readonly #locale: string | null | undefined;
  readonly #formatLoc: string;
  readonly #todayParts: { year: number; month: number; day: number };
  readonly #todayBucket: DayBucket;
  #weekBuckets: readonly DayBucket[] | null = null;
  #yearBounds: { startMs: number; nextStartMs: number } | null = null;

  constructor(now: Date | number, timeZone: string, locale?: string | null) {
    this.#nowDate = toDate(now);
    this.#timeZone = timeZone;
    this.#locale = locale;
    this.#formatLoc = locale ? formatLocaleOf(locale) : 'en-US';
    const today = zonedParts(this.#nowDate, timeZone);
    this.#todayParts = { year: today.year, month: today.month, day: today.day };
    const start = this.#localMidnight(0);
    const end = this.#localMidnight(1);
    this.#todayBucket = {
      startMs: start.ms,
      endMs: end.ms,
      isRegular24h: start.exactMidnight && end.exactMidnight && end.ms - start.ms === DAY_MS,
      weekdayLabel: '',
    };
  }

  #localMidnight(offsetDays: number): DayBoundary {
    const { year, month, day } = this.#todayParts;
    const noon = new Date(Date.UTC(year, month - 1, day + offsetDays, 12));
    const y = noon.getUTCFullYear();
    const m = noon.getUTCMonth() + 1;
    const d = noon.getUTCDate();
    const inst = zonedInstant({ year: y, month: m, day: d }, '00:00', this.#timeZone);
    const ms = inst.getTime();
    const p = zonedParts(inst, this.#timeZone);
    // Reject skipped midnights (e.g. 00:00 -> 01:00 spring-forward) and ambiguous repeated midnights
    // where 1 second earlier already had the same calendar date (any positive-offset midnight fallback).
    const exactMidnight =
      p.year === y &&
      p.month === m &&
      p.day === d &&
      p.hour === 0 &&
      p.minute === 0 &&
      p.second === 0 &&
      zonedParts(ms - 1_000, this.#timeZone).day !== d;
    return { ms, weekday: noon.getUTCDay(), exactMidnight };
  }

  #ensureWeekBuckets(): readonly DayBucket[] {
    if (this.#weekBuckets) return this.#weekBuckets;
    const weekdayDtf = this.#locale
      ? getPooledDtf(`wd|${this.#formatLoc}|${this.#timeZone}`, this.#formatLoc, {
          weekday: 'short',
          timeZone: this.#timeZone,
        })
      : null;

    const mids: DayBoundary[] = new Array(7);
    mids[0] = {
      ms: this.#todayBucket.startMs,
      weekday: new Date(
        Date.UTC(this.#todayParts.year, this.#todayParts.month - 1, this.#todayParts.day, 12),
      ).getUTCDay(),
      exactMidnight: this.#todayBucket.isRegular24h,
    };
    for (let k = 1; k < 7; k++) {
      mids[k] = this.#localMidnight(-k);
    }

    const buckets: DayBucket[] = new Array(6);
    for (let k = 1; k < 7; k++) {
      const cur = mids[k] as DayBoundary;
      const next = mids[k - 1] as DayBoundary;
      const endMs = next.ms;
      const isRegular24h = cur.exactMidnight && next.exactMidnight && endMs - cur.ms === DAY_MS;
      const sampleMs = cur.ms + Math.floor((endMs - cur.ms) / 2);
      const weekdayLabel = weekdayDtf
        ? weekdayDtf.format(new Date(sampleMs)).replace(/\.$/, '')
        : shortWeekdayName(cur.weekday);
      buckets[k - 1] = { startMs: cur.ms, endMs, isRegular24h, weekdayLabel };
    }
    this.#weekBuckets = buckets;
    return buckets;
  }

  #ensureYearBounds(): { startMs: number; nextStartMs: number } {
    if (this.#yearBounds) return this.#yearBounds;
    const year = this.#todayParts.year;
    this.#yearBounds = {
      startMs: zonedInstant({ year, month: 1, day: 1 }, '00:00', this.#timeZone).getTime(),
      nextStartMs: zonedInstant({ year: year + 1, month: 1, day: 1 }, '00:00', this.#timeZone).getTime(),
    };
    return this.#yearBounds;
  }

  format(at: string): string {
    const t = Date.parse(at);
    if (!Number.isFinite(t)) {
      throw new RangeError(`Invalid date: ${String(at)}`);
    }
    const today = this.#todayBucket;

    // Today (daysAgo === 0)
    if (t >= today.startMs && t < today.endMs) {
      if (today.isRegular24h) {
        const mins = Math.floor((t - today.startMs) / 60_000);
        return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
      }
      return this.#fallback(t);
    }

    // Future instant (daysAgo <= 0 -> clock)
    if (t >= today.endMs) {
      return this.#fallback(t);
    }

    // Within the last 6 calendar days (1 <= daysAgo < 7 -> short weekday)
    const week = this.#ensureWeekBuckets();
    for (let i = 0; i < week.length; i++) {
      const b = week[i] as DayBucket;
      if (t >= b.startMs && t < b.endMs) {
        if (b.isRegular24h) return b.weekdayLabel;
        return this.#fallback(t);
      }
    }

    // Near the 6/7-day boundary, verify with exact calendar-day arithmetic so midnight DST overlaps never misclassify.
    const oldestStart = (week[week.length - 1] as DayBucket).startMs;
    if (t >= oldestStart - DST_BOUNDARY_MARGIN_MS) {
      return this.#fallback(t);
    }

    return this.#formatDateDirect(new Date(t), t);
  }

  #fallback(t: number): string {
    const d = new Date(t);
    const days = daysAgo(d, this.#nowDate, this.#timeZone);
    if (days <= 0) return formatClock(d, this.#timeZone);
    if (days < 7) return this.#formatWeekdayDirect(d);
    return this.#formatDateDirect(d, t);
  }

  #formatWeekdayDirect(d: Date): string {
    if (!this.#locale) return formatShortWeekday(d, this.#timeZone);
    return getPooledDtf(`wd|${this.#formatLoc}|${this.#timeZone}`, this.#formatLoc, {
      weekday: 'short',
      timeZone: this.#timeZone,
    })
      .format(d)
      .replace(/\.$/, '');
  }

  #formatDateDirect(d: Date, t: number): string {
    if (!this.#locale) {
      return formatDate(d, this.#timeZone, { now: this.#nowDate });
    }
    const bounds = this.#ensureYearBounds();
    let sameYear: boolean;
    if (t >= bounds.startMs + DAY_MS && t < bounds.nextStartMs - DAY_MS) {
      sameYear = true;
    } else if (t < bounds.startMs - DAY_MS || t >= bounds.nextStartMs + DAY_MS) {
      sameYear = false;
    } else {
      sameYear = zonedParts(d, this.#timeZone).year === this.#todayParts.year;
    }
    return getPooledDtf(`dt|${this.#formatLoc}|${this.#timeZone}|${sameYear ? '1' : '0'}`, this.#formatLoc, {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
      timeZone: this.#timeZone,
    })
      .format(d)
      .replace(/\.$/, '');
  }
}

/** A Needs you item's corner: the clock when it came today, else how long it has waited (`1 day ago`, `3 days ago`). */
export function needsYouWhen(
  at: string,
  now: Date | number,
  timeZone: string,
  locale?: string | null,
): string {
  const days = daysAgo(at, now, timeZone);
  if (days <= 0) return formatClock(at, timeZone);
  return clientTranslator(locale).tp('home.time.daysAgo', days);
}

/** When a change was made (Done recently): the clock today, the weekday this week, else the date. */
export function doneWhen(at: string, now: Date | number, timeZone: string, locale?: string | null): string {
  const days = daysAgo(at, now, timeZone);
  if (days <= 0) return formatClock(at, timeZone);
  if (days < 7) return locShortWeekday(at, timeZone, locale);
  return locDate(at, timeZone, now, locale);
}

/** An automation's line on Home: `ran 08:00`, `failed 07:10`, `runs 22:00`. */
export function automationWhen(
  item: Pick<AutomationToday, 'state' | 'at'>,
  timeZone: string,
  locale?: string | null,
): string {
  const tr = clientTranslator(locale);
  const clock = formatClock(item.at, timeZone);
  switch (item.state) {
    case 'ran':
      return tr.t('home.time.ran', { clock });
    case 'failed':
      return tr.t('home.time.failed', { clock });
    case 'scheduled':
      return tr.t('home.time.runs', { clock });
  }
}

/** The instant of `hh:mm` local on the day `addDays` after today's (in `timeZone`), as ISO. */
export function localAt(now: Date | number, timeZone: string, time: string, addDays = 0): string {
  const today = zonedParts(now, timeZone);
  // Noon of the day, moved by whole days: the calendar day there, whatever the DST change in between.
  const noon = Date.UTC(today.year, today.month - 1, today.day + addDays, 12);
  const day = zonedParts(new Date(noon), 'UTC');
  return zonedInstant({ year: day.year, month: day.month, day: day.day }, time, timeZone).toISOString();
}

/** “Remind me tomorrow”, “Not now” without a time: tomorrow at 09:00 local (contracts `NeedsYouAction.at`, CT-336). */
export function tomorrowMorning(now: Date | number, timeZone: string): string {
  return localAt(now, timeZone, '09:00', 1);
}

/** The next 03:00 local after `now` (“Tonight at 03:00”): today's when still ahead, else tomorrow's. */
export function nextAt(now: Date | number, timeZone: string, time: string): string {
  const today = localAt(now, timeZone, time, 0);
  return Date.parse(today) > toDate(now).getTime() ? today : localAt(now, timeZone, time, 1);
}

/** `until tomorrow 09:00`, `until 18:00`, `until Fri 09:00`: when something snoozed comes back. */
export function untilText(
  until: string,
  now: Date | number,
  timeZone: string,
  locale?: string | null,
): string {
  const tr = clientTranslator(locale);
  const ahead = -daysAgo(until, now, timeZone);
  const clock = formatClock(until, timeZone);
  if (ahead <= 0) return tr.t('home.time.untilClock', { clock });
  if (ahead === 1) return tr.t('home.time.untilTomorrow', { clock });
  if (ahead < 7)
    return tr.t('home.time.untilDayClock', { day: locShortWeekday(until, timeZone, locale), clock });
  return tr.t('home.time.untilDate', { date: locDate(until, timeZone, now, locale) });
}

/** When something comes back, as said in a sentence: `at 18:00`, `tomorrow at 09:00`, `on Fri at 09:00`, `on 3 Oct`. */
export function atText(at: string, now: Date | number, timeZone: string, locale?: string | null): string {
  const tr = clientTranslator(locale);
  const ahead = -daysAgo(at, now, timeZone);
  const clock = formatClock(at, timeZone);
  if (ahead <= 0) return tr.t('home.time.atClock', { clock });
  if (ahead === 1) return tr.t('home.time.tomorrowAt', { clock });
  if (ahead < 7) return tr.t('home.time.onDayAt', { day: locShortWeekday(at, timeZone, locale), clock });
  return tr.t('home.time.onDate', { date: locDate(at, timeZone, now, locale) });
}

/**
 * When a server's readings were taken, from its own report (`lastSeen`), never the fleet's or the fetch's time: “Read
 * 12 min ago”, “Read just now”, or “Reading time unknown” without one. `exact` is the moment in full for a screen
 * reader or a tooltip (“Read at 13:53 on 23 Sept”).
 */
export function readingTime(
  at: string | null | undefined,
  now: Date | number,
  timeZone: string,
  locale?: string | null,
): { text: string; exact: string; known: boolean } {
  const tr = clientTranslator(locale);
  const t = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(t)) {
    const unknown = tr.t('home.time.readingUnknown');
    return { text: unknown, exact: unknown, known: false };
  }
  const ago = locale ? localizedAgo(t, now, timeZone, locale) : formatAgo(t, now, timeZone);
  return {
    text: tr.t('home.time.readAgo', { ago }),
    exact: tr.t('home.time.readAt', { moment: readingsMoment(t, timeZone, locale) }),
    known: true,
  };
}

function localizedAgo(t: number, now: Date | number, timeZone: string, locale: string): string {
  const tr = clientTranslator(locale);
  const sec = Math.max(0, Math.round((toDate(now).getTime() - t) / 1000));
  if (sec < 60) return tr.t('managed.ago.justNow');
  if (sec < 3600) return tr.t('hosts.ago.min', { n: Math.floor(sec / 60) });
  if (sec < 86_400) return tr.t('hosts.ago.h', { n: Math.floor(sec / 3600) });
  return locDate(t, timeZone, now, locale);
}

/** A saved reading's moment, the day always said: “14:00 on 23 Sept”. */
export function readingsMoment(at: Date | number | string, timeZone: string, locale?: string | null): string {
  const fmtLocale = formatLocaleOf(locale);
  const day = getPooledDtf(`dt|${fmtLocale}|${timeZone}|1`, fmtLocale, {
    day: 'numeric',
    month: 'short',
    timeZone,
  })
    .format(toDate(at))
    .replace(/\.$/, '');
  return clientTranslator(locale).t('home.time.clockOnDay', { clock: formatClock(at, timeZone), day });
}
