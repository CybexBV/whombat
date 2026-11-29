/**
 * Reading a thread of the person's Chat or Feedback room, or of a channel (`chats.readThread`, `channels.readThread`,
 * docs/decisions/thread-unread.md): private per-viewer state, like a room's read marker. It moves the thread's marker
 * (never backwards) and sends the room's fresh badge to the reader's devices, so a thread read on the phone stops
 * showing as new on the web.
 */
import { MessageId, topics } from '@whombat/core';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import { unreadKey } from '../domain/messages';
import { standingIn } from '../domain/people-on-whombat';
import { notFound } from '../lib/errors';
import { type ConversationRow, loadConversationRow, unreadCounts } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import type { Services } from '../services';
import { chatRoomOf, isChannel } from './rooms';
import { moveThreadReadMark, unreadInThread } from './unread';

/**
 * Whether the caller keeps read markers in a conversation's threads: their own Chat or Feedback room, or a channel when
 * they are on the Whombat (the owner, or a member not removed).
 */
export async function readsThreads(
  ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow'>,
  conv: ConversationRow,
): Promise<boolean> {
  if (conv.burrowId !== ctx.burrow.id) return false;
  if (isChannel(conv)) return (await standingIn(ctx.tx, ctx.burrow.id, ctx.actor.id)) !== null;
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
