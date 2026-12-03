/**
 * A credit note's draft against the invoice it is linked to (docs/architecture/finance.md, “ECB rates”). Approval and
 * the draft's live check measure it alike: by the credit note's own currency, never by whether a line still names it,
 * one in another currency than its books' counts with the euros its draft takes off the item (`draftItemCredit`),
 * whatever rate or amounts it holds now, and a draft that takes nothing off the item, or adds to it, never fits. Such a
 * credit note waits while its invoice isn't booked (`waits`), as it takes the rate the invoice is booked at. A draft
 * following its invoice's rate (`fxFrom`: the invoice's or the ECB's, never one a person gave) no longer fits once the
 * invoice holds another one (`creditRateNow`): booked at the owner's rate, or its rate changed since.
 */
import type { ProposalLine } from '@whombat/core';
import { sameFxRate } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';
import { type CreditItem, creditedKindsOf, creditItem } from '../booking/facts';
import type { ProposalRow } from '../views';
import { type HeldRate, invoiceHeldRate } from './held';
import { booksCurrencyOf } from './rates';

type DossierRow = typeof financeDossiers.$inferSelect;
export type CreditDossier = Pick<
  DossierRow,
  'id' | 'burrowId' | 'kind' | 'adminId' | 'counterpartyId' | 'fields' | 'relatedDossierId'
>;
// Where its rate came from; a caller that read none has it decided by who made the draft, as before it was kept.
export type CreditDraft = Pick<ProposalRow, 'lines' | 'madeBy'> & Partial<Pick<ProposalRow, 'fxFrom'>>;

/**
 * The euros a credit note's draft takes off the item it credits: its lines that name an item on that side (payables
 * for a supplier's credit note, receivables for a customer's).
 */
export function draftItemCredit(
  kind: string,
  lines: readonly ProposalLine[],
  roleOf: ReadonlyMap<string, string | null>,
): number {
  const role = kind === 'sales_credit_note' ? 'receivables' : 'payables';
  return lines
    .filter((l) => l.itemRef && roleOf.get(l.accountCode) === role)
    .reduce((sum, l) => sum + (role === 'payables' ? l.debit - l.credit : l.credit - l.debit), 0);
}

/** Whether a draft's rate is one a person gave: theirs to keep. A draft without its origin is by who made it. */
export const rateGiven = (draft: CreditDraft): boolean =>
  draft.fxFrom ? draft.fxFrom === 'person' : draft.madeBy !== 'rule';

/** The rate a draft's lines in `currency` hold: its item line's, else its first line's. */
export function heldRateIn(lines: readonly ProposalLine[], currency: string): string | null {
  const inCurrency = lines.filter((l) => l.sourceCurrency === currency && l.fxRate);
  return (inCurrency.find((l) => l.itemRef) ?? inCurrency[0])?.fxRate ?? null;
}

/**
 * The rate the invoice a credit note is linked to holds now (`invoiceHeldRate`: its booking's, else its draft's, else
 * the ECB's of its date), when the credit note's draft follows it and holds another one; null otherwise. Drafted at the
 * invoice's rate, it would no longer take back what the invoice put on its item.
 */
export async function creditRateNow(
  db: Db | Tx,
  dossier: CreditDossier,
  draft: CreditDraft,
): Promise<HeldRate | null> {
  if (rateGiven(draft) || !dossier.relatedDossierId || !creditedKindsOf(dossier.kind)) return null;
  const currency = dossier.fields.currency;
  const books = await booksCurrencyOf(db, dossier.adminId);
  if (!currency || !books || currency === books) return null;
  const held = heldRateIn(draft.lines, currency);
  if (!held) return null;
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
  const now = invoice ? await invoiceHeldRate(db, invoice, books) : null;
  return now && !sameFxRate(now.rate, held) ? now : null;
}

/**
 * The link a credit note's draft settles, as approval checks it (`checkCreditLink`) and the live check shows it:
 * `creditItem` with the euros the draft takes off the item (counted for a credit note in another currency than its
 * books'), `ask` when the draft takes nothing off it or adds to it, and when a draft following its invoice's rate holds
 * another than its invoice does now. One that `waits` for its invoice says so before its rate counts.
 */
export async function draftCreditItem(
  db: Db | Tx,
  dossier: CreditDossier,
  draft: CreditDraft,
  roleOf: ReadonlyMap<string, string | null>,
): Promise<CreditItem> {
  const heldCredit = draftItemCredit(dossier.kind, draft.lines, roleOf);
  const credited = await creditItem(db, dossier, { heldCredit });
  if (credited.link !== 'item') return credited;
  // Swapped sides, or the item's line moved to another account: posting it would leave the invoice open, or add to it.
  if (heldCredit <= 0) return { link: 'ask', why: 'no_reduction' };
  if (credited.waits) return credited;
  return (await creditRateNow(db, dossier, draft)) ? { link: 'ask', why: 'other_rate' } : credited;
}

/**
 * For the live check: each credit note's link, and each of its drafts' as approval checks it (`draftCreditItem`). A
 * credit note without a draft among `drafts` has its link alone.
 */
export async function lookCreditItems(
  db: Db | Tx,
  dossiers: readonly CreditDossier[],
  drafts: readonly (CreditDraft & Pick<ProposalRow, 'id' | 'adminId' | 'dossierId'>)[],
  rolesByAdmin: ReadonlyMap<string, ReadonlyMap<string, string | null>>,
): Promise<{ byDossier: Map<string, CreditItem>; byDraft: Map<string, CreditItem> }> {
  const byDossier = new Map<string, CreditItem>();
  const byDraft = new Map<string, CreditItem>();
  await Promise.all(
    dossiers.map(async (d) => {
      const own = drafts.filter((p) => p.dossierId === d.id);
      for (const p of own) {
        const credited = await draftCreditItem(db, d, p, rolesByAdmin.get(p.adminId) ?? new Map());
        byDraft.set(p.id, credited);
        if (!byDossier.has(d.id)) byDossier.set(d.id, credited);
      }
      if (own.length === 0) byDossier.set(d.id, await creditItem(db, d));
    }),
  );
  return { byDossier, byDraft };
}
