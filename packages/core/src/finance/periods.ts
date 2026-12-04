/**
 * Calendar periods for Whombat Finance: months of a fiscal year, the VAT period a date falls in, a period's first and
 * last day, and closed months. Dates are calendar dates (`YYYY-MM-DD`) without a time zone; arithmetic runs on UTC so
 * no local clock moves a day. Pure.
 */

import type { FinanceDate, PeriodKey, VatPeriod } from '../domain/finance.js';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether a string is a real calendar date (`2027-02-30` is not). */
export function isCalendarDate(value: string | null | undefined): value is FinanceDate {
  if (!value) return false;
  const m = DATE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** A date from its parts, or null when they don't make one. */
export function dateOf(year: number, month: number, day: number): FinanceDate | null {
  const date = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  return isCalendarDate(date) ? date : null;
}

function parts(date: FinanceDate): { year: number; month: number; day: number } {
  const m = DATE.exec(date);
  if (!m || !isCalendarDate(date)) throw new RangeError('not a calendar date');
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** A date `days` days later (or earlier). */
export function addDays(date: FinanceDate, days: number): FinanceDate {
  const { year, month, day } = parts(date);
  const t = new Date(Date.UTC(year, month - 1, day + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** The month a date falls in (`2027-01`). */
export function monthOf(date: FinanceDate): PeriodKey {
  return date.slice(0, 7);
}

/** The month `n` months after a month (`2027-12` + 1 = `2028-01`). */
export function addMonths(month: PeriodKey, n: number): PeriodKey {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new RangeError('not a month');
  const index = Number(m[1]) * 12 + Number(m[2]) - 1 + n;
  return `${pad(Math.floor(index / 12), 4)}-${pad((index % 12) + 1)}`;
}

/**
 * The fiscal year a date falls in. A fiscal year is named by the calendar year it starts in: with a start in July,
 * `2027-03-01` belongs to fiscal year 2026 (July 2026 to June 2027).
 */
export function fiscalYearOf(date: FinanceDate, startMonth = 1): number {
  const { year, month } = parts(date);
  return month >= startMonth ? year : year - 1;
}

/** The twelve months of a fiscal year, in order. */
export function monthsOfFiscalYear(year: number, startMonth = 1): PeriodKey[] {
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12)
    throw new RangeError('start month 1–12');
  const first = `${pad(year, 4)}-${pad(startMonth)}`;
  return Array.from({ length: 12 }, (_, i) => addMonths(first, i));
}

/** A fiscal year's first and last day. */
export function fiscalYearRange(year: number, startMonth = 1): { from: FinanceDate; to: FinanceDate } {
  const months = monthsOfFiscalYear(year, startMonth);
  return { from: periodRange(months[0] as PeriodKey).from, to: periodRange(months[11] as PeriodKey).to };
}

/** The VAT period a date falls in: `2027-01` (month), `2027-Q1` (quarter) or `2027` (year). VAT runs by calendar. */
export function vatPeriodOf(date: FinanceDate, period: VatPeriod): PeriodKey {
  const { year, month } = parts(date);
  if (period === 'month') return `${pad(year, 4)}-${pad(month)}`;
  if (period === 'quarter') return `${pad(year, 4)}-Q${Math.ceil(month / 3)}`;
  return pad(year, 4);
}

/** What kind of period a key names. */
export function periodKind(key: PeriodKey): VatPeriod | null {
  if (/^\d{4}$/.test(key)) return 'year';
  if (/^\d{4}-Q[1-4]$/.test(key)) return 'quarter';
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) return 'month';
  return null;
}

/** The months a period covers, in order. */
export function monthsOfPeriod(key: PeriodKey): PeriodKey[] {
  const kind = periodKind(key);
  const year = key.slice(0, 4);
  if (kind === 'month') return [key];
  if (kind === 'quarter') {
    const q = Number(key.slice(6));
    return [0, 1, 2].map((i) => `${year}-${pad((q - 1) * 3 + 1 + i)}`);
  }
  if (kind === 'year') return monthsOfFiscalYear(Number(year), 1);
  throw new RangeError('not a period');
}

/** A period's first and last day. */
export function periodRange(key: PeriodKey): { from: FinanceDate; to: FinanceDate } {
  const months = monthsOfPeriod(key);
  const first = months[0] as PeriodKey;
  const last = months[months.length - 1] as PeriodKey;
  const lastYear = Number(last.slice(0, 4));
  const lastMonth = Number(last.slice(5, 7));
  return { from: `${first}-01`, to: `${last}-${pad(daysInMonth(lastYear, lastMonth))}` };
}

/** Whether a date falls in a period. */
export function isInPeriod(date: FinanceDate, key: PeriodKey): boolean {
  const { from, to } = periodRange(key);
  return date >= from && date <= to;
}

/** Whether a date falls in one of the closed months (`2027-01`, …). */
export function isInClosedMonths(date: FinanceDate, closedMonths: Iterable<PeriodKey>): boolean {
  const month = monthOf(date);
  for (const closed of closedMonths) if (closed === month) return true;
  return false;
}

/** The last day of each month from one date's month through another's, in order: the month ends to report on. */
export function monthEnds(from: FinanceDate, to: FinanceDate): FinanceDate[] {
  const ends: FinanceDate[] = [];
  let month = monthOf(from);
  const last = monthOf(to);
  while (month <= last && ends.length < 1200) {
    ends.push(periodRange(month).to);
    month = addMonths(month, 1);
  }
  return ends;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading dates and periods from text
// ---------------------------------------------------------------------------------------------------------------

/** Month names and their abbreviations, Dutch and English. */
const MONTH_NAMES: Readonly<Record<string, number>> = {
  januari: 1,
  january: 1,
  jan: 1,
  februari: 2,
  february: 2,
  feb: 2,
  maart: 3,
  march: 3,
  mrt: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  june: 6,
  jun: 6,
  juli: 7,
  july: 7,
  jul: 7,
  augustus: 8,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  oktober: 10,
  october: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

export function monthNumber(name: string): number | null {
  return MONTH_NAMES[name.toLowerCase().replace(/\.$/, '')] ?? null;
}

const MONTH_WORD = Object.keys(MONTH_NAMES)
  .sort((a, b) => b.length - a.length)
  .join('|');

/** The date patterns `parseDateText` reads, also used to find a date inside a line. */
export const DATE_PATTERN = new RegExp(
  [
    String.raw`\d{4}-\d{1,2}-\d{1,2}`,
    String.raw`\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}`,
    String.raw`\d{1,2}\s+(?:${MONTH_WORD})\.?,?\s+\d{4}`,
    String.raw`(?:${MONTH_WORD})\.?\s+\d{1,2},?\s+\d{4}`,
  ].join('|'),
  'i',
);

/**
 * A date from text: ISO (`2027-01-12`), day first with `-`, `/` or `.` (`12-01-2027`, `12/1/27`, the European order),
 * or with a month name in Dutch or English (`12 januari 2027`, `12 Jan. 2027`, `January 12, 2027`). Null when it isn't
 * one real date.
 */
export function parseDateText(text: string): FinanceDate | null {
  const s = text.trim().toLowerCase();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return dateOf(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const year = (m[3] as string).length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return dateOf(year, Number(m[2]), Number(m[1]));
  }
  m = new RegExp(String.raw`^(\d{1,2})\s+(${MONTH_WORD})\.?,?\s+(\d{4})$`).exec(s);
  if (m) {
    const month = monthNumber(m[2] as string);
    return month ? dateOf(Number(m[3]), month, Number(m[1])) : null;
  }
  m = new RegExp(String.raw`^(${MONTH_WORD})\.?\s+(\d{1,2}),?\s+(\d{4})$`).exec(s);
  if (m) {
    const month = monthNumber(m[1] as string);
    return month ? dateOf(Number(m[3]), month, Number(m[2])) : null;
  }
  return null;
}

/**
 * A month from text: `2027-01`, `2027/01`, `01-2027`, `1/2027`, `202701` or `januari 2027`. Null when it isn't one.
 */
export function parseMonthText(text: string): PeriodKey | null {
  const s = text.trim().toLowerCase();
  const make = (year: number, month: number) =>
    month >= 1 && month <= 12 && year >= 1900 && year <= 2999 ? `${pad(year, 4)}-${pad(month)}` : null;
  let m = /^(\d{4})[-/.]?(\d{2})$/.exec(s) ?? /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m) return make(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return make(Number(m[2]), Number(m[1]));
  m = new RegExp(String.raw`^(${MONTH_WORD})\.?\s+(\d{4})$`).exec(s);
  if (m) {
    const month = monthNumber(m[1] as string);
    return month ? make(Number(m[2]), month) : null;
  }
  return null;
}
