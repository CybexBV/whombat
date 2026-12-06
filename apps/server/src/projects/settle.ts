/**
 * Settling a project's threads in T3 Code once the project is done with them (docs/decisions/projects.md): a review
 * whose verdict is in, a lead whose milestone landed, a try that failed and starts over with a new lead, work the
 * person withdrew. A project's threads have no ordinary watch and the agent may not settle them, so without this they
 * stay in the person's list in T3 Code until they settle them by hand.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, type ProjectLaunchRow, projectLaunches, projects } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { settleRefusal } from '../t3code/settle';
import { callT3, T3Failure } from '../things/kinds/business/t3code';

/** At most this many ended threads are looked at in one pass. */
const SETTLES_PER_PASS = 10;

export interface ProjectSettleTimes {
  /** How long after the project let a thread go it is settled: a stop it was sent then reaches it first. */
  afterMs: number;
  /** How soon a settle that had to wait (the thread still at work) is looked at again. */
  lookMs: number;
  /** How long Whombat keeps trying; after that T3 Code's own auto-settle tidies the thread. */
  giveUpMs: number;
}

export const PROJECT_SETTLE_TIMES: ProjectSettleTimes = {
  afterMs: 60_000,
  lookMs: 60_000,
  giveUpMs: 24 * 3_600_000,
};

interface Ended {
  launch: ProjectLaunchRow;
  connection: CatalogConnectionRow;
}

/**
 * Each pass: the threads of the given Whombats' projects that the project is done with, not settled yet, settled in
 * T3 Code once nothing of theirs is at work. A paused project's threads stay open, so the person can look at what
 * stopped it.
 */
export async function settleEndedThreads(
  services: Services,
  burrowIds: ReadonlySet<string>,
  times: ProjectSettleTimes = PROJECT_SETTLE_TIMES,
): Promise<void> {
  if (!burrowIds.size) return;
  const now = services.clock().getTime();
  const at = (ms: number) => new Date(now - ms);
  const rows = await services.db
    .select({ launch: projectLaunches, connection: catalogConnections })
    .from(projectLaunches)
    .innerJoin(projects, eq(projects.id, projectLaunches.projectId))
    .innerJoin(catalogConnections, eq(catalogConnections.id, projectLaunches.connectionId))
    .where(
      and(
        inArray(projectLaunches.burrowId, [...burrowIds]),
        eq(projectLaunches.state, 'ended'),
        isNotNull(projectLaunches.threadId),
        isNull(projectLaunches.settledAt),
        gt(projectLaunches.endedAt, at(times.giveUpMs)),
        lte(projectLaunches.endedAt, at(times.afterMs)),
        or(isNull(projectLaunches.settleLookedAt), lte(projectLaunches.settleLookedAt, at(times.lookMs))),
        ne(projects.state, 'paused'),
        eq(catalogConnections.status, 'active'),
      ),
    )
    // Never looked at first, then the one looked at longest ago.
    .orderBy(sql`${projectLaunches.settleLookedAt} asc nulls first`, asc(projectLaunches.endedAt))
    .limit(SETTLES_PER_PASS);
  for (const row of rows as Ended[])
    await settleOne(services, row).catch((err: unknown) =>
      services.log.warn(
        { requestId: row.launch.requestId, err: err instanceof Error ? err.name : 'error' },
        'project: an ended thread could not be settled',
      ),
    );
}

async function settleOne(services: Services, { launch, connection }: Ended): Promise<void> {
  const threadId = launch.threadId as string;
  const mark = (set: Partial<ProjectLaunchRow>) =>
    dbWrite(services.db, (w) =>
      w.update(projectLaunches).set(set).where(eq(projectLaunches.requestId, launch.requestId)),
    );
  const now = services.clock();
  // Settling stops what the thread still runs: one at work, waiting for its helpers or watching a pull request waits.
  if (await settleRefusal(services, connection, { action: 'settle', threadId }))
    return void (await mark({ settleLookedAt: now }));
  try {
    await callT3(services, connection, 't3_thread_organize', { action: 'settle', threadId }, 'things.action');
  } catch (err) {
    if (!(err instanceof T3Failure)) throw err;
    if (err.code !== 'thread_not_found') return void (await mark({ settleLookedAt: now }));
  }
  await mark({ settledAt: now });
}
