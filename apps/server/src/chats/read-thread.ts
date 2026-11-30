/**
 * Reading a thread of the person's Chat or Feedback room, or of a channel (`chats.readThread`, `channels.readThread`,
 * docs/decisions/thread-unread.md): private per-viewer state, like a room's read marker. It moves the thread's marker
 * (never backwards) and sends the room's fresh badge to the reader's devices, so a thread read on the phone stops
 * showing as new on the web.
 */
import { MessageId, topics } from '@whombat/core';
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { channelViewer, seesChannel } from '../channels/access';
import { type ApplyContext, defineCommand } from '../commit/types';
import { messages, notifications } from '../db/schema/index';
import { unreadKey } from '../domain/messages';
import { publishNotificationsRead } from '../domain/notification-read';
import { clearReadThreads } from '../domain/notify';
import { notFound } from '../lib/errors';
import { type ConversationRow, loadConversationRow, unreadCounts } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import type { Services } from '../services';
import { chatRoomOf, isChannel } from './rooms';
import { moveThreadReadMark, unreadInThread } from './unread';

/**
 * Whether the caller keeps read markers in a conversation's threads: their own Chat or Feedback room, or a channel they
 * see on the Whombat (`channels/access.ts`).
 */
export async function readsThreads(
  ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow'>,
  conv: ConversationRow,
): Promise<boolean> {
  if (conv.burrowId !== ctx.burrow.id) return false;
  if (isChannel(conv)) {
    const viewer = await channelViewer(ctx.tx, ctx.burrow.id, ctx.actor.id);
    return viewer !== null && (await seesChannel(ctx.tx, viewer, conv));
  }
  return conv.dmPersonId === ctx.actor.id && chatRoomOf(conv) !== null;
}

/**
 * The reader's fresh badge of a conversation, to their own devices only: reading or marking unread changes nobody
 * else's count, so nobody else is sent one.
 */
export async function publishReaderUnread(
  services: Services,
  conversationId: string,
  readerId: string,
): Promise<void> {
  const counts = (await unreadCounts(services.db, readerId, [conversationId])).get(conversationId);
  services.bus.publish({
    topic: topics.me(readerId),
    event: {
      type: 'conversation.unread',
      conversationId,
      unread: counts?.unread ?? 0,
      mentions: counts?.mentions ?? 0,
    },
    eventId: null,
    at: services.clock().toISOString(),
    outboxId: null,
  });
}

/**
 * A channel's thread read: the reader's notifications about its messages up to there are read too, on every device of
 * theirs, and their phones drop the thread's notifications, as when the owner's app reads a thread of their own room.
 * A member's app can't mark notifications read itself (it never sees an Inbox), so the server does it here.
 */
async function readChannelNotifications(
  ctx: ApplyContext,
  conversationId: string,
  rootId: string,
  upToOrd: number,
): Promise<void> {
  const readerId = ctx.actor.id;
  const inThread = ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        or(eq(messages.id, rootId), eq(messages.threadRootId, rootId)),
        lte(messages.ord, upToOrd),
      ),
    );
  const read = await ctx.tx
    .update(notifications)
    .set({ readAt: ctx.now })
    .where(
      and(
        eq(notifications.principalId, readerId),
        isNull(notifications.readAt),
        inArray(notifications.messageId, inThread),
      ),
    )
    .returning({ id: notifications.id });
  if (read.length === 0) return;
  const ids = read.map((r) => r.id);
  await publishNotificationsRead(ctx, readerId, { ids });
  const services = ctx.services;
  ctx.after(() =>
    clearReadThreads(services, readerId, ids).catch((err) =>
      services.log.warn({ err: String(err) }, 'could not clear read threads'),
    ),
  );
}

export const readThread = defineCommand({
  name: 'read_thread',
  schema: z.object({ rootId: MessageId, messageId: MessageId }),
  async apply(tx, ctx, input) {
    const row = await loadMessageRow(tx, input.messageId);
    const rootId = row ? (row.threadRootId ?? row.id) : null;
    const conv =
      row && rootId === input.rootId && row.burrowId === ctx.burrow.id
        ? await loadConversationRow(tx, row.conversationId)
        : undefined;
    // Only a thread of the caller's own room, or of a channel; anything else isn't theirs to name.
    if (!row || !conv || !(await readsThreads(ctx, conv))) throw notFound('Thread');
    await moveThreadReadMark(tx, ctx.actor.id, input.rootId, row.ord, ctx.now);
    if (isChannel(conv)) await readChannelNotifications(ctx, conv.id, input.rootId, row.ord);
    const [unread, room] = await Promise.all([
      unreadInThread(tx, ctx.actor.id, conv.id, input.rootId),
      unreadCounts(tx, ctx.actor.id, [conv.id]),
    ]);
    const services = ctx.services;
    const readerId = ctx.actor.id;
    // After the room's badges counted before this commit, so a stale count never lands after this one.
    ctx.background(
      'unread badges',
      () => publishReaderUnread(services, conv.id, readerId),
      unreadKey(conv.id),
    );
    return {
      conversationId: conv.id,
      rootId: input.rootId,
      unread,
      roomUnread: room.get(conv.id)?.unread ?? 0,
    };
  },
});
