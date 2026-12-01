/**
 * Finance's booking routes (docs/architecture/finance.md): approving a proposal posts it, and a posted entry is undone
 * by a reversal, both through the ledger port. Listing, reading, making, changing and rejecting proposals and reading
 * the journal are a later part's: they answer `not_built` until then.
 */
import { api } from '@whombat/core';
import { notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeApproveProposal, financeReverseEntry } from '../commands/booking';
import { financeNotBuilt, financeRoute } from '../module';
import { loadEntries, toFinanceProposal } from '../views';

const F = api.finance;

export const financeBookingRoutes: RouteDef[] = [
  financeNotBuilt(F.proposalsList),
  financeNotBuilt(F.proposalsGet),
  financeNotBuilt(F.proposalsCreate),
  financeNotBuilt(F.proposalsUpdate),

  financeRoute(F.proposalsApprove, async (ctx) => {
    const out = await commitAs(ctx, financeApproveProposal, {
      proposalId: ctx.params.proposalId,
      expectedVersion: ctx.body.expectedVersion,
      idempotencyKey: ctx.body.idempotencyKey,
    });
    const [entry] = await loadEntries(ctx.services.db, [out.entryId]);
    if (!entry) throw notFound('Entry');
    // A posted proposal has nothing left in its way.
    return { proposal: toFinanceProposal(out.proposal, []), entry };
  }),

  financeNotBuilt(F.proposalsReject),
  financeNotBuilt(F.entriesList),
  financeNotBuilt(F.entriesGet),

  financeRoute(F.entriesReverse, async (ctx) => {
    const out = await commitAs(ctx, financeReverseEntry, { entryId: ctx.params.entryId, ...ctx.body });
    const [entry, reversal] = await loadEntries(ctx.services.db, [out.reversedEntryId, out.entryId]);
    if (!entry || !reversal) throw notFound('Entry');
    return { entry, reversal };
  }),
];
