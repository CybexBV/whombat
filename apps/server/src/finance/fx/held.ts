/**
 * The rate an invoice in another currency holds (docs/architecture/finance.md, “ECB rates”): the one its booking was
 * posted at, else its draft's, else the ECB rate of its own date that its draft would take. A credit note linked to the
 * invoice takes this rate, so it takes back exactly the euros the invoice put on its open item.
 */
import type { ProposalLine } from '@whombat/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeProposals } from '../../db/schema/index';
import { ecbRateFor } from './rates';

/** A rate a document holds, where it comes from, and the ECB day when it is the ECB's. */
export interface HeldRate {
  rate: string;
  source: NonNullable<ProposalLine['fxSource']>;
  date: string | null;
}

/** The rate `invoice` holds in books kept in `booksCurrency`, or null while it holds none and the ECB has none for it. */
export async function invoiceHeldRate(
  db: Db | Tx,
  invoice: {
    id: string;
    burrowId: string;
    adminId: string | null;
    kind: string;
    fields: { currency: string | null; issueDate: string | null };
  },
  booksCurrency: string,
): Promise<HeldRate | null> {
  const currency = invoice.fields.currency;
  if (!invoice.adminId || !currency || currency === booksCurrency) return null;
  // Its live booking first (one a reversal undid holds nothing), then its draft.
  const [held] = await db
    .select({ lines: financeProposals.lines, fxDate: financeProposals.fxDate })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.dossierId, invoice.id),
        eq(financeProposals.adminId, invoice.adminId),
        inArray(financeProposals.status, ['posted', 'draft']),
        sql`(${financeProposals.status} = 'draft' or not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId}))`,
      ),
    )
    .orderBy(
      sql`${financeProposals.status} = 'posted' desc`,
      desc(financeProposals.approvedAt),
      desc(financeProposals.createdAt),
      desc(financeProposals.id),
    )
    .limit(1);
  const line =
    held?.lines.find((l) => l.itemRef && l.sourceCurrency === currency && l.fxRate) ??
    held?.lines.find((l) => l.sourceCurrency === currency && l.fxRate);
  if (line?.fxRate) {
    const source = line.fxSource ?? 'manual';
    return { rate: line.fxRate, source, date: source === 'ecb' ? (held?.fxDate ?? null) : null };
  }
  const ecb = await ecbRateFor(db, invoice.burrowId, {
    kind: invoice.kind,
    currency,
    booksCurrency,
    invoiceDate: invoice.fields.issueDate,
  });
  return ecb ? { rate: ecb.rate, source: 'ecb', date: ecb.date } : null;
}
