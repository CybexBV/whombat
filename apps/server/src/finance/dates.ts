/**
 * Days and months of the books (`YYYY-MM-DD`, `YYYY-MM`), as the settings need them: today on the box's clock, a
 * month's first and last day, and the months of a fiscal year. Pure.
 */

/** Today in a time zone, `YYYY-MM-DD` (UTC when the zone isn't known). */
export function dayIn(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A month's first and last day. */
export function monthRange(period: string): { period: string; startsOn: string; endsOn: string } {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { period, startsOn: `${y}-${pad(m)}-01`, endsOn: `${y}-${pad(m)}-${pad(last)}` };
}

/** The month a day is in. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The twelve months of the fiscal year that starts in `year`'s month `startMonth`. */
export function fiscalYearMonths(year: number, startMonth: number): ReturnType<typeof monthRange>[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = startMonth - 1 + i;
    return monthRange(`${year + Math.floor(m / 12)}-${pad((m % 12) + 1)}`);
  });
}

/** The calendar year the fiscal year holding `day` starts in. */
export function fiscalYearOf(day: string, startMonth: number): number {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return m >= startMonth ? y : y - 1;
}
