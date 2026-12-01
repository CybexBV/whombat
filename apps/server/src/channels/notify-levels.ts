/**
 * What each person hears about a channel (docs/decisions/notifications.md), as read: their own choice in
 * `channel_notify`, `all` (every new message and reply, the default), `mentions` (mentions and replies in threads they
 * wrote in) or `none`. The owner's level kept on the conversation (`conversations.notify`, from before channels had
 * their own) counts for the owner until they choose here. The change is `./notify.ts`.
 */
import type { NotifyLevel } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { channelNotify } from '../db/schema/index';
import type { ConversationRow } from '../read/conversations';

/** A channel's level until someone chooses. */
export const CHANNEL_NOTIFY_DEFAULT: NotifyLevel = 'all';

/**
 * Each person's own level for one channel, for the people named; `ownerId` falls back to the conversation's own level.
 * Someone without a choice has none in the map (the default applies).
 */
export async function channelLevelsOf(
  db: Db | Tx,
  conversation: Pick<ConversationRow, 'id' | 'notify'>,
  principalIds: readonly string[],
  ownerId: string | null,
): Promise<Map<string, NotifyLevel>> {
  const out = new Map<string, NotifyLevel>();
  if (ownerId && conversation.notify) out.set(ownerId, conversation.notify);
  if (!principalIds.length) return out;
  const rows = await db
    .select({ principalId: channelNotify.principalId, notify: channelNotify.notify })
    .from(channelNotify)
    .where(
      and(
        eq(channelNotify.conversationId, conversation.id),
        inArray(channelNotify.principalId, [...principalIds]),
      ),
    );
  for (const r of rows) out.set(r.principalId, r.notify);
  return out;
}

/** One viewer's level on each of the channels named (the owner's conversation level when they chose none here). */
export async function viewerChannelLevels(
  db: Db | Tx,
  viewerId: string,
  rows: readonly Pick<ConversationRow, 'id' | 'notify'>[],
  isOwner: boolean,
): Promise<Map<string, NotifyLevel>> {
  const out = new Map<string, NotifyLevel>();
  if (isOwner) for (const r of rows) if (r.notify) out.set(r.id, r.notify);
  const ids = rows.map((r) => r.id);
  if (!ids.length) return out;
  const own = await db
    .select({ conversationId: channelNotify.conversationId, notify: channelNotify.notify })
    .from(channelNotify)
    .where(and(eq(channelNotify.principalId, viewerId), inArray(channelNotify.conversationId, ids)));
  for (const r of own) out.set(r.conversationId, r.notify);
  return out;
}
