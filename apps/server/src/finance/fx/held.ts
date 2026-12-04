/**
 * The rate an invoice in another currency holds (docs/architecture/finance.md, “ECB rates”). Booked, it is the rate the
 * line that opened its item was posted at, and only that: a booking whose item line no longer carries a rate (its euros
 * were changed by hand) holds none, so a credit note linked to it waits for the owner's rate rather than take one the
 * invoice never used. Not booked yet, it is its draft's rate, else the ECB rate of its own date that its draft would
 * take. A credit note linked to the invoice takes this rate, so it takes back exactly the euros the invoice put on its
 * open item.
 */
import type { ProposalLine } from '@whombat/core';
import { isFxRate } from '@whombat/core/finance';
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

type InvoiceFacts = {
  id: string;
  burrowId: string;
  adminId: string | null;
  kind: string;
  fields: { currency: string | null; issueDate: string | null };
};

/**
 * The rate `invoice` holds in books kept in `booksCurrency` (null while it holds none and the ECB has none for it), and
 * whether it is booked: then only the owner can give a rate it lacks, never the ECB.
 */
export async function invoiceRate(
  db: Db | Tx,
  invoice: InvoiceFacts,
  booksCurrency: string,
): Promise<{ held: HeldRate | null; booked: boolean }> {
  const currency = invoice.fields.currency;
  if (!invoice.adminId || !currency || currency === booksCurrency) return { held: null, booked: false };
  // Its live booking first (one a reversal undid holds nothing), then its draft.
  const [row] = await db
    .select({
      status: financeProposals.status,
      lines: financeProposals.lines,
      fxDate: financeProposals.fxDate,
    })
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
  const heldOn = (line: ProposalLine | undefined): HeldRate | null => {
    if (line?.sourceCurrency !== currency || !line.fxRate || !isFxRate(line.fxRate)) return null;
    const source = line.fxSource ?? 'manual';
    return { rate: line.fxRate, source, date: source === 'ecb' ? (row?.fxDate ?? null) : null };
  };
  const item = heldOn(row?.lines.find((l) => l.itemRef));
  if (row?.status === 'posted') return { held: item, booked: true };
  const drafted = item ?? (row?.lines ?? []).map(heldOn).find((h) => h !== null) ?? null;
  if (drafted) return { held: drafted, booked: false };
  const ecb = await ecbRateFor(db, invoice.burrowId, {
    kind: invoice.kind,
    currency,
    booksCurrency,
    invoiceDate: invoice.fields.issueDate,
  });
  return { held: ecb ? { rate: ecb.rate, source: 'ecb', date: ecb.date } : null, booked: false };
}

/** The rate `invoice` holds in books kept in `booksCurrency` (`invoiceRate`), or null while it holds none. */
export async function invoiceHeldRate(
  db: Db | Tx,
  invoice: InvoiceFacts,
  booksCurrency: string,
): Promise<HeldRate | null> {
  return (await invoiceRate(db, invoice, booksCurrency)).held;
}
