/**
 * A receipt added to a bank line (*Add receipt*) keeps that line on its facts (`receipt.bankLineId`), saved under the
 * write lock, and the line's payment follows the receipt's draft: each time the receipt gets a draft (typed, made again,
 * edited, or drafted once a question it waited on was answered), the line's payment of it is drafted for that draft's
 * item and amount, replacing the line's earlier payment of it or Finance's own draft for the line; when the receipt's
 * draft is let go because the dossier changed, the payment that waited for it goes too until the receipt is drafted
 * again. The link ends when the receipt's draft is rejected, when the line was booked, set aside or paired with
 * something else, when the owner edited or rejected that payment, or when the dossier stops being a receipt or is set
 * aside (`holds.ts`; docs/decisions/finance.md, receipts with their payment).
 */
import type { FinanceReceiptFacts, ProposalLine } from '@whombat/core';
import { buildPaymentProposal, type OpenItemFacts } from '@whombat/core/finance';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankLines, financeDossiers, financeProposals } from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import { bankLineFacts } from '../booking/bank-lines';
import { isUnedited } from '../booking/drafts';
import { bookingChart } from '../booking/facts';
import { lockPaysItemLine, storeLinePayment } from '../booking/pays-item';
import type { ProposalRow } from '../views';

const LIVE = ['draft', 'approved'] as const;

/** The facts without their bank line: the link ended. */
async function forget(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  dossierId: string,
  receipt: FinanceReceiptFacts,
) {
  const { bankLineId: _, ...rest } = receipt;
  await tx
    .update(financeDossiers)
    .set({ receipt: rest, updatedAt: ctx.now })
    .where(eq(financeDossiers.id, dossierId));
}

/** A draft on the line goes (superseded), and the line waits again. */
async function letGo(tx: Tx, ctx: Pick<ApplyContext, 'now'>, proposalId: string, lineId: string) {
  await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
    .where(eq(financeProposals.id, proposalId));
  await tx
    .update(financeBankLines)
    .set({ status: 'new', proposalId: null, waitingSince: ctx.now, updatedAt: ctx.now })
    .where(and(eq(financeBankLines.id, lineId), eq(financeBankLines.proposalId, proposalId)));
}

/** Every item a dossier's drafts ever opened (their payables lines' references): its payment pays one of them. */
async function itemRefsOf(tx: Tx, dossierId: string, payables: ReadonlySet<string>): Promise<Set<string>> {
  const rows = await tx
    .select({ lines: financeProposals.lines })
    .from(financeProposals)
    .where(eq(financeProposals.dossierId, dossierId));
  return new Set(
    rows.flatMap((r) =>
      r.lines.flatMap((l) => (l.itemRef && payables.has(l.accountCode) ? [l.itemRef] : [])),
    ),
  );
}

/**
 * Whether a bank line's live draft pays an item one of the dossier's drafts opened: the receipt is being paid, so it
 * isn't taken for another line.
 */
export async function paymentWaitsOn(
  tx: Tx,
  burrowId: string,
  dossier: { id: string; adminId: string | null },
): Promise<boolean> {
  if (!dossier.adminId) return false;
  const chart = await bookingChart(tx, burrowId, dossier.adminId);
  const payables = new Set(chart.accounts.filter((a) => a.role === 'payables').map((a) => a.code));
  const refs = await itemRefsOf(tx, dossier.id, payables);
  if (refs.size === 0) return false;
  const live = await tx
    .select({ lines: financeProposals.lines })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.adminId, dossier.adminId),
        isNotNull(financeProposals.bankLineId),
        inArray(financeProposals.status, [...LIVE]),
      ),
    );
  return live.some((p) => p.lines.some((l) => l.itemRef !== null && refs.has(l.itemRef)));
}

/**
 * Brings the payment of the bank line a receipt was added to in step with the receipt's draft (see the header). `replaces`:
 * the line's draft the owner just chose to replace (*Add receipt*'s `expectedDraft`); otherwise only Finance's own draft
 * for the line is replaced. Returns the line's payment of the receipt, when there is one now.
 */
export async function followReceiptPayment(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  ownerId: string,
  replaces: string | null = null,
): Promise<ProposalRow | null> {
  const [dossier] = await tx
    .select()
    .from(financeDossiers)
    .where(eq(financeDossiers.id, dossierId))
    .for('update');
  const receipt = dossier?.kind === 'receipt' ? dossier.receipt : null;
  const lineId = receipt?.bankLineId;
  if (!dossier?.adminId || !receipt || !lineId) return null;
  const [line] = await tx
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, lineId), eq(financeBankLines.burrowId, ctx.burrow.id)))
    .for('update');
  if (
    !line ||
    line.adminId !== dossier.adminId ||
    line.amount >= 0 ||
    line.status === 'booked' ||
    line.status === 'ignored'
  ) {
    await forget(tx, ctx, dossier.id, receipt);
    return null;
  }
  const chart = await bookingChart(tx, ctx.burrow.id, dossier.adminId);
  const payables = new Set(chart.accounts.filter((a) => a.role === 'payables').map((a) => a.code));
  const refs = await itemRefsOf(tx, dossier.id, payables);
  const [[draft], live] = await Promise.all([
    tx
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossier.id), inArray(financeProposals.status, [...LIVE])))
      .orderBy(desc(financeProposals.createdAt))
      .limit(1),
    tx
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.bankLineId, line.id), inArray(financeProposals.status, [...LIVE]))),
  ]);
  const paysIt = (p: ProposalRow) =>
    p.origin?.kind === 'pays_item' && p.lines.some((l) => l.itemRef !== null && refs.has(l.itemRef));
  const ours = live.find(paysIt) ?? null;
  // The owner's own work on the payment (edited, or approved already) is theirs: the link ends there.
  if (ours && (!isUnedited(ours) || ours.status !== 'draft')) {
    await forget(tx, ctx, dossier.id, receipt);
    return ours;
  }
  const other = live.find((p) => p !== ours) ?? null;
  // Another answer on the line the owner didn't choose to replace (*Add receipt*'s `expectedDraft`) is theirs too.
  if (other && other.madeBy !== 'rule' && other.id !== replaces) {
    await forget(tx, ctx, dossier.id, receipt);
    return null;
  }

  const payLine = draft?.lines.find((l: ProposalLine) => l.itemRef !== null && payables.has(l.accountCode));
  const amount = payLine ? payLine.credit - payLine.debit : 0;
  if (
    ours &&
    payLine &&
    amount > 0 &&
    ours.status === 'draft' &&
    ours.lines.some((l) => l.itemRef === payLine.itemRef)
  ) {
    const settles = ours.lines
      .filter((l) => l.itemRef === payLine.itemRef)
      .reduce((sum, l) => sum + l.debit - l.credit, 0);
    if (settles === Math.min(amount, -line.amount)) return ours;
  }
  // The payment that waited for the receipt's earlier draft goes; the line is free until the new one pays it.
  if (ours) await letGo(tx, ctx, ours.id, line.id);
  if (!draft || !payLine?.itemRef || amount <= 0) {
    // The owner chose to replace their own answer on the line with this receipt: it goes now, and the line waits for
    // the receipt's draft (Finance's own drafts on the line are replaced once it comes).
    if (other && other.id === replaces && other.madeBy !== 'rule') await letGo(tx, ctx, other.id, line.id);
    return null;
  }

  try {
    const locked = await lockPaysItemLine(
      tx,
      ctx,
      line.id,
      other ? { id: other.id, version: other.version } : null,
    );
    const item: OpenItemFacts = {
      itemRef: payLine.itemRef,
      side: 'payable',
      counterpartyId: draft.counterpartyId,
      counterpartyName: dossier.fields.supplier.name,
      invoiceNumber: draft.invoiceNumber,
      open: amount,
      currency: chart.administration.baseCurrency,
      documentKind: 'receipt',
      documentDate: dossier.fields.issueDate,
    };
    const built = buildPaymentProposal({
      bankLine: bankLineFacts(locked.line),
      bankAccountCode: locked.bankAccountCode,
      item,
      accounts: locked.chart.booking,
      baseCurrency: chart.administration.baseCurrency,
      fx: null,
    });
    if (!built.ok) return null;
    return (await storeLinePayment(tx, ctx, locked.line, built, ownerId)).proposal;
  } catch (error) {
    // A line that can't be paid here (another currency, a closed month, a question open on it) keeps waiting.
    if (error instanceof ApiError) return null;
    throw error;
  }
}

/**
 * The owner rejected the receipt's own draft: the payment that waited for it goes, and the receipt lets its line go for
 * good, so a new file can go on that line. Returns whether the receipt held a line.
 */
export async function receiptDraftRejected(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  ownerId: string,
): Promise<boolean> {
  await followReceiptPayment(tx, ctx, dossierId, ownerId);
  const ended = await tx
    .update(financeDossiers)
    .set({ receipt: sql`${financeDossiers.receipt} - 'bankLineId'`, updatedAt: ctx.now })
    .where(
      and(eq(financeDossiers.id, dossierId), sql`${financeDossiers.receipt} ->> 'bankLineId' is not null`),
    )
    .returning({ id: financeDossiers.id });
  return ended.length > 0;
}

/** The facts without the bank line: a receipt set aside holds no line. */
export function withoutLine(receipt: FinanceReceiptFacts | null): FinanceReceiptFacts | null {
  if (!receipt?.bankLineId) return receipt;
  const { bankLineId: _, ...rest } = receipt;
  return rest;
}

/** Receipt dossiers whose payment follows them (they name a bank line), of these. */
export async function followingReceipts(tx: Tx, dossierIds: readonly string[]): Promise<string[]> {
  if (dossierIds.length === 0) return [];
  const rows = await tx
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        inArray(financeDossiers.id, [...dossierIds]),
        eq(financeDossiers.kind, 'receipt'),
        sql`${financeDossiers.receipt} ->> 'bankLineId' is not null`,
      ),
    );
  return rows.map((r) => r.id);
}
