/**
 * Finance's own copies planned again by the hourly round (docs/architecture/finance.md), first soon after a start, so a
 * box puts itself right after an update: copies an older release left pointing to an invoice that is no longer their
 * twin become live again, and those it can now tell for sure settle without a question. Copies that ask come first, in
 * a share of their own that leaves those Finance settled at least one place, each walked with a cursor of its own so
 * every copy is reached in a bounded number of rounds; a round looks at about a batch, oldest first, and saves each
 * change by one short command signed by Finance's own signer. A payment receipt's turn takes its mail's invoice first,
 * so the pair settles in one round. A copy is first planned with reads only, so a round where nothing changes writes
 * nothing. A copy a person called one is never touched.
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
import { askingCopySql, copySide, copyState, mailCopies, settledCopySql } from './copies';
import { copyPlanChanges } from './plan';
import { planCopyAgain } from './save';
import type { DossierRow } from './views';

/** How many copies one round looks at, those that ask first (all but one place, the settled ones at least one). */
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
 * Plans Finance's own copies again on every box with Finance on: those that ask first, up to all but one place of the
 * batch, then those Finance settled, in what is left and at least one, each walk going on from where the last round
 * left it and starting over once it reached the end. A payment receipt's turn plans the copies of its mail's invoice
 * first, so the receipt finds its invoice live and settles as its copy rather than going live between two rounds; a
 * walk's first turn is always taken, so a round may look at one mail's copies more than its share. Each one that would
 * change is saved by its own command; one that fails is logged and tried in a later round. `settled`: how many the
 * settled walk looked at.
 */
export async function planCopiesAgain(
  services: Services,
  signal?: AbortSignal,
  options: { batch?: number } = {},
): Promise<{ looked: number; changed: number; failed: number; settled: number }> {
  const batch = options.batch ?? COPIES_AGAIN_BATCH;
  const done = { looked: 0, changed: 0, failed: 0, settled: 0 };
  const walk = walks.get(services) ?? { asking: null, settled: null };
  walks.set(services, walk);
  const actors = new Map<string, string>();
  const seen = new Set<string>();

  const look = async (id: string, timeZone: string) => {
    seen.add(id);
    done.looked++;
    try {
      if (await planOne(services, id, timeZone, actors)) done.changed++;
    } catch (err) {
      done.failed++;
      services.log.warn({ err: loggedError(err), dossierId: id }, 'finance: a copy wasn’t planned again');
    }
  };

  const round = async (which: 'asking' | 'settled', limit: number) => {
    const start = done.looked;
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
    let last: Cursor | null = null;
    let stopped = false;
    for (const { row, timeZone } of rows) {
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      const turn = (await invoicesFirst(services, row)).filter((id) => !seen.has(id));
      // A mail's copies are looked at in one round; the walk's share is full once the next ones wouldn't fit. A walk
      // always takes its first turn, so each walk moves on every round.
      if (last !== null && done.looked - start + turn.length > limit) {
        stopped = true;
        break;
      }
      for (const id of turn) await look(id, timeZone);
      last = { createdAt: row.createdAt, id: row.id };
    }
    // A walk that came to its end starts over in the next round; one stopped early goes on after the last it looked at.
    walk[which] = !stopped && rows.length < limit ? null : (last ?? after);
    return done.looked - start;
  };

  // Those that ask go first, in their own share; the settled walk always gets a place too, so it moves on every round.
  await round('asking', Math.max(1, batch - 1));
  done.settled = await round('settled', Math.max(1, batch - done.looked));
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: copies planned again');
  return done;
}

/**
 * The copies one turn plans: `row`, and when it reads as a payment receipt, first the copies from its mail that don't
 * (its invoice). Reads only; one that can't be read is planned alone.
 */
async function invoicesFirst(services: Services, row: DossierRow): Promise<string[]> {
  try {
    const side = await copySide(services.db, row);
    if (!side.paymentReceipt || side.mails.length === 0) return [row.id];
    const invoices: string[] = [];
    for (const other of await mailCopies(services.db, row, side.mails))
      if (!(await copySide(services.db, other)).paymentReceipt) invoices.push(other.id);
    return [...invoices, row.id];
  } catch (err) {
    services.log.warn({ err: loggedError(err), dossierId: row.id }, 'finance: a copy’s mail wasn’t read');
    return [row.id];
  }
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
  if (now?.status !== 'duplicate' || !now.duplicateOf) return false;
  // A copy a person called one is theirs: never planned again.
  if ((await copyState(services.db, now.id)).person) return false;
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
