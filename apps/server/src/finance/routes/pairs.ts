/**
 * The route of the double check on costs' answer (`finance.purchasePair`): the owner's, from session minor 51.
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financePurchasePair } from '../booking/pairs-command';
import { proposalView } from '../booking/proposals';
import { inSnapshot } from '../ledger/snapshot';
import { financeRoute } from '../module';

const F = api.finance;

export const financePairRoutes: RouteDef[] = [
  financeRoute(F.purchasePair, async (ctx) => {
    const out = await commitAs(ctx, financePurchasePair, ctx.body);
    return {
      payment: out.payment
        ? await inSnapshot(ctx.services.db, (snap) =>
            proposalView(snap, out.payment as NonNullable<typeof out.payment>, ctx.protocolMinor),
          )
        : null,
      reversalEntryId: out.reversalEntryId,
      ...(out.paymentWaits ? { paymentWaits: true } : {}),
      ...(out.paymentWhenBooked ? { paymentWhenBooked: true } : {}),
    };
  }),
];
