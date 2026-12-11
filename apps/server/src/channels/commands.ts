/**
 * Making and changing channels (docs/decisions/members-channels.md): the owner or an admin makes one, renames it,
 * changes its topic, whether the assistant answers every message there and who sees it, and archives it or brings it
 * back. Each change is a signed event with ids only, and everyone who saw the channel before or sees it now hears
 * `channels.changed` on their `me` topic, so their apps read `channels.list` again (one taken out drops it).
 *
 * Who sees a channel: `everyone` (no rows) or `picked` (one `channel_members` row per member picked). Opening a channel
 * to everyone clears its rows, so a later `picked` starts from the list sent then, never from a forgotten one; the
 * members sent with `everyone` are ignored. The owner and admins see every channel, so they are never on a list.
 * Narrowing who sees a channel waits while the release the box would go back to after a failed update doesn't know
 * who sees which channel (`refusePickedChannelsLater`); opening one to everyone never waits.
 *
 * Only the owner deletes a channel, and only an archived one with nothing still going on in it (`deleteChannel`): its
 * messages, files, read markers and who-sees-it rows go and its schedules end, while the row stays, marked deleted and
 * seen by nobody, so the runs, approvals and schedules that name it still find their room.
 */
import {
  AssistantListens,
  ChannelMemberIds,
  ChannelName,
  ChannelTopic,
  ChannelVisibility,
  ConversationId,
  channelSlug,
  newId,
  type RealtimeEvent,
  topics,
} from '@whombat/core';
import { and, asc, eq, inArray, isNull, like, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { announceRemoval, removeMessages, threadsHoldingWork } from '../commands/message-edits';
import type { ApplyContext, TxSession } from '../commit/types';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  agentSchedules,
  approvals,
  attachments,
  automationRuns,
  channelMembers,
  channelNotify,
  chatThreadEngines,
  chatThreadRuntimes,
  conversations,
  councils,
  delegations,
  dispatches,
  principals,
  readStates,
  runs,
  t3Watches,
} from '../db/schema/index';
import { ownerOnlyError, peopleOnWhombat } from '../domain/people-on-whombat';
import { publishFilesChanged } from '../files/space-commands';
import { ApiError, badRequest, notFound } from '../lib/errors';
import { channelAccessReady, membersReady } from '../members/release-gate';
import { endSchedule } from '../schedules/commands';
import type { Services } from '../services';
import {
  type ChannelAccessRow,
  channelAudience,
  channelMemberIds,
  channelRoleOf,
  channelViewer,
  seesChannelRow,
  seesEveryChannel,
} from './access';
import { channelRow } from './view';

/** The signed events (ids only, never names or topics). */
export const CHANNEL_CREATED_EVENT = 'channel.created';
export const CHANNEL_UPDATED_EVENT = 'channel.updated';
export const CHANNEL_DELETED_EVENT = 'channel.deleted';

/** What the owner hears while channels wait for the next update. */
export const CHANNELS_LATER_TEXT = 'Channels come with the next update of this Whombat.';

/** What the owner or an admin hears while channels for only some people wait for the next update. */
export const PICKED_CHANNELS_LATER_TEXT =
  'Channels for only some people come with the next update of this Whombat.';

/**
 * Refuses a channel for only some people while the release the box would go back to after a failed update doesn't know
 * who sees which channel: that release would show it to everyone. The apps word it by the members' code, “that comes
 * with the next update”, which they know already.
 */
export async function refusePickedChannelsLater(
  services: Pick<Services, 'releaseCompatibility'>,
): Promise<void> {
  if (!(await channelAccessReady(services.releaseCompatibility)))
    throw new ApiError('conflict', PICKED_CHANNELS_LATER_TEXT, { details: { code: 'members_later' } });
}

/** What a member hears when they try what only the owner and admins do. */
export const OWNER_ONLY_TEXT = 'Only the owner and admins of this Whombat make and change channels.';

/** What an admin hears who tries to delete a channel: removing everyone's words for good is the owner's. */
export const OWNER_DELETES_TEXT = 'Only the owner of this Whombat deletes a channel. You can archive it.';

/** What the owner hears who deletes a channel that isn't archived (`channel_not_archived`). */
export const NOT_ARCHIVED_TEXT = 'Archive this channel first, then delete it.';

/** What the owner hears while something in the channel is still going on or waits for someone (`channel_busy`). */
export const CHANNEL_BUSY_TEXT =
  'Something in this channel is still going on or waits for someone. Delete it once that’s done.';

/** What someone hears who picks a person who isn't a member here (an admin sees every channel anyway). */
export const NOT_A_MEMBER_TEXT = 'Pick members of this Whombat who aren’t admins.';

/** The refusal of something only the owner and admins do (`not_allowed`, application code `owner_only`). */
export function ownerOnly() {
  return ownerOnlyError(OWNER_ONLY_TEXT);
}

/** The caller is the owner or an admin, or the refusal is thrown. */
export async function requireChannelManager(
  ctx: Pick<ApplyContext, 'tx' | 'actor' | 'burrow'>,
): Promise<void> {
  if (ctx.actor.kind !== 'person') throw ownerOnly();
  const viewer = await channelViewer(ctx.tx, ctx.burrow.id, ctx.actor.id);
  if (!viewer || !seesEveryChannel(viewer)) throw ownerOnly();
}

/**
 * Tells each of `people` that a channel changed: their apps read the list again. Ids only, so it may reach someone who
 * just lost the channel.
 */
export function publishChannelsChanged(
  ctx: Pick<TxSession, 'publish'>,
  people: Iterable<string>,
  conversationId: string,
  eventId?: string,
) {
  const event: RealtimeEvent = { type: 'channels.changed', conversationId };
  for (const id of new Set(people)) ctx.publish(topics.me(id), event, eventId ? { eventId } : undefined);
}

/**
 * Someone joined, was removed or changed their name or photo: everyone on the Whombat reads the people of the channels
 * again (`channels.changed`, which a member's device hears). The frame names a channel, so each person is told about
 * the oldest one they see, never one kept from them; someone who sees none is told nothing, as nothing shows them the
 * people then.
 */
export async function publishPeopleChanged(
  session: Pick<TxSession, 'tx' | 'publish'>,
  burrowId: string,
): Promise<void> {
  const channels = await session.tx
    .select({
      id: conversations.id,
      kind: conversations.kind,
      chatArchivedAt: conversations.chatArchivedAt,
      channelVisibility: conversations.channelVisibility,
      channelDeletedAt: conversations.channelDeletedAt,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'channel'),
        isNull(conversations.taskKey),
      ),
    )
    .orderBy(asc(conversations.createdAt), asc(conversations.id));
  if (!channels.length) return;
  const picked = await channelMemberIds(
    session.tx,
    channels.filter((c) => c.channelVisibility === 'picked').map((c) => c.id),
  );
  for (const p of await peopleOnWhombat(session.tx, burrowId)) {
    const viewer = { role: channelRoleOf(p) };
    const seen = channels.find((c) => seesChannelRow(c, viewer, picked.get(c.id)?.includes(p.id) ?? false));
    if (seen) session.publish(topics.me(p.id), { type: 'channels.changed', conversationId: seen.id });
  }
}

/** The ids of everyone who sees the channel as it is in `tx` now. */
async function audienceIds(tx: Tx, row: ChannelAccessRow): Promise<string[]> {
  return (await channelAudience(tx, row)).map((p) => p.id);
}

/**
 * The members a `picked` channel may show to: live members of this Whombat who aren't admins; anyone else is refused
 * (`bad_request`). Duplicates count once.
 */
export async function pickableMembers(tx: Tx, burrowId: string, ids: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return [];
  const rows = await tx
    .select({
      id: principals.id,
      burrowId: principals.burrowId,
      kind: principals.kind,
      access: principals.memberAccess,
      removedAt: principals.memberRemovedAt,
      role: principals.memberRole,
    })
    .from(principals)
    .where(inArray(principals.id, wanted));
  const ok = new Set(
    rows
      .filter(
        (r) =>
          r.burrowId === burrowId && r.kind === 'person' && r.access && !r.removedAt && r.role !== 'admin',
      )
      .map((r) => r.id),
  );
  if (wanted.some((id) => !ok.has(id))) throw badRequest(NOT_A_MEMBER_TEXT);
  return wanted;
}

/** Replaces a channel's picked members with `memberIds` (empty clears them). */
async function setChannelMembers(
  ctx: Pick<ApplyContext, 'tx' | 'burrow' | 'actor' | 'now'>,
  conversationId: string,
  memberIds: readonly string[],
): Promise<void> {
  const tx = ctx.tx;
  const before = await tx
    .select({ principalId: channelMembers.principalId })
    .from(channelMembers)
    .where(eq(channelMembers.conversationId, conversationId));
  const keep = new Set(memberIds);
  const gone = before.map((r) => r.principalId).filter((id) => !keep.has(id));
  if (gone.length)
    await tx
      .delete(channelMembers)
      .where(
        and(eq(channelMembers.conversationId, conversationId), inArray(channelMembers.principalId, gone)),
      );
  const had = new Set(before.map((r) => r.principalId));
  const added = memberIds.filter((id) => !had.has(id));
  if (added.length)
    await tx.insert(channelMembers).values(
      added.map((principalId) => ({
        conversationId,
        principalId,
        burrowId: ctx.burrow.id,
        addedAt: ctx.now,
        addedById: ctx.actor.id,
      })),
    );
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
  schema: z.object({
    name: ChannelName,
    topic: ChannelTopic.optional(),
    visibility: ChannelVisibility.optional(),
    memberIds: ChannelMemberIds.optional(),
  }),
  async apply(tx, ctx, input) {
    await requireChannelManager(ctx);
    // A channel is where members talk: none is made while the release the box would go back to doesn't know members.
    if (!(await membersReady(ctx.services.releaseCompatibility)))
      throw new ApiError('conflict', CHANNELS_LATER_TEXT, { details: { code: 'members_later' } });
    const picked = input.visibility === 'picked';
    if (picked) await refusePickedChannelsLater(ctx.services);
    const memberIds = picked ? await pickableMembers(tx, ctx.burrow.id, input.memberIds ?? []) : [];
    const id = newId('conversation');
    const [row] = await tx
      .insert(conversations)
      .values({
        id,
        burrowId: ctx.burrow.id,
        kind: 'channel',
        slug: await freeSlug(ctx, input.name),
        title: input.name,
        topic: input.topic ?? '',
        channelVisibility: picked ? 'picked' : null,
        createdAt: ctx.now,
      })
      .returning();
    if (!row) throw new Error('channel not stored');
    if (memberIds.length) await setChannelMembers(ctx, id, memberIds);
    const event = await ctx.emit({
      type: CHANNEL_CREATED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: { conversationId: id, ...(picked ? { visibility: 'picked', memberIds } : {}) },
    });
    publishChannelsChanged(ctx, await audienceIds(tx, row), id, event.id);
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
    visibility: ChannelVisibility.optional(),
    memberIds: ChannelMemberIds.optional(),
  }),
  async apply(tx, ctx, input) {
    await requireChannelManager(ctx);
    const row = await channelRow(tx, ctx.burrow.id, input.conversationId);
    // Who sees it now, so someone taken out hears that it changed too.
    const before = await audienceIds(tx, row);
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
    const wasPicked = row.channelVisibility === 'picked';
    const picked = input.visibility === undefined ? wasPicked : input.visibility === 'picked';
    if (picked !== wasPicked) {
      set.channelVisibility = picked ? 'picked' : null;
      changed.push('visibility');
    }
    let memberIds: string[] | null = null;
    if (picked && input.memberIds !== undefined) {
      memberIds = await pickableMembers(tx, ctx.burrow.id, input.memberIds);
      const current = await tx
        .select({ principalId: channelMembers.principalId })
        .from(channelMembers)
        .where(eq(channelMembers.conversationId, row.id));
      const now = new Set(current.map((r) => r.principalId));
      if (now.size !== memberIds.length || memberIds.some((id) => !now.has(id))) changed.push('memberIds');
    }
    if (!changed.length) return { conversationId: row.id, changed };
    // Narrowing who sees it waits like making it for only some people; opening it to everyone never does.
    if ((picked && changed.includes('visibility')) || changed.includes('memberIds'))
      await refusePickedChannelsLater(ctx.services);
    if (Object.keys(set).length) await tx.update(conversations).set(set).where(eq(conversations.id, row.id));
    if (!picked) await tx.delete(channelMembers).where(eq(channelMembers.conversationId, row.id));
    else if (memberIds) await setChannelMembers(ctx, row.id, memberIds);
    const after = await audienceIds(tx, { ...row, ...set });
    const event = await ctx.emit({
      type: CHANNEL_UPDATED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: { conversationId: row.id, changed, ...(memberIds ? { memberIds } : {}) },
    });
    publishChannelsChanged(ctx, [...before, ...after], row.id, event.id);
    return { conversationId: row.id, changed };
  },
});

/** Automation runs that haven't ended: they may still post in their room. */
const OPEN_AUTOMATION_RUNS = ['queued', 'running', 'waiting', 'paused', 'needs_review'] as const;

/**
 * Whether something in the channel is still going on or waits for someone: an agent's turn queued or at work, a run
 * live or paused, an approval waiting, an automation run that hasn't ended, or a card whose work isn't over (a plan
 * with steps to go, an open guide, a report being worked on). Deleting would leave it without a room, or stop it
 * halfway.
 */
async function channelHoldsWork(tx: Tx, conversationId: string): Promise<boolean> {
  const [turn] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.conversationId, conversationId),
        inArray(dispatches.state, ['queued', 'claimed', 'running']),
      ),
    )
    .limit(1);
  if (turn) return true;
  const [run] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.conversationId, conversationId), inArray(runs.status, ['live', 'paused'])))
    .limit(1);
  if (run) return true;
  const [approval] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(and(eq(approvals.conversationId, conversationId), eq(approvals.state, 'pending')))
    .limit(1);
  if (approval) return true;
  const [automationRun] = await tx
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.conversationId, conversationId),
        inArray(automationRuns.status, [...OPEN_AUTOMATION_RUNS]),
      ),
    )
    .limit(1);
  if (automationRun) return true;
  const [watch] = await tx
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(and(eq(t3Watches.conversationId, conversationId), eq(t3Watches.state, 'watching')))
    .limit(1);
  if (watch) return true;
  const [council] = await tx
    .select({ id: councils.id })
    .from(councils)
    .where(and(eq(councils.conversationId, conversationId), eq(councils.state, 'active')))
    .limit(1);
  if (council) return true;
  const [delegation] = await tx
    .select({ id: delegations.id })
    .from(delegations)
    .where(
      and(eq(delegations.conversationId, conversationId), inArray(delegations.stage, ['offer', 'working'])),
    )
    .limit(1);
  if (delegation) return true;
  return (await threadsHoldingWork(tx, conversationId)).size > 0;
}

/**
 * Deletes an archived channel for good (the owner's): its messages with their files, reactions, pins, search documents
 * and inbox rows, the files saved in its Files, everyone's read markers and levels there and who sees it. Its schedules
 * end. The row stays, marked deleted, seen by nobody and with a slug of its own, so its name is free again; what named
 * it (past runs, approvals, automations, which fall back as for an archived channel) still finds it. One signed event
 * with ids and counts.
 */
export const deleteChannel = defineCommand({
  name: 'delete_channel',
  schema: z.object({ conversationId: ConversationId }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'person') throw ownerOnlyError(OWNER_DELETES_TEXT);
    const viewer = await channelViewer(tx, ctx.burrow.id, ctx.actor.id);
    if (!viewer || !seesEveryChannel(viewer)) throw ownerOnly();
    if (viewer.role !== 'owner') throw ownerOnlyError(OWNER_DELETES_TEXT);
    const found = await channelRow(tx, ctx.burrow.id, input.conversationId);
    // Held until the commit: a message, a turn or a change that comes at the same time waits for it.
    const [row] = await tx.select().from(conversations).where(eq(conversations.id, found.id)).for('update');
    if (!row || row.channelDeletedAt) throw notFound('Channel');
    if (!row.chatArchivedAt)
      throw new ApiError('conflict', NOT_ARCHIVED_TEXT, { details: { code: 'channel_not_archived' } });
    if (await channelHoldsWork(tx, row.id))
      throw new ApiError('conflict', CHANNEL_BUSY_TEXT, { details: { code: 'channel_busy' } });

    // Who sees it until now (the owner and the admins: it is archived), to tell their apps it went.
    const before = await audienceIds(tx, row);
    const removal = await removeMessages(ctx, row);
    // The files saved in its Files without a message (or kept there when their message went) go with it.
    const filed = await tx
      .delete(attachments)
      .where(eq(attachments.conversationId, row.id))
      .returning({ blobKey: attachments.blobKey });
    const keys = [...new Set(filed.map((f) => f.blobKey).filter((k): k is string => !!k))];
    if (keys.length) {
      const files = ctx.services.files;
      ctx.after(async () => {
        for (const key of keys) await files.removeIfUnused(key);
      });
    }
    await tx.delete(readStates).where(eq(readStates.conversationId, row.id));
    await tx.delete(channelNotify).where(eq(channelNotify.conversationId, row.id));
    await tx.delete(channelMembers).where(eq(channelMembers.conversationId, row.id));
    await tx.delete(chatThreadRuntimes).where(eq(chatThreadRuntimes.conversationId, row.id));
    await tx.delete(chatThreadEngines).where(eq(chatThreadEngines.conversationId, row.id));
    await tx
      .update(conversations)
      .set({ channelDeletedAt: ctx.now, slug: row.id, lastMessageAt: null })
      .where(eq(conversations.id, row.id));
    // Nothing posts in a channel nobody sees: its schedules end (their cards went with its messages).
    const schedules = await tx
      .select()
      .from(agentSchedules)
      .where(and(eq(agentSchedules.conversationId, row.id), ne(agentSchedules.status, 'ended')));
    for (const schedule of schedules)
      await endSchedule(ctx, schedule, 'cancelled', { signerId: ctx.actor.id, text: null, at: ctx.now });

    const event = await ctx.emit({
      type: CHANNEL_DELETED_EVENT,
      kind: 'Messages',
      text: null,
      where: null,
      payload: {
        conversationId: row.id,
        removed: removal.ids.length,
        files: filed.length,
        schedules: schedules.length,
      },
    });
    await announceRemoval(ctx, row.id, removal, event.id);
    if (filed.length && !removal.filesChanged) await publishFilesChanged(ctx, row.id, { eventId: event.id });
    publishChannelsChanged(ctx, before, row.id, event.id);
    return { conversationId: row.id, removed: removal.ids.length };
  },
});
