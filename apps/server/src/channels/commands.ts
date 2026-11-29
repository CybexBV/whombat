/**
 * Making and changing channels (docs/decisions/members-channels.md): only the owner makes one, renames it, changes
 * its topic or whether the assistant answers every message there, and archives it or brings it back. Each change is a
 * signed event with ids only, and everyone on the Whombat hears `channels.changed` on their `me` topic, so their apps
 * read `channels.list` again.
 */
import {
  AssistantListens,
  ChannelName,
  ChannelTopic,
  ConversationId,
  channelSlug,
  newId,
  topics,
} from '@whombat/core';
import { and, eq, isNull, like, or } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../commit/types';
import { defineCommand } from '../commit/types';
import { conversations } from '../db/schema/index';
import { ownerOnlyError, peopleOnWhombat } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
import { channelRow } from './view';

/** The signed events (ids only, never names or topics). */
export const CHANNEL_CREATED_EVENT = 'channel.created';
export const CHANNEL_UPDATED_EVENT = 'channel.updated';

/** What the owner hears while channels wait for the next update. */
export const CHANNELS_LATER_TEXT = 'Channels come with the next update of this Whombat.';

/** What a member hears when they try what only the owner does. */
export const OWNER_ONLY_TEXT = 'Only the owner of this Whombat makes and changes channels.';

/** The refusal of something only the owner does (`not_allowed`, application code `owner_only`). */
export function ownerOnly() {
  return ownerOnlyError(OWNER_ONLY_TEXT);
}

/** The caller is the owner, or the refusal is thrown. */
export async function requireOwner(ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow'>): Promise<void> {
  if (ctx.actor.kind !== 'person') throw ownerOnly();
  const owner = await thePerson(ctx.tx, ctx.burrow.id);
  if (owner?.id !== ctx.actor.id) throw ownerOnly();
}

/** Tells everyone on the Whombat that a channel changed: their apps read the list again. */
async function publishChannelsChanged(ctx: ApplyContext, conversationId: string, eventId: string) {
  for (const person of await peopleOnWhombat(ctx.tx, ctx.burrow.id))
    ctx.publish(topics.me(person.id), { type: 'channels.changed', conversationId }, { eventId });
}

/** A slug no other channel has: `general`, then `general-2` (the slugs index is per burrow and kind). */
async function freeSlug(ctx: ApplyContext, name: string, exceptId?: string): Promise<string> {
  const base = channelSlug(name);
  const rows = await ctx.tx
    .select({ id: conversations.id, slug: conversations.slug })
    .from(conversations)
    .where(
      and(
        eq(conversations.burrowId, ctx.burrow.id),
        eq(conversations.kind, 'channel'),
        isNull(conversations.taskKey),
        or(eq(conversations.slug, base), like(conversations.slug, `${base}-%`)),
      ),
    );
  const taken = new Set(rows.filter((r) => r.id !== exceptId).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export const createChannel = defineCommand({
  name: 'create_channel',
  schema: z.object({ name: ChannelName, topic: ChannelTopic.optional() }),
  async apply(tx, ctx, input) {
    await requireOwner(ctx);
    // A channel is where members talk: none is made while the release the box would go back to doesn't know members.
    if (!(await ctx.services.newerAutomations.membersReady()))
      throw new ApiError('conflict', CHANNELS_LATER_TEXT, { details: { code: 'members_later' } });
    const id = newId('conversation');
    await tx.insert(conversations).values({
      id,
      burrowId: ctx.burrow.id,
      kind: 'channel',
      slug: await freeSlug(ctx, input.name),
      title: input.name,
      topic: input.topic ?? '',
      createdAt: ctx.now,
    });
    const event = await ctx.emit({
      type: CHANNEL_CREATED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: { conversationId: id },
    });
    await publishChannelsChanged(ctx, id, event.id);
    return { conversationId: id };
  },
});

export const updateChannel = defineCommand({
  name: 'update_channel',
  schema: z.object({
    conversationId: ConversationId,
    name: ChannelName.optional(),
    topic: ChannelTopic.optional(),
    assistantListens: AssistantListens.optional(),
    archived: z.boolean().optional(),
  }),
  async apply(tx, ctx, input) {
    await requireOwner(ctx);
    const row = await channelRow(tx, ctx.burrow.id, input.conversationId);
    const set: Partial<typeof conversations.$inferInsert> = {};
    const changed: string[] = [];
    if (input.name !== undefined && input.name !== row.title) {
      set.title = input.name;
      set.slug = await freeSlug(ctx, input.name, row.id);
      changed.push('name');
    }
    if (input.topic !== undefined && input.topic !== row.topic) {
      set.topic = input.topic;
      changed.push('topic');
    }
    if (
      input.assistantListens !== undefined &&
      input.assistantListens !== (row.assistantListens ?? 'mentions')
    ) {
      // `mentions` is the default: kept as null.
      set.assistantListens = input.assistantListens === 'all' ? 'all' : null;
      changed.push('assistantListens');
    }
    if (input.archived !== undefined && input.archived !== (row.chatArchivedAt !== null)) {
      set.chatArchivedAt = input.archived ? ctx.now : null;
      changed.push('archived');
    }
    if (!changed.length) return { conversationId: row.id, changed };
    await tx.update(conversations).set(set).where(eq(conversations.id, row.id));
    const event = await ctx.emit({
      type: CHANNEL_UPDATED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: { conversationId: row.id, changed },
    });
    await publishChannelsChanged(ctx, row.id, event.id);
    return { conversationId: row.id, changed };
  },
});
