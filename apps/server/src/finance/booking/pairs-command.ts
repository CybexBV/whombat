/**
 * The owner's answer to the double check on costs (`finance.purchasePair`, owner only, no assistant form):
 *
 * - *Different purchase*: the pair is recorded, and neither side waits on it again.
 * - *Same purchase*: only for one simple standalone cost booking, confirmed against the versions the row showed. A
 *   pending cost draft is put aside (its line waits again from today); a posted one is reversed on its own date, in an
 *   open month. The pair is recorded, and when the document is booked and what is open on it takes the whole payment,
 *   the line's payment of it is drafted as *Pays an invoice* would.
 *
 * Anything that moved since the row was read refuses as `stale`; the hold read again is the same reading `look` and
 * approval use (`pairs.ts`).
 */
import { FinancePurchasePairBody, type JsonValue } from '@whombat/core';
import { buildPaymentProposal } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeBankLines,
  financeDossiers,
  financeProposals,
  financePurchasePairs,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, conflict, notFound } from '../../lib/errors';
import { reverseEntry } from '../ledger/approve';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import type { ProposalRow } from '../views';
import { bankLineFacts } from './bank-lines';
import { openItems } from './facts';
import { currentPairHold } from './pairs';
import { lockPaysItemLine, storeLinePayment } from './pays-item';
import { afterReversal } from './proposals';
import { itemReservationKey, loadItemReservations, PENDING_PROPOSAL_STATUSES } from './reservations';

const PAIR_CHANGED = 'This changed since you looked. Look at it again.';

/** After *Same purchase*: the line's payment of the booked document, when what is open takes all of it. */
async function draftDocumentPayment(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  bankLineId: string,
  ownerId: string,
): Promise<ProposalRow | null> {
  let locked: Awaited<ReturnType<typeof lockPaysItemLine>>;
  try {
    locked = await lockPaysItemLine(tx, ctx, bankLineId, null);
  } catch (error) {
    // The line can't take a payment here (a question, a closed month): it waits for the owner as it is.
    if (error instanceof ApiError) return null;
    throw error;
  }
  const { line, chart, bankAccountCode } = locked;
  const item = (await openItems(tx, [line.adminId])).find((i) => i.dossierId === dossierId && i.open !== 0);
  if (!item) return null;
  const reservations = await loadItemReservations(tx, ctx.burrow.id, [item], {
    exceptBankLineId: line.id,
    itemRefs: new Set([item.itemRef]),
  });
  const open =
    reservations.byItem.get(itemReservationKey(line.adminId, item.side, item.itemRef))?.remaining ??
    item.open;
  const built = buildPaymentProposal({
    bankLine: bankLineFacts(line),
    bankAccountCode,
    item: { ...item, open },
    accounts: chart.booking,
    baseCurrency: chart.administration.baseCurrency,
  });
  if (!built.ok || built.rest !== 0 || built.applied === 0) return null;
  return (await storeLinePayment(tx, ctx, line, built, ownerId)).proposal;
}

export const financePurchasePair = financeCommand({
  name: 'finance_purchase_pair',
  schema: FinancePurchasePairBody,
  async apply(tx, ctx, input, { ownerId }) {
    const adminId = input.administrationId;
    const [line] = await tx
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.id, input.bankLineId),
          eq(financeBankLines.burrowId, ctx.burrow.id),
          eq(financeBankLines.adminId, adminId),
        ),
      )
      .for('update');
    const [dossier] = await tx
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.id, input.dossierId),
          eq(financeDossiers.burrowId, ctx.burrow.id),
          eq(financeDossiers.adminId, adminId),
        ),
      )
      .for('update');
    if (!line) throw notFound('Bank line');
    if (!dossier) throw notFound('Document');
    const hold = await currentPairHold(tx, { adminId, dossierId: dossier.id, bankLineId: line.id });
    if (
      !hold ||
      hold.dossierVersion !== input.dossierVersion ||
      hold.costProposalId !== input.cost.proposalId ||
      hold.costVersion !== input.cost.version
    ) {
      throw financeError('stale', PAIR_CHANGED, { current: (hold ?? null) as unknown as JsonValue });
    }
    if (input.answer === 'same' && !hold.canSame) {
      throw conflict(
        hold.costPosted
          ? 'This payment’s booking can’t be undone here: change it by hand, or ask your accountant.'
          : 'This payment’s draft books more than one cost: change it by hand.',
      );
    }

    let reversalEntryId: string | null = null;
    if (input.answer === 'same') {
      const [cost] = await tx
        .select()
        .from(financeProposals)
        .where(eq(financeProposals.id, hold.costProposalId))
        .for('update');
      if (!cost || cost.version !== hold.costVersion) throw financeError('stale', PAIR_CHANGED);
      if (hold.costPosted) {
        if (!cost.entryId) throw financeError('stale', PAIR_CHANGED);
        const out = await reverseEntry(
          tx,
          ctx,
          {
            administrationId: adminId,
            entryId: cost.entryId,
            entryDate: cost.entryDate,
            reason: 'Same purchase as a booked document.',
            idempotencyKey: `same-purchase-${cost.id}-${cost.version}`,
          },
          ownerId,
        );
        reversalEntryId = out.entryId;
        if (!out.replay) await afterReversal(tx, ctx, out.reversedEntryId);
      } else {
        await tx
          .update(financeProposals)
          .set({
            status: 'superseded',
            version: sql`${financeProposals.version} + 1`,
            approvedSnapshot: null,
            approvedAt: null,
            approvedBy: null,
            decisionRef: null,
            updatedAt: ctx.now,
          })
          .where(
            and(
              eq(financeProposals.id, cost.id),
              inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
            ),
          );
        await tx
          .update(financeBankLines)
          .set({ status: 'new', proposalId: null, waitingSince: ctx.now, updatedAt: ctx.now })
          .where(and(eq(financeBankLines.id, line.id), eq(financeBankLines.proposalId, cost.id)));
      }
    }

    await tx.insert(financePurchasePairs).values({
      dossierId: dossier.id,
      bankLineId: line.id,
      burrowId: ctx.burrow.id,
      adminId,
      answer: input.answer,
      dossierVersion: hold.dossierVersion,
      costProposalId: hold.costProposalId,
      costVersion: hold.costVersion,
      createdAt: ctx.now,
      createdBy: ctx.actor.id,
    });
    const payment =
      input.answer === 'same' && hold.documentBooked
        ? await draftDocumentPayment(tx, ctx, dossier.id, line.id, ownerId)
        : null;
    // Ids and the answer only: amounts, names and the document's words stay off the signed trail.
    await ctx.emit({
      type: 'finance.purchase_pair',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: adminId,
        dossierId: dossier.id,
        bankLineId: line.id,
        answer: input.answer,
        costProposalId: hold.costProposalId,
        ...(reversalEntryId ? { reversalEntryId } : {}),
        ...(payment ? { paymentProposalId: payment.id } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, adminId, [
      'proposals',
      'bank',
      'dossiers',
      ...(reversalEntryId ? (['entries', 'reports'] as const) : []),
    ]);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { payment, reversalEntryId };
  },
});
