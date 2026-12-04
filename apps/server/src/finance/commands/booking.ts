/**
 * Booking commands (docs/architecture/finance.md): making, changing and rejecting draft proposals; approving one posts
 * it through the ledger port (`ledger/approve.ts`) and books its dossier and bank line; a posted entry is undone only
 * by a reversal, which opens them again; and what the owner does with a bank line (`bank.act`). Whombat's own drafts
 * from ready dossiers and new bank lines are `finance_draft_dossiers` and `finance_match_bank_lines`
 * (`booking/dossiers.ts`, `booking/bank-lines.ts`).
 */
import {
  BookAllPressId,
  FinanceBankActBody,
  FinanceBankAnswerBody,
  FinanceBankLineId,
  FinanceBankPayItemBody,
  FinanceDate,
  FinanceEntryId,
  FinanceLineId,
  FinanceProposalCreateBody,
  FinanceProposalId,
  FinanceProposalUpdateBody,
  IdempotencyKey,
  type JsonObject,
  VatCode,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import { financeBankLines, financeEntries, financeLines, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { conflict, notFound } from '../../lib/errors';
import { askBankLine, askPost, askReject, askReverse } from '../assistant/cards';
import { toFinanceBankLine } from '../bank/views';
import { applyBankLineAnswer } from '../booking/answers-command';
import {
  type BankLineRow,
  financeMatchBankLines,
  proposeForBankLine,
  settleBankLineQuestions,
} from '../booking/bank-lines';
import { financeDraftDossiers } from '../booking/dossiers';
import { dayBlockedReason, postingBounds } from '../booking/facts';
import { payBankLineItem } from '../booking/pays-item';
import {
  afterPosting,
  afterReversal,
  createProposal,
  rejectProposal,
  updateProposal,
  withProblems,
} from '../booking/proposals';
import { emitItemsBooked } from '../booking/rematch';
import { financeRedraftForVatSchemes } from '../booking/vat-update-redraft';
import { redraftLinkedCredits } from '../fx/credit-redraft';
import { approveAndPost, reverseEntry } from '../ledger/approve';
import { setEntryVat } from '../ledger/correct';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import { fuelVatOnApproval } from '../receipts/fuel';
import { endLineHold } from '../receipts/holds';
import type { ProposalRow } from '../views';

/** Who made a draft by hand: the owner, or the assistant acting in the owner's turn. */
const madeByOf = (ctx: ApplyContext): 'person' | 'assistant' =>
  ctx.actor.kind === 'person' ? 'person' : 'assistant';

export const financeCreateProposal = financeCommand({
  name: 'finance_create_proposal',
  schema: FinanceProposalCreateBody,
  // A draft books nothing: the assistant makes one without a card, marked as its own.
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }) {
    return createProposal(tx, ctx, input, madeByOf(ctx), ownerId);
  },
});

export const financeUpdateProposal = financeCommand({
  name: 'finance_update_proposal',
  schema: FinanceProposalUpdateBody.extend({ proposalId: FinanceProposalId }),
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }) {
    return updateProposal(tx, ctx, input, madeByOf(ctx), ownerId);
  },
});

export const financeRejectProposal = financeCommand({
  name: 'finance_reject_proposal',
  schema: z.object({
    proposalId: FinanceProposalId,
    expectedVersion: z.number().int().min(1),
    // Kept on the proposal to read; events carry no text.
    reason: z.string().trim().max(300).optional(),
  }),
  assistant: askReject,
  async apply(tx, ctx, input, { ownerId }) {
    return rejectProposal(tx, ctx, input, ownerId);
  },
});

export const financeApproveProposal = financeCommand({
  name: 'finance_approve_proposal',
  schema: z.object({
    proposalId: FinanceProposalId,
    expectedVersion: z.number().int().min(1),
    idempotencyKey: IdempotencyKey,
    decisionRef: z.string().max(80).nullable().optional(),
    bookAll: z.strictObject({ pressId: BookAllPressId }).optional(),
    /** The approving app's session minor (absent for the assistant or tests). */
    protocolMinor: z.number().int().min(0).optional(),
  }),
  assistant: askPost,
  async apply(tx, ctx, input, { ownerId }) {
    // Posted on the owner's card: the entry's trail names that yes.
    const decisionRef = input.decisionRef ?? ctx.approvalId ?? null;
    // Fuel paid with own money: its VAT goes out together with the payment, never before it is approved.
    await fuelVatOnApproval(tx, ctx, input, ownerId);
    const out = await approveAndPost(tx, ctx, { ...input, decisionRef }, ownerId);
    if (!out.replay) {
      await afterPosting(tx, ctx, out.proposal, ownerId);
      // A booked invoice's credit notes Whombat drafted at another rate are drafted again at the booked one.
      await redraftLinkedCredits(tx, ctx, out.proposal.dossierId, ownerId);
      emitItemsBooked(ctx, out.proposal);
      // A line booked is done: a receipt added to it lets it go, so its reversal leaves the line free.
      if (out.proposal.bankLineId)
        await endLineHold(tx, ctx, out.proposal.bankLineId, ownerId, out.proposal.adminId);
      if (out.proposal.bankLineId) {
        await settledQuestions(ctx, ownerId, () =>
          settleBankLineQuestions(tx, ctx, out.proposal.bankLineId as string, 'booked'),
        );
      }
      // Posting a bank line or an open-item line can change waiting-line or overdue-sales Inbox reminders.
      if (out.proposal.bankLineId || out.proposal.lines.some((l) => l.itemRef !== null)) {
        publishHomeChanged(ctx, [ownerId], ['needsYou']);
      }
    }
    return out;
  },
});

export const financeReverseEntry = financeCommand({
  name: 'finance_reverse_entry',
  schema: z.object({
    entryId: FinanceEntryId,
    entryDate: FinanceDate,
    reason: z.string().trim().min(1).max(300),
    idempotencyKey: IdempotencyKey,
  }),
  assistant: askReverse,
  async apply(tx, ctx, input, { ownerId }) {
    const [entry] = await tx
      .select({ adminId: financeEntries.adminId })
      .from(financeEntries)
      .where(and(eq(financeEntries.id, input.entryId), eq(financeEntries.burrowId, ctx.burrow.id)));
    if (!entry) throw notFound('Entry');
    const out = await reverseEntry(tx, ctx, { ...input, administrationId: entry.adminId }, ownerId);
    if (!out.replay) {
      const freed = await afterReversal(tx, ctx, out.reversedEntryId, ownerId);
      if (freed.length > 0) publishFinanceChanged(ctx, ownerId, entry.adminId, freed);
      const touchesItems =
        freed.includes('questions') ||
        freed.includes('bank') ||
        (
          await tx
            .select({ id: financeLines.id })
            .from(financeLines)
            .where(and(eq(financeLines.entryId, out.reversedEntryId), isNotNull(financeLines.itemRef)))
            .limit(1)
        ).length > 0;
      if (touchesItems) publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return out;
  },
});

/**
 * The owner's VAT code for a posted line: the entry is reversed and a corrected copy posted on its own day
 * (`ledger/correct.ts`). Only the owner: it undoes a booking as a reversal does, and no tool of the assistant asks it.
 */
export const financeSetEntryVat = financeCommand({
  name: 'finance_set_entry_vat',
  schema: z.object({
    entryId: FinanceEntryId,
    lineId: FinanceLineId,
    vatCode: VatCode.exclude(['review']),
    idempotencyKey: IdempotencyKey,
    reason: z.string().trim().min(1).max(300),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    return setEntryVat(tx, ctx, input, ownerId);
  },
});

/** Settles questions and tells the owner's apps and Inbox about the administrations whose questions closed. */
async function settledQuestions(
  ctx: ApplyContext,
  ownerId: string,
  settle: () => Promise<string[]>,
): Promise<void> {
  const admins = await settle();
  for (const admin of admins) publishFinanceChanged(ctx, ownerId, admin, ['questions', 'bank', 'proposals']);
  if (admins.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
}

/** What the owner does with a bank line: set it aside, bring it back, or ask for a draft. */
export const financeBankAct = financeCommand({
  name: 'finance_bank_act',
  schema: z.object({ bankLineId: FinanceBankLineId, act: FinanceBankActBody }),
  // Asking for a draft needs no card; setting a line aside or bringing it back does.
  assistant: askBankLine,
  async apply(tx, ctx, input, { ownerId }): Promise<{ line: BankLineRow; proposal: ProposalRow | null }> {
    const [line] = await tx
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, ctx.burrow.id)))
      .for('update');
    if (!line) throw notFound('Bank line');
    if (line.status === 'booked') throw conflict('That bank line is booked already.');
    const action = input.act.action;
    let proposal: ProposalRow | null = null;
    if (action === 'propose') {
      if (line.status === 'ignored') throw conflict('Bring the line back before booking it.');
      if (input.act.expectedDraft !== undefined) {
        const [current] = await tx
          .select()
          .from(financeProposals)
          .where(
            and(
              eq(financeProposals.bankLineId, line.id),
              inArray(financeProposals.status, ['draft', 'approved']),
            ),
          );
        const expected = input.act.expectedDraft;
        const matches =
          expected === null
            ? !current
            : current !== undefined && current.id === expected.id && current.version === expected.version;
        if (!matches) {
          throw staleError({
            line: toFinanceBankLine(line),
            proposal: current ? ((await withProblems(tx, [current]))[0] ?? null) : null,
          } as unknown as JsonObject);
        }
      }
      const bounds = (await postingBounds(tx, [line.adminId])).get(line.adminId);
      const blocked = bounds ? dayBlockedReason(line.bookingDate, bounds) : null;
      if (blocked === 'before_start') {
        throw financeError('proposal_problems', 'Before this business’s first day.', {
          reason: 'before_start',
          problems: ['before_start'],
        });
      }
      if (blocked === 'closed_period') {
        throw financeError('closed_period', 'Month closed.', {
          reason: 'closed_period',
          problems: ['closed_period'],
        });
      }
      const out = await proposeForBankLine(tx, ctx, line, madeByOf(ctx), input.act.fxRate ?? null);
      if ('missing' in out)
        throw financeError('proposal_problems', 'Whombat can’t make a booking from this line by itself.', {
          problems: [],
          missing: out.missing,
        });
      proposal = out.proposal;
      // *Make a booking* pairs the line with what the owner asked for: a receipt added to it lets it go.
      await endLineHold(tx, ctx, line.id, ownerId, line.adminId);
    } else if (action === 'ignore') {
      if (line.status !== 'ignored') {
        // A line set aside keeps no draft: it isn't going to be booked.
        await tx
          .update(financeProposals)
          .set({ status: 'rejected', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
          .where(and(eq(financeProposals.bankLineId, line.id), eq(financeProposals.status, 'draft')));
        await tx
          .update(financeBankLines)
          .set({ status: 'ignored', proposalId: null, ignoredAt: ctx.now, updatedAt: ctx.now })
          .where(eq(financeBankLines.id, line.id));
        // A receipt added to the line lets it go: brought back, the line takes a new receipt.
        await endLineHold(tx, ctx, line.id, ownerId, line.adminId);
        await settledQuestions(ctx, ownerId, () => settleBankLineQuestions(tx, ctx, line.id, 'ignored'));
      }
    } else if (line.status === 'ignored') {
      await tx
        .update(financeBankLines)
        .set({ status: 'new', ignoredAt: null, waitingSince: ctx.now, updatedAt: ctx.now })
        .where(eq(financeBankLines.id, line.id));
    }
    const [now] = await tx.select().from(financeBankLines).where(eq(financeBankLines.id, line.id));
    if (!now) throw notFound('Bank line');
    if (now.status !== line.status || proposal) {
      await ctx.emit({
        type: proposal ? 'finance.proposal_saved' : 'finance.bank_line_changed',
        kind: 'System',
        text: null,
        where: null,
        payload: proposal
          ? {
              administrationId: line.adminId,
              proposalId: proposal.id,
              version: proposal.version,
              kind: proposal.kind,
              madeBy: proposal.madeBy,
              lineCount: proposal.lines.length,
              bankLineId: line.id,
            }
          : { administrationId: line.adminId, bankLineId: line.id, action },
      });
      publishFinanceChanged(ctx, ownerId, line.adminId, ['bank', 'proposals']);
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { line: now, proposal };
  },
});

/**
 * Pays an open item from an eligible bank line in one tap (`booking/pays-item.ts`). Only the owner: no assistant
 * form is offered, and an agent calling it is refused (`owner_only`).
 */
export const financeBankPayItem = financeCommand({
  name: 'finance_bank_pay_item',
  schema: FinanceBankPayItemBody.extend({ bankLineId: FinanceBankLineId }),
  async apply(tx, ctx, input, { ownerId }) {
    return payBankLineItem(tx, ctx, input, ownerId);
  },
});

/**
 * Quick answers on a bank line (owner only, no assistant form; release B starts with `own_transfer`, C1 extends it):
 * makes a balanced draft with VAT code `none` and `origin: { kind: 'answer', answer }`, checking `expectedDraft` under
 * the bank line's write lock and superseding an unedited `fallback` placeholder in the same transaction.
 */
export const financeBankAnswer = financeCommand({
  name: 'finance_bank_answer',
  schema: z.object({ bankLineId: FinanceBankLineId, body: FinanceBankAnswerBody }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ line: BankLineRow; proposal: ProposalRow }> {
    return applyBankLineAnswer(tx, ctx, input, ownerId);
  },
});

export const FINANCE_BOOKING_COMMANDS = [
  financeCreateProposal,
  financeUpdateProposal,
  financeRejectProposal,
  financeApproveProposal,
  financeReverseEntry,
  financeSetEntryVat,
  financeBankAct,
  financeBankPayItem,
  financeBankAnswer,
  financeDraftDossiers,
  financeMatchBankLines,
  financeRedraftForVatSchemes,
];
