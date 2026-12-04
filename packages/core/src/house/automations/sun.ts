/**
 * Sunrise and sunset scheduling and condition evaluation for house automations, built on the
 * pure NOAA solar position equations in `domain/sun.ts` and the IANA local-date math in
 * `automations/schedule.ts`.
 */
import { localParts } from '../../automations/schedule.js';
import { type SunTimes, sunTimes } from '../../domain/sun.js';
import type { HouseAutomationSpot, HouseSunCondition, HouseSunEvent, HouseWeekday } from './model.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Search slightly beyond one leap year so polar regions still find the next crossing. */
const SUN_SEARCH_DAYS = 370;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Formats UTC calendar parts of a UTC midnight timestamp as `YYYY-MM-DD`. */
function utcDateString(utcMidnightMs: number): string {
  const d = new Date(utcMidnightMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** UTC midnight timestamp representing the local calendar date of `ms` in `timeZone`. */
export function localDateUtcMidnight(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day);
}

/** Local calendar date (`YYYY-MM-DD`) at `ms` in `timeZone`. */
export function localDateString(ms: number, timeZone: string): string {
  return utcDateString(localDateUtcMidnight(ms, timeZone));
}

/** Computes sunrise and sunset (UTC epoch ms) for a local calendar date (`YYYY-MM-DD`) at `spot`. */
export function sunTimesForSpot(date: string, spot: Pick<HouseAutomationSpot, 'lat' | 'lon'>): SunTimes {
  return sunTimes(date, spot.lat, spot.lon);
}

/**
 * Finds the earliest sunrise or sunset (with optional minute offset and local-weekday filter) strictly
 * after `afterMs` for `spot`. Returns null only if the sun never crosses the horizon at that latitude
 * on any permitted weekday within a full year.
 */
export function nextSunEventAfter(
  event: HouseSunEvent,
  offsetMinutes: number,
  afterMs: number,
  spot: HouseAutomationSpot,
  days?: readonly HouseWeekday[],
): number | null {
  const daySet = days && days.length > 0 ? new Set<number>(days) : null;
  const baseDateUtc = localDateUtcMidnight(afterMs, spot.timeZone);
  // Start two days back so large negative/positive offsets or extreme longitudes never skip a shifted event.
  let earliest: number | null = null;
  for (let offset = -2; offset <= SUN_SEARCH_DAYS; offset++) {
    const dayUtc = baseDateUtc + offset * DAY_MS;
    if (daySet) {
      const weekday = new Date(dayUtc).getUTCDay();
      if (!daySet.has(weekday)) continue;
    }
    const st = sunTimes(utcDateString(dayUtc), spot.lat, spot.lon);
    const base = event === 'sunrise' ? st.rise : st.set;
    if (base === null) continue;
    const fireMs = base + offsetMinutes * MINUTE_MS;
    if (fireMs > afterMs && (earliest === null || fireMs < earliest)) {
      earliest = fireMs;
    }
    // Once we have a match and we are past the 2-day overlap window, later days can only be later.
    if (earliest !== null && offset >= 2) break;
  }
  return earliest;
}

function sunTimesWindow(nowMs: number, spot: HouseAutomationSpot): [SunTimes, SunTimes, SunTimes] {
  const todayUtc = localDateUtcMidnight(nowMs, spot.timeZone);
  return [
    sunTimes(utcDateString(todayUtc - DAY_MS), spot.lat, spot.lon),
    sunTimes(utcDateString(todayUtc), spot.lat, spot.lon),
    sunTimes(utcDateString(todayUtc + DAY_MS), spot.lat, spot.lon),
  ];
}

function isWithinDaylight(
  nowMs: number,
  window: readonly [SunTimes, SunTimes, SunTimes],
  riseOffsetMin: number,
  setOffsetMin: number,
): boolean {
  const today = window[1];
  if (today.polar === 'day') return true;
  if (today.polar === 'night') return false;
  for (const st of window) {
    if (st.rise === null || st.set === null) continue;
    const start = st.rise + riseOffsetMin * MINUTE_MS;
    const end = st.set + setOffsetMin * MINUTE_MS;
    if (start < end && nowMs >= start && nowMs < end) return true;
  }
  return false;
}

/**
 * Evaluates a house `sun` condition at `nowMs` for `spot` (returns false when no spot is configured).
 *
 * - `is: 'day'` holds between sunrise (+ offset) and sunset (+ offset); `is: 'night'` is its complement
 *   and spans midnight cleanly.
 * - `after: 'sunrise', before: 'sunset'` evaluates daytime; `after: 'sunset', before: 'sunrise'` evaluates
 *   nighttime across midnight.
 * - Same-event bounds (`after: 'sunrise', before: 'sunrise'`) evaluate a window around that solar event.
 * - Single-sided `after` or `before` compares against the current local day's solar event.
 */
export function evaluateSunCondition(
  cond: HouseSunCondition,
  nowMs: number,
  spot: HouseAutomationSpot | null | undefined,
): boolean {
  if (!spot) return false;
  const window = sunTimesWindow(nowMs, spot);
  const today = window[1];

  if ('is' in cond) {
    const day = isWithinDaylight(nowMs, window, cond.sunriseOffsetMinutes, cond.sunsetOffsetMinutes);
    return cond.is === 'day' ? day : !day;
  }

  const after = cond.after;
  const before = cond.before;
  const afterOff = cond.afterOffsetMinutes ?? 0;
  const beforeOff = cond.beforeOffsetMinutes ?? 0;

  if (after === 'sunrise' && before === 'sunset') {
    return isWithinDaylight(nowMs, window, afterOff, beforeOff);
  }
  if (after === 'sunset' && before === 'sunrise') {
    return !isWithinDaylight(nowMs, window, beforeOff, afterOff);
  }
  if (after !== undefined && before === after) {
    // Window around a single solar event (e.g. sunrise - 30 min to sunrise + 30 min).
    if (afterOff >= beforeOff) return false;
    for (const st of window) {
      const base = after === 'sunrise' ? st.rise : st.set;
      if (base === null) continue;
      if (nowMs >= base + afterOff * MINUTE_MS && nowMs < base + beforeOff * MINUTE_MS) return true;
    }
    return false;
  }

  // Single-sided check against today's local solar event.
  if (after !== undefined) {
    const base = after === 'sunrise' ? today.rise : today.set;
    if (base === null) {
      return after === 'sunrise' ? today.polar === 'day' : today.polar === 'night';
    }
    return nowMs >= base + afterOff * MINUTE_MS;
  }
  if (before !== undefined) {
    const base = before === 'sunrise' ? today.rise : today.set;
    if (base === null) {
      return before === 'sunset' ? today.polar === 'day' : today.polar === 'night';
    }
    return nowMs < base + beforeOff * MINUTE_MS;
  }
  return false;
}
