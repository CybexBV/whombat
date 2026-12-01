/**
 * `channels.setNotify` (docs/decisions/notifications.md): what a person hears about a channel they see, their own
 * choice; nobody chooses for someone else. How it is read: `./notify-levels.ts`.
 */
import { ConversationId, NotifyLevel } from '@whombat/core';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { channelNotify } from '../db/schema/index';
import { forbidden } from '../lib/errors';
import { publishChannelsChanged } from './commands';
import { CHANNEL_NOTIFY_DEFAULT } from './notify-levels';
import { channelReader, channelRow } from './view';

/**
 * `channels.setNotify`: what the caller hears about a channel they see; null goes back to the default. Like a read
 * marker it is theirs alone (no signed event); their other devices read the list again (`channels.changed`).
 */
export const setChannelNotify = defineCommand({
  name: 'channels.set_notify',
  schema: z.object({ conversationId: ConversationId, notify: NotifyLevel.nullable() }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw forbidden('Only a person chooses what they hear about a channel.');
    const { viewer } = await channelReader(tx, ctx.burrow.id, ctx.actor.id);
    const row = await channelRow(tx, ctx.burrow.id, input.conversationId, viewer);
    // Choosing the default keeps a row all the same: for the owner it must win over the conversation's old level.
    const notify = input.notify ?? CHANNEL_NOTIFY_DEFAULT;
    await tx
      .insert(channelNotify)
      .values({ conversationId: row.id, principalId: ctx.actor.id, notify, updatedAt: ctx.now })
      .onConflictDoUpdate({
        target: [channelNotify.conversationId, channelNotify.principalId],
        set: { notify, updatedAt: ctx.now },
      });
    publishChannelsChanged(ctx, [ctx.actor.id], row.id);
    return { conversationId: row.id, notify };
  },
});
