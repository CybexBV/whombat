/**
 * Which periods the accountant's VAT return can be kept for (docs/architecture/finance.md, Imports and Reports): a
 * Dutch return is in euros and filed per the business's own VAT period, so it is kept only for books in euros, for a
 * period of the business's kind (month, quarter or year) that ends on or after the books' first day.
 * The same check guards the import (on its preview and again when it runs) and the figures the owner types in. A file
 * that names its period or the VAT id it was filed under must name these. Pure.
 */
import type { ImportProblem, VatPeriod } from '@whombat/core';
import { periodKind, periodRange, vatPeriodOf } from '@whombat/core/finance';
import { type BusinessIdentity, fullVatId, vatIdsDuring } from './company';

const SHAPES = {
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  quarter: /^\d{4}-Q[1-4]$/,
  year: /^\d{4}$/,
} as const;

/**
 * Why the return can't be kept for `period` in this business. With `cadenceOn` (the cadence the business had on each
 * day) a period is one of its own when it was then: a quarter before the business went monthly still is. Without it,
 * only the cadence it has now counts.
 */
export function referenceVatPeriodProblems(
  admin: { baseCurrency: string; startDate: string; vatPeriod: keyof typeof SHAPES },
  period: string | null,
  cadenceOn?: (day: string) => VatPeriod,
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  if (admin.baseCurrency !== 'EUR')
    problems.push({ code: 'other_currency', at: `currency ${admin.baseCurrency}`, blocking: true });
  if (!period) {
    problems.push({ code: 'missing_field', at: 'period', blocking: true });
    return problems;
  }
  const at = `period ${period}`;
  const own = cadenceOn ? ownThen(period, cadenceOn) : SHAPES[admin.vatPeriod].test(period);
  if (!own) {
    problems.push({ code: 'wrong_format', at, blocking: true });
    return problems;
  }
  if (periodRange(period).to < admin.startDate) problems.push({ code: 'before_start', at, blocking: true });
  return problems;
}

/** Whether a period is one the business had: its first and last day each fell in it under that day's cadence. */
function ownThen(period: string, cadenceOn: (day: string) => VatPeriod): boolean {
  if (!periodKind(period)) return false;
  const { from, to } = periodRange(period);
  return vatPeriodOf(from, cadenceOn(from)) === period && vatPeriodOf(to, cadenceOn(to)) === period;
}

/** Why a return file isn't for `period` of this business, by what it says itself (when it says anything). */
export function referenceVatFileProblems(
  file: { period: string | null; vatIds: readonly string[] },
  period: string,
  business: Pick<BusinessIdentity, 'vatId' | 'vatTaxNumber' | 'earlierVatIds'>,
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  if (file.period && file.period !== period)
    problems.push({ code: 'wrong_format', at: `file period ${file.period}`, blocking: true });
  if (file.vatIds.length > 0) {
    const range = periodRange(period);
    const own = [...vatIdsDuring(business, range.from, range.to), business.vatTaxNumber]
      .map(fullVatId)
      .filter((v): v is string => v !== null);
    if (!file.vatIds.every((v) => own.includes(fullVatId(v) ?? '')))
      problems.push({ code: 'other_administration', at: 'company VAT id', blocking: true });
  }
  return problems;
}
