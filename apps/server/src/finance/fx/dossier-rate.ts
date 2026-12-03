/**
 * The rate a document in another currency than its books' is drafted at when the owner gives none
 * (docs/architecture/finance.md, “ECB rates”): only an invoice or credit note in euro books takes one (`takesEcbRate`);
 * a credit note linked to its invoice takes the rate the invoice holds (`invoiceRate`), so it takes back exactly the
 * euros the invoice put on its item; any other the ECB's rate of its own date. Without one the owner is asked, as
 * before: a credit note whose invoice is booked without a usable rate waits for the owner's, never for the ECB.
 */
import type { FinanceEcbRate, FinanceInvoiceRate } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';
import { type CreditItem, creditedKindsOf, creditItem } from '../booking/facts';
import { type HeldRate, invoiceRate } from './held';
import { booksCurrencyOf, ecbRateFor, takesEcbRate } from './rates';

type DossierRow = typeof financeDossiers.$inferSelect;
type RateDossier = Pick<
  DossierRow,
  'id' | 'burrowId' | 'adminId' | 'kind' | 'fields' | 'counterpartyId' | 'relatedDossierId'
>;

/** A rate a document takes by itself, and where it comes from: the ECB's, or its invoice's (a linked credit note). */
export interface DraftRate extends HeldRate {
  from: 'ecb' | 'invoice';
}

/**
 * The rate `dossier` is drafted at without the owner's, given its credit link (`creditItem`) and its books' currency,
 * or null without one; `ecbHelps` says whether an ECB rate the box doesn't have yet would give it one.
 */
export async function draftRate(
  db: Db | Tx,
  dossier: RateDossier,
  credited: CreditItem,
  booksCurrency: string,
): Promise<{ rate: DraftRate | null; ecbHelps: boolean }> {
  const { currency, issueDate } = dossier.fields;
  if (!takesEcbRate({ kind: dossier.kind, currency, booksCurrency })) return { rate: null, ecbHelps: false };
  if (credited.link === 'ask') return { rate: null, ecbHelps: false };
  if (credited.link === 'item' && dossier.relatedDossierId) {
    const [invoice] = await db
      .select({
        id: financeDossiers.id,
        burrowId: financeDossiers.burrowId,
        adminId: financeDossiers.adminId,
        kind: financeDossiers.kind,
        fields: financeDossiers.fields,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, dossier.relatedDossierId));
    if (!invoice) return { rate: null, ecbHelps: false };
    const { held, booked } = await invoiceRate(db, invoice, booksCurrency);
    return { rate: held ? { ...held, from: 'invoice' } : null, ecbHelps: !booked };
  }
  const ecb = await ecbRateFor(db, dossier.burrowId, {
    kind: dossier.kind,
    currency,
    booksCurrency,
    invoiceDate: issueDate,
  });
  return {
    rate: ecb ? { rate: ecb.rate, source: 'ecb', date: ecb.date, from: 'ecb' } : null,
    ecbHelps: true,
  };
}

/** The rate a document's draft takes now without the owner's (`draftRate`), or null when it takes none. */
export async function documentRate(db: Db | Tx, dossier: RateDossier): Promise<DraftRate | null> {
  const books = await booksCurrencyOf(db, dossier.adminId);
  const currency = dossier.fields.currency;
  if (!books || !currency || !takesEcbRate({ kind: dossier.kind, currency, booksCurrency: books }))
    return null;
  const credited: CreditItem = creditedKindsOf(dossier.kind)
    ? await creditItem(db, dossier)
    : { link: 'none' };
  return (await draftRate(db, dossier, credited, books)).rate;
}

/**
 * The rate a document takes as its page shows it: the ECB's with its day (`ecbRate`, offered in Change rate too), or
 * else a linked credit note's invoice's (`invoiceRate`), so the owner proposes its booking without typing one.
 */
export async function dossierRates(
  db: Db | Tx,
  dossier: RateDossier,
): Promise<{ ecbRate: FinanceEcbRate | null; invoiceRate: FinanceInvoiceRate | null }> {
  const rate = await documentRate(db, dossier);
  const currency = dossier.fields.currency;
  if (!rate || !currency) return { ecbRate: null, invoiceRate: null };
  if (rate.source === 'ecb' && rate.date)
    return { ecbRate: { currency, rate: rate.rate, date: rate.date }, invoiceRate: null };
  return { ecbRate: null, invoiceRate: rate.from === 'invoice' ? { currency, rate: rate.rate } : null };
}
