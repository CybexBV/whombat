/**
 * Finance's own copies planned again by the hourly round (docs/architecture/finance.md), first soon after a start, so a
 * box puts itself right after an update: copies an older release left pointing to an invoice that is no longer their
 * twin become live again, and those it can now tell for sure settle without a question. Oldest first, a batch a round,
 * each by one short command signed by Finance's own signer. A copy is first planned with reads only, so a round where
 * nothing changes writes nothing. A copy a person called one is never touched.
 */
import { FinanceDossierId } from '@whombat/core';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { burrows, financeDossiers, financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { loggedError } from '../log';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { lockDossier } from './commands';
import { ownCopySql } from './copies';
import { copyPlanChanges } from './plan';
import { planCopyAgain } from './save';

/** How many copies one round looks at, oldest first. */
export const COPIES_AGAIN_BATCH = 200;

export const financePlanCopyAgain = financeCommand({
  name: 'finance_plan_copy_again',
  schema: z.object({ dossierId: FinanceDossierId, expectedVersion: z.number().int().min(1) }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ changed: boolean }> {
    const row = await lockDossier(tx, ctx, input.dossierId);
    if (row.version !== input.expectedVersion) return { changed: false };
    return { changed: await planCopyAgain(tx, ctx, row, ownerId) };
  },
});

/**
 * Plans Finance's own copies again on every box with Finance on (oldest first, at most `COPIES_AGAIN_BATCH`): each one
 * that would change is saved by its own command; one that fails is logged and tried in the next round.
 */
export async function planCopiesAgain(
  services: Services,
  signal?: AbortSignal,
): Promise<{ looked: number; changed: number; failed: number }> {
  const done = { looked: 0, changed: 0, failed: 0 };
  const rows = await services.db
    .select({ row: financeDossiers, timeZone: burrows.timeZone })
    .from(financeDossiers)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDossiers.burrowId))
    .innerJoin(burrows, eq(burrows.id, financeDossiers.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        eq(financeDossiers.status, 'duplicate'),
        isNotNull(financeDossiers.duplicateOf),
        ownCopySql(),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(COPIES_AGAIN_BATCH);
  const actors = new Map<string, string>();
  for (const { row, timeZone } of rows) {
    if (signal?.aborted) break;
    done.looked++;
    try {
      // Read first, as the row is now (an earlier copy's change may have moved it): only a change is committed.
      const [now] = await services.db.select().from(financeDossiers).where(eq(financeDossiers.id, row.id));
      if (now?.status !== 'duplicate') continue;
      const plan = {
        today: dayIn(new Date(), timeZone),
        promote: true,
        duplicates: 'keep' as const,
        settlesCopies: true,
      };
      if (!(await copyPlanChanges(services.db, now, plan))) continue;
      let actorId = actors.get(now.burrowId);
      if (!actorId) {
        actorId = await financePrincipal.ensure(services, now.burrowId);
        actors.set(now.burrowId, actorId);
      }
      const res = await services.pipeline.commit(
        financePlanCopyAgain,
        { dossierId: now.id, expectedVersion: now.version },
        { burrowId: now.burrowId, actorId },
      );
      if (res.status === 'ok' && res.result.changed) done.changed++;
    } catch (err) {
      done.failed++;
      services.log.warn({ err: loggedError(err), dossierId: row.id }, 'finance: a copy wasn’t planned again');
    }
  }
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: copies planned again');
  return done;
}
