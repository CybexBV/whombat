/**
 * The routes of receipts with their payment and own money: typing a receipt (`finance.receiptType`) and answering how
 * an open receipt or invoice was paid (`finance.itemAnswer`), both the owner's from session minor 62; many receipts at
 * once (`finance.itemAnswers`) from session minor 108.
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { proposalView } from '../booking/proposals';
import { readIntoDossier } from '../documents/process';
import { dossierForMinor, toFinanceDossier } from '../documents/views';
import { inSnapshot } from '../ledger/snapshot';
import { financeRoute } from '../module';
import { financeItemAnswer, financeItemAnswers } from './items';
import { financeReceiptType, unreadPdf } from './type';

const F = api.finance;

export const financeReceiptRoutes: RouteDef[] = [
  financeRoute(F.receiptType, async (ctx) => {
    // A PDF added and typed at once is read first: what it says of its shop (a VAT number, an address) decides its VAT
    // with what the owner typed. Reading happens outside the command; one already read or in a dossier is left alone.
    const { documentId } = ctx.body;
    const burrowId = ctx.access.burrow.id;
    if (documentId && (await unreadPdf(ctx.services.db, burrowId, documentId)))
      await readIntoDossier(ctx.services, burrowId, documentId);
    const out = await commitAs(ctx, financeReceiptType, ctx.body);
    return inSnapshot(ctx.services.db, async (snap) => {
      const [dossier, proposal, payment] = await Promise.all([
        toFinanceDossier(snap, out.dossier),
        out.proposal ? proposalView(snap, out.proposal, ctx.protocolMinor) : null,
        out.payment ? proposalView(snap, out.payment, ctx.protocolMinor) : null,
      ]);
      return { dossier: dossierForMinor(dossier, ctx.protocolMinor), proposal, payment };
    });
  }),

  financeRoute(F.itemAnswer, async (ctx) => {
    const out = await commitAs(ctx, financeItemAnswer, ctx.body);
    return {
      proposal: out.proposal
        ? await inSnapshot(ctx.services.db, (snap) =>
            proposalView(snap, out.proposal as NonNullable<typeof out.proposal>, ctx.protocolMinor),
          )
        : null,
    };
  }),

  financeRoute(F.itemAnswers, (ctx) => commitAs(ctx, financeItemAnswers, ctx.body)),
];
