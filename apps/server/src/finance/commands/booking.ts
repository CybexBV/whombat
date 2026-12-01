/**
 * Booking commands (docs/architecture/finance.md): approving a proposal posts it, and a posted entry is undone only by
 * a reversal, both through the ledger port (`ledger/approve.ts`). Making, changing and rejecting proposals are a later
 * part's, added here.
 */
import { FinanceDate, FinanceEntryId, FinanceProposalId, IdempotencyKey } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { financeEntries } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { approveAndPost, reverseEntry } from '../ledger/approve';
import { financeCommand } from '../module';

export const financeApproveProposal = financeCommand({
  name: 'finance_approve_proposal',
  schema: z.object({
    proposalId: FinanceProposalId,
    expectedVersion: z.number().int().min(1),
    idempotencyKey: IdempotencyKey,
    decisionRef: z.string().max(80).nullable().optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    return approveAndPost(tx, ctx, input, ownerId);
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
  async apply(tx, ctx, input, { ownerId }) {
    const [entry] = await tx
      .select({ adminId: financeEntries.adminId })
      .from(financeEntries)
      .where(and(eq(financeEntries.id, input.entryId), eq(financeEntries.burrowId, ctx.burrow.id)));
    if (!entry) throw notFound('Entry');
    return reverseEntry(tx, ctx, { ...input, administrationId: entry.adminId }, ownerId);
  },
});

export const FINANCE_BOOKING_COMMANDS = [financeApproveProposal, financeReverseEntry];
