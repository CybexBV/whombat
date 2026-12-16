/**
 * Days in the person's time zone for the Projects place's numbers (Whombat docs/decisions/archive/projects-place.md): today,
 * and the week as the six days before plus today.
 */

/** How far a time zone's wall clock is ahead of UTC at an instant, in milliseconds. */
function offsetAt(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return wall - Math.floor(at / 1000) * 1000;
}

/** A time zone that works with `Intl`, else UTC. */
export function usableTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** The calendar day (`YYYY-MM-DD`) of an instant in a time zone. */
export function dayOf(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: usableTimeZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The instant a calendar day (`YYYY-MM-DD`) starts in a time zone. */
export function startOfDay(day: string, timeZone: string): Date {
  const tz = usableTimeZone(timeZone);
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const midnight = Date.UTC(y, m - 1, d);
  // The offset at midnight can differ from the one a guess lands on around a clock change: settle it twice.
  let start = midnight - offsetAt(midnight, tz);
  start = midnight - offsetAt(start, tz);
  return new Date(start);
}

/** The calendar day `n` days after `day` (negative: before). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export interface DayWindow {
  /** Today, `YYYY-MM-DD`. */
  day: string;
  timeZone: string;
  todayStart: Date;
  tomorrowStart: Date;
  /** The start of the week: six days before today. */
  weekStart: Date;
  /** The week's days, the oldest first, today last. */
  days: string[];
}

/** Today and this week in a time zone. */
export function dayWindowOf(now: Date, timeZone: string | null | undefined): DayWindow {
  const tz = usableTimeZone(timeZone);
  const day = dayOf(now, tz);
  const days = [-6, -5, -4, -3, -2, -1, 0].map((n) => addDays(day, n));
  return {
    day,
    timeZone: tz,
    todayStart: startOfDay(day, tz),
    tomorrowStart: startOfDay(addDays(day, 1), tz),
    weekStart: startOfDay(days[0] as string, tz),
    days,
  };
}
