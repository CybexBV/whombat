/**
 * Go-ahead guard for T3 Code threads whose plan waits for the person (docs/decisions/factory.md).
 * Kept small and separate from `brief.ts` so `brief.ts` stays pure.
 */
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { t3Watches } from '../db/schema/index';
import { GO_AHEAD_REFUSAL, goAheadTargetThread, PERSONS_TURN } from './brief';

/** Whether `threadId` on `connectionId` has a watch whose plan currently waits for the person's go-ahead. */
export async function planWaiting(db: Db, connectionId: string, threadId: string): Promise<boolean> {
  const [row] = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.connectionId, connectionId),
        eq(t3Watches.threadId, threadId),
        isNotNull(t3Watches.goAheadSince),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Refuses sending a message or answering a pending question/permission on a thread whose plan waits for the person,
 * unless the turn was started by the person's own message (`PERSONS_TURN`).
 */
export async function goAheadRefusal(
  db: Db,
  connectionId: string,
  tool: string,
  args: Record<string, unknown>,
  trigger: string,
): Promise<string | null> {
  if (PERSONS_TURN.has(trigger)) return null;
  const threadId = goAheadTargetThread(tool, args);
  if (!threadId) return null;
  return (await planWaiting(db, connectionId, threadId)) ? GO_AHEAD_REFUSAL : null;
}
