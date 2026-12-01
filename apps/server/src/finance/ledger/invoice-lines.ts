/**
 * How many lines the invoice behind a draft or a posted entry has at each Dutch rate. A seller may round the VAT of
 * each invoice line on its own, while a draft books one line per rate, so the check that a sale's VAT is its rate of
 * its turnover (core's `dutchVatMisfits`) allows half a cent for each of them. The rates are read from the dossier's
 * fields; a line whose rate wasn't read may be at any rate, so it counts for each.
 */
import type { VatCode } from '@whombat/core';
import { dutchRateCode } from '@whombat/core/finance';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDossiers, financeEntries, financePostings, financeProposals } from '../../db/schema/index';

type Reader = Db | Tx;

/** Per invoice: how many of its lines may be at a code's rate. */
export type InvoiceLines = (code: VatCode) => number;

const ratesOf = sql<
  (string | null)[] | null
>`jsonb_path_query_array(${financeDossiers.fields}, '$.lines[*].rate')`;

function countsOf(rates: readonly (string | null)[] | null): InvoiceLines {
  const counts = new Map<VatCode | null, number>();
  for (const rate of rates ?? []) {
    const code = typeof rate === 'string' ? dutchRateCode(rate) : null;
    // A rate that is read and isn't a Dutch one is no line of either code.
    if (code === null && typeof rate === 'string' && rate.trim() !== '') continue;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return (code) => (counts.get(code) ?? 0) + (counts.get(null) ?? 0);
}

/** The invoice lines of these dossiers, by dossier id. */
export async function dossierInvoiceLines(
  db: Reader,
  dossierIds: readonly string[],
): Promise<Map<string, InvoiceLines>> {
  const ids = [...new Set(dossierIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: financeDossiers.id, rates: ratesOf })
    .from(financeDossiers)
    .where(inArray(financeDossiers.id, ids));
  return new Map(rows.map((r) => [r.id, countsOf(r.rates)]));
}

/** The invoice lines of the dossiers these posted entries book, by entry id: an entry posted from no dossier has none. */
export async function entryInvoiceLines(
  db: Reader,
  entryIds: readonly string[],
): Promise<Map<string, InvoiceLines>> {
  const ids = [...new Set(entryIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: financeEntries.id, rates: ratesOf })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(inArray(financeEntries.id, ids));
  return new Map(rows.map((r) => [r.id, countsOf(r.rates)]));
}
