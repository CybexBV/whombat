/**
 * T3 Code watch reads for the runtime's root socket (`managed/chat-root.ts`): returns the watches linked to a chat
 * thread in the order they were armed, keeping `t3_watches` queries inside T3 Code.
 */
import { asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type T3WatchRow, t3Watches } from '../db/schema/index';

const rootThreadWatchColumns = {
  threadId: t3Watches.threadId,
  title: t3Watches.title,
  state: t3Watches.state,
  status: t3Watches.status,
  program: t3Watches.program,
  councilId: t3Watches.councilId,
  armedAt: t3Watches.armedAt,
  runStartedAt: t3Watches.runStartedAt,
  runEndedAt: t3Watches.runEndedAt,
  resultMessageId: t3Watches.resultMessageId,
  finishLine: t3Watches.finishLine,
  finish: t3Watches.finish,
};

export type RootThreadWatch = Pick<T3WatchRow, keyof typeof rootThreadWatchColumns>;

/** T3 Code watches linked to a chat thread root, oldest-armed first. */
export async function threadWatchesForRoot(db: Db | Tx, threadRootId: string): Promise<RootThreadWatch[]> {
  return db
    .select(rootThreadWatchColumns)
    .from(t3Watches)
    .where(eq(t3Watches.threadRootId, threadRootId))
    .orderBy(asc(t3Watches.armedAt));
}
