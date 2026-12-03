/**
 * The tax office's payment reference on a quick answer (docs/architecture/finance.md, “Quick answers”): read by the
 * tax office's own layout (core's `taxReferencePick`), it puts the tax it names first and picks its period or year.
 * Deterministic and only a pre-pick: the owner can choose another answer or period, and a reference the tax office
 * made at random reads as nothing.
 */
import type { DraftAnswer, FinanceBankAnswers, PayrollPartOption } from '@whombat/core';
import { fiscalYearRange, type TaxReferencePick } from '@whombat/core/finance';

/** The quick answers in their order, with the reference's tax first when the business offers it. */
export function referenceFirst(
  ordered: readonly DraftAnswer[],
  pick: TaxReferencePick | null,
): DraftAnswer[] {
  if (!pick?.first || !ordered.includes(pick.first)) return [...ordered];
  return [pick.first, ...ordered.filter((a) => a !== pick.first)];
}

/** The VAT period to pick, and the choices with it. */
export function referenceVatPeriod(
  pick: TaxReferencePick | null,
  fallback: string,
  periods: readonly string[],
): { defaultPeriod: string; periods: string[] } {
  if (!pick?.vatPeriod) return { defaultPeriod: fallback, periods: [...periods] };
  const list = periods.includes(pick.vatPeriod) ? [...periods] : [pick.vatPeriod, ...periods].slice(0, 48);
  return { defaultPeriod: pick.vatPeriod, periods: list };
}

/** The fiscal year to pick for corporate tax: the year it names, for a business whose fiscal year is the calendar's. */
export function referenceFiscalYear(
  pick: TaxReferencePick | null,
  fallback: { from: string; to: string },
  startMonth: number,
): { from: string; to: string } {
  if (pick?.tax !== 'vpb' || pick.year === null || startMonth !== 1) return fallback;
  return fiscalYearRange(pick.year, 1);
}

/** The payroll parts with payroll tax's period picked, when the reference names one. */
export function referencePayrollParts(
  pick: TaxReferencePick | null,
  parts: PayrollPartOption[],
): PayrollPartOption[] {
  const period = pick?.tax === 'payroll_tax' ? pick.payrollPeriod : null;
  if (period === null) return parts;
  return parts.map((p) =>
    p.part === 'payroll_tax'
      ? {
          ...p,
          defaultPeriod: period,
          periods: p.periods.includes(period) ? p.periods : [period, ...p.periods].slice(0, 36),
        }
      : p,
  );
}

/** Payroll tax as the part to pick, when the reference names it and it can be tapped. */
export function referencePayrollPart(
  pick: TaxReferencePick | null,
  parts: readonly PayrollPartOption[],
): boolean {
  return pick?.tax === 'payroll_tax' && parts.some((p) => p.part === 'payroll_tax' && p.canTap);
}

/** What the reference names, for the answers' screen. */
export function referenceReading(pick: TaxReferencePick | null): FinanceBankAnswers['reference'] {
  if (!pick) return null;
  return { tax: pick.tax, period: pick.vatPeriod ?? pick.payrollPeriod ?? null, year: pick.year };
}
