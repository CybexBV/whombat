/**
 * The Projects place's small web-only helpers (Whombat docs/decisions/projects-place.md): counts said as words at the
 * start of a sentence, clock times in the person's time zone, and the rows of What Dusty did. Pure, so the sidebar's
 * model can use them without loading the place's screens.
 */
import type { CodeDustyDid, CodeSettled, CodeSettleLine } from '@whombat/core';

/**
 * “Three”, “Drie”: a count as a word from the catalog's `cp.numbers` list (`No|One|Two|…`, up to ten), else its digits.
 */
export function countWord(numbers: string, n: number): string {
  const list = numbers.split('|');
  return Number.isInteger(n) && n >= 0 && n < list.length ? (list[n] ?? String(n)) : String(n);
}

const CLOCKS = new Map<string, Intl.DateTimeFormat>();

/** “14:02” in the person's time zone (24-hour, as Whombat writes times). */
export function clockOf(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  let f = CLOCKS.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      f = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    }
    CLOCKS.set(timeZone, f);
  }
  return f.format(ms);
}

const DAYS = new Map<string, Intl.DateTimeFormat>();

/** The calendar day of a moment in a time zone (`2026-12-15`), to tell today's times from earlier ones. */
export function dayIn(ms: number, timeZone: string): string {
  let f = DAYS.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      f = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    DAYS.set(timeZone, f);
  }
  return f.format(ms);
}

const DAY_CLOCKS = new Map<string, Intl.DateTimeFormat>();

/** “Mon 14:02” in the person's time zone and language: a time in a list that runs over more than today. */
export function dayClockOf(iso: string | null | undefined, timeZone: string, locale: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const key = `${locale}|${timeZone}`;
  let f = DAY_CLOCKS.get(key);
  if (!f) {
    const options: Intl.DateTimeFormatOptions = {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    };
    try {
      f = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      f = new Intl.DateTimeFormat(locale, options);
    }
    DAY_CLOCKS.set(key, f);
  }
  return f.format(ms);
}

/** A time as a list shows it: the clock for today, the weekday and clock for an earlier day. */
export function whenOf(
  iso: string | null | undefined,
  timeZone: string,
  locale: string,
  nowMs: number,
): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return dayIn(ms, timeZone) === dayIn(nowMs, timeZone)
    ? clockOf(iso, timeZone)
    : dayClockOf(iso, timeZone, locale);
}

/** A row of What Dusty did: something it did with a thread, or (from a Whombat that doesn't say) a thread settled. */
export type DidRow = { kind: 'did'; entry: CodeDustyDid } | { kind: 'settled'; entry: CodeSettled };

/** What Dusty did today, the newest first: its own list where the Whombat sends one, else every thread settled today. */
export function didRows(settle: Pick<CodeSettleLine, 'log' | 'did'>): DidRow[] {
  return settle.did
    ? settle.did.map((entry) => ({ kind: 'did', entry }))
    : settle.log.map((entry) => ({ kind: 'settled', entry }));
}
