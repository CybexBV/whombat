/**
 * The owner's answer to the double check on costs (`finance.purchasePair`, owner only, no assistant form):
 *
 * - *Different purchase*: the pair is recorded for the cost booking it answered, and neither side waits on that booking
 *   again; a later cost booking of the line is checked again.
 * - *Same purchase*: only for one simple standalone cost booking (no document of its own), confirmed against the
 *   versions the row showed. A pending cost draft is put aside (its line waits again from today); a posted one is
 *   reversed on its own date, in an open month. The answer is recorded but frees nothing, and when the document is
 *   booked and what is open on it takes the whole payment the right way, the line's payment of it is drafted as *Pays
 *   an invoice* would; otherwise the result says the payment waits. A document not booked yet keeps the answer: when it
 *   is booked, `itemsBooked` drafts the payment of each line still waiting with that answer (`finance_pair_payments`),
 *   with the same checks, while both sides keep the facts the answer was given on and the document's own posting
 *   booked it as those facts say; a parked answer the line got meanwhile is superseded as A2 supersedes it.
 *
 * The pair keeps the owner's latest answer and the facts it answered: answering again for a new cost booking replaces
 * the row.
 *
 * Anything that moved since the row was read refuses as `stale`; the hold read again is the same reading `look` and
 * approval use (`pairs.ts`).
 */
import { FinancePurchasePairBody, type JsonValue, type SamePurchaseReason } from '@whombat/core';
import { buildPaymentProposal } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeBankLines,
  financeDossiers,
  financeProposals,
  financePurchasePairs,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, conflict, notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { reverseEntry } from '../ledger/approve';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { lineHolder } from '../receipts/holds';
import type { ProposalRow } from '../views';
import { bankLineFacts } from './bank-lines';
import { openItems } from './facts';
import {
  answeredDocument,
  currentPairHold,
  ownPostingFits,
  type PairCostBooking,
  type PairDocument,
} from './pairs';
import { lockPaysItemLine, storeLinePayment } from './pays-item';
import { afterReversal } from './proposals';
import { isParkedAnswerDraft, takesNoMoreThanOpen } from './rematch';
import { itemReservationKey, loadItemReservations, PENDING_PROPOSAL_STATUSES } from './reservations';

const PAIR_CHANGED = 'This changed since you looked. Look at it again.';

/** Why *Same purchase* can't undo a booking here, in the words the owner reads. */
const CANT_UNDO: Record<NonNullable<PairCostBooking['snag']> | 'closed', string> = {
  closed: 'This payment’s booking is in a closed month: change it by hand, or ask your accountant.',
  document: 'This payment’s booking also books a document: change it by hand.',
  costs: 'This payment’s booking has more than one cost: change it by hand.',
  vat: 'This payment’s booking has more than one VAT line: change it by hand.',
  currency: 'This payment’s booking is in another currency: change it by hand.',
};

function cantUndoWords(hold: SamePurchaseReason, snag: PairCostBooking['snag']): string {
  if (snag) return CANT_UNDO[snag];
  return hold.costPosted ? CANT_UNDO.closed : CANT_UNDO.costs;
}

/**
 * After *Same purchase*: the line's payment of the booked document, when what is open (less what pending drafts take)
 * takes all of it, the right way, and no other receipt holds the line. `waits` when the document has nothing open for
 * it: the line waits for the owner.
 * `remembered`: drafted later from the stored answer, for the document as it answered it: only when the document's own
 * posting put the item on the books as that document says (`ownPostingFits`), and as A2 never a line whose earlier draft
 * of that item the owner rejected, replaced or reversed. `replaces`: the parked answer the line waits with, which the
 * payment supersedes.
 */
async function draftDocumentPayment(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  bankLineId: string,
  ownerId: string,
  options: { remembered?: PairDocument; replaces?: { id: string; version: number } | null } = {},
): Promise<ProposalRow | 'waits' | null> {
  const remembered = options.remembered ?? null;
  let locked: Awaited<ReturnType<typeof lockPaysItemLine>>;
  try {
    locked = await lockPaysItemLine(tx, ctx, bankLineId, options.replaces ?? null);
  } catch (error) {
    // The line can't take a payment here (a question, a closed month): it waits for the owner as it is.
    if (error instanceof ApiError) return null;
    throw error;
  }
  const { line, chart, bankAccountCode } = locked;
  // One bank line, one receipt: a line another receipt holds pays only that receipt, and waits for it.
  if (await lineHolder(tx, ctx.burrow.id, line.id, dossierId)) return null;
  const item = (await openItems(tx, [line.adminId])).find((i) => i.dossierId === dossierId && i.open !== 0);
  if (!item) return 'waits';
  if (remembered) {
    // A booking edited to another amount, party or direction is not the purchase the owner answered about.
    if (!(await ownPostingFits(tx, remembered, item))) return null;
    const earlier = await tx
      .select({ lines: financeProposals.lines })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.bankLineId, line.id),
          inArray(financeProposals.status, ['rejected', 'superseded', 'posted']),
        ),
      );
    if (earlier.some((p) => p.lines.some((l) => l.itemRef === item.itemRef))) return null;
  }
  const reservations = await loadItemReservations(tx, ctx.burrow.id, [item], {
    exceptBankLineId: line.id,
    itemRefs: new Set([item.itemRef]),
  });
  const open =
    reservations.byItem.get(itemReservationKey(line.adminId, item.side, item.itemRef))?.remaining ??
    item.open;
  // Nothing open, open the other way, or less than the payment: no draft takes more than the document has open.
  if (!takesNoMoreThanOpen(line, { side: item.side, open })) return 'waits';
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
    const current = await currentPairHold(tx, { adminId, dossierId: dossier.id, bankLineId: line.id });
    const hold = current?.reason ?? null;
    if (
      !hold ||
      hold.dossierVersion !== input.dossierVersion ||
      hold.costProposalId !== input.cost.proposalId ||
      hold.costVersion !== input.cost.version
    ) {
      throw financeError('stale', PAIR_CHANGED, { current: (hold ?? null) as unknown as JsonValue });
    }
    if (input.answer === 'same' && !hold.canSame)
      throw conflict(cantUndoWords(hold, current?.cost.snag ?? null));

    let reversalEntryId: string | null = null;
    if (input.answer === 'same') {
      const [cost] = await tx
        .select()
        .from(financeProposals)
        .where(eq(financeProposals.id, hold.costProposalId))
        .for('update');
      if (!cost || cost.version !== hold.costVersion) throw financeError('stale', PAIR_CHANGED);
      // Undoing a booking that carries a document would leave that document without its booking.
      if (cost.dossierId) throw conflict(CANT_UNDO.document);
      if (hold.costPosted) {
        if (!cost.entryId) throw financeError('stale', PAIR_CHANGED);
        const out = await reverseEntry(
          tx,
          ctx,
          {
            administrationId: adminId,
            entryId: cost.entryId,
            entryDate: cost.entryDate,
            reason: hold.documentBooked
              ? 'Same purchase as a booked document.'
              : 'Same purchase as a document waiting to be booked.',
            idempotencyKey: `same-purchase-${cost.id}-${cost.version}`,
          },
          ownerId,
        );
        reversalEntryId = out.entryId;
        if (!out.replay) await afterReversal(tx, ctx, out.reversedEntryId, ownerId);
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

    const answered = {
      answer: input.answer,
      dossierVersion: hold.dossierVersion,
      costProposalId: hold.costProposalId,
      costVersion: hold.costVersion,
      factsKey: (current as NonNullable<typeof current>).factsKey,
      createdAt: ctx.now,
      createdBy: ctx.actor.id,
    };
    await tx
      .insert(financePurchasePairs)
      .values({ dossierId: dossier.id, bankLineId: line.id, burrowId: ctx.burrow.id, adminId, ...answered })
      .onConflictDoUpdate({
        target: [financePurchasePairs.dossierId, financePurchasePairs.bankLineId],
        set: answered,
      });
    const drafted =
      input.answer === 'same' && hold.documentBooked
        ? await draftDocumentPayment(tx, ctx, dossier.id, line.id, ownerId)
        : null;
    const payment = drafted === 'waits' ? null : drafted;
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
    return {
      payment,
      reversalEntryId,
      ...(drafted === 'waits' ? { paymentWaits: true } : {}),
      ...(input.answer === 'same' && !hold.documentBooked ? { paymentWhenBooked: true } : {}),
    };
  },
});

/**
 * When a document is booked: the payment of it on each line the owner said is the same purchase (`same`, the pair's
 * latest answer), under the lock, while the document and the cost booking still have the facts the answer was given on
 * (`answeredDocument`) and the document's own posting booked its item as those facts say (`ownPostingFits`), and the
 * line waits without a draft or with only Finance's unedited *For my accountant* or *Decide later* answer, which the
 * payment supersedes as A2's does; with *Same purchase*'s checks
 * (`draftDocumentPayment`: no more than is open the right way, an open month, no other receipt holding the line, never a
 * pair the owner rejected or reversed). Finance's signer runs it; the answer it acts on is the owner's.
 */
export const financePairPayments = financeCommand({
  name: 'finance_pair_payments',
  schema: z.object({ adminId: z.string().min(1).max(64), dossierId: z.string().min(1).max(64) }),
  async apply(tx, ctx, input, { ownerId }) {
    const rows = await tx
      .select({
        bankLineId: financePurchasePairs.bankLineId,
        costProposalId: financePurchasePairs.costProposalId,
        factsKey: financePurchasePairs.factsKey,
        lineStatus: financeBankLines.status,
        lineProposalId: financeBankLines.proposalId,
      })
      .from(financePurchasePairs)
      .innerJoin(financeBankLines, eq(financeBankLines.id, financePurchasePairs.bankLineId))
      .where(
        and(
          eq(financePurchasePairs.burrowId, ctx.burrow.id),
          eq(financePurchasePairs.adminId, input.adminId),
          eq(financePurchasePairs.dossierId, input.dossierId),
          eq(financePurchasePairs.answer, 'same'),
          inArray(financeBankLines.status, ['new', 'proposed']),
        ),
      )
      .orderBy(financeBankLines.bookingDate, financeBankLines.id);
    const proposalIds: string[] = [];
    for (const row of rows) {
      const answered = await answeredDocument(tx, { dossierId: input.dossierId, ...row });
      if (!answered) continue;
      const replaces = await parkedAnswerOf(tx, row);
      if (replaces === false) continue;
      const drafted = await draftDocumentPayment(tx, ctx, input.dossierId, row.bankLineId, ownerId, {
        remembered: answered,
        replaces,
      });
      if (drafted && drafted !== 'waits') proposalIds.push(drafted.id);
    }
    if (proposalIds.length > 0) {
      await ctx.emit({
        type: 'finance.drafts_made',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          source: 'same_purchase',
          administrationIds: [input.adminId],
          proposalIds,
          questionIds: [],
          drafts: proposalIds.length,
          questions: 0,
          skipped: rows.length - proposalIds.length,
        },
      });
    }
    return { proposalIds };
  },
});

/**
 * What a remembered payment supersedes on its line: nothing (`null`) when the line waits without a draft, the line's
 * draft when it is Finance's unedited parked answer (*For my accountant*, *Decide later*), else `false`: the line has
 * something else and is left alone.
 */
async function parkedAnswerOf(
  tx: Tx,
  line: { bankLineId: string; lineStatus: string; lineProposalId: string | null },
): Promise<{ id: string; version: number } | null | false> {
  const drafts = await tx
    .select()
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.bankLineId, line.bankLineId),
        inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
      ),
    );
  const [draft] = drafts;
  if (!draft) return line.lineStatus === 'new' && line.lineProposalId === null ? null : false;
  if (drafts.length !== 1 || line.lineProposalId !== draft.id || !isParkedAnswerDraft(draft)) return false;
  return { id: draft.id, version: draft.version };
}

/** Whether a line waits with *Same purchase* for this document, read outside the lock before the command runs. */
async function waitsWithSamePurchase(db: Db, adminId: string, dossierId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: financePurchasePairs.bankLineId })
    .from(financePurchasePairs)
    .where(
      and(
        eq(financePurchasePairs.adminId, adminId),
        eq(financePurchasePairs.dossierId, dossierId),
        eq(financePurchasePairs.answer, 'same'),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The `itemsBooked` part for *Same purchase*: drafts the remembered payments of a document just booked. */
export async function draftSamePurchasePayments(
  services: Services,
  event: { burrowId: string; adminId: string; dossierId?: string },
): Promise<number> {
  if (!event.dossierId || !(await waitsWithSamePurchase(services.db, event.adminId, event.dossierId)))
    return 0;
  const signer = await financeSigner(services, event.burrowId);
  const out = await services.pipeline.commit(
    financePairPayments,
    { adminId: event.adminId, dossierId: event.dossierId },
    { burrowId: event.burrowId, actorId: signer },
  );
  return out.status === 'ok' ? out.result.proposalIds.length : 0;
}
