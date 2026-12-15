/**
 * The Projects place's records (docs/decisions/projects-place.md): who started each T3 Code thread, and the threads
 * Whombat settled. Bookkeeping, so outside the commit pipeline (`dbWrite`); what the person decides (handing a thread
 * over, a project's settings) goes through `commands.ts`. Other modules use these functions, never the tables.
 */
import type { CodeSettleWhy, CodeThreadOrigin, WorkKind } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { codeProjectSettles, codeProjects, codeProjectTasks, codeProjectThreads } from '../db/schema/index';
import { dbWrite } from '../db/writes';

export type { CodeProjectRow, CodeProjectThreadRow } from '../db/schema/code-projects';

/** Where a settle came from, for its record. */
export type SettleSource = 'watcher' | 'project' | 'release' | 'parts' | 'agent' | 'person' | 'switch';

export interface ThreadOriginInput {
  burrowId: string;
  connectionId: string;
  threadId: string;
  origin: CodeThreadOrigin;
  t3ProjectId?: string | null;
  codeProjectId?: string | null;
  parentThreadId?: string | null;
  title?: string | null;
  /** The kind of work Whombat started it for, when the launch named one (a hand-over's `workKind`). */
  workKind?: WorkKind | null;
  /** When Whombat sent the launch that answered with this thread (origin `whombat` only). */
  launchedAt?: Date;
  at: Date;
}

/**
 * Records who started a thread; false when an earlier record was kept as it was. Whombat's own launch wins over a
 * sighting made while it was on its way (a thread listed before its launch was answered): a thread Whombat knew before
 * it sent the launch (an earlier thread T3 Code answered with again for a reused request id) stays whose it was. A
 * sighting never changes a thread already recorded.
 */
export async function recordThreadOrigin(db: Db | Tx, input: ThreadOriginInput): Promise<boolean> {
  const values = {
    connectionId: input.connectionId,
    threadId: input.threadId,
    burrowId: input.burrowId,
    origin: input.origin,
    t3ProjectId: input.t3ProjectId ?? null,
    codeProjectId: input.codeProjectId ?? null,
    parentThreadId: input.parentThreadId ?? null,
    title: input.title ?? null,
    workKind: input.workKind ?? null,
    firstSeenAt: input.at,
    updatedAt: input.at,
  };
  const takesOver = input.launchedAt
    ? sql`${codeProjectThreads.origin} = 'whombat' or ${codeProjectThreads.firstSeenAt} >= ${input.launchedAt.toISOString()}::timestamptz`
    : sql`${codeProjectThreads.origin} = 'whombat'`;
  const written = await dbWrite(db, (w) =>
    input.origin === 'whombat'
      ? w
          .insert(codeProjectThreads)
          .values(values)
          .onConflictDoUpdate({
            target: [codeProjectThreads.connectionId, codeProjectThreads.threadId],
            set: {
              origin: 'whombat',
              state: 'shown',
              handedAt: null,
              handedBy: null,
              handedHow: null,
              t3ProjectId: sql`coalesce(excluded.t3_project_id, ${codeProjectThreads.t3ProjectId})`,
              workKind: sql`coalesce(excluded.work_kind, ${codeProjectThreads.workKind})`,
              updatedAt: input.at,
            },
            setWhere: takesOver,
          })
          .returning({ threadId: codeProjectThreads.threadId })
      : w
          .insert(codeProjectThreads)
          .values(values)
          .onConflictDoNothing()
          .returning({ threadId: codeProjectThreads.threadId }),
  );
  return written.length > 0;
}

/** Records a scheduled task Whombat made in T3 Code, so the guard lets Whombat change, run or delete it later. */
export async function recordWhombatTask(
  db: Db | Tx,
  input: { burrowId: string; connectionId: string; taskId: string; at: Date },
): Promise<void> {
  await dbWrite(db, (w) =>
    w
      .insert(codeProjectTasks)
      .values({
        connectionId: input.connectionId,
        taskId: input.taskId,
        burrowId: input.burrowId,
        createdAt: input.at,
      })
      .onConflictDoNothing(),
  );
}

/** Whether Whombat made that scheduled task (`recordWhombatTask`). */
export async function isWhombatTask(db: Db | Tx, connectionId: string, taskId: string): Promise<boolean> {
  const [row] = await db
    .select({ taskId: codeProjectTasks.taskId })
    .from(codeProjectTasks)
    .where(and(eq(codeProjectTasks.connectionId, connectionId), eq(codeProjectTasks.taskId, taskId)))
    .limit(1);
  return !!row;
}

/** The record of a thread, or null when Whombat never recorded it. */
export async function threadRecordOf(db: Db | Tx, connectionId: string, threadId: string) {
  const [row] = await db
    .select()
    .from(codeProjectThreads)
    .where(and(eq(codeProjectThreads.connectionId, connectionId), eq(codeProjectThreads.threadId, threadId)))
    .limit(1);
  return row ?? null;
}

export interface SettleRecordInput {
  burrowId: string;
  connectionId: string;
  threadId: string;
  codeProjectId: string | null;
  title: string;
  origin: CodeThreadOrigin;
  why: CodeSettleWhy;
  source: SettleSource;
  /** `would`: Dusty only lists it (the person's own threads before Dusty settles them itself). */
  mode: 'settled' | 'would';
  at: Date;
}

/** Records a settle (or a settle Dusty would make); a real settle replaces a `would`. */
export async function recordSettle(db: Db | Tx, input: SettleRecordInput): Promise<void> {
  await dbWrite(db, async (w) => {
    await w
      .insert(codeProjectSettles)
      .values(input)
      .onConflictDoUpdate({
        target: [codeProjectSettles.connectionId, codeProjectSettles.threadId],
        set:
          input.mode === 'settled'
            ? {
                mode: 'settled',
                why: input.why,
                source: input.source,
                at: input.at,
                title: input.title,
                codeProjectId: input.codeProjectId,
              }
            : { at: sql`${codeProjectSettles.at}` },
        where: input.mode === 'settled' ? undefined : sql`${codeProjectSettles.mode} = 'would'`,
      });
    if (input.mode === 'settled')
      await w
        .update(codeProjectThreads)
        // A settled thread is no quiet thread to look at any more: an old reason mustn't come back if it opens again.
        .set({
          settledAt: input.at,
          quietReason: null,
          quietSince: null,
          settleLookAt: null,
          updatedAt: input.at,
        })
        .where(
          and(
            eq(codeProjectThreads.connectionId, input.connectionId),
            eq(codeProjectThreads.threadId, input.threadId),
          ),
        );
  });
}

/** One code project of the burrow, or null. */
export async function codeProjectRow(db: Db | Tx, burrowId: string, id: string) {
  const [row] = await db
    .select()
    .from(codeProjects)
    .where(and(eq(codeProjects.burrowId, burrowId), eq(codeProjects.id, id)))
    .limit(1);
  return row ?? null;
}

/** The code project of a T3 Code project, or null. */
export async function codeProjectByT3(db: Db | Tx, connectionId: string, t3ProjectId: string) {
  const [row] = await db
    .select()
    .from(codeProjects)
    .where(and(eq(codeProjects.connectionId, connectionId), eq(codeProjects.t3ProjectId, t3ProjectId)))
    .limit(1);
  return row ?? null;
}

/** Every code project of the burrow, hidden ones too. */
export async function codeProjectRows(db: Db | Tx, burrowId: string) {
  return db.select().from(codeProjects).where(eq(codeProjects.burrowId, burrowId));
}
