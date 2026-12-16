/**
 * Whombat's records of T3 Code threads (docs/decisions/t3code.md): who started each thread, the scheduled tasks Whombat
 * made, and the threads Whombat settled. Bookkeeping, so outside the commit pipeline (`dbWrite`). Other modules use
 * these functions, never the tables.
 */
import type { CodeSettleWhy, CodeThreadOrigin } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  codeProjectSettles,
  codeProjectTasks,
  codeProjectThreadColumns,
  codeProjectThreads,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';

export type { CodeProjectThreadRow } from '../db/schema/code-projects';

/** Where a settle came from, for its record. */
export type SettleSource = 'watcher' | 'release' | 'parts' | 'agent' | 'person';

export interface ThreadOriginInput {
  burrowId: string;
  connectionId: string;
  threadId: string;
  origin: CodeThreadOrigin;
  t3ProjectId?: string | null;
  parentThreadId?: string | null;
  title?: string | null;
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
    parentThreadId: input.parentThreadId ?? null,
    title: input.title ?? null,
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
              t3ProjectId: sql`coalesce(excluded.t3_project_id, ${codeProjectThreads.t3ProjectId})`,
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
    .select(codeProjectThreadColumns)
    .from(codeProjectThreads)
    .where(and(eq(codeProjectThreads.connectionId, connectionId), eq(codeProjectThreads.threadId, threadId)))
    .limit(1);
  return row ?? null;
}

export interface SettleRecordInput {
  burrowId: string;
  connectionId: string;
  threadId: string;
  title: string;
  origin: CodeThreadOrigin;
  why: CodeSettleWhy;
  source: SettleSource;
  at: Date;
}

/** Records a settle, and marks the thread's record settled. */
export async function recordSettle(db: Db | Tx, input: SettleRecordInput): Promise<void> {
  await dbWrite(db, async (w) => {
    await w
      .insert(codeProjectSettles)
      .values({ ...input, mode: 'settled' })
      .onConflictDoUpdate({
        target: [codeProjectSettles.connectionId, codeProjectSettles.threadId],
        set: { mode: 'settled', why: input.why, source: input.source, at: input.at, title: input.title },
      });
    await w
      .update(codeProjectThreads)
      .set({ settledAt: input.at, updatedAt: input.at })
      .where(
        and(
          eq(codeProjectThreads.connectionId, input.connectionId),
          eq(codeProjectThreads.threadId, input.threadId),
        ),
      );
  });
}
