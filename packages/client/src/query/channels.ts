/**
 * Channels in the query cache (session minor 24; Whombat members-channels.md): what a live frame or a change made here
 * does to `channels.list`, a channel's threads lists (`channels.threads`) and which of its threads have something new
 * (`channels.unread`). A channel's threads are Chat's without a room, so the same list helpers move them
 * (`chat/threads.ts`, `chat/settle.ts`); `query/apply.ts` calls these from the frames it applies.
 */
import type { InfiniteData, Query, QueryClient } from '@tanstack/query-core';
import type {
  ChannelPeopleResponse,
  ChannelsListResponse,
  ChannelThread,
  ChannelThreadsResponse,
  ChatUnreadResponse,
  Conversation,
  Message,
  ThreadSettle,
} from '@whombat/core';
import {
  channelThreadOfMessage,
  channelThreadPagesWithMessage,
  type ThreadListFilter,
  threadPagesWithout,
} from '../chat/threads';
import { cachedData, cachedPrincipals, endpointQueries, invalidateAfterFetch, patchEndpoint } from './cache';
import {
  preserveThreadTitle,
  rememberOpenThreadCount,
  type ThreadCachePatch,
  updateListsForSettlement,
  updateMessageReadsForSettlement,
  withCompleteSettledCount,
} from './chatThreads';
import { queryKeys } from './keys';

type ThreadPages = InfiniteData<ChannelThreadsResponse>;

/** The list filter a cached `channels.threads` key was asked with. */
function filterOf(query: Record<string, unknown>): ThreadListFilter {
  return {
    subjectKind: (query.subjectKind as string | undefined) ?? null,
    subjectId: (query.subjectId as string | undefined) ?? null,
    state: (query.state as 'open' | 'settled' | undefined) ?? null,
  };
}

/** Whether a principal is the assistant, from the channel's people (a member's app) or the bootstrap (the owner's). */
function agentCheck(qc: QueryClient): (principalId: string) => boolean {
  let agents: Set<string> | undefined;
  return (id) => {
    if (!agents) {
      agents = new Set<string>();
      for (const { data } of cachedData<ChannelPeopleResponse>(qc, 'channels.people'))
        for (const p of data.people) if (p.kind === 'agent') agents.add(p.id);
      for (const [pid, p] of cachedPrincipals(qc)) if (p.kind === 'agent') agents.add(pid);
    }
    return agents.has(id);
  };
}

/** Whether a conversation is one of the cached channels. */
export function cachedChannel(qc: QueryClient, conversationId: string): boolean {
  return cachedData<ChannelsListResponse>(qc, 'channels.list').some(({ data }) =>
    data.channels.some((c) => c.id === conversationId),
  );
}

/**
 * A new message in a channel: its row's `lastMessageAt` moves on. True when the conversation is a cached channel, so
 * Chat's lists, which never hold one, aren't read again for it.
 */
export function bumpChannel(qc: QueryClient, m: Message): boolean {
  let known = false;
  patchEndpoint<ChannelsListResponse>(qc, 'channels.list', (d) => {
    const c = d.channels.find((x) => x.id === m.conversationId);
    if (!c) return d;
    known = true;
    if (c.lastMessageAt && Date.parse(c.lastMessageAt) >= Date.parse(m.createdAt)) return d;
    return {
      ...d,
      channels: d.channels.map((x) => (x.id === m.conversationId ? { ...x, lastMessageAt: m.createdAt } : x)),
    };
  });
  return known;
}

/** The channels list reads again: a channel was made, renamed, archived or set up (`channels.changed`). */
export function invalidateChannels(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('channels.list') });
}

/** A channel's conversation changed (`conversation.updated`): its row in the lists reads again. */
export function applyChannelConversation(qc: QueryClient, c: Conversation): void {
  if (c.kind === 'channel') invalidateChannels(qc);
}

/**
 * A message in a channel's cached threads lists: a new top-level message starts its thread at the top, a reply moves
 * its thread up; a reply to a thread a list hasn't loaded reads that list again. Lists of other channels are left alone.
 */
export function patchChannelThreads(
  qc: QueryClient,
  m: Message,
  patch: ThreadCachePatch = {},
  previousTitles?: ReadonlyMap<Query, string>,
): void {
  const agent = agentCheck(qc);
  const pending = endpointQueries(qc, 'channels.threads', { conversationId: m.conversationId }).filter(
    (query) => query.state.data === undefined && query.state.fetchStatus !== 'idle',
  );
  invalidateAfterFetch(qc, pending);
  patchEndpoint<ThreadPages>(
    qc,
    'channels.threads',
    (d, key, query) => {
      if (!key.infinite || !('pages' in d)) return d;
      const title = previousTitles?.get(query) ?? patch.title;
      const pages = channelThreadPagesWithMessage(
        d.pages.map((p) => p.threads),
        m,
        m.conversationId,
        filterOf(key.query),
        agent,
        d.pages.at(-1)?.next == null,
        { ...patch, title },
      );
      if (pages === null) {
        invalidateAfterFetch(qc, [query]);
        return d;
      }
      if (!m.threadRootId && (patch.previewOnly || m.editedAt) && title !== false)
        preserveThreadTitle(qc, query, m.id, typeof title === 'string' ? title : undefined);
      const changed = pages.some((p, i) => p !== d.pages[i]?.threads);
      if (query.state.fetchStatus !== 'idle' && (changed || patch.previewOnly))
        invalidateAfterFetch(qc, [query]);
      if (!changed) return d;
      if (patch.trackReopen) rememberOpenThreadCount(qc, query, d, pages, m);
      return {
        ...d,
        pages: d.pages.map((p, i) => (p.threads === pages[i] ? p : { ...p, threads: pages[i] ?? [] })),
      };
    },
    { conversationId: m.conversationId },
  );
}

/** A thread's first message is gone (`message.deleted` of a root): out of the channel's threads lists. */
export function removeFromChannelThreads(
  qc: QueryClient,
  conversationId: string,
  messageId: string,
  refresh = true,
): void {
  if (refresh) invalidateAfterFetch(qc, endpointQueries(qc, 'channels.threads', { conversationId }));
  patchEndpoint<ThreadPages>(
    qc,
    'channels.threads',
    (d, key) => {
      if (!('pages' in d)) return d;
      const pages = threadPagesWithout(
        d.pages.map((p) => p.threads),
        messageId,
      );
      if (!pages) return d;
      const updated = {
        ...d,
        pages: d.pages.map((p, i) => (p.threads === pages[i] ? p : { ...p, threads: pages[i] ?? [] })),
      };
      return withCompleteSettledCount(updated, key.query.state);
    },
    { conversationId },
  );
}

/** A channel's thread settling or opening again: the channel, its first message, how it is now. */
export interface ChannelSettleChange {
  conversationId: string;
  rootId: string;
  settled: ThreadSettle | null;
  /** The thread as the server answered it (`channels.settle`): what a list it joins shows. */
  thread?: ChannelThread;
  optimistic?: boolean;
}

/**
 * A channel's thread settled or opened again, for everyone (`channel.settled`, or a settle here): its first message and
 * the channel's threads lists, as `applyThreadSettle` does for Chat. A list it belongs in but can't place reads again.
 */
export function applyChannelThreadSettle(
  qc: QueryClient,
  change: ChannelSettleChange,
  deleted?: ReadonlySet<string>,
): void {
  const { conversationId, rootId, settled } = change;
  if (deleted?.has(rootId)) return;
  let previous: ThreadSettle | null | undefined;
  let known: ChannelThread | undefined = change.thread;
  for (const { data } of cachedData<ThreadPages>(qc, 'channels.threads')) {
    if (!('pages' in data)) continue;
    const t = data.pages.flatMap((p) => p.threads).find((x) => x.rootId === rootId);
    if (!t) continue;
    if (previous === undefined || (!settled && t.settled)) previous = t.settled ?? null;
    known ??= t;
  }
  const root = updateMessageReadsForSettlement(qc, { ...change, previous, thread: known, deleted });
  if (previous === undefined && root) previous = root.settled ?? null;
  if (!known && root) known = { ...channelThreadOfMessage(root), settled };
  updateListsForSettlement(qc, endpointQueries(qc, 'channels.threads', { conversationId }), {
    ...change,
    previous,
    thread: known,
    deleted,
  });
}

/** Several of a channel's threads settled at once: its messages and threads read again. */
export function invalidateChannelThreads(qc: QueryClient, conversationId: string): void {
  invalidateAfterFetch(qc, [
    ...endpointQueries(qc, 'messages.list', { conversationId }),
    ...endpointQueries(qc, 'messages.thread'),
    ...endpointQueries(qc, 'channels.threads', { conversationId }),
  ]);
}

/** The viewer's badge of a channel in `channels.list`: its threads with something new and its mentions. */
export function setChannelUnread(
  qc: QueryClient,
  conversationId: string,
  unread: number,
  mentions?: number,
): void {
  patchEndpoint<ChannelsListResponse>(qc, 'channels.list', (d) =>
    d.channels.some(
      (c) =>
        c.id === conversationId &&
        (c.unread !== unread || (mentions !== undefined && c.mentions !== mentions)),
    )
      ? {
          ...d,
          channels: d.channels.map((c) =>
            c.id === conversationId ? { ...c, unread, ...(mentions !== undefined ? { mentions } : {}) } : c,
          ),
        }
      : d,
  );
}

/** Which of a channel's threads have something new reads again (its badge moved). */
export function invalidateChannelUnread(qc: QueryClient, conversationId: string): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('channels.unread', { conversationId }) });
}

/** The cached answer of which of a channel's threads are new, patched by `fn`. */
export function patchChannelUnread(
  qc: QueryClient,
  conversationId: string,
  fn: (d: ChatUnreadResponse) => ChatUnreadResponse,
): void {
  patchEndpoint<ChatUnreadResponse>(qc, 'channels.unread', fn, { conversationId });
}
