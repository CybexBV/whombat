/**
 * Per-thread agent engine storage (`chat_thread_engines`), kept apart from model choice (`chat_thread_runtimes`).
 *
 * Digger is the default engine for every new top-level thread in any room, and existing Hermes threads silently
 * switch to Digger at claim time. Deleting the root message cascades the row away.
 */
import type { AgentEngine } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { chatThreadEngines } from '../db/schema/index';
import type { ConversationRow } from '../read/conversations';

/** The engine stored for a thread root, or Digger when none was stored. */
export async function threadEngineOf(
  db: Db | Tx,
  threadRootId: string | null | undefined,
): Promise<AgentEngine> {
  if (!threadRootId) return 'digger';
  const [row] = await db
    .select({ engine: chatThreadEngines.engine })
    .from(chatThreadEngines)
    .where(eq(chatThreadEngines.rootId, threadRootId));
  return row?.engine ?? 'digger';
}

/** Records a thread's starting engine once (never overwrites an existing choice). */
export async function recordThreadEngine(
  tx: Tx,
  args: {
    rootId: string;
    burrowId: string;
    conversationId: string;
    engine: AgentEngine;
    now: Date;
  },
): Promise<void> {
  await tx
    .insert(chatThreadEngines)
    .values({
      rootId: args.rootId,
      burrowId: args.burrowId,
      conversationId: args.conversationId,
      engine: args.engine,
      createdAt: args.now,
    })
    .onConflictDoNothing({ target: chatThreadEngines.rootId });
}

/** Records `digger` for every new top-level thread in any room. */
export async function recordNewChatThreadEngine(
  ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow' | 'now'>,
  conversation: Pick<ConversationRow, 'id' | 'kind' | 'taskKey' | 'dmAgentId' | 'dmPersonId'>,
  rootId: string,
): Promise<void> {
  await recordThreadEngine(ctx.tx, {
    rootId,
    burrowId: ctx.burrow.id,
    conversationId: conversation.id,
    engine: 'digger',
    now: ctx.now,
  });
}
