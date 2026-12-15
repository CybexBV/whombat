/**
 * A thread the Projects place never recorded, read from T3 Code and recorded as T3 Code tells it
 * (docs/decisions/projects-place.md): the person's, or another agent's when it hangs under a parent. One Whombat watches
 * as its own is never recorded as the person's. Used when the person hands such a thread over and when their own words
 * go to it.
 */
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { watchedByWhombat } from '../t3code/handed';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { rec, str } from '../things/words';
import { type CodeProjectThreadRow, codeProjectByT3, recordThreadOrigin, threadRecordOf } from './store';

export interface SeenThread {
  threadId: string;
  projectId: string | null;
  parentThreadId: string | null;
  title: string | null;
}

/** What T3 Code says of the thread; null when it has no such thread. Any other failure throws. */
export async function seenThreadOf(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<SeenThread | null> {
  let thread: Record<string, unknown>;
  try {
    const body = await callT3(services, connection, 't3_thread_read', {
      threadId,
      view: 'activity',
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    });
    thread = rec(rec(body).thread);
  } catch (err) {
    if (err instanceof T3Failure && err.code === 'thread_not_found') return null;
    throw err;
  }
  if (str(thread.threadId) !== threadId) return null;
  return {
    threadId,
    projectId: str(thread.projectId),
    parentThreadId: str(thread.parentThreadId),
    title: str(thread.title)?.slice(0, 160) ?? null,
  };
}

/**
 * Records a thread T3 Code told of, with its code project when the place knows that T3 Code project. The record, or
 * null when Whombat watches the thread as its own (it isn't the person's to give or to write to through this).
 */
export async function recordSeenThread(
  services: Services,
  burrowId: string,
  connection: CatalogConnectionRow,
  seen: SeenThread,
): Promise<CodeProjectThreadRow | null> {
  const { db } = services;
  if (await watchedByWhombat(db, connection.id, seen.threadId)) return null;
  const project = seen.projectId ? await codeProjectByT3(db, connection.id, seen.projectId) : null;
  await recordThreadOrigin(db, {
    burrowId,
    connectionId: connection.id,
    threadId: seen.threadId,
    origin: seen.parentThreadId ? 'other_agent' : 'person',
    t3ProjectId: seen.projectId,
    codeProjectId: project?.burrowId === burrowId ? project.id : null,
    parentThreadId: seen.parentThreadId,
    title: seen.title,
    at: services.clock(),
  });
  return threadRecordOf(db, connection.id, seen.threadId);
}
