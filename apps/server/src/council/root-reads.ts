/**
 * Council reads for the runtime's root socket (`managed/chat-root.ts`): returns the councils linked to a chat thread
 * in creation order, keeping `councils` queries inside Council.
 */
import { asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type CouncilRow, councils } from '../db/schema/index';

const rootThreadCouncilColumns = {
  id: councils.id,
  title: councils.title,
  stage: councils.stage,
  state: councils.state,
  outcome: councils.outcome,
  createdAt: councils.createdAt,
  updatedAt: councils.updatedAt,
  endedAt: councils.endedAt,
};

export type RootThreadCouncil = Pick<CouncilRow, keyof typeof rootThreadCouncilColumns>;

/** Councils linked to a chat thread root, oldest-created first. */
export async function threadCouncilsForRoot(db: Db | Tx, threadRootId: string): Promise<RootThreadCouncil[]> {
  return db
    .select(rootThreadCouncilColumns)
    .from(councils)
    .where(eq(councils.threadRootId, threadRootId))
    .orderBy(asc(councils.createdAt));
}
