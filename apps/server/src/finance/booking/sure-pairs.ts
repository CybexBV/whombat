/**
 * What Whombat pairs by itself (docs/architecture/finance.md, “A payment and the one invoice it pays”): a waiting
 * payment and a booked invoice's open amount (or a booked receipt's the owner said the business's card paid) that To
 * do would book in one press, because they fit each other and nothing else (`todo-pairs.ts`: the exact amount in the
 * books' currency, the same party, within the pair's days, on a day the books take, nothing else holding the payment),
 * are booked without the press: the payment is drafted and booked as the tap books it (`bookItemPayment`), its draft
 * saying Whombat paired it (`pairedBy`, made by `rule`). An invoice not booked yet still waits for its own booking.
 *
 * It runs where the owner's rules run, before them (`finance_match_bank_lines`, after a statement import or the bank
 * link stored payments), after a document is booked (the `itemsBooked` listener, for that document's items), and in
 * matching's hourly catch-up, which also runs at the server's start (`bookSureEverywhere`), so the payments and
 * invoices that waited on a box before this release pair too, and so does a pair that became sure later. Wherever it
 * runs over waiting payments, the tax payments whose answer is certain are booked right after it (`sure-taxes.ts`), in
 * the same step: pairs first, then tax answers, then the owner's rules.
 *
 * A payment that had a booking before (one the owner took back with *Undo*, a draft they rejected) is the owner's: it
 * never pairs by itself again, and To do still offers it in one press. Each pair is booked in a savepoint, so one a
 * check refuses stays in To do and the others go on.
 */
import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankLines, financeModule } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { readTodoPairs } from '../todo-pairs';
import { bookItemPayment } from './book-pair';
import { answeredBefore } from './payment-facts';
import { bookSureTaxes } from './sure-taxes';

/** Which pairs to book: the payments matching just looked at, or the items a document just booked; else every one. */
export interface SurePairScope {
  lineIds?: readonly string[];
  items?: { adminId: string; itemRefs: readonly string[] };
}

/** Books every sure pair in `scope` (see the header), in the caller's transaction. Returns the payments booked. */
export async function bookSurePairs(
  tx: Tx,
  ctx: ApplyContext,
  scope: SurePairScope,
  ownerId: string,
): Promise<string[]> {
  if (scope.lineIds?.length === 0 || scope.items?.itemRefs.length === 0) return [];
  const read = await readTodoPairs(tx, ctx.burrow.id);
  if (!read) return [];
  const lines = scope.lineIds ? new Set(scope.lineIds) : null;
  const itemRefs = scope.items ? new Set(scope.items.itemRefs) : null;
  // Oldest payment first, as To do lists them.
  const picks = read.lines.flatMap((line) => {
    const pair = read.pairs.ofLine.get(line.id);
    // Only an invoice booked already: one that isn't waits for its own booking's checks.
    if (pair?.kind !== 'item' || pair.administrationId !== line.adminId) return [];
    if (lines && !lines.has(line.id)) return [];
    if (scope.items && (pair.administrationId !== scope.items.adminId || !itemRefs?.has(pair.itemRef)))
      return [];
    return [{ line, pair }];
  });
  if (picks.length === 0) return [];
  const owners = await answeredBefore(
    tx,
    picks.map((p) => p.line.id),
  );
  const booked: string[] = [];
  const admins = new Set<string>();
  for (const { line, pair } of picks) {
    if (owners.has(line.id)) continue;
    try {
      await ctx.attempt(() =>
        bookItemPayment(
          tx,
          ctx,
          line,
          { itemRef: pair.itemRef, side: pair.side, dossierId: pair.dossierId },
          { key: (proposalId) => `pair_${proposalId}`, pairedBy: 'whombat' },
          ownerId,
        ),
      );
    } catch (error) {
      // A check that refuses leaves the pair in To do, for one press.
      if (error instanceof ApiError) continue;
      throw error;
    }
    booked.push(line.id);
    admins.add(line.adminId);
  }
  for (const adminId of admins)
    publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals', 'entries']);
  if (booked.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return booked;
}

/** Books the sure pairs of the items a document booked. Signed by Finance's signer. */
export const financePairSure = financeCommand({
  name: 'finance_pair_sure',
  schema: z.object({
    items: z.object({
      adminId: z.string().min(1).max(64),
      itemRefs: z.array(z.string().min(1).max(140)).min(1).max(50),
    }),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const booked = await bookSurePairs(tx, ctx, { items: input.items }, ownerId);
    return { booked };
  },
});

/**
 * Books everything a box's waiting payments are sure of, in one step: the sure pairs, then the tax payments whose answer
 * is certain (`sure-taxes.ts`). Signed by Finance's signer.
 */
export const financeBookSure = financeCommand({
  name: 'finance_book_sure',
  schema: z.object({}),
  async apply(tx, ctx, _input, { ownerId }) {
    const paired = await bookSurePairs(tx, ctx, {}, ownerId);
    const taxes = await bookSureTaxes(tx, ctx, {}, ownerId);
    return { booked: [...paired, ...taxes] };
  },
});

/** The `itemsBooked` part: the payments that came before the document and surely pay what it booked. */
export async function pairBookedItems(
  services: Services,
  event: { burrowId: string; adminId: string; itemRefs: string[] },
): Promise<number> {
  const itemRefs = event.itemRefs.slice(0, 50);
  if (itemRefs.length === 0) return 0;
  const signer = await financeSigner(services, event.burrowId);
  const out = await services.pipeline.commit(
    financePairSure,
    { items: { adminId: event.adminId, itemRefs } },
    { burrowId: event.burrowId, actorId: signer },
  );
  return out.status === 'ok' ? out.result.booked.length : 0;
}

/**
 * Matching's hourly catch-up (and the server's start): every box with Finance on and a payment waiting books its sure
 * pairs and its certain tax payments, so what waited before this release, or became sure since, books without anyone
 * pressing anything.
 */
export async function bookSureEverywhere(services: Services, burrowId?: string): Promise<number> {
  const l = financeBankLines;
  const boxes = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(
      and(
        eq(financeModule.enabled, true),
        ...(burrowId ? [eq(financeModule.burrowId, burrowId)] : []),
        exists(
          services.db
            .select({ one: sql`1` })
            .from(l)
            .where(and(eq(l.burrowId, financeModule.burrowId), eq(l.status, 'new'), isNull(l.proposalId))),
        ),
      ),
    );
  let booked = 0;
  for (const box of boxes) {
    const signer = await financeSigner(services, box.burrowId);
    const out = await services.pipeline.commit(
      financeBookSure,
      {},
      { burrowId: box.burrowId, actorId: signer },
    );
    if (out.status === 'ok') booked += out.result.booked.length;
  }
  return booked;
}
