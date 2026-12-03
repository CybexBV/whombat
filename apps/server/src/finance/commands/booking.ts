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
import { normalizeIban, proposalLine } from '@whombat/core/finance';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeEntries,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { askBankLine, askPost, askReject, askReverse } from '../assistant/cards';
import { toFinanceBankLine } from '../bank/views';
import { uniqueOpenRoleAccount } from '../booking/answers';
import {
  type BankLineRow,
  financeMatchBankLines,
  proposeForBankLine,
  settleBankLineQuestions,
} from '../booking/bank-lines';
import { financeDraftDossiers } from '../booking/dossiers';
import { isUnedited, storeDraftProposal } from '../booking/drafts';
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
import { approveAndPost, reverseEntry } from '../ledger/approve';
import { setEntryVat } from '../ledger/correct';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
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
  }),
  assistant: askPost,
  async apply(tx, ctx, input, { ownerId }) {
    // Posted on the owner's card: the entry's trail names that yes.
    const decisionRef = input.decisionRef ?? ctx.approvalId ?? null;
    const out = await approveAndPost(tx, ctx, { ...input, decisionRef }, ownerId);
    if (!out.replay) {
      await afterPosting(tx, ctx, out.proposal);
      if (out.proposal.bankLineId)
        await settledQuestions(ctx, ownerId, () =>
          settleBankLineQuestions(tx, ctx, out.proposal.bankLineId as string, 'booked'),
        );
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
      const freed = await afterReversal(tx, ctx, out.reversedEntryId);
      if (freed.length > 0) publishFinanceChanged(ctx, ownerId, entry.adminId, freed);
      if (freed.includes('questions')) publishHomeChanged(ctx, [ownerId], ['needsYou']);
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
  for (const admin of admins) publishFinanceChanged(ctx, ownerId, admin, ['questions']);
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
        await settledQuestions(ctx, ownerId, () => settleBankLineQuestions(tx, ctx, line.id, 'ignored'));
      }
    } else if (line.status === 'ignored') {
      await tx
        .update(financeBankLines)
        .set({ status: 'new', ignoredAt: null, updatedAt: ctx.now })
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
    const [line] = await tx
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, ctx.burrow.id)))
      .for('update');
    if (!line) throw notFound('Bank line');
    if (line.status === 'booked') throw conflict('That bank line is booked already.');
    if (line.status === 'ignored') throw conflict('Bring the line back before answering it.');

    const [current] = await tx
      .select()
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.bankLineId, line.id),
          inArray(financeProposals.status, ['draft', 'approved']),
        ),
      );
    const expected = input.body.expectedDraft;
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
    if (current && !(isUnedited(current) && current.origin?.kind === 'fallback')) {
      throw conflict('This bank line already has a booking draft.');
    }

    const [openQuestion] = await tx
      .select({ id: financeQuestions.id })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.bankLineId, line.id), eq(financeQuestions.status, 'open')))
      .limit(1);
    if (openQuestion) throw conflict('Answer the open question on this bank line first.');

    const [[admin], [bankAccount]] = await Promise.all([
      tx.select().from(financeAdministrations).where(eq(financeAdministrations.id, line.adminId)),
      tx
        .select({
          id: financeBankAccounts.id,
          iban: financeBankAccounts.iban,
          accountCode: financeAccounts.code,
        })
        .from(financeBankAccounts)
        .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
        .where(eq(financeBankAccounts.id, line.bankAccountId)),
    ]);
    if (!admin) throw notFound('Administration');
    if (!bankAccount) throw notFound('Bank account');
    if (line.currency !== admin.baseCurrency) {
      throw badRequest('Quick answers are only for bank lines in this business’s currency.');
    }
    if (line.amount === 0) throw badRequest('A zero bank line has nothing to book.');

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

    // Release B supports `own_transfer`; C1 extends the discriminated union here.
    const counterpartyIban = normalizeIban(line.counterpartyIban);
    if (counterpartyIban) {
      const [otherBiz] = await tx
        .select({ adminId: financeBankAccounts.adminId })
        .from(financeBankAccounts)
        .where(
          and(
            eq(financeBankAccounts.burrowId, ctx.burrow.id),
            ne(financeBankAccounts.adminId, line.adminId),
            eq(financeBankAccounts.iban, counterpartyIban),
          ),
        )
        .limit(1);
      if (otherBiz) {
        throw financeError('in_use', 'That bank account belongs to another business on this Whombat.', {
          reason: 'other_business_account',
          bankLineId: line.id,
        });
      }
    }

    const chart = await tx.select().from(financeAccounts).where(eq(financeAccounts.adminId, line.adminId));
    const transit = uniqueOpenRoleAccount(chart, 'transit', line.bookingDate);
    if (!transit) {
      throw financeError('proposal_problems', 'Set the transit role on one open account first.', {
        reason: 'missing_transit_role',
        role: 'transit',
        problems: [],
      });
    }

    const rawDesc = [line.counterpartyName?.trim(), line.description.trim()].filter(Boolean).join(' · ');
    const description = rawDesc.slice(0, 200);
    const lines = [
      proposalLine(bankAccount.accountCode, line.amount, {
        description,
        vatCode: 'none',
        bankLineId: line.id,
      }),
      proposalLine(transit.code, -line.amount, {
        description,
        vatCode: 'none',
      }),
    ];

    const proposal = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: line.adminId,
        kind: 'bank',
        entryDate: line.bookingDate,
        description,
        lines,
        madeBy: 'person',
        origin: { kind: 'answer', answer: input.body.answer },
        linesBy: 'rule',
        bankLineId: line.id,
      },
      ctx.now,
    );
    const [updatedLine] = await tx
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: proposal.id, updatedAt: ctx.now })
      .where(eq(financeBankLines.id, line.id))
      .returning();
    if (!updatedLine) throw notFound('Bank line');

    await ctx.emit({
      type: 'finance.proposal_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: line.adminId,
        proposalId: proposal.id,
        version: proposal.version,
        kind: proposal.kind,
        madeBy: proposal.madeBy,
        lineCount: proposal.lines.length,
        bankLineId: line.id,
      },
    });
    publishFinanceChanged(ctx, ownerId, line.adminId, ['bank', 'proposals']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { line: updatedLine, proposal };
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
];
