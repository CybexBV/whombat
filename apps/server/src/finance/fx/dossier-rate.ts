/**
 * The rate a document in another currency than its books' is drafted at when the owner gives none
 * (docs/architecture/finance.md, “ECB rates”): only an invoice or credit note in euro books takes one (`takesEcbRate`);
 * a credit note linked to its invoice takes the rate the invoice holds (`invoiceHeldRate`), so it takes back exactly
 * the euros the invoice put on its item; any other the ECB's rate of its own date. Null when there is none yet: the
 * owner is asked, as before.
 */
import type { FinanceEcbRate } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';
import { type CreditItem, creditedKindsOf, creditItem } from '../booking/facts';
import { type HeldRate, invoiceHeldRate } from './held';
import { booksCurrencyOf, ecbRateFor, takesEcbRate } from './rates';

type DossierRow = typeof financeDossiers.$inferSelect;
type RateDossier = Pick<
  DossierRow,
  'id' | 'burrowId' | 'adminId' | 'kind' | 'fields' | 'counterpartyId' | 'relatedDossierId'
>;

/** The rate `dossier` is drafted at without the owner's, given its credit link (`creditItem`) and its books' currency. */
export async function draftRate(
  db: Db | Tx,
  dossier: RateDossier,
  credited: CreditItem,
  booksCurrency: string,
): Promise<HeldRate | null> {
  const { currency, issueDate } = dossier.fields;
  if (!takesEcbRate({ kind: dossier.kind, currency, booksCurrency })) return null;
  if (credited.link === 'ask') return null;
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
    return invoice ? invoiceHeldRate(db, invoice, booksCurrency) : null;
  }
  const ecb = await ecbRateFor(db, dossier.burrowId, {
    kind: dossier.kind,
    currency,
    booksCurrency,
    invoiceDate: issueDate,
  });
  return ecb ? { rate: ecb.rate, source: 'ecb', date: ecb.date } : null;
}

/** The ECB rate a document's draft takes now, when the rate it takes is the ECB's: shown on its page, offered in Change rate. */
export async function dossierEcbRate(db: Db | Tx, dossier: RateDossier): Promise<FinanceEcbRate | null> {
  const books = await booksCurrencyOf(db, dossier.adminId);
  const currency = dossier.fields.currency;
  if (!books || !currency || !takesEcbRate({ kind: dossier.kind, currency, booksCurrency: books }))
    return null;
  const credited: CreditItem = creditedKindsOf(dossier.kind)
    ? await creditItem(db, dossier)
    : { link: 'none' };
  const rate = await draftRate(db, dossier, credited, books);
  return rate?.source === 'ecb' && rate.date ? { currency, rate: rate.rate, date: rate.date } : null;
}
