/**
 * Settling the threads whose work completed once they have been quiet (docs/decisions/t3code.md): the watcher marks a
 * thread (`progress.settle`, `settle.ts` `settleLater`) and, on every pass, this looks at the marked ones.
 */
import { and, eq, sql } from 'drizzle-orm';
import { settleThread } from '../code-projects/settle';
import { sweepOwnThreads } from '../code-projects/settle-sweep';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, type T3WatchRow, t3WatchColumns, t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { AT_WORK, callT3, T3Failure } from '../things/kinds/business/t3code';
import { runEndedOf } from './handoff';
import { progressOf, type T3Progress } from './progress';
import { sameProgress } from './pull-requests';
import { endedKey, settlesWhenTold, stateArgs, threadStateOf } from './threads';

/** At most this many threads waiting to be settled are looked at in one pass. */
const SETTLES_PER_PASS = 10;
const DAY = 86_400_000;

/** How long a thread must be quiet before it is settled, and how often a marked one is looked at. */
export interface SettleTimes {
  quietMs: number;
  lookMs: number;
}

interface Watched {
  watch: T3WatchRow;
  connection: CatalogConnectionRow;
}

/**
 * The quiet watches whose thread waits to be settled (`progress.settle`), each looked at about once a minute: settled
 * in T3 Code once no run has started for `T3_SETTLE_QUIET_MS` and it waits for nothing (delegated work, a command it
 * waits for, a pull request T3 Code watches for it). A run that started since puts a hand-over's watch on again, so
 * that run's end is told; any other watch waits for it to be over. A hand-over's thread is left for the agent to
 * settle once that time is up. A thread that can't be read now, or that T3 Code refuses to settle, is looked at again
 * a minute later. Then a few of the person's own and handed threads are looked at (`code-projects/settle-sweep.ts`).
 */
export async function settleQuietThreads(services: Services, times: SettleTimes): Promise<void> {
  const due = new Date(services.clock().getTime() - times.lookMs).toISOString();
  const rows = await services.db
    .select({ watch: t3WatchColumns, connection: catalogConnections })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.state, 'idle'),
        eq(catalogConnections.status, 'active'),
        sql`${t3Watches.progress}->'settle'->>'at' <= ${due}`,
      ),
    )
    // Looked at longest ago first (ISO times sort as text).
    .orderBy(sql`${t3Watches.progress}->'settle'->>'at' asc`)
    .limit(SETTLES_PER_PASS);
  for (const row of rows as Watched[])
    await settleIfQuiet(services, times, row).catch(async (err: unknown) => {
      services.log.warn(
        { err: String(err), connectionId: row.watch.connectionId, threadId: row.watch.threadId },
        't3code watch: settling a finished thread failed',
      );
      await dbWrite(services.db, (w) =>
        w
          .update(t3Watches)
          .set({
            progress: sql`jsonb_set(${t3Watches.progress}, '{settle,at}', to_jsonb(${services.clock().toISOString()}::text))`,
          })
          .where(
            and(
              eq(t3Watches.connectionId, row.watch.connectionId),
              eq(t3Watches.threadId, row.watch.threadId),
              sql`${t3Watches.progress}->'settle' is not null`,
            ),
          ),
      );
    });
  // The person's own and handed threads: settled once proven finished, or for now only listed.
  await sweepOwnThreads(services, times.quietMs).catch((err: unknown) =>
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      't3code watch: the person’s quiet threads could not be looked at',
    ),
  );
}

async function settleIfQuiet(
  services: Services,
  times: SettleTimes,
  { watch, connection }: Watched,
): Promise<void> {
  const { db } = services;
  const progress = progressOf(watch.progress);
  const mark = progress.settle;
  if (!mark) return;
  const now = services.clock();
  const pk = and(eq(t3Watches.connectionId, watch.connectionId), eq(t3Watches.threadId, watch.threadId));
  const write = (settle: T3Progress['settle'], extra: Partial<T3WatchRow> = {}) =>
    dbWrite(db, (w) =>
      w
        .update(t3Watches)
        .set({ ...extra, progress: { ...progress, settle } })
        .where(and(pk, eq(t3Watches.state, 'idle'), sameProgress(watch.progress))),
    );
  const call = (tool: string, args: Record<string, unknown>) => callT3(services, connection, tool, args);
  let body: unknown;
  try {
    body = await call('t3_thread_read', stateArgs(watch.threadId, watch.items));
  } catch (err) {
    if (err instanceof T3Failure && err.code === 'thread_not_found') return void (await write(null));
    throw err;
  }
  const state = threadStateOf(body);
  if (!state) return void (await write({ ...mark, at: now.toISOString() }));
  const ordinary = watch.wakes && !watch.councilId && !watch.delegationTaskId;
  const ranAgain =
    state.activeRunId !== null ||
    (state.latestRunId !== null && endedKey(state.latestRunId) !== watch.seenKey);
  // A command it left running ended and T3 Code ran the thread again: that run's end is the job's news too.
  if (ordinary && ranAgain) return void (await write(null, { state: 'watching' }));
  const atWork = state.activeRunId !== null || AT_WORK.includes(state.status);
  if (!atWork && !settlesWhenTold(state.status)) return void (await write(null));
  const ended = runEndedOf(body)?.getTime() ?? 0;
  const quietSince = Math.max(Date.parse(mark.from), ended);
  const later = () => write({ from: atWork ? now.toISOString() : mark.from, at: now.toISOString() });
  if (atWork || now.getTime() - quietSince < times.quietMs) return void (await later());
  // A job handed over for the person is settled by the agent once it is finished (it may still have more for the
  // thread); the watch only looked for a run after the told one.
  if (ordinary) return void (await write(null));
  const settled = await settleThread(services, {
    connection,
    threadId: watch.threadId,
    source: 'watcher',
    why: 'finished',
    title: watch.title,
    tail: body,
  });
  if (settled.kind === 'settled' || settled.kind === 'gone') return void (await write(null));
  // At work again, its helpers, a command it waits for, a question, a queued message or a watched pull request: quiet
  // again only once that is over.
  if (settled.kind === 'waits' && settled.wait !== 'unreadable')
    return void (await write({ from: now.toISOString(), at: now.toISOString() }));
  // T3 Code couldn't be asked, or refused it (busy for a moment, archived meanwhile): tried again in a minute, for a day
  // at most.
  services.log.debug(
    { why: settled.kind === 'waits' ? settled.wait : settled.code, connectionId: connection.id },
    't3 watch: a finished thread could not be settled yet',
  );
  const gaveUp = now.getTime() - quietSince > times.quietMs + DAY;
  await write(gaveUp ? null : { ...mark, at: now.toISOString() });
}
