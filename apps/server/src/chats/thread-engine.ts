/**
 * Per-thread agent engine storage (`chat_thread_engines`), kept apart from model choice (`chat_thread_runtimes`).
 *
 * A thread keeps the engine it started with: no row means Hermes. When the burrow's `diggerNewChats` switch is on,
 * new private Chat threads started by the owner record `digger` on their root message; deleting that root message
 * cascades the row away.
 */
import { type AgentEngine, DEFAULT_AGENT_ENGINE, diggerNewChatsOn } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { chatThreadEngines } from '../db/schema/index';
import { standingIn } from '../domain/people-on-whombat';
import type { ConversationRow } from '../read/conversations';
import { chatRoomOf } from './rooms';

/** The engine stored for a thread root, or the default (`hermes`) when none was stored. */
export async function threadEngineOf(
  db: Db | Tx,
  threadRootId: string | null | undefined,
): Promise<AgentEngine> {
  if (!threadRootId) return DEFAULT_AGENT_ENGINE;
  const [row] = await db
    .select({ engine: chatThreadEngines.engine })
    .from(chatThreadEngines)
    .where(eq(chatThreadEngines.rootId, threadRootId));
  return row?.engine ?? DEFAULT_AGENT_ENGINE;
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

/**
 * Records `digger` for a new top-level thread opened by the owner in their own private Chat while `diggerNewChats`
 * is on. All other rooms, members and system/agent-opened threads keep the default (`hermes`).
 */
export async function recordNewChatThreadEngine(
  ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow' | 'now'>,
  conversation: Pick<ConversationRow, 'id' | 'kind' | 'taskKey' | 'dmAgentId' | 'dmPersonId'>,
  rootId: string,
): Promise<void> {
  if (!diggerNewChatsOn(ctx.burrow)) return;
  if (ctx.actor.kind !== 'person') return;
  if (chatRoomOf(conversation) !== 'chat') return;
  if (conversation.dmPersonId !== ctx.actor.id) return;
  const standing = await standingIn(ctx.tx, ctx.burrow.id, ctx.actor.id);
  if (standing?.role !== 'owner') return;
  await recordThreadEngine(ctx.tx, {
    rootId,
    burrowId: ctx.burrow.id,
    conversationId: conversation.id,
    engine: 'digger',
    now: ctx.now,
  });
}
