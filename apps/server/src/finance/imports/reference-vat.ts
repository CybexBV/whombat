/**
 * Which periods the accountant's VAT return can be kept for (docs/architecture/finance.md, Imports and Reports): a
 * Dutch return is in euros and filed per the business's own VAT period, so it is kept only for books in euros, for a
 * period of the business's kind (month, quarter or year) that ends on or after the books' first day.
 * The same check guards the import (on its preview and again when it runs) and the figures the owner types in. A file
 * that names its period or the VAT id it was filed under must name these. Pure.
 */
import type { ImportProblem } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { type BusinessIdentity, fullVatId, vatIdsDuring } from './company';

const SHAPES = {
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  quarter: /^\d{4}-Q[1-4]$/,
  year: /^\d{4}$/,
} as const;

/** Why the return can't be kept for `period` in this business. */
export function referenceVatPeriodProblems(
  admin: { baseCurrency: string; startDate: string; vatPeriod: keyof typeof SHAPES },
  period: string | null,
): ImportProblem[] {
  const problems: ImportProblem[] = [];
  if (admin.baseCurrency !== 'EUR')
    problems.push({ code: 'other_currency', at: `currency ${admin.baseCurrency}`, blocking: true });
  if (!period) {
    problems.push({ code: 'missing_field', at: 'period', blocking: true });
    return problems;
  }
  const at = `period ${period}`;
  if (!SHAPES[admin.vatPeriod].test(period)) {
    problems.push({ code: 'wrong_format', at, blocking: true });
    return problems;
  }
  if (periodRange(period).to < admin.startDate) problems.push({ code: 'before_start', at, blocking: true });
  return problems;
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
