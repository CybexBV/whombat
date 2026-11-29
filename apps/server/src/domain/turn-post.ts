/**
 * One message per turn where it can be (docs/decisions/dusty-replies.md): before an agent's post in its turn becomes a
 * message of its own, it may be the turn's answer said again, or the reply a schedule's card waits for.
 *
 * - The same words as the turn's last message there: that message is the post. Buttons the new one brings (quick
 *   replies, “More detail”) go onto it instead of a second message, since quick replies show only under the newest
 *   message.
 * - A schedule made in the turn (`agent_schedules.message_id` still null) waits for the reply: the reply carries its
 *   card. A turn that ends without one posts the card on its own (`postWaitingScheduleCards`).
 */
import { type StoredCard, topics } from '@whombat/core';
import { and, asc, desc, eq, isNull, ne, or } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import { agentSchedules, messages } from '../db/schema/index';
import { loadMessageRow, loadMessages, type MessageRow } from '../read/messages';
import { currentDispatchScope } from '../runtime/dispatch-scope';
import { unlinkLocalPaths } from './local-links';

/** The turn the acting agent posts in, when it posts from one. */
export function postingTurn(ctx: Pick<ApplyContext, 'actor'>): string | null {
  if (ctx.actor.kind !== 'agent') return null;
  const scope = currentDispatchScope();
  return scope?.agentId === ctx.actor.id ? scope.dispatchId : null;
}

/** The thread root a post names (its root when it names a reply), or null at the top of the conversation. */
async function rootOf(ctx: ApplyContext, threadRootId: string | null): Promise<string | null> {
  if (!threadRootId) return null;
  const named = await loadMessageRow(ctx.tx, threadRootId);
  return named ? (named.threadRootId ?? named.id) : threadRootId;
}

/**
 * The turn's last message in that place when the post says the same words: it takes the post's buttons and is the
 * post. Null when the post is a message of its own (other words, a file, a card, someone wrote after it).
 */
export async function joinRepeatedPost(
  ctx: ApplyContext,
  post: {
    turnId: string;
    conversationId: string;
    threadRootId: string | null;
    text: string;
    suggestions: readonly string[];
    more: string | null;
    asks: boolean;
  },
): Promise<{ id: string } | null> {
  const root = await rootOf(ctx, post.threadRootId);
  const [last] = await ctx.tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, post.conversationId),
        root ? eq(messages.threadRootId, root) : isNull(messages.threadRootId),
      ),
    )
    .orderBy(desc(messages.ord))
    .limit(1);
  if (!last || !sameTurnWords(last, post, ctx.actor.id)) return null;
  const suggestions = last.suggestions.length ? last.suggestions : [...new Set(post.suggestions)];
  const more =
    last.more ??
    (post.more?.trim()
      ? { hint: unlinkLocalPaths(post.more.trim()), requestedById: null, requestedAt: null }
      : null);
  const asks = last.asks || post.asks || suggestions.length > 0;
  const changed = suggestions !== last.suggestions || more !== last.more || asks !== last.asks;
  if (changed) {
    const [row] = await ctx.tx
      .update(messages)
      .set({ suggestions, more, asks })
      .where(eq(messages.id, last.id))
      .returning();
    const [loaded] = row ? await loadMessages(ctx.tx, [row], null) : [];
    if (loaded)
      ctx.publish(topics.conversation(post.conversationId), { type: 'message.updated', message: loaded });
  }
  return { id: last.id };
}

function sameTurnWords(last: MessageRow, post: { turnId: string; text: string }, agentId: string): boolean {
  return (
    last.authorId === agentId &&
    last.dispatchId === post.turnId &&
    !last.deletedAt &&
    // A schedule's card joined it; any other card is a message of its own.
    (!last.card || last.card.kind === 'schedule') &&
    !last.attachmentIds.length &&
    !last.outsidersRun &&
    !last.provenance &&
    last.text.trim() === unlinkLocalPaths(post.text.trim())
  );
}

/**
 * The card of a schedule the turn made here that still waits for its reply, the oldest first: the post carries it.
 * The caller records the message on the schedule (`attachScheduleCard`).
 */
export async function waitingScheduleCard(
  ctx: ApplyContext,
  post: { turnId: string; conversationId: string; threadRootId: string | null },
): Promise<{ scheduleId: string; card: StoredCard } | null> {
  const root = await rootOf(ctx, post.threadRootId);
  const [waiting] = await ctx.tx
    .select({ id: agentSchedules.id })
    .from(agentSchedules)
    .where(
      and(
        eq(agentSchedules.createdByDispatchId, post.turnId),
        eq(agentSchedules.agentId, ctx.actor.id),
        isNull(agentSchedules.messageId),
        eq(agentSchedules.conversationId, post.conversationId),
        root ? eq(agentSchedules.threadRootId, root) : isNull(agentSchedules.threadRootId),
        // One cancelled before anyone saw it needs no card.
        or(ne(agentSchedules.status, 'ended'), ne(agentSchedules.endedReason, 'cancelled')),
      ),
    )
    .orderBy(asc(agentSchedules.createdAt))
    .limit(1);
  return waiting ? { scheduleId: waiting.id, card: { kind: 'schedule', scheduleId: waiting.id } } : null;
}

/** The message that now carries a schedule's card. */
export async function attachScheduleCard(
  ctx: ApplyContext,
  scheduleId: string,
  messageId: string,
): Promise<void> {
  await ctx.tx.update(agentSchedules).set({ messageId }).where(eq(agentSchedules.id, scheduleId));
}
