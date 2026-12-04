/**
 * The VAT cadence a business had on each day (docs/architecture/finance.md, “VAT return: filed, settled, paid”), read
 * as the deadlines and Reports read it (core's `vatCadenceOnDay`): a change counts from the next period that starts on
 * or after its day, so a switch saved mid-quarter leaves that quarter whole. And the periods it gives. Reads only.
 */
import type { FinanceDate, PeriodKey, VatPeriod } from '@whombat/core';
import { addDays, periodRange, vatCadenceOnDay, vatPeriodOf } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { loadVatHistories } from '../deadlines';

type Reader = Db | Tx;

/** The VAT cadence a business had on each day, from its settings' recorded changes. */
export type CadenceOn = (day: FinanceDate) => VatPeriod;

export async function vatCadence(
  db: Reader,
  admin: { id: string; vatPeriod: string; startDate: string },
): Promise<CadenceOn> {
  const history = (await loadVatHistories(db, [admin.id])).get(admin.id);
  const facts = {
    vatPeriod: admin.vatPeriod as VatPeriod,
    startDate: admin.startDate,
    vatPeriodChanges: history?.vatPeriodChanges ?? [],
  };
  const known = new Map<FinanceDate, VatPeriod>();
  return (day) => {
    let cadence = known.get(day);
    if (cadence === undefined) {
      cadence = vatCadenceOnDay(facts, day);
      known.set(day, cadence);
    }
    return cadence;
  };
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
