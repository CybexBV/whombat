/**
 * What goes on from each thread, for its row: the newest live council or checklist (`ChatThread.work`). A thread's row
 * says who is at work, what they do now and how far along it is (docs/decisions/one-chat.md).
 */
import type { ChatThread, ThreadWork } from '@whombat/core';
import { councilThreadWorks } from '../council/reads';
import type { Db } from '../db/client';
import { delegationThreadWorks } from '../delegate/reads';

/**
 * A council or checklist going on from each thread, for its row: the newest live one. A council at its
 * go-ahead or a checklist with a task that waits for the person's OK needs them.
 */
export async function threadWorks(
  db: Db,
  conversationId: string,
  rootIds: readonly string[],
): Promise<Map<string, ThreadWork>> {
  const out = new Map<string, ThreadWork>();
  if (!rootIds.length) return out;
  const [councilWorks, delegationWorks] = await Promise.all([
    councilThreadWorks(db, conversationId, rootIds),
    delegationThreadWorks(db, conversationId, rootIds),
  ]);
  for (const [rootId, work] of councilWorks) out.set(rootId, work);
  for (const [rootId, work] of delegationWorks) if (!out.has(rootId)) out.set(rootId, work);
  return out;
}

/** A thread with the work going on from it. */
export function withWork(thread: ChatThread, work: ThreadWork | undefined): ChatThread {
  return work ? { ...thread, work } : thread;
}
