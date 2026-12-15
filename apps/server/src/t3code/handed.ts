/**
 * Watches of the person's own threads they handed to the agent (docs/decisions/projects-place.md). While a thread is
 * handed, Whombat watches it as it watches a hand-over, from the project's chat: what it does wakes the agent there. It
 * has no finish line and its end posts no result message, because the thread and its work stay the person's; the agent
 * tells them in the project chat what came of it. Taking it back deletes the watch. Each runs in the caller's commit.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db } from '../db/client';
import { t3Watches } from '../db/schema/index';

export interface HandedWatch {
  connectionId: string;
  threadId: string;
  title: string | null;
  /** The project's chat: where its wakes go. */
  conversationId: string;
  agentId: string;
  /** Who the wakes are for: the person who handed it, or whose switch did. */
  personId: string;
}

const theWatch = (burrowId: string, connectionId: string, threadId: string) =>
  and(
    eq(t3Watches.burrowId, burrowId),
    eq(t3Watches.connectionId, connectionId),
    eq(t3Watches.threadId, threadId),
  );

/** Watches a handed thread from the project's chat, from what it is doing now; any earlier watch of it is replaced. */
export async function armHandedWatch(ctx: ApplyContext, input: HandedWatch): Promise<void> {
  const place = {
    conversationId: input.conversationId,
    threadRootId: null,
    agentId: input.agentId,
    personId: input.personId,
    reportConversationId: null,
    reportThreadRootId: null,
    state: 'watching' as const,
    wakes: true,
    handed: true,
    // Nothing is known of it yet: its state now is read and told once.
    seenKey: null,
    told: null,
    dispatchId: null,
    originDispatchId: null,
    armedAt: ctx.now,
    checkedAt: null,
    items: 0,
    status: null,
    pending: null,
    asks: null,
    steps: null,
    prs: null,
    runStartedAt: null,
    runEndedAt: null,
    progress: null,
    councilId: null,
    delegationTaskId: null,
    resultMessageId: null,
    reviews: null,
    merge: null,
    finishLine: null,
    finish: null,
    goAheadSince: null,
    goOn: false,
  };
  await ctx.tx
    .insert(t3Watches)
    .values({
      burrowId: ctx.burrow.id,
      connectionId: input.connectionId,
      threadId: input.threadId,
      title: input.title ?? 'A T3 Code thread',
      ...place,
    })
    .onConflictDoUpdate({
      target: [t3Watches.connectionId, t3Watches.threadId],
      set: { ...place, ...(input.title ? { title: input.title } : {}) },
    });
}

/** Whether Whombat watches the thread as one of its own (a hand-over, a follow): such a thread is not the person's to hand. */
export async function watchedByWhombat(db: Db, connectionId: string, threadId: string): Promise<boolean> {
  const [row] = await db
    .select({ handed: t3Watches.handed })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)))
    .limit(1);
  return row !== undefined && !row.handed;
}

/** Stops watching a thread the person took back: the conversation it was told in, or null when it wasn't watched. */
export async function stopHandedWatch(
  ctx: ApplyContext,
  connectionId: string,
  threadId: string,
): Promise<string | null> {
  const [row] = await ctx.tx
    .delete(t3Watches)
    .where(and(theWatch(ctx.burrow.id, connectionId, threadId), eq(t3Watches.handed, true)))
    .returning({ conversationId: t3Watches.conversationId });
  return row?.conversationId ?? null;
}

/**
 * A handed thread was sent something (the agent's words, the person's answer): it is watched again, so what it does
 * next wakes the agent. What the agent was told of it stays known. The conversation it is told in, or null when it
 * isn't watched as handed.
 */
export async function rearmHandedWatch(
  ctx: ApplyContext,
  connectionId: string,
  threadId: string,
): Promise<string | null> {
  const [row] = await ctx.tx
    .update(t3Watches)
    .set({
      state: 'watching',
      armedAt: ctx.now,
      status: null,
      pending: null,
      asks: null,
      steps: null,
      prs: null,
      runStartedAt: null,
      runEndedAt: null,
      goAheadSince: null,
      finish: null,
      progress: sql`case when ${t3Watches.state} = 'idle' then null else ${t3Watches.progress} end`,
    })
    .where(and(theWatch(ctx.burrow.id, connectionId, threadId), eq(t3Watches.handed, true)))
    .returning({ conversationId: t3Watches.conversationId });
  return row?.conversationId ?? null;
}
