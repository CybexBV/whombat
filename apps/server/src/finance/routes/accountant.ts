/**
 * The accountant's documents (docs/architecture/finance.md, “The accountant's documents”): a business's documents
 * from its accountant with what Finance found, the files waiting for a business, one file, the owner's answers about a
 * file and presses on findings, and a ZIP under review. Owner only (`financeRoute`); the reads are in
 * `../accountant/reads.ts`, the changes in `../accountant/`.
 */
import { api } from '@whombat/core';
import { FINANCE_ACCOUNTANT_MINOR } from '@whombat/protocol/session';
import { ApiError, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeAccountantBatchDecide } from '../accountant/batches';
import { financeAccountantFileAct, financeAccountantFindingAct } from '../accountant/commands';
import { isDividendBankFindingKey, readsAccountantDividendFindings } from '../accountant/findings';
import { accountantBatchView, accountantFileView, accountantHeld, accountantList } from '../accountant/reads';
import { dayIn } from '../dates';
import { financeRoute } from '../module';

const F = api.finance;

/**
 * An app from before the accountant's documents reads none of these: it couldn't show what it asked for. The assistant
 * and internal calls name no minor and pass.
 */
function fromAccountantMinor(protocolMinor: number | undefined): void {
  if (protocolMinor !== undefined && protocolMinor < FINANCE_ACCOUNTANT_MINOR)
    throw new ApiError('unavailable', 'Update the Whombat app, then try again.');
}

export const financeAccountantRoutes: RouteDef[] = [
  financeRoute(F.accountant, async ({ access, services, query, protocolMinor }) => {
    fromAccountantMinor(protocolMinor);
    const today = dayIn(services.clock(), access.burrow.timeZone);
    return accountantList(services.db, access.burrow.id, query, today, protocolMinor);
  }),

  financeRoute(F.accountantHeld, async ({ access, services, query, protocolMinor }) => {
    fromAccountantMinor(protocolMinor);
    return accountantHeld(services.db, access.burrow.id, query.limit);
  }),

  financeRoute(F.accountantFile, async ({ access, services, params, protocolMinor }) => {
    fromAccountantMinor(protocolMinor);
    const today = dayIn(services.clock(), access.burrow.timeZone);
    return accountantFileView(services.db, access.burrow.id, params.fileId, today, protocolMinor);
  }),

  financeRoute(F.accountantFileAct, async (ctx) => {
    fromAccountantMinor(ctx.protocolMinor);
    return commitAs(ctx, financeAccountantFileAct, { fileId: ctx.params.fileId, body: ctx.body });
  }),

  financeRoute(F.accountantFindingAct, async (ctx) => {
    fromAccountantMinor(ctx.protocolMinor);
    if (!readsAccountantDividendFindings(ctx.protocolMinor) && isDividendBankFindingKey(ctx.body.key))
      throw notFound('Finding');
    return commitAs(ctx, financeAccountantFindingAct, ctx.body);
  }),

  financeRoute(F.accountantBatch, async ({ access, services, params, protocolMinor }) => {
    fromAccountantMinor(protocolMinor);
    return { batch: await accountantBatchView(services.db, access.burrow.id, params.batchId) };
  }),

  financeRoute(F.accountantBatchDecide, async (ctx) => {
    fromAccountantMinor(ctx.protocolMinor);
    return {
      batch: await commitAs(ctx, financeAccountantBatchDecide, {
        batchId: ctx.params.batchId,
        body: ctx.body,
      }),
    };
  }),
];
