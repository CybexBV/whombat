/**
 * One message per turn where it can be (docs/decisions/dusty-replies.md): before an agent's post in its turn becomes a
 * message of its own, it may be the turn's answer said again, or the reply a schedule's card waits for.
 *
 * - The same words as the turn's last message there: that message is the post. Buttons the new one brings (quick
 *   replies, “More detail”) go onto it instead of a second message, since quick replies show only under the newest
 *   message. Not once the turn has Finance in view and that message isn't a Finance answer: the new buttons can carry
 *   the owner's figures, and the message has been read beyond their Chat already, so the post is a Finance answer of
 *   its own (`runtime/finance-view.ts`).
 * - A schedule made in the turn (`agent_schedules.message_id` still null) waits for the reply: the reply carries its
 *   card. When the turn ends, a card still waiting goes onto the turn's latest reply there without one, or on its own
 *   when there is none (`postWaitingScheduleCards`).
 */
import { canonicalizeMentions, type StoredCard, SUGGESTIONS_MAX, topics } from '@whombat/core';
import { and, asc, desc, eq, isNull, ne, or } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import { agentSchedules, dispatches, messageColumns, messages } from '../db/schema/index';
import { loadMessageRow, loadMessages, type MessageRow } from '../read/messages';
import { currentDispatchScope } from '../runtime/dispatch-scope';
import { postedWithFinance } from '../runtime/finance-view';
import { unlinkLocalPaths } from './local-links';
import { mentionTargets } from './messages';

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

/** Messages in one place: a thread, or the top of the conversation. */
function inPlace(conversationId: string, root: string | null) {
  return and(
    eq(messages.conversationId, conversationId),
    root ? eq(messages.threadRootId, root) : isNull(messages.threadRootId),
  );
}

/** Quick replies of two posts as one list: the later post's first, then the earlier's it doesn't have, three at most. */
export function mergedReplies(later: readonly string[], earlier: readonly string[]): string[] {
  return [...new Set([...later, ...earlier])].slice(0, SUGGESTIONS_MAX);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * The turn's last message in that place when the post says the same words: it takes the post's buttons (and a
 * schedule's card still waiting for the reply) and is the post. Null when the post is a message of its own (other
 * words, a file, a card, someone wrote after it). Its `asks`, quick replies and “More detail” are what the message now
 * holds; `asks` is the post's own when the agent said it (`asksSaid`), else the earlier message's or the post's
 * inferred one.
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
    asksSaid: boolean;
  },
): Promise<{ id: string; asks: boolean; suggestions: string[]; more: string | null } | null> {
  const root = await rootOf(ctx, post.threadRootId);
  const [last] = await ctx.tx
    .select(messageColumns)
    .from(messages)
    .where(inPlace(post.conversationId, root))
    .orderBy(desc(messages.ord))
    .limit(1);
  if (!last || !(await sameTurnWords(ctx, last, post))) return null;
  // A run outsiders started offers no buttons (`postMessage`), so the runner can't see its answer's buttons arrive and
  // says it again: the same words are the message already there, as it is.
  if (last.outsidersRun)
    return { id: last.id, asks: last.asks, suggestions: last.suggestions, more: last.more?.hint ?? null };
  if (!last.finance && (await postedWithFinance(ctx.tx, post.turnId))) return null;
  const suggestions = mergedReplies(post.suggestions, last.suggestions);
  const more =
    last.more ??
    (post.more?.trim()
      ? { hint: unlinkLocalPaths(post.more.trim()), requestedById: null, requestedAt: null }
      : null);
  const asks = post.asksSaid ? post.asks : last.asks || post.asks;
  const scheduled = last.card
    ? null
    : await waitingScheduleCard(ctx, {
        turnId: post.turnId,
        conversationId: post.conversationId,
        threadRootId: root,
      });
  const changed =
    !sameList(suggestions, last.suggestions) || more !== last.more || asks !== last.asks || !!scheduled;
  if (changed) {
    await ctx.tx
      .update(messages)
      .set({ suggestions, more, asks, ...(scheduled ? { card: scheduled.card } : {}) })
      .where(eq(messages.id, last.id));
    if (scheduled) await attachScheduleCard(ctx, scheduled.scheduleId, last.id);
    await publishUpdated(ctx, last.id, post.conversationId);
  }
  return { id: last.id, asks, suggestions, more: more?.hint ?? null };
}

/** The same words by the same turn's agent, on a message that may take more buttons. */
async function sameTurnWords(
  ctx: ApplyContext,
  last: MessageRow,
  post: { turnId: string; text: string },
): Promise<boolean> {
  const fits =
    last.authorId === ctx.actor.id &&
    last.dispatchId === post.turnId &&
    !last.deletedAt &&
    // A schedule's card joined it; any other card is a message of its own.
    (!last.card || last.card.kind === 'schedule') &&
    !last.attachmentIds.length &&
    !last.provenance;
  if (!fits) return false;
  // The words as they would be stored (`postMessage`): local links unlinked, mentions written the canonical way.
  const typed = unlinkLocalPaths(post.text.trim());
  if (last.text === typed) return true;
  return last.text === canonicalizeMentions(typed, await mentionTargets(ctx, ctx.burrow.id));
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

/**
 * When the turn ends with a schedule's card still waiting: its latest message in the schedule's place that has no
 * card, which takes the card; null when it posted none there (it answered `NO_REPLY`, or elsewhere). The note saying
 * the turn failed is posted in the turn too but is no reply: a card on it would read as part of the failure.
 */
export async function turnReplyForCard(
  ctx: ApplyContext,
  place: { turnId: string; conversationId: string; threadRootId: string | null },
): Promise<{ id: string } | null> {
  const [turn] = await ctx.tx
    .select({ failure: dispatches.failure })
    .from(dispatches)
    .where(eq(dispatches.id, place.turnId));
  const failureNote = turn?.failure?.messageId ?? null;
  const [reply] = await ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        inPlace(place.conversationId, place.threadRootId),
        eq(messages.dispatchId, place.turnId),
        eq(messages.authorId, ctx.actor.id),
        isNull(messages.card),
        isNull(messages.deletedAt),
        eq(messages.outsidersRun, false),
        isNull(messages.provenance),
        failureNote ? ne(messages.id, failureNote) : undefined,
      ),
    )
    .orderBy(desc(messages.ord))
    .limit(1);
  return reply ?? null;
}

/** Puts a schedule's card on a reply already posted, and tells the screens showing it. */
export async function putScheduleCardOn(
  ctx: ApplyContext,
  reply: { id: string },
  schedule: { id: string; conversationId: string },
): Promise<void> {
  const card: StoredCard = { kind: 'schedule', scheduleId: schedule.id };
  await ctx.tx.update(messages).set({ card }).where(eq(messages.id, reply.id));
  await attachScheduleCard(ctx, schedule.id, reply.id);
  await publishUpdated(ctx, reply.id, schedule.conversationId);
}

async function publishUpdated(ctx: ApplyContext, messageId: string, conversationId: string): Promise<void> {
  const row = await loadMessageRow(ctx.tx, messageId);
  const [loaded] = row ? await loadMessages(ctx.tx, [row], null) : [];
  if (loaded) ctx.publish(topics.conversation(conversationId), { type: 'message.updated', message: loaded });
}
