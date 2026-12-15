/**
 * Who started each T3 Code thread (docs/decisions/projects-place.md): Whombat's own launches are recorded the moment T3
 * Code answers with the thread (`recordLaunchOrigin`, from the two places every launch passes: the connection call and
 * the server's own `callT3`); the threads Whombat already started before the record existed are filled in at the start
 * (`origins-backfill.ts`); and a thread first seen in a project's list is the person's, or another agent's
 * when T3 Code names the thread it hangs under (`noteListedThreads`). The scheduled tasks Whombat makes are recorded
 * from their answer the same way (`recordTaskOrigin`). The guard (`guard.ts`) reads the records: only a thread or a task
 * Whombat started is Whombat's to change.
 */
import { type CodeThreadOrigin, T3_THREAD_ID_MAX, WorkKind } from '@whombat/core';
import { and, desc, eq, gt, inArray, isNotNull, isNull, max, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { codeProjectThreads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { type CodeProjectThreadRow, codeProjectByT3, recordThreadOrigin, recordWhombatTask } from './store';

/** The contract's longest T3 Code thread and project ids: a longer one isn't recorded, so the page never carries it. */
const MAX_ID = T3_THREAD_ID_MAX;
const MAX_PROJECT_ID = 200;
const MAX_TITLE = 160;
/** At most this many of Whombat's threads of a project are looked at for the work they show. */
const WHOMBAT_THREADS_MAX = 200;

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null;
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The thread a `t3_thread_launch` answer started, with its project and title; null when it names none. Pure. */
export function launchedThreadOf(
  args: Readonly<Record<string, unknown>>,
  body: unknown,
): { threadId: string; t3ProjectId: string | null; title: string | null; workKind: WorkKind | null } | null {
  const r = rec(body);
  const threadId = text(r.threadId, MAX_ID) ?? text(rec(r.thread).threadId, MAX_ID);
  if (!threadId) return null;
  return {
    threadId,
    t3ProjectId:
      text(r.projectId, MAX_PROJECT_ID) ??
      text(rec(r.thread).projectId, MAX_PROJECT_ID) ??
      text(args.projectId, MAX_PROJECT_ID),
    title: text(args.title, 1000)?.slice(0, MAX_TITLE) ?? null,
    workKind: WorkKind.safeParse(args.workKind).data ?? null,
  };
}

/** The JSON a connection call answered: its structured copy, else its text read as JSON; null when it is neither. */
export function answerBody(output: { structured?: unknown; content: string }): unknown {
  if (output.structured !== undefined && output.structured !== null) return output.structured;
  try {
    return JSON.parse(output.content);
  } catch {
    return null;
  }
}

/**
 * Records that Whombat started the thread a launch's answer names, with the kind of work it was started for:
 * `workKind`, which the agent's launch names but T3 Code never sees, else one the arguments still carry. `sentAt`: when
 * the launch was sent; a thread Whombat already knew from before then stays whose it was. Never throws: a record that
 * couldn't be written leaves the thread counted as the person's (the guard then refuses changes to it), never the other
 * way round.
 */
export async function recordLaunchOrigin(
  services: Pick<Services, 'db' | 'log' | 'clock'>,
  connection: { id: string; burrowId: string; catalogId: string },
  args: Readonly<Record<string, unknown>>,
  body: unknown,
  launch: { sentAt: Date; workKind?: WorkKind | null },
): Promise<void> {
  if (connection.catalogId !== 't3code') return;
  const launched = launchedThreadOf(args, body);
  if (!launched) return;
  try {
    const project = launched.t3ProjectId
      ? await codeProjectByT3(services.db, connection.id, launched.t3ProjectId)
      : null;
    const recorded = await recordThreadOrigin(services.db, {
      burrowId: connection.burrowId,
      connectionId: connection.id,
      threadId: launched.threadId,
      origin: 'whombat',
      t3ProjectId: launched.t3ProjectId,
      codeProjectId: project?.id ?? null,
      title: launched.title,
      workKind: launch.workKind ?? launched.workKind,
      launchedAt: launch.sentAt,
      at: services.clock(),
    });
    if (!recorded)
      services.log.warn(
        { connectionId: connection.id },
        'code projects: a launch answered with a thread known from before it, which stays whose it was',
      );
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.name : 'error', connectionId: connection.id },
      'code projects: could not record a launched thread',
    );
  }
}

/** The scheduled task a new `schedule_task`'s answer names; null when it names none. Pure. */
export function scheduledTaskOf(body: unknown): string | null {
  const r = rec(body);
  return (
    text(r.scheduledTaskId, MAX_ID) ??
    text(rec(r.task).scheduledTaskId, MAX_ID) ??
    text(rec(r.scheduledTask).scheduledTaskId, MAX_ID)
  );
}

/**
 * Records that Whombat made the scheduled task a new `schedule_task`'s answer names (one that names an existing task
 * changes it and makes nothing). Never throws: a task left unrecorded only counts as the person's.
 */
export async function recordTaskOrigin(
  services: Pick<Services, 'db' | 'log' | 'clock'>,
  connection: { id: string; burrowId: string; catalogId: string },
  args: Readonly<Record<string, unknown>>,
  body: unknown,
): Promise<void> {
  if (connection.catalogId !== 't3code') return;
  if (args.scheduledTaskId !== undefined && args.scheduledTaskId !== null) return;
  const taskId = scheduledTaskOf(body);
  if (!taskId) return;
  try {
    await recordWhombatTask(services.db, {
      burrowId: connection.burrowId,
      connectionId: connection.id,
      taskId,
      at: services.clock(),
    });
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.name : 'error', connectionId: connection.id },
      'code projects: could not record a scheduled task Whombat made',
    );
  }
}

/**
 * Marks threads T3 Code shows settled that the record still has open (the person settled them in T3 Code): they leave
 * the place's work until a list shows them at work again. No settle record: the person settled them, not Dusty.
 */
export async function noteSettledThreads(
  db: Db | Tx,
  connectionId: string,
  threadIds: readonly string[],
  at: Date,
): Promise<void> {
  if (!threadIds.length) return;
  await dbWrite(db, (w) =>
    w
      .update(codeProjectThreads)
      .set({ settledAt: at, quietReason: null, quietSince: null, settleLookAt: null, updatedAt: at })
      .where(
        and(
          eq(codeProjectThreads.connectionId, connectionId),
          inArray(codeProjectThreads.threadId, [...threadIds]),
          isNull(codeProjectThreads.settledAt),
        ),
      ),
  );
}

/** Who started a thread Whombat first sees in a list: another agent when it hangs under a thread, else the person. */
export function listedOrigin(t: { parentThreadId: string | null }): CodeThreadOrigin {
  return t.parentThreadId ? 'other_agent' : 'person';
}

export interface ListedThread {
  threadId: string;
  title: string;
  parentThreadId: string | null;
  /** T3 Code lists it at work now (and not settled): a settle on record no longer holds. */
  active?: boolean;
}

/**
 * Records the threads of a code project's list that Whombat has no record of yet (the person's, or another agent's
 * under its parent), and keeps the project and title of those it has. A thread the list shows at work again is no
 * longer settled. Who started a thread already recorded never changes here.
 */
export async function noteListedThreads(
  db: Db | Tx,
  place: { burrowId: string; connectionId: string; codeProjectId: string; t3ProjectId: string },
  threads: readonly ListedThread[],
  at: Date,
): Promise<void> {
  if (!threads.length) return;
  const values = [...new Map(threads.map((t) => [t.threadId, t])).values()].map((t) => ({
    connectionId: place.connectionId,
    threadId: t.threadId,
    burrowId: place.burrowId,
    codeProjectId: place.codeProjectId,
    t3ProjectId: place.t3ProjectId,
    origin: listedOrigin(t),
    parentThreadId: t.parentThreadId,
    title: t.title.slice(0, MAX_TITLE),
    firstSeenAt: at,
    updatedAt: at,
  }));
  await dbWrite(db, (w) =>
    w
      .insert(codeProjectThreads)
      .values(values)
      .onConflictDoUpdate({
        target: [codeProjectThreads.connectionId, codeProjectThreads.threadId],
        set: {
          codeProjectId: sql`coalesce(${codeProjectThreads.codeProjectId}, excluded.code_project_id)`,
          t3ProjectId: sql`coalesce(${codeProjectThreads.t3ProjectId}, excluded.t3_project_id)`,
          parentThreadId: sql`coalesce(${codeProjectThreads.parentThreadId}, excluded.parent_thread_id)`,
          title: sql`excluded.title`,
          updatedAt: at,
        },
        // Only what changed: a list read every few minutes rewrites nothing that stayed the same.
        setWhere: sql`${codeProjectThreads.codeProjectId} is null
          or ${codeProjectThreads.t3ProjectId} is null
          or ${codeProjectThreads.title} is distinct from excluded.title
          or (${codeProjectThreads.parentThreadId} is null and excluded.parent_thread_id is not null)`,
      }),
  );
  // Someone sent a thread on (in T3 Code, or Whombat's own send): a settled one is open work again, and neither keeps
  // a quiet reason (“would settle”) from before. One that was never quiet keeps the settle sweep's next look.
  const active = threads.filter((t) => t.active).map((t) => t.threadId);
  if (active.length)
    await dbWrite(db, (w) =>
      w
        .update(codeProjectThreads)
        .set({ settledAt: null, quietReason: null, quietSince: null, settleLookAt: null, updatedAt: at })
        .where(
          and(
            eq(codeProjectThreads.connectionId, place.connectionId),
            inArray(codeProjectThreads.threadId, active),
            or(
              isNotNull(codeProjectThreads.settledAt),
              isNotNull(codeProjectThreads.quietReason),
              isNotNull(codeProjectThreads.quietSince),
            ),
          ),
        ),
    );
}

/** The records of these threads of one connection, by thread id. */
export async function threadRecordsOf(
  db: Db | Tx,
  connectionId: string,
  threadIds: readonly string[],
): Promise<Map<string, CodeProjectThreadRow>> {
  if (!threadIds.length) return new Map();
  const rows = await db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.connectionId, connectionId),
        inArray(codeProjectThreads.threadId, [...new Set(threadIds)]),
      ),
    );
  return new Map(rows.map((r) => [r.threadId, r]));
}

/** The threads of a code project handed to Dusty and not settled. */
export async function handedThreadsOf(db: Db | Tx, codeProjectId: string): Promise<CodeProjectThreadRow[]> {
  return db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.codeProjectId, codeProjectId),
        eq(codeProjectThreads.state, 'handed'),
        sql`${codeProjectThreads.settledAt} is null`,
      ),
    );
}

/** Whombat's own threads of the burrow on these T3 Code projects (one connection), with their project. */
export async function whombatThreadsOf(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  t3ProjectIds: readonly string[],
  since?: Date,
): Promise<CodeProjectThreadRow[]> {
  if (!t3ProjectIds.length) return [];
  return db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.burrowId, burrowId),
        eq(codeProjectThreads.connectionId, connectionId),
        eq(codeProjectThreads.origin, 'whombat'),
        inArray(codeProjectThreads.t3ProjectId, [...t3ProjectIds]),
        since ? gt(codeProjectThreads.firstSeenAt, since) : undefined,
      ),
    )
    .orderBy(desc(codeProjectThreads.firstSeenAt))
    .limit(WHOMBAT_THREADS_MAX);
}

/** The threads handed to Dusty and not settled, of these code projects. */
export async function handedThreadsIn(
  db: Db | Tx,
  codeProjectIds: readonly string[],
): Promise<CodeProjectThreadRow[]> {
  if (!codeProjectIds.length) return [];
  return db
    .select()
    .from(codeProjectThreads)
    .where(
      and(
        inArray(codeProjectThreads.codeProjectId, [...codeProjectIds]),
        eq(codeProjectThreads.state, 'handed'),
        isNull(codeProjectThreads.settledAt),
      ),
    );
}

/** When each of these code projects' threads last changed, as Whombat recorded it. */
export async function lastThreadChangeOf(
  db: Db | Tx,
  codeProjectIds: readonly string[],
): Promise<Map<string, Date>> {
  if (!codeProjectIds.length) return new Map();
  const rows = await db
    .select({ id: codeProjectThreads.codeProjectId, at: max(codeProjectThreads.updatedAt) })
    .from(codeProjectThreads)
    .where(inArray(codeProjectThreads.codeProjectId, [...codeProjectIds]))
    .groupBy(codeProjectThreads.codeProjectId);
  return new Map(rows.flatMap((r) => (r.id && r.at ? [[r.id, new Date(r.at)] as const] : [])));
}
