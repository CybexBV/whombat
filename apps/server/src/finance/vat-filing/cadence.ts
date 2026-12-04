/**
 * The VAT cadence a business had on each day (docs/architecture/finance.md, “VAT return: filed, settled, paid”), from
 * its settings' recorded changes in the order they were saved (core's `vatCadenceOn`), and the periods it gives. Reads
 * only.
 */
import type { FinanceDate, PeriodKey, VatPeriod } from '@whombat/core';
import {
  addDays,
  periodRange,
  type VatCadenceChange,
  vatCadenceOn,
  vatPeriodOf,
} from '@whombat/core/finance';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdminChanges } from '../../db/schema/index';

type Reader = Db | Tx;

const VAT_PERIODS: ReadonlySet<string> = new Set(['month', 'quarter', 'year']);

/** The VAT cadence a business had on each day, from its settings' recorded changes. */
export type CadenceOn = (day: FinanceDate) => VatPeriod;

export async function vatCadence(db: Reader, admin: { id: string; vatPeriod: string }): Promise<CadenceOn> {
  const rows = await db
    .select({
      effectiveFrom: financeAdminChanges.effectiveFrom,
      at: financeAdminChanges.at,
      version: financeAdminChanges.version,
      change: sql<{ from?: unknown; to?: unknown } | null>`${financeAdminChanges.changed} -> 'vatPeriod'`,
    })
    .from(financeAdminChanges)
    .where(
      and(
        eq(financeAdminChanges.adminId, admin.id),
        sql`${financeAdminChanges.changed} -> 'vatPeriod' is not null`,
      ),
    );
  const changes: VatCadenceChange[] = rows.flatMap((r) => {
    const from = r.change?.from;
    const to = r.change?.to;
    if (typeof from !== 'string' || typeof to !== 'string' || !VAT_PERIODS.has(from) || !VAT_PERIODS.has(to))
      return [];
    return [
      {
        effectiveFrom: r.effectiveFrom ?? r.at.toISOString().slice(0, 10),
        version: r.version,
        from: from as VatPeriod,
        to: to as VatPeriod,
      },
    ];
  });
  const current = admin.vatPeriod as VatPeriod;
  return (day) => vatCadenceOn(day, current, changes);
}

/** The VAT period a day fell in, under the cadence of that day. */
export const periodOn = (day: FinanceDate, cadenceOn: CadenceOn): PeriodKey =>
  vatPeriodOf(day, cadenceOn(day));

/** The period before `period`, under the cadence of its last day. */
export const periodBefore = (period: PeriodKey, cadenceOn: CadenceOn): PeriodKey =>
  periodOn(addDays(periodRange(period).from, -1), cadenceOn);

/** Whether `period` is a whole VAT period of the cadence its first and last day had. */
export function isOwnPeriod(period: PeriodKey, cadenceOn: CadenceOn): boolean {
  const { from, to } = periodRange(period);
  return periodOn(from, cadenceOn) === period && periodOn(to, cadenceOn) === period;
}

/**
 * The business's VAT periods from the one `today` falls in back to `floor` (its first day, or further when given), each
 * by the cadence its days had, newest first, with every period in `filed` among them. At most `max`.
 */
export function vatPeriodsBack(
  today: FinanceDate,
  floor: FinanceDate,
  cadenceOn: CadenceOn,
  filed: Iterable<PeriodKey> = [],
  max = 240,
): PeriodKey[] {
  const out: PeriodKey[] = [];
  let cursor = periodOn(today, cadenceOn);
  while (out.length < max) {
    out.push(cursor);
    if (periodRange(cursor).from <= floor) break;
    cursor = periodBefore(cursor, cadenceOn);
  }
  for (const p of filed) if (!out.includes(p)) out.push(p);
  return out
    .sort((a, b) => {
      const x = periodRange(a);
      const y = periodRange(b);
      return compare(y.to, x.to) || compare(y.from, x.from);
    })
    .slice(0, max);
}

/** -1, 0 or 1 as `a` sorts before, with or after `b`: never `NaN`, and 0 only when they are equal. */
export const compare = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

/** Periods by their first day, earliest first. */
export const byFirstDay = (a: PeriodKey, b: PeriodKey): number =>
  compare(periodRange(a).from, periodRange(b).from) || compare(periodRange(a).to, periodRange(b).to);
