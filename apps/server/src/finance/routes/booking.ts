/**
 * Finance's booking routes (docs/architecture/finance.md): proposals (list, read with what keeps each from being
 * approved, make, change, approve, reject) and the journal (list, read with its trail, reverse, a line's VAT code). Owner only
 * (`financeRoute`); every change goes through a command (`../commands/booking`).
 */
import { type AnyEndpoint, api, type JsonObject } from '@whombat/core';
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { financeProposals } from '../../db/schema/index';
import { tServer } from '../../i18n/catalog';
import { burrowLocale } from '../../i18n/locale';
import { ApiError, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { HandlerContext, RouteDef } from '../../routes/define';
import { countEntries, entryWithTrail, listEntries } from '../booking/entries';
import { olderPairRefusal } from '../booking/pairs';
import { listProposals, proposalView } from '../booking/proposals';
import {
  financeSupplierChoice,
  financeSupplierChoices,
  supplierCardForMinor,
} from '../booking/supplier-choice';
import {
  financeApproveProposal,
  financeCreateProposal,
  financeRejectProposal,
  financeReverseEntry,
  financeSetEntryVat,
  financeUpdateProposal,
} from '../commands/booking';
import { inSnapshot } from '../ledger/snapshot';
import { financeRoute, staleError } from '../module';
import { countProposals } from '../reads';
import { loadEntries, readsFinanceRematch, toFinanceProposal } from '../views';

const F = api.finance;

/**
 * A change to a proposal refused as stale answers with the proposal as it is now, as the caller's session reads it:
 * an app older than a field or a note never gets it in the conflict either.
 */
async function forSession<T>(
  ctx: Pick<HandlerContext<AnyEndpoint>, 'services' | 'access' | 'protocolMinor'>,
  proposalId: string,
  change: () => Promise<T>,
): Promise<T> {
  try {
    return await change();
  } catch (err) {
    const details =
      err instanceof ApiError ? (err.extra.details as { code?: unknown } | undefined) : undefined;
    if (details?.code !== 'stale') throw err;
    const [row] = await ctx.services.db
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.id, proposalId), eq(financeProposals.burrowId, ctx.access.burrow.id)));
    if (!row) throw err;
    throw staleError((await proposalView(ctx.services.db, row, ctx.protocolMinor)) as unknown as JsonObject);
  }
}

export const financeBookingRoutes: RouteDef[] = [
  financeRoute(F.proposalsList, async ({ access, services, query, protocolMinor }) =>
    inSnapshot(services.db, async (snap) => {
      const [list, total] = await Promise.all([
        listProposals(snap, access.burrow.id, query, protocolMinor),
        // The first page says how many there are in all, so a screen never counts only what it has read.
        query.cursor ? undefined : countProposals(snap, access.burrow.id, query),
      ]);
      return total === undefined ? list : { ...list, total };
    }),
  ),

  financeRoute(F.proposalsGet, async ({ access, services, params, protocolMinor }) =>
    inSnapshot(services.db, async (snap) => {
      const [row] = await snap
        .select()
        .from(financeProposals)
        .where(
          and(eq(financeProposals.id, params.proposalId), eq(financeProposals.burrowId, access.burrow.id)),
        );
      if (!row) throw notFound('Proposal');
      return { proposal: await proposalView(snap, row, protocolMinor) };
    }),
  ),

  financeRoute(F.proposalsCreate, async (ctx) => {
    const row = await commitAs(ctx, financeCreateProposal, ctx.body);
    return { proposal: await proposalView(ctx.services.db, row, ctx.protocolMinor) };
  }),

  financeRoute(F.proposalsUpdate, async (ctx) => {
    const row = await forSession(ctx, ctx.params.proposalId, () =>
      commitAs(ctx, financeUpdateProposal, {
        ...ctx.body,
        proposalId: ctx.params.proposalId,
      }),
    );
    return { proposal: await proposalView(ctx.services.db, row, ctx.protocolMinor) };
  }),

  financeRoute(F.proposalsApprove, async (ctx) => {
    const out = await forSession(ctx, ctx.params.proposalId, () =>
      commitAs(ctx, financeApproveProposal, {
        proposalId: ctx.params.proposalId,
        expectedVersion: ctx.body.expectedVersion,
        idempotencyKey: ctx.body.idempotencyKey,
        ...(ctx.body.bookAll ? { bookAll: ctx.body.bookAll } : {}),
        ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
      }).catch(async (error: unknown) => {
        // An app below the double check's minor can't answer the hold: it gets a refusal it knows, and the hold stays.
        const code =
          error instanceof ApiError ? (error.extra.details as { code?: unknown } | undefined)?.code : null;
        if (code !== 'same_purchase' || readsFinanceRematch(ctx.protocolMinor)) throw error;
        throw await olderPairRefusal(ctx.services.db, ctx.params.proposalId, ctx.protocolMinor);
      }),
    );
    const [entry] = await loadEntries(ctx.services.db, [out.entryId]);
    if (!entry) throw notFound('Entry');
    // A posted proposal has nothing left in its way.
    return { proposal: toFinanceProposal(out.proposal, [], ctx.protocolMinor), entry };
  }),

  financeRoute(F.proposalsReject, async (ctx) => {
    const row = await forSession(ctx, ctx.params.proposalId, () =>
      commitAs(ctx, financeRejectProposal, {
        ...ctx.body,
        proposalId: ctx.params.proposalId,
      }),
    );
    return { proposal: await proposalView(ctx.services.db, row, ctx.protocolMinor) };
  }),

  financeRoute(F.entriesList, async ({ access, services, query }) => {
    const list = await listEntries(services.db, access.burrow.id, query);
    return query.cursor ? list : { ...list, total: await countEntries(services.db, access.burrow.id, query) };
  }),

  financeRoute(F.entriesGet, async ({ access, services, params, protocolMinor }) =>
    entryWithTrail(services.db, access.burrow.id, params.entryId, protocolMinor),
  ),

  financeRoute(F.entriesReverse, async (ctx) => {
    const out = await commitAs(ctx, financeReverseEntry, { entryId: ctx.params.entryId, ...ctx.body });
    const [entry, reversal] = await loadEntries(ctx.services.db, [out.reversedEntryId, out.entryId]);
    if (!entry || !reversal) throw notFound('Entry');
    return { entry, reversal };
  }),

  // One plain choice for a supplier's waiting invoices in a business (session minor 90): owner only.
  financeRoute(F.supplierChoice, async (ctx) => {
    const out = await commitAs(ctx, financeSupplierChoice, {
      counterpartyId: ctx.params.counterpartyId,
      body: ctx.body,
    });
    const minor = ctx.protocolMinor;
    const newer = minor === undefined || minor >= FINANCE_DOCUMENT_GUESSES_MINOR;
    return {
      redrafted: out.redrafted,
      ready: out.ready,
      ...(newer && out.privateCount > 0 ? { private: out.privateCount } : {}),
      card: out.card ? supplierCardForMinor(out.card, minor) : null,
    };
  }),

  // Many supplier cards' choices at once, *Use all suggestions* (session minor 108): owner only.
  financeRoute(F.supplierChoices, (ctx) => commitAs(ctx, financeSupplierChoices, ctx.body)),

  financeRoute(F.entriesSetVat, async (ctx) => {
    const out = await commitAs(ctx, financeSetEntryVat, {
      entryId: ctx.params.entryId,
      ...ctx.body,
      // The reversal says why in the box's own language, as the owner would have written it.
      reason: tServer(await burrowLocale(ctx.services), 'finance.entry.vatChanged'),
    });
    const [entry, reversal, correction] = await loadEntries(ctx.services.db, [
      out.entryId,
      out.reversalId,
      out.correctionId,
    ]);
    if (!entry || !reversal || !correction) throw notFound('Entry');
    return { entry, reversal, correction };
  }),
];
