/**
 * A credit note's draft against the invoice it is linked to (docs/architecture/finance.md, “ECB rates”). Approval and
 * the draft's live check measure it alike: by the credit note's own currency, never by whether a line still names it,
 * one in another currency than its books' counts with the euros its draft takes off the item (`draftItemCredit`),
 * whatever rate or amounts it holds now. And a draft Whombat made at its invoice's rate no longer fits once the invoice
 * holds another one (`creditRateMoved`): booked at the owner's rate, or its rate changed since. A rate the owner or the
 * assistant gave the credit note stays theirs.
 */
import type { ProposalLine } from '@whombat/core';
import { sameFxRate } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';
import { type CreditItem, creditedKindsOf, creditItem } from '../booking/facts';
import type { ProposalRow } from '../views';
import { invoiceHeldRate } from './held';
import { booksCurrencyOf } from './rates';

type DossierRow = typeof financeDossiers.$inferSelect;
export type CreditDossier = Pick<
  DossierRow,
  'id' | 'burrowId' | 'kind' | 'adminId' | 'counterpartyId' | 'fields' | 'relatedDossierId'
>;
export type CreditDraft = Pick<ProposalRow, 'lines' | 'madeBy'>;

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

/**
 * Whether a draft Whombat made of a credit note linked to an invoice in another currency holds another rate than the
 * invoice holds now (`invoiceHeldRate`: its booking's, else its draft's, else the ECB's of its date). It was drafted at
 * the invoice's rate, so it would no longer take back what the invoice put on its item.
 */
export async function creditRateMoved(
  db: Db | Tx,
  dossier: CreditDossier,
  draft: CreditDraft,
): Promise<boolean> {
  if (draft.madeBy !== 'rule' || !dossier.relatedDossierId || !creditedKindsOf(dossier.kind)) return false;
  const currency = dossier.fields.currency;
  const books = await booksCurrencyOf(db, dossier.adminId);
  if (!currency || !books || currency === books) return false;
  const inCurrency = draft.lines.filter((l) => l.sourceCurrency === currency && l.fxRate);
  const held = (inCurrency.find((l) => l.itemRef) ?? inCurrency[0])?.fxRate;
  if (!held) return false;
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
  return !!now && !sameFxRate(now.rate, held);
}

/**
 * The link a credit note's draft settles, as approval checks it (`checkCreditLink`) and the live check shows it:
 * `creditItem` with the euros the draft takes off the item (counted for a credit note in another currency than its
 * books'), and `ask` when a draft Whombat made holds another rate than its invoice does now.
 */
export async function draftCreditItem(
  db: Db | Tx,
  dossier: CreditDossier,
  draft: CreditDraft,
  roleOf: ReadonlyMap<string, string | null>,
): Promise<CreditItem> {
  const credited = await creditItem(db, dossier, {
    heldCredit: draftItemCredit(dossier.kind, draft.lines, roleOf),
  });
  if (credited.link !== 'item') return credited;
  return (await creditRateMoved(db, dossier, draft)) ? { link: 'ask', why: 'other_rate' } : credited;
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
