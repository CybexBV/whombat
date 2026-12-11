/** Messages: send (with thread replies and mention dispatch), reactions and read markers. */
import {
  AttachmentId,
  agentPostAsks,
  ChatRuntime,
  ConversationId,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MessageId,
  MessageMore,
  MessageTextInput,
  ReactionValue,
  SUGGESTIONS_MAX,
  Suggestion,
  topics,
} from '@whombat/core';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstMessageChoice, storeFirstMessageChoice } from '../chats/runtime';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { messages, notifications, reactions, readStates } from '../db/schema/index';
import { enqueueInSession } from '../domain/dispatch';
import { postMessage, unreadKey } from '../domain/messages';
import { publishNotificationsRead } from '../domain/notification-read';
import { clearReadThreads } from '../domain/notify';
import { dropSvgCopies } from '../domain/svg-copies';
import { attachScheduleCard, joinRepeatedPost, postingTurn, waitingScheduleCard } from '../domain/turn-post';
import { askedFrom, personWake } from '../domain/wake';
import { claimAttachments, linkAttachments, svgFileTexts } from '../files/commands';
import { publishHomeChanged } from '../home/notify';
import { assertQuestionWaits } from '../home/question-answer';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { countNudge } from '../projects/nudges';
import { loadConversationRow, unreadCounts } from '../read/conversations';
import { aggregateReactions, loadMessageRow, loadMessages, type MessageRow } from '../read/messages';
import { loadPrincipalRow } from '../read/principals';
import { financeOrGone } from '../runtime/finance-mark';
import { outsidersWrote } from '../runtime/outsiders-marks';
import type { Services } from '../services';
import { settleAgentStatus } from './agent-status';

export const sendMessage = defineCommand({
  name: 'send_message',
  schema: z.object({
    conversationId: ConversationId,
    /** May be empty when the message carries attachments. */
    text: MessageTextInput.default(''),
    threadRootId: MessageId.optional(),
    attachmentIds: z.array(AttachmentId).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
    clientId: z.string().min(1).max(64).optional(),
    /** Agents only (the MCP tools); dropped on a person's message. */
    suggestions: z.array(Suggestion).max(SUGGESTIONS_MAX).optional(),
    /** Agents only: what a short reply left out (docs/decisions/concise-replies.md); dropped on a person's message. */
    more: MessageMore.shape.hint.optional(),
    /**
     * Agents only: the message asks a person something. Left out, a question with quick replies asks
     * (docs/decisions/dusty-replies.md).
     */
    asks: z.boolean().optional(),
    /**
     * People only: what answers the thread this top-level message starts in their own Chat (contracts 0.96.1 CT-469,
     * chat-runtime.md CR-02); ignored anywhere else — on a reply too, so it never moves a started thread to another
     * provider (hermes-native.md HN-06, HN-L02).
     */
    runtime: ChatRuntime.optional(),
    /** People only: the assistant's question this answers from the Inbox; posted only while it still waits. */
    question: MessageId.optional(),
  }),
  async apply(tx, ctx, input) {
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    if (input.question && ctx.actor.kind === 'person')
      await assertQuestionWaits(ctx, conversation, {
        questionId: input.question,
        threadRootId: input.threadRootId ?? null,
        clientId: input.clientId ?? null,
      });
    const attachmentIds = [...new Set(input.attachmentIds ?? [])];
    if (attachmentIds.length && input.clientId) {
      // A retry of a send that went through: its files are on that message already.
      const [existing] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversation.id),
            eq(messages.authorId, ctx.actor.id),
            eq(messages.clientId, input.clientId),
          ),
        );
      if (existing) return { id: existing.id, dispatches: [] };
    }
    // The new thread's choice of what answers, checked before anything is posted (chat-runtime-server.md CR-S06).
    const choice = await firstMessageChoice(ctx, conversation, input);
    // Ready uploads of the sender for this conversation, on no message yet (docs/decisions/bp-attachments.md).
    const files = attachmentIds.length ? await claimAttachments(tx, ctx, conversation.id, attachmentIds) : [];
    // An agent's SVG file and the same SVG in a fenced block would show the drawing twice: the file stays (MS-D01).
    const text =
      ctx.actor.kind === 'agent' && files.length
        ? dropSvgCopies(input.text, await svgFileTexts(ctx, files))
        : input.text;
    const suggestions = input.suggestions ?? [];
    // An agent's question with quick replies asks the person (dusty-replies.md): it waits for their answer in the
    // Inbox and Chat's Waiting, and keeps its thread from settling by itself. Buttons under a statement (“Undo”) wait
    // for nobody; the agent's own `asks` wins.
    const asks = ctx.actor.kind === 'agent' && agentPostAsks({ text, suggestions, asks: input.asks });
    const threadRootId = input.threadRootId ?? null;
    // In a turn, one message where it can be: the same answer again joins the one posted, a schedule's card joins
    // the reply it waited for.
    const turnId = postingTurn(ctx);
    if (turnId && !files.length) {
      const joined = await joinRepeatedPost(ctx, {
        turnId,
        conversationId: conversation.id,
        threadRootId,
        text,
        suggestions,
        more: input.more ?? null,
        asks,
        asksSaid: input.asks !== undefined,
      });
      if (joined) return { ...joined, dispatches: [] };
    }
    const scheduled = turnId
      ? await waitingScheduleCard(ctx, { turnId, conversationId: conversation.id, threadRootId })
      : null;
    const posted = await postMessage(ctx, {
      conversation,
      text,
      threadRootId,
      clientId: input.clientId ?? null,
      attachmentIds,
      suggestions,
      more: input.more ?? null,
      asks,
      ...(scheduled ? { card: scheduled.card } : {}),
    });
    if (scheduled) await attachScheduleCard(ctx, scheduled.scheduleId, posted.id);
    await linkAttachments(tx, ctx, posted.id, files);
    // The final transaction hook queues the turn after its model choice and attachments are stored.
    await storeFirstMessageChoice(ctx, choice, posted.id);
    // A person's word in a running project's thread that Whombat didn't wait for counts (projects.md).
    if (threadRootId) await countNudge(tx, ctx, conversation.id, threadRootId);
    return posted;
  },
});

/**
 * Posts what Whombat says about work as `actorId` in the thread it was asked in (task-feedback.md TF-04): Chat and
 * channels are threaded, and a post without a thread starts a new one at the top. At the top when `threadRootId` is
 * null (a flat conversation) or the thread is gone by now (its first message deleted). Throws as the commit does.
 */
export async function sendInThread(
  services: Services,
  m: { burrowId: string; actorId: string; conversationId: string; threadRootId: string | null; text: string },
): Promise<void> {
  const root = m.threadRootId ? await loadMessageRow(services.db, m.threadRootId) : null;
  const threadRootId = root?.conversationId === m.conversationId ? root.id : null;
  await services.pipeline.commit(
    sendMessage,
    { conversationId: m.conversationId, text: m.text, ...(threadRootId ? { threadRootId } : {}) },
    { burrowId: m.burrowId, actorId: m.actorId },
  );
}

/**
 * “More detail” under an agent's short reply (docs/decisions/concise-replies.md): the first person to ask marks
 * the offer taken and wakes the agent (`expand`) to post the detail where the short reply is. A second ask, or
 * one that lost the race, changes nothing.
 */
export const requestMore = defineCommand({
  name: 'request_more',
  schema: z.object({ messageId: MessageId }),
  async apply(tx, ctx, input) {
    const row = await loadMessageRow(tx, input.messageId);
    if (!row || row.burrowId !== ctx.burrow.id) throw notFound('Message');
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can ask for more detail.');
    // Outsiders' input wrote it (also one the mark missed: `outsidersWrote`): its offer never reaches a person's turn.
    if (row.outsidersRun || row.provenance || !row.more || (await outsidersWrote(tx, row.id)))
      throw badRequest('There is no more detail to this message.');
    const author = await loadPrincipalRow(tx, row.authorId);
    if (author?.kind !== 'agent') throw badRequest('There is no more detail to this message.');
    // Asking for more wakes the assistant: in a channel only someone who may ask it does, as their own turn.
    const conversation = await loadConversationRow(tx, row.conversationId);
    if (!conversation) throw notFound('Message');
    const asker = await personWake(tx, ctx.burrow.id, conversation, ctx.actor.id);
    if (!asker) throw forbidden('Only people who may ask the assistant can ask it for more detail.');
    // The detail carries on the turn that wrote the short reply: capped when that one was, whoever asks for more. It is
    // the turn of the person who asks for it, so a member removed since doesn't cancel the owner's request.
    const origin = await askedFrom(tx, { messageId: row.id });
    const asked = {
      askedById: asker.askedById ?? origin.askedById,
      capped: asker.capped || origin.capped,
    };
    const load = async () => {
      const [message] = await loadMessages(tx, [(await loadMessageRow(tx, row.id)) ?? row], ctx.actor.id);
      if (!message) throw notFound('Message');
      return message;
    };
    if (row.more.requestedAt) return load();

    const more = { ...row.more, requestedById: ctx.actor.id, requestedAt: ctx.now.toISOString() };
    const [taken] = await tx
      .update(messages)
      .set({ more })
      .where(and(eq(messages.id, row.id), sql`${messages.more}->>'requestedAt' is null`))
      .returning({ id: messages.id });
    if (!taken) return load();
    const event = await ctx.emit({
      type: 'message.more_requested',
      kind: 'Messages',
      text: null,
      where: null,
      aboutId: author.id,
      payload: { messageId: row.id },
    });
    const message = await load();
    // The conversation's frame is everyone's: as the owner reads it, each member's copy is made from it on the way.
    const [shared] = await loadMessages(tx, [(await loadMessageRow(tx, row.id)) ?? row], null);
    ctx.publish(
      topics.conversation(row.conversationId),
      { type: 'message.updated', message: shared ?? message },
      { eventId: event.id },
    );

    const burrowId = ctx.burrow.id;
    const actorId = ctx.actor.id;
    const at = ctx.now;
    // The detail goes where the short reply is: its thread, or the conversation itself. Where it is asked for decides
    // where the turn comes from, not the turn that wrote the reply: More detail on the phone under an answer the desk got
    // is a phone turn (the request names the reply, and a reply's own turn is carried on only when a caller says so).
    await enqueueInSession(ctx, {
      burrowId,
      causedById: actorId,
      conversationId: row.conversationId,
      messageId: row.id,
      threadRootId: row.threadRootId,
      requests: [{ agentId: author.id, trigger: 'expand' }],
      at,
      ...asked,
    });
    return message;
  },
});

/**
 * “Ignore” under an agent's question: the person doesn't want to answer it. The message keeps its words but loses its
 * quick replies and stops asking, so nothing waits on it any more (the Inbox, Chat's Waiting, the agent's status), and
 * the agent isn't woken. Ignoring a message that asks nothing and offers nothing changes nothing.
 */
export const ignoreQuestion = defineCommand({
  name: 'ignore_question',
  schema: z.object({ messageId: MessageId }),
  async apply(tx, ctx, input) {
    const row = await loadMessageRow(tx, input.messageId);
    if (!row || row.burrowId !== ctx.burrow.id) throw notFound('Message');
    if (ctx.actor.kind !== 'person') throw forbidden('Only a person can ignore a question.');
    const load = async () => {
      const [message] = await loadMessages(tx, [(await loadMessageRow(tx, row.id)) ?? row], ctx.actor.id);
      if (!message) throw notFound('Message');
      return message;
    };
    if (!row.asks && !row.suggestions.length) return load();
    const author = await loadPrincipalRow(tx, row.authorId);
    if (author?.kind !== 'agent') return load();
    const conversation = await loadConversationRow(tx, row.conversationId);
    if (!conversation) throw notFound('Message');

    await tx.update(messages).set({ asks: false, suggestions: [] }).where(eq(messages.id, row.id));
    const event = await ctx.emit({
      type: 'message.question_ignored',
      kind: 'Messages',
      text: null,
      where: null,
      aboutId: author.id,
      payload: { messageId: row.id },
    });
    const message = await load();
    // The conversation's frame is everyone's: as the owner reads it, each member's copy is made from it on the way.
    const [shared] = await loadMessages(tx, [(await loadMessageRow(tx, row.id)) ?? row], null);
    ctx.publish(
      topics.conversation(row.conversationId),
      { type: 'message.updated', message: shared ?? message },
      { eventId: event.id },
    );
    // The question leaves the Inbox, and the agent may not be waiting any more, as when the person answers it.
    const people = [ctx.actor.id, conversation.dmPersonId].filter((id): id is string => !!id);
    publishHomeChanged(ctx, people, ['needsYou', 'working']);
    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const agentId = author.id;
    ctx.after(async () => {
      const agent = await loadPrincipalRow(services.db, agentId);
      if (agent?.status !== 'waiting') return;
      await services.pipeline.commit(settleAgentStatus, {}, { burrowId, actorId: agentId });
    });
    return message;
  },
});

export const reactToMessage = defineCommand({
  name: 'react',
  schema: z.object({ messageId: MessageId, value: ReactionValue, on: z.boolean() }),
  async apply(tx, ctx, input) {
    const row = await loadMessageRow(tx, input.messageId);
    if (!row || row.burrowId !== ctx.burrow.id) throw notFound('Message');
    // A deleted message takes no reactions.
    if (row.deletedAt) throw notFound('Message');
    if (input.on) {
      await tx
        .insert(reactions)
        .values({
          messageId: row.id,
          principalId: ctx.actor.id,
          value: input.value,
          burrowId: ctx.burrow.id,
          createdAt: ctx.now,
        })
        .onConflictDoNothing();
    } else {
      await tx
        .delete(reactions)
        .where(
          and(
            eq(reactions.messageId, row.id),
            eq(reactions.principalId, ctx.actor.id),
            eq(reactions.value, input.value),
          ),
        );
    }
    // A reaction is up to 32 characters the person typed: on a Finance answer or card it can name what the books
    // showed, so the signed event says which message only. A card's mark is read after the row, so one deleted
    // meanwhile counts as Finance.
    const finance =
      row.finance || (row.card?.kind === 'approval' && (await financeOrGone(tx, [row.id])).has(row.id));
    const event = await ctx.emit({
      type: 'message.reacted',
      kind: 'Messages',
      text: null,
      where: null,
      payload: { messageId: row.id, ...(finance ? {} : { value: input.value }), on: input.on },
    });
    const [message] = await loadMessages(tx, [row], null);
    if (message)
      ctx.publish(
        topics.conversation(row.conversationId),
        { type: 'message.updated', message },
        {
          eventId: event.id,
        },
      );
    const rows = await tx
      .select({ value: reactions.value, principalId: reactions.principalId })
      .from(reactions)
      .where(eq(reactions.messageId, row.id))
      .orderBy(asc(reactions.createdAt));
    return aggregateReactions(rows, ctx.actor.id);
  },
});

/** Moves `principalId`'s read marker in the message's conversation to it, never backwards. */
export async function moveReadMark(
  tx: Tx,
  principalId: string,
  row: Pick<MessageRow, 'id' | 'conversationId' | 'createdAt' | 'ord'>,
  now: Date,
): Promise<void> {
  const [current] = await tx
    .select()
    .from(readStates)
    .where(and(eq(readStates.conversationId, row.conversationId), eq(readStates.principalId, principalId)));
  if (current && current.lastReadOrd !== null && current.lastReadOrd >= row.ord) return;
  await tx
    .insert(readStates)
    .values({
      conversationId: row.conversationId,
      principalId,
      lastReadMessageId: row.id,
      lastReadAt: row.createdAt,
      lastReadOrd: row.ord,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [readStates.conversationId, readStates.principalId],
      set: { lastReadMessageId: row.id, lastReadAt: row.createdAt, lastReadOrd: row.ord, updatedAt: now },
    });
}

/** Marks the viewer's unread top-level message notifications up to `upToOrd` read and clears their push group. */
async function readConversationNotifications(
  ctx: ApplyContext,
  conversationId: string,
  upToOrd: number,
): Promise<void> {
  const viewerId = ctx.actor.id;
  const covered = ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        isNull(messages.threadRootId),
        lte(messages.ord, upToOrd),
      ),
    );
  const read = await ctx.tx
    .update(notifications)
    .set({ readAt: ctx.now })
    .where(
      and(
        eq(notifications.principalId, viewerId),
        isNull(notifications.readAt),
        inArray(notifications.messageId, covered),
      ),
    )
    .returning({ id: notifications.id });
  if (read.length === 0) return;
  const ids = read.map((r) => r.id);
  await publishNotificationsRead(ctx, viewerId, { ids });
  const services = ctx.services;
  ctx.after(() =>
    clearReadThreads(services, viewerId, ids).catch((err) =>
      services.log.warn({ err: String(err) }, 'could not clear read threads'),
    ),
  );
}

/** Private per-viewer state: moves the read marker (never backwards) and refreshes the viewer's badge. */
export const markRead = defineCommand({
  name: 'mark_read',
  schema: z.object({ conversationId: ConversationId, messageId: MessageId }),
  async apply(tx, ctx, input) {
    const row = await loadMessageRow(tx, input.messageId);
    if (!row || row.conversationId !== input.conversationId || row.burrowId !== ctx.burrow.id)
      throw notFound('Message');
    await moveReadMark(tx, ctx.actor.id, row, ctx.now);
    await readConversationNotifications(ctx, input.conversationId, row.ord);
    const counts = (await unreadCounts(tx, ctx.actor.id, [input.conversationId])).get(
      input.conversationId,
    ) ?? {
      unread: 0,
      mentions: 0,
    };
    const services = ctx.services;
    const viewerId = ctx.actor.id;
    // After the room's badges counted before this commit (SV-02), so a stale count never lands after this one.
    ctx.background(
      'unread badge',
      async () => {
        services.bus.publish({
          topic: topics.me(viewerId),
          event: { type: 'conversation.unread', conversationId: input.conversationId, ...counts },
          eventId: null,
          at: services.clock().toISOString(),
        });
      },
      unreadKey(input.conversationId),
    );
    return counts;
  },
});
