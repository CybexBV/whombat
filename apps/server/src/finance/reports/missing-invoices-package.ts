/**
 * Seam for including Builder C's “Missing invoices” list in the accountant's period package
 * (`accountant/missing-invoices.csv`). Wire the reader in `routes/reports.ts` once Builder C's read lands.
 */
import { type FinanceDate, toCsv } from '@whombat/core';
import { currencyExponent, minorToDecimal } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import type { PeriodPackageSectionContext } from './package';

export interface MissingInvoicePackageRow {
  bookingDate: FinanceDate;
  counterpartyName: string | null;
  amount: number;
  currency: string;
  description: string;
  daysWaiting: number;
  bankLineId: string;
}

/** Reader supplied to `streamPeriodPackage` (`options.readMissingInvoices`) when Builder C's read is present. */
export type MissingInvoicesReader = (
  tx: Db | Tx,
  ctx: PeriodPackageSectionContext,
) => Promise<readonly MissingInvoicePackageRow[]>;

/** Formats missing-invoice payments as a CSV file for `accountant/missing-invoices.csv`. */
export function formatMissingInvoicesCsv(
  rows: readonly MissingInvoicePackageRow[],
  fallbackExp: number,
): string {
  return toCsv([
    ['date', 'supplier', 'amount', 'currency', 'description', 'days waiting', 'bank line'],
    ...rows.map((r) => [
      r.bookingDate,
      r.counterpartyName ?? '',
      minorToDecimal(r.amount, r.currency ? currencyExponent(r.currency) : fallbackExp),
      r.currency,
      r.description,
      String(r.daysWaiting),
      r.bankLineId,
    ]),
  ]);
}
