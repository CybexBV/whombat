/**
 * Drafts follow the VAT scheme (docs/architecture/finance.md, “Dated VAT schemes”). A rule drafts a purchase from its
 * document by the scheme of the document's day, and a purchase credit note by how the invoice it credits was booked.
 * When either changes after the draft was made (the owner corrects the scheme's dates, the credited invoice is booked,
 * or reversed and booked again), the drafts nobody edited are made again, as answer drafts are when the legal form
 * changes. A draft the owner or the assistant made or changed stays theirs: live `look` holds one that no longer fits.
 * A typed receipt's VAT is decided again for its day first (`receiptForSchemeChange`), so its draft comes out as typing
 * it now would make it, and the payment of the bank line it was added to follows that draft.
 */
import type { FinanceDate, ProposalLine, VatFiling, VatSchemePeriod } from '@whombat/core';
import { isNoVatScheme, vatSchemeOn } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, type SQL } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDossiers, financeProposals } from '../../db/schema/index';
import { publishFinanceChanged } from '../module';
import { receiptForSchemeChange } from '../receipts/decide';
import { followingReceipts, followReceiptPayment } from '../receipts/follow';
import type { ProposalRow } from '../views';
import { buildDossierDraft, type DossierRow } from './dossiers';
import { replaceUntouchedDraft, sameProposalLines } from './drafts';
import { creditedInvoiceCandidates } from './facts';
import { keptFxDate, keptFxFrom } from './fx-change';

const PURCHASE_KINDS = ['purchase_invoice', 'receipt'] as const;
const PURCHASE_SIDE_KINDS = ['purchase_invoice', 'purchase_credit_note', 'receipt'] as const;
const SALE_SIDE_KINDS = ['sales_invoice', 'sales_credit_note'] as const;

/** The pending drafts a rule made from documents of these kinds that nobody changed since, with their dossiers. */
async function untouchedDocumentDrafts(
  tx: Tx,
  adminId: string,
  kinds: readonly DossierRow['kind'][],
  extra?: SQL,
): Promise<{ proposal: UntouchedDraft; dossier: DossierRow }[]> {
  const rows = await tx
    .select({
      id: financeProposals.id,
      version: financeProposals.version,
      lines: financeProposals.lines,
      entryDate: financeProposals.entryDate,
      fxDate: financeProposals.fxDate,
      fxFrom: financeProposals.fxFrom,
      dossier: financeDossiers,
    })
    .from(financeProposals)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        eq(financeProposals.adminId, adminId),
        eq(financeProposals.status, 'draft'),
        eq(financeProposals.madeBy, 'rule'),
        eq(financeProposals.edited, false),
        isNotNull(financeProposals.dossierId),
        eq(financeDossiers.status, 'proposed'),
        inArray(financeDossiers.kind, [...kinds]),
        ...(extra ? [extra] : []),
      ),
    );
  return rows.map((r) => ({
    proposal: {
      id: r.id,
      version: r.version,
      lines: r.lines,
      entryDate: r.entryDate,
      fxDate: r.fxDate,
      fxFrom: r.fxFrom,
    },
    dossier: r.dossier,
  }));
}

interface UntouchedDraft {
  id: string;
  version: number;
  lines: ProposalLine[];
  entryDate: string;
  fxDate: string | null;
  fxFrom: ProposalRow['fxFrom'];
}

/**
 * Makes one draft again at the rate it has; true when its lines came out different and the new draft replaced it. It
 * replaces only the very draft it read, still untouched (`replaceUntouchedDraft`): one approved or edited meanwhile
 * stays as it is, and nothing new is stored beside it.
 */
async function redraft(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  item: { proposal: UntouchedDraft; dossier: DossierRow },
): Promise<boolean> {
  const rated = item.proposal.lines.find((l) => l.fxRate !== null && l.fxSource !== null);
  const fx = rated
    ? { rate: rated.fxRate as string, source: rated.fxSource as NonNullable<ProposalLine['fxSource']> }
    : null;
  const out = await buildDossierDraft(tx, ctx, item.dossier, 'rule', fx);
  if ('missing' in out) return false;
  // Field by field: stored lines come back from jsonb with their keys in another order.
  if (
    out.draft.entryDate === item.proposal.entryDate &&
    sameProposalLines(out.draft.lines, item.proposal.lines)
  )
    return false;
  // Made again at the rate it holds, the draft keeps where that rate came from (the ECB's of a day, its invoice's, the
  // owner's): only its VAT follows the scheme.
  const draft = {
    ...out.draft,
    fxDate: keptFxDate(item.proposal, out.draft.lines),
    fxFrom: keptFxFrom(item.proposal, out.draft.lines),
  };
  return (await replaceUntouchedDraft(tx, item.proposal, draft, ctx.now)) !== null;
}

/**
 * After the dated schemes (or `vatFiling`) of a business changed: makes again every untouched purchase draft whose
 * document's day, or the day it books on (a late purchase books on the day it arrived), changed between a standard day
 * and a KOR or exempt day. Returns how many were made again. A sales draft is made from its invoice, which says what VAT
 * it carries whatever the scheme: one without VAT after KOR ended is held by live `look` until it has its VAT.
 */
export async function redraftForSchemeChange(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  adminId: string,
  before: { schemes: readonly VatSchemePeriod[]; vatFiling: VatFiling | null },
  after: { schemes: readonly VatSchemePeriod[]; vatFiling: VatFiling | null },
): Promise<number> {
  const noReturnsOn = (side: typeof before, day: FinanceDate) =>
    isNoVatScheme(vatSchemeOn(side.schemes, day, side.vatFiling));
  let made = 0;
  const receipts: string[] = [];
  const redrafted: string[] = [];
  for (const item of await untouchedDocumentDrafts(tx, adminId, PURCHASE_KINDS)) {
    // A late purchase books on another day than its document's: either day's scheme can make its draft another.
    const days = [item.dossier.fields.issueDate, item.proposal.entryDate].filter((d): d is string => !!d);
    if (days.every((day) => noReturnsOn(before, day) === noReturnsOn(after, day))) continue;
    const dossier = await receiptForSchemeChange(tx, ctx, item.dossier, after);
    if (dossier !== item.dossier) receipts.push(dossier.id);
    if (await redraft(tx, ctx, { ...item, dossier })) {
      made++;
      redrafted.push(dossier.id);
    }
  }
  // A receipt added to a bank line: the line's payment follows its new draft.
  const following = await followingReceipts(tx, redrafted);
  for (const id of following) await followReceiptPayment(tx, ctx, id, ownerId);
  if (made > 0 || receipts.length > 0)
    publishFinanceChanged(ctx, ownerId, adminId, [
      'proposals',
      ...(receipts.length > 0 ? (['dossiers'] as const) : []),
      ...(following.length > 0 ? (['bank'] as const) : []),
    ]);
  return made;
}

/**
 * After a purchase invoice (or receipt) was booked or its booking reversed: makes again the untouched drafts of the
 * purchase credit notes that credit it, as their drafting follows how it was booked. Returns how many were made again.
 */
export async function redraftCreditNotesOf(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'publish'>,
  ownerId: string,
  invoice: { id: string; adminId: string | null; kind: string },
): Promise<number> {
  if (!invoice.adminId || (invoice.kind !== 'purchase_invoice' && invoice.kind !== 'receipt')) return 0;
  let made = 0;
  for (const item of await untouchedDocumentDrafts(tx, invoice.adminId, ['purchase_credit_note'])) {
    const credits =
      item.dossier.relatedDossierId !== null
        ? item.dossier.relatedDossierId === invoice.id
        : (await creditedInvoiceCandidates(tx, item.dossier)).includes(invoice.id);
    if (!credits) continue;
    if (await redraft(tx, ctx, item)) made++;
  }
  if (made > 0) publishFinanceChanged(ctx, ownerId, invoice.adminId, ['proposals']);
  return made;
}

/**
 * Makes again every untouched purchase credit note draft of a business, each following how the invoice it credits is
 * booked now. Returns how many were made again.
 */
export async function redraftAllCreditNotes(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'publish'>,
  ownerId: string,
  adminId: string,
): Promise<number> {
  let made = 0;
  for (const item of await untouchedDocumentDrafts(tx, adminId, ['purchase_credit_note']))
    if (await redraft(tx, ctx, item)) made++;
  if (made > 0) publishFinanceChanged(ctx, ownerId, adminId, ['proposals']);
  return made;
}

/**
 * After an approval changed a counterparty's learned account or VAT code in a business: makes again that counterparty's
 * other untouched rule-made drafts on the same side in that business through the draft builder, so waiting drafts
 * (for example on the suspense account) follow what was just learned while keeping every VAT, scheme and currency rule.
 * Drafts a person or the assistant made or changed stay untouched. Returns how many were made again.
 */
export async function redraftForLearnedDefaults(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'publish'>,
  ownerId: string,
  adminId: string,
  counterpartyId: string,
  side: 'sale' | 'purchase',
): Promise<number> {
  const kinds = side === 'sale' ? SALE_SIDE_KINDS : PURCHASE_SIDE_KINDS;
  let made = 0;
  const redrafted: string[] = [];
  for (const item of await untouchedDocumentDrafts(
    tx,
    adminId,
    kinds,
    eq(financeDossiers.counterpartyId, counterpartyId),
  )) {
    if (await redraft(tx, ctx, item)) {
      made++;
      redrafted.push(item.dossier.id);
    }
  }
  const following = await followingReceipts(tx, redrafted);
  for (const id of following) await followReceiptPayment(tx, ctx, id, ownerId);
  if (made > 0)
    publishFinanceChanged(ctx, ownerId, adminId, [
      'proposals',
      ...(following.length > 0 ? (['bank'] as const) : []),
    ]);
  return made;
}
