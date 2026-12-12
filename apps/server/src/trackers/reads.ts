/**
 * Published tracker reads and transactional operations for other server domains (automations, chats, github rename,
 * and the tracker connection page).
 */
import { and, desc, eq, inArray, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { featureRequests, trackerFixes, trackerItems } from '../db/schema/index';

/** Whether any fix recorded for `runId` has already merged or moved past merge. */
export async function hasLandedFixForRun(db: Db | Tx, runId: string): Promise<boolean> {
  const [landed] = await db
    .select({ id: trackerFixes.id })
    .from(trackerFixes)
    .where(
      and(
        eq(trackerFixes.runId, runId),
        inArray(trackerFixes.state, ['merged', 'development', 'live', 'confirmed']),
      ),
    )
    .limit(1);
  return !!landed;
}

/** Most recent `live` fix for a monitoring finding, for reopening context in automation event facts. */
export async function latestLiveFindingFix(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  reportId: string,
) {
  const [liveFix] = await db
    .select()
    .from(trackerFixes)
    .where(
      and(
        eq(trackerFixes.burrowId, burrowId),
        eq(trackerFixes.connectionId, connectionId),
        eq(trackerFixes.reportId, reportId),
        eq(trackerFixes.state, 'live'),
      ),
    )
    .orderBy(
      desc(
        sql`coalesce(${trackerFixes.productionAt}, ${trackerFixes.developmentAt}, ${trackerFixes.updatedAt})`,
      ),
    )
    .limit(1);
  return liveFix ?? null;
}

/** Mirrored item kind (`'report' | 'finding' | ...`) for `(connectionId, externalId)`, or null. */
export async function mirroredItemKind(
  db: Db | Tx,
  connectionId: string,
  externalId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ kind: trackerItems.kind })
    .from(trackerItems)
    .where(and(eq(trackerItems.connectionId, connectionId), eq(trackerItems.externalId, externalId)));
  return row?.kind ?? null;
}

/** Mirrored finding state and source for `(connectionId, externalId)`, or null. */
export async function mirroredFindingStatus(
  db: Db | Tx,
  connectionId: string,
  externalId: string,
): Promise<{ findingState: string | null; findingSource: string | null } | null> {
  const [row] = await db
    .select({ findingState: trackerItems.findingState, findingSource: trackerItems.findingSource })
    .from(trackerItems)
    .where(and(eq(trackerItems.connectionId, connectionId), eq(trackerItems.externalId, externalId)))
    .limit(1);
  return row ?? null;
}

/** Mirrored item summary (`number`, `title`, `organization`) for `(connectionId, externalId)`, or null. */
export async function mirroredItemSummary(
  db: Db | Tx,
  connectionId: string,
  externalId: string,
): Promise<{ number: number; title: string; organization: string | null } | null> {
  const [row] = await db
    .select({
      number: trackerItems.number,
      title: trackerItems.title,
      organization: trackerItems.organization,
    })
    .from(trackerItems)
    .where(and(eq(trackerItems.connectionId, connectionId), eq(trackerItems.externalId, externalId)));
  return row ?? null;
}

/** SQL predicate: an automation run is currently waiting on a feature-request decision card. */
export function runAwaitsFeatureRequest(runId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${featureRequests}
    where ${featureRequests.runId} = ${runId}
      and ${featureRequests.state} = 'waiting'
  )`;
}

/**
 * Threads in `conversationId` holding a waiting customer feature-request decision card.
 */
export async function waitingFeatureRequestThreads(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const among = rootIds
    ? sql`coalesce(f.thread_root_id, f.id) in (${sql.join(
        rootIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`true`;
  const rows = await db.execute<{ root_id: string }>(sql`
    select distinct coalesce(f.thread_root_id, f.id) as root_id
      from ${featureRequests} r join messages f on f.id = r.message_id
     where r.burrow_id = ${burrowId} and r.state = 'waiting' and f.conversation_id = ${conversationId}
       and ${among}`);
  return new Set(rows.map((r) => r.root_id));
}

/**
 * When each report thread's tracker fixes finished (every fix live/confirmed/closed, at least one live/confirmed,
 * and no open automation run still active in the thread), filtered to times after the person's last message.
 */
export async function endedTrackerFixThreads(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Map<string, Date>> {
  if (rootIds && !rootIds.length) return new Map();
  const among = rootIds
    ? sql`f.root_id in (${sql.join(
        rootIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`true`;
  const rows = await db.execute<{ root_id: string; ended_at: string | Date }>(sql`
    select f.root_id, f.ended_at from (
      select r.thread_root_id as root_id,
             max(coalesce(t.production_at, t.development_at, t.merged_at, t.updated_at)) as ended_at,
             bool_and(t.state in ('live', 'confirmed', 'closed')) as over,
             bool_or(t.state in ('live', 'confirmed')) as live
        from ${trackerFixes} t
        join automation_runs r on r.id = t.run_id
       where t.burrow_id = ${burrowId} and r.conversation_id = ${conversationId}
         and r.thread_root_id is not null
       group by r.thread_root_id
    ) f
     where f.over and f.live
       and ${among}
       and not exists (select 1 from automation_runs g
             where g.thread_root_id = f.root_id
               and g.status not in ('succeeded', 'failed', 'cancelled', 'skipped'))
       and f.ended_at > coalesce((select max(pm.created_at) from messages pm join principals pp on pp.id = pm.author_id
             where pm.conversation_id = ${conversationId} and pp.kind = 'person'
               and (pm.id = f.root_id or pm.thread_root_id = f.root_id)), '-infinity'::timestamptz)`);
  return new Map(rows.map((r) => [r.root_id, new Date(r.ended_at)]));
}

/** Renames tracker fix repository references inside the caller's GitHub rename transaction. */
export async function renameTrackerFixRepo(
  tx: Tx,
  burrowId: string,
  from: string,
  to: string,
): Promise<void> {
  await tx
    .update(trackerFixes)
    .set({ repo: to })
    .where(and(eq(trackerFixes.burrowId, burrowId), sql`lower(${trackerFixes.repo}) = lower(${from})`));
}

/** Recent mirrored tracker items and fixes for a tracker connection's status page snapshot. */
export async function trackerSnapshotRows(
  db: Db | Tx,
  connectionId: string,
  fixStates: readonly (typeof trackerFixes.$inferSelect)['state'][],
) {
  const [items, fixes] = await Promise.all([
    db
      .select({
        number: trackerItems.number,
        kind: trackerItems.kind,
        title: trackerItems.title,
        organization: trackerItems.organization,
        status: trackerItems.status,
        seenStatus: trackerItems.seenStatus,
        reportedAt: trackerItems.reportedAt,
        mirroredAt: trackerItems.mirroredAt,
      })
      .from(trackerItems)
      .where(eq(trackerItems.connectionId, connectionId))
      .orderBy(desc(trackerItems.number))
      .limit(500),
    db
      .select({
        number: trackerFixes.number,
        reportId: trackerFixes.reportId,
        state: trackerFixes.state,
        prUrl: trackerFixes.prUrl,
        mergedAt: trackerFixes.mergedAt,
        developmentAt: trackerFixes.developmentAt,
        productionAt: trackerFixes.productionAt,
      })
      .from(trackerFixes)
      .where(and(eq(trackerFixes.connectionId, connectionId), inArray(trackerFixes.state, [...fixStates])))
      .orderBy(desc(trackerFixes.number))
      .limit(200),
  ]);
  return { items, fixes };
}
