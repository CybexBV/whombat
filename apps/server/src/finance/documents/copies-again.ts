/**
 * Finance's own copies planned again by the hourly round (docs/architecture/finance.md), first soon after a start, so a
 * box puts itself right after an update: copies an older release left pointing to an invoice that is no longer their
 * twin become live again, and those it can now tell for sure settle without a question. Copies that ask come first,
 * then those Finance settled, each walked with a cursor of its own so every copy is reached in a bounded number of
 * rounds; a round looks at no more than a batch, oldest first, and saves each change by one short command signed by
 * Finance's own signer. A copy is first planned with reads only, so a round where nothing changes writes nothing. A
 * copy a person called one is never touched.
 */
import { FinanceDossierId } from '@whombat/core';
import { and, asc, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { burrows, financeDossiers, financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { loggedError } from '../log';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { lockDossier } from './commands';
import { askingCopySql, settledCopySql } from './copies';
import { copyPlanChanges } from './plan';
import { planCopyAgain } from './save';

/** How many copies one round looks at, those that ask first. */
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

/** Where a walk through the copies stands: after this one (oldest first), or at the start. */
interface Cursor {
  createdAt: Date;
  id: string;
}

/** Each server's walks: the copies that ask, and those Finance settled. A restart starts them again. */
const walks = new WeakMap<Services, { asking: Cursor | null; settled: Cursor | null }>();

/**
 * Plans Finance's own copies again on every box with Finance on: those that ask first, then those Finance settled, at
 * most `batch` in all, each walk going on from where the last round left it and starting over once it reached the end.
 * Each one that would change is saved by its own command; one that fails is logged and tried in a later round.
 */
export async function planCopiesAgain(
  services: Services,
  signal?: AbortSignal,
  options: { batch?: number } = {},
): Promise<{ looked: number; changed: number; failed: number }> {
  const batch = options.batch ?? COPIES_AGAIN_BATCH;
  const done = { looked: 0, changed: 0, failed: 0 };
  const walk = walks.get(services) ?? { asking: null, settled: null };
  walks.set(services, walk);
  const actors = new Map<string, string>();

  const round = async (which: 'asking' | 'settled', limit: number) => {
    if (limit <= 0) return;
    const after = walk[which];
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
          which === 'asking' ? askingCopySql() : settledCopySql(),
          ...(after ? [laterThan(after)] : []),
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(limit);
    // A walk that came to its end starts over in the next round.
    const last = rows.at(-1)?.row;
    walk[which] = rows.length < limit || !last ? null : { createdAt: last.createdAt, id: last.id };
    for (const { row, timeZone } of rows) {
      if (signal?.aborted) return;
      done.looked++;
      try {
        if (await planOne(services, row.id, timeZone, actors)) done.changed++;
      } catch (err) {
        done.failed++;
        services.log.warn(
          { err: loggedError(err), dossierId: row.id },
          'finance: a copy wasn’t planned again',
        );
      }
    }
  };

  await round('asking', batch);
  await round('settled', batch - done.looked);
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: copies planned again');
  return done;
}

/** After `cursor` in the walk's order (oldest first, then by id). */
const laterThan = (cursor: Cursor): SQL =>
  sql`(${financeDossiers.createdAt}, ${financeDossiers.id}) > (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id})`;

/** Plans one copy with reads first, as the row is now (an earlier copy's change may have moved it): only a change commits. */
async function planOne(
  services: Services,
  id: string,
  timeZone: string,
  actors: Map<string, string>,
): Promise<boolean> {
  const [now] = await services.db.select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (now?.status !== 'duplicate') return false;
  const plan = {
    today: dayIn(new Date(), timeZone),
    promote: true,
    duplicates: 'keep' as const,
    settlesCopies: true,
  };
  if (!(await copyPlanChanges(services.db, now, plan))) return false;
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
  return res.status === 'ok' && res.result.changed;
}
