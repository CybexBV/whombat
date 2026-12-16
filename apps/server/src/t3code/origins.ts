/**
 * Who started each T3 Code thread (docs/decisions/t3code.md): Whombat's own launches are recorded the moment T3 Code
 * answers with the thread (`recordLaunchOrigin`, from the two places every launch passes: the connection call and the
 * server's own `callT3`), and the threads Whombat already started before the record existed are filled in at the start
 * (`origins-backfill.ts`). A thread Whombat has no record of is the person's. The scheduled tasks Whombat makes are
 * recorded from their answer the same way (`recordTaskOrigin`). The guard (`guard.ts`) reads the records: only a thread
 * or a task Whombat started is Whombat's to change.
 */
import { T3_THREAD_ID_MAX } from '@whombat/core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { codeProjectThreadColumns, codeProjectThreads } from '../db/schema/index';
import type { Services } from '../services';
import { type CodeProjectThreadRow, recordThreadOrigin, recordWhombatTask } from './store';

/** The contract's longest T3 Code thread and project ids: a longer one isn't recorded, so the page never carries it. */
const MAX_ID = T3_THREAD_ID_MAX;
const MAX_PROJECT_ID = 200;
const MAX_TITLE = 160;
/** At most this many of Whombat's threads of a project are read at once. */
const WHOMBAT_THREADS_MAX = 200;

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null;
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The thread a `t3_thread_launch` answer started, with its project and title; null when it names none. Pure. */
export function launchedThreadOf(
  args: Readonly<Record<string, unknown>>,
  body: unknown,
): { threadId: string; t3ProjectId: string | null; title: string | null } | null {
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
 * Records that Whombat started the thread a launch's answer names. `sentAt`: when the launch was sent; a thread Whombat
 * already knew from before then stays whose it was. Never throws: a record that couldn't be written leaves the thread
 * counted as the person's (the guard then refuses changes to it), never the other way round.
 */
export async function recordLaunchOrigin(
  services: Pick<Services, 'db' | 'log' | 'clock'>,
  connection: { id: string; burrowId: string; catalogId: string },
  args: Readonly<Record<string, unknown>>,
  body: unknown,
  launch: { sentAt: Date },
): Promise<void> {
  if (connection.catalogId !== 't3code') return;
  const launched = launchedThreadOf(args, body);
  if (!launched) return;
  try {
    const recorded = await recordThreadOrigin(services.db, {
      burrowId: connection.burrowId,
      connectionId: connection.id,
      threadId: launched.threadId,
      origin: 'whombat',
      t3ProjectId: launched.t3ProjectId,
      title: launched.title,
      launchedAt: launch.sentAt,
      at: services.clock(),
    });
    if (!recorded)
      services.log.warn(
        { connectionId: connection.id },
        't3 code: a launch answered with a thread known from before it, which stays whose it was',
      );
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.name : 'error', connectionId: connection.id },
      't3 code: could not record a launched thread',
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
      't3 code: could not record a scheduled task Whombat made',
    );
  }
}

/** Whombat's own threads of the burrow on these T3 Code projects (one connection), the newest first. */
export async function whombatThreadsOf(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  t3ProjectIds: readonly string[],
): Promise<CodeProjectThreadRow[]> {
  if (!t3ProjectIds.length) return [];
  return db
    .select(codeProjectThreadColumns)
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.burrowId, burrowId),
        eq(codeProjectThreads.connectionId, connectionId),
        eq(codeProjectThreads.origin, 'whombat'),
        inArray(codeProjectThreads.t3ProjectId, [...t3ProjectIds]),
      ),
    )
    .orderBy(desc(codeProjectThreads.firstSeenAt))
    .limit(WHOMBAT_THREADS_MAX);
}
