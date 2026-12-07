/**
 * The missing invoices in the accountant's period package (`accountant/missing-invoices.csv`): payments to suppliers
 * that send invoices with no invoice yet, from the same read as To do's (`missing-invoices.ts`).
 */
import { type FinanceDate, type FinanceMissingInvoice, toCsv } from '@whombat/core';
import { currencyExponent, daysBetween, minorToDecimal } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { missingInvoices } from './missing-invoices';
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

/** Reader supplied to `streamPeriodPackage` (`options.readMissingInvoices`). */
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

/** What each missing invoice's row says in the accountant's file. */
const STATE_WORDS: Record<FinanceMissingInvoice['state'], string> = {
  waiting: 'no invoice yet',
  no_invoice: 'owner says there is no invoice',
  for_accountant: 'set aside on suspense: no invoice yet',
};

/** The package's missing invoices: the period's payments of the business that have no invoice, as of today. */
export const readPackageMissingInvoices: MissingInvoicesReader = async (tx, ctx) => {
  const list = await missingInvoices(
    tx,
    ctx.administration.burrowId,
    ctx.administration.id,
    ctx.from,
    ctx.to,
    ctx.today,
  );
  return list.map((m) => ({
    bookingDate: m.bookingDate,
    counterpartyName: m.name,
    amount: m.amount,
    currency: m.currency,
    description: STATE_WORDS[m.state],
    daysWaiting: Math.max(0, daysBetween(m.bookingDate, ctx.today)),
    bankLineId: m.bankLineId,
  }));
};
