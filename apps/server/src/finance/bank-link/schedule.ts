/**
 * When the bank link reads, and which days are settled (docs/architecture/finance.md, “The bank link”). Pure.
 *
 * Ponto fetches from the bank by itself four times a day, at 02:00, 08:00, 14:00 and 20:00 (Ponto support, Banking
 * connectivity KA-02521, read 3 December 2026); a fetch the box would start needs the person at the bank, so the box
 * never starts one and reads what Ponto holds a while after each of those runs, each link at its own minute so boxes
 * don't all call at once. Ponto looks back four days for lines a bank books late (KA-02521, read 3 December 2026), so
 * a day is settled once Ponto fetched successfully on the fifth day after it: nothing can join it any more.
 */
import type { FinanceDate } from '@whombat/core';
import { zonedInstant } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { dayIn } from '../dates';

export const BRUSSELS = 'Europe/Brussels';

/** The hours (Brussels time) Ponto fetches from the bank (KA-02521, read 3 December 2026). */
export const PONTO_RUN_HOURS = [2, 8, 14, 20] as const;

/** How many days back Ponto looks for lines a bank books late (KA-02521, read 3 December 2026). */
export const PONTO_LOOKBACK_DAYS = 4;

/** How long after a run the box reads at the earliest, and over how long the links spread their reads. */
const READ_AFTER_MS = 75 * 60_000;
const SPREAD_MS = 30 * 60_000;

/** The day an instant falls on in Brussels, as the bank books it. */
export function brusselsDay(at: Date | string): FinanceDate {
  return dayIn(typeof at === 'string' ? new Date(at) : at, BRUSSELS);
}

/** The last day that is settled after Ponto's fetch at `syncedAt`: the fifth day before it. */
export function settledThrough(syncedAt: Date | string): FinanceDate {
  return addDays(brusselsDay(syncedAt), -(PONTO_LOOKBACK_DAYS + 1));
}

/** A link's own minute within the spread, from its id: the same on every start. */
function spreadOf(linkId: string): number {
  let h = 0;
  for (const c of linkId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % SPREAD_MS;
}

/** The times a link reads on one Brussels day. */
function slotsOn(day: FinanceDate, linkId: string): Date[] {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return PONTO_RUN_HOURS.map(
    (hour) =>
      new Date(
        zonedInstant({ year, month, day: date }, `${String(hour).padStart(2, '0')}:00`, BRUSSELS).getTime() +
          READ_AFTER_MS +
          spreadOf(linkId),
      ),
  );
}

/** The link's read time at or before `now` (the newest) and the one after it. */
export function readSlots(now: Date, linkId: string): { last: Date; next: Date } {
  const today = brusselsDay(now);
  const slots = [addDays(today, -1), today, addDays(today, 1)].flatMap((d) => slotsOn(d, linkId));
  const last = slots.filter((s) => s.getTime() <= now.getTime()).at(-1) as Date;
  const next = slots.find((s) => s.getTime() > now.getTime()) as Date;
  return { last, next };
}

/** Whether a link is due a read: never read, or not since its newest read time. */
export function readDue(now: Date, linkId: string, lastReadAt: Date | null): boolean {
  return lastReadAt === null || lastReadAt.getTime() < readSlots(now, linkId).last.getTime();
}

/** How long after a failed read the box tries again (the provider didn't answer). */
export const RETRY_AFTER_MS = 30 * 60_000;

/** From how long before its end the bank's consent counts as ending (Ponto emails the owner then; KA-02521). */
export const CONSENT_ENDING_DAYS = 15;

/** Where a consent stands at `now`. */
export function consentAt(
  now: Date,
  endsAt: Date | null,
  invalid: boolean,
): 'ok' | 'ending' | 'ended' | 'unknown' {
  if (invalid) return 'ended';
  if (!endsAt) return 'unknown';
  const left = endsAt.getTime() - now.getTime();
  if (left <= 0) return 'ended';
  return left <= CONSENT_ENDING_DAYS * 86_400_000 ? 'ending' : 'ok';
}
