/**
 * The channels' endpoints (`api.channels.*`, session minor 24; docs/decisions/members-channels.md): the
 * same thread machinery as Chat's rooms (`chats/read.ts`, `chats/unread.ts`, `chats/settle.ts`), over a channel row.
 * Everyone on the Whombat lists and reads the channels they see (`./access.ts`; one they don't see is `not_found`) and
 * keeps their own read markers; settling is for everyone who sees it; making and changing one is the owner's and the
 * admins' (`owner_only` for a member), deleting one for good the owner's. Writes are commands in the commit pipeline.
 */
import { type AnyEndpoint, api } from '@whombat/core';
import { markThreadUnread } from '../chats/mark-unread';
import { listThreadsIn, loadThreadIn } from '../chats/read';
import { readThread } from '../chats/read-thread';
import { settleThread } from '../chats/settle';
import { unreadThreads } from '../chats/unread';
import type { Db } from '../db/client';
import { notFound } from '../lib/errors';
import { loadMessageRow } from '../read/messages';
import { commitAs } from '../routes/burrows';
import { type Handler, type RouteDef, route } from '../routes/define';
import { refreshThreadTitle, renameThreadTitle } from '../thread-titles/commands';
import { retitled } from '../thread-titles/refresh';
import { type ChannelViewer, seesEveryChannel } from './access';
import { createChannel, deleteChannel, ownerOnly, updateChannel } from './commands';
import { setChannelNotify } from './notify';
import {
  channelFor,
  channelPeople,
  channelPlace,
  channelReader,
  channelRow,
  knowsChannels,
  listChannels,
  toChannelThread,
} from './view';

/**
 * A channel endpoint an app from before channels never calls: refused for one that does, so nothing of a channel
 * reaches it.
 */
function channelRoute<E extends AnyEndpoint>(endpoint: E, handler: Handler<E>): RouteDef {
  return route(endpoint, async (ctx) => {
    if (!knowsChannels(ctx.protocolMinor)) throw notFound('Channel');
    return handler(ctx);
  });
}

export const channelRoutes = [
  route(api.channels.list, async ({ services, access, query, protocolMinor }) => {
    // An app from before channels is never sent one.
    if (!knowsChannels(protocolMinor)) return { channels: [] };
    const { viewer } = await channelReader(services.db, access.burrow.id, access.principal.id);
    return {
      channels: await listChannels(services.db, access.burrow.id, viewer, query.archived ?? false),
    };
  }),

  channelRoute(api.channels.create, async (ctx) => {
    const { viewer } = await channelReader(ctx.services.db, ctx.access.burrow.id, ctx.access.principal.id);
    if (!seesEveryChannel(viewer)) throw ownerOnly();
    const done = await commitAs(ctx, createChannel, ctx.body);
    const row = await channelRow(ctx.services.db, ctx.access.burrow.id, done.conversationId);
    return { channel: await channelFor(ctx.services.db, ctx.access.principal.id, row) };
  }),

  channelRoute(api.channels.update, async (ctx) => {
    const { viewer } = await channelReader(ctx.services.db, ctx.access.burrow.id, ctx.access.principal.id);
    if (!seesEveryChannel(viewer)) throw ownerOnly();
    await commitAs(ctx, updateChannel, { conversationId: ctx.params.conversationId, ...ctx.body });
    const row = await channelRow(ctx.services.db, ctx.access.burrow.id, ctx.params.conversationId);
    return { channel: await channelFor(ctx.services.db, ctx.access.principal.id, row) };
  }),

  // Deleting for good is the owner's (the command refuses an admin with words that say so).
  channelRoute(api.channels.delete, async (ctx) => {
    return commitAs(ctx, deleteChannel, { conversationId: ctx.params.conversationId });
  }),

  // What the caller hears about a channel they see: their own choice (the owner, an admin or a member alike).
  channelRoute(api.channels.setNotify, async (ctx) => {
    await commitAs(ctx, setChannelNotify, {
      conversationId: ctx.params.conversationId,
      notify: ctx.body.notify,
    });
    const row = await channelRow(ctx.services.db, ctx.access.burrow.id, ctx.params.conversationId);
    return { channel: await channelFor(ctx.services.db, ctx.access.principal.id, row) };
  }),

  channelRoute(api.channels.people, async ({ services, access }) => {
    await channelReader(services.db, access.burrow.id, access.principal.id);
    return { people: await channelPeople(services.db, access.burrow.id) };
  }),

  channelRoute(api.channels.threads, async ({ services, access, params, query }) => {
    const viewer = await channelReader(services.db, access.burrow.id, access.principal.id);
    const row = await channelRow(services.db, access.burrow.id, params.conversationId, viewer.viewer);
    const place = await channelPlace(services.db, row, access.principal.id);
    const page = await listThreadsIn(services.db, place, {
      ...(query.state ? { state: query.state } : {}),
      ...(query.subjectKind
        ? { subject: { kind: query.subjectKind, ...(query.subjectId ? { id: query.subjectId } : {}) } }
        : {}),
      ...(query.before ? { before: query.before } : {}),
      limit: query.limit,
      iconsDue: (repos) => services.github.repoIcons.refresh(access.burrow.id, repos),
    });
    return { ...page, threads: page.threads.map((t) => toChannelThread(t, viewer)) };
  }),

  channelRoute(api.channels.unread, async ({ services, access, params }) => {
    const { viewer } = await channelReader(services.db, access.burrow.id, access.principal.id);
    const row = await channelRow(services.db, access.burrow.id, params.conversationId, viewer);
    return { conversationId: row.id, threads: await unreadThreads(services.db, access.principal.id, row.id) };
  }),

  channelRoute(api.channels.readThread, async (ctx) => {
    await channelThread(ctx, ctx.params.conversationId, ctx.params.rootId);
    return commitAs(ctx, readThread, { rootId: ctx.params.rootId, messageId: ctx.body.messageId });
  }),

  channelRoute(api.channels.markUnread, async (ctx) => {
    await channelThread(ctx, ctx.params.conversationId, ctx.params.rootId);
    return commitAs(ctx, markThreadUnread, { rootId: ctx.params.rootId });
  }),

  channelRoute(api.channels.settle, async (ctx) => {
    const viewer = await channelReader(ctx.services.db, ctx.access.burrow.id, ctx.access.principal.id);
    const row = await channelThread(ctx, ctx.params.conversationId, ctx.params.rootId, viewer.viewer);
    const done = await commitAs(ctx, settleThread, {
      rootId: ctx.params.rootId,
      settled: ctx.body.settled,
      channel: true,
    });
    const place = await channelPlace(ctx.services.db, row, ctx.access.principal.id);
    const thread = await loadThreadIn(ctx.services.db, place, done.rootId);
    if (!thread) throw notFound('Thread');
    return { thread: toChannelThread(thread, viewer), ...(done.changed ? { eventId: done.eventId } : {}) };
  }),

  // A channel's thread named for everyone, or given back to Whombat's title: whoever may settle it (thread-titles.md).
  channelRoute(api.channels.renameThread, async (ctx) => {
    const viewer = await channelReader(ctx.services.db, ctx.access.burrow.id, ctx.access.principal.id);
    const row = await channelThread(ctx, ctx.params.conversationId, ctx.params.rootId, viewer.viewer);
    const done = await commitAs(ctx, renameThreadTitle, {
      rootId: ctx.params.rootId,
      title: ctx.body.title,
      channel: true,
    });
    const place = await channelPlace(ctx.services.db, row, ctx.access.principal.id);
    const thread = await loadThreadIn(ctx.services.db, place, done.rootId);
    if (!thread) throw notFound('Thread');
    return { thread: toChannelThread(thread, viewer), ...(done.changed ? { eventId: done.eventId } : {}) };
  }),

  channelRoute(api.channels.retitleThread, async (ctx) => {
    const viewer = await channelReader(ctx.services.db, ctx.access.burrow.id, ctx.access.principal.id);
    const row = await channelThread(ctx, ctx.params.conversationId, ctx.params.rootId, viewer.viewer);
    const done = await commitAs(ctx, refreshThreadTitle, { rootId: ctx.params.rootId, channel: true });
    const outcome = await retitled(ctx.services, ctx.access.burrow.id, done.rootId, done.before);
    const place = await channelPlace(ctx.services.db, row, ctx.access.principal.id);
    const thread = await loadThreadIn(ctx.services.db, place, done.rootId);
    if (!thread) throw notFound('Thread');
    return { thread: toChannelThread(thread, viewer), outcome };
  }),
];

/**
 * The channel, when the caller sees it and `rootId` is a thread of it; else `not_found`, before anything is written.
 */
async function channelThread(
  ctx: { services: { db: Db }; access: { burrow: { id: string }; principal: { id: string } } },
  conversationId: string,
  rootId: string,
  known?: ChannelViewer,
) {
  const db = ctx.services.db;
  const viewer = known ?? (await channelReader(db, ctx.access.burrow.id, ctx.access.principal.id)).viewer;
  const row = await channelRow(db, ctx.access.burrow.id, conversationId, viewer);
  const root = await loadMessageRow(db, rootId);
  if (!root || root.conversationId !== row.id || root.threadRootId) throw notFound('Thread');
  return row;
}
