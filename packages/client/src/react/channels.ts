/**
 * Channels in React (session minor 24; Whombat members-channels.md): the list, a channel's threads paged and live on
 * its conversation's topic, which threads have something new, reading, marking unread and settling a thread, the
 * people its messages come from, and the owner's making and setting up of one. The cache moves with the frames in
 * `query/channels.ts`. Web and phone share them.
 */
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import {
  type ChannelsListResponse,
  type ChannelThread,
  type ChannelThreadsResponse,
  type CreateChannelBody,
  type NotifyLevel,
  topics,
  type UpdateChannelBody,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { CHANNEL_DELETE_MINOR, protocolAtLeast, VIEWING_MINOR } from '@whombat/protocol/session';
import { useCallback, useMemo } from 'react';
import { threadUnreadCounts, withThreadRead } from '../chat/unread';
import type { CommitResult, ResponseData } from '../http/types';
import { cacheSyncState } from '../query/apply';
import { patchEndpoint } from '../query/cache';
import {
  applyChannelThreadSettle,
  invalidateChannels,
  invalidateChannelUnread,
  patchChannelUnread,
  setChannelUnread,
} from '../query/channels';
import { captureSettlementRollback, trackThreadSettlement } from '../query/chatThreads';
import { refreshMessageReads } from '../query/messageReads';
import { restore, type Snapshot, snapshot } from '../query/optimistic';
import { wentThrough } from '../session/types';
import { useSessionProtocol, useWhombat } from './context';
import { useReadInboxAt } from './mutations';
import { queryHook } from './queries';
import { useSubscription } from './realtime';

const useChannelsList = queryHook(api.channels.list);
const useChannelUnreadQuery = queryHook(api.channels.unread);
const useChannelPeopleQuery = queryHook(api.channels.people);

/** The Whombat's channels by name (`channels.list`), or with `archived` the archived ones; null `burrow` asks nothing. */
export function useChannels(burrow: string | null | undefined, options: { archived?: boolean } = {}) {
  return useChannelsList(
    burrow ? { params: { burrow }, query: options.archived ? { archived: true } : {} } : null,
    { retry: false },
  );
}

/** Everyone a channel's messages come from, with their names and faces (`channels.people`). */
export function useChannelPeople(burrow: string | null | undefined) {
  return useChannelPeopleQuery(burrow ? { params: { burrow } } : null, { retry: false, staleTime: 60_000 });
}

export interface ChannelThreadsOptions {
  /** Only the open threads, or only the settled ones; absent: every thread. */
  state?: 'open' | 'settled';
  /** A page's size (the server's default, 30, when absent). */
  limit?: number;
  /** False: ask nothing. */
  enabled?: boolean;
}

export interface ChannelThreadsView {
  /** Every page loaded so far, newest activity first, each thread once. */
  threads: ChannelThread[];
  isLoading: boolean;
  error: Error | null;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  refetch: () => void;
  /** How many of the channel's threads are settled (the first page's `settledCount`). */
  settledCount: number | undefined;
  /** The list's read itself, for a line that says it is being updated and a pull to refresh. */
  read: Pick<
    UseInfiniteQueryResult<InfiniteData<ChannelThreadsResponse, string | undefined>, Error>,
    'data' | 'status' | 'isFetching' | 'isPaused' | 'dataUpdatedAt' | 'isFetchingNextPage' | 'refetch'
  >;
  queryKey: readonly unknown[] | null;
}

const NO_THREADS: ChannelThread[] = [];

/**
 * A channel's threads (`channels.threads`): the first page at once, older ones with `loadMore`, live on the channel's
 * conversation topic (a new message moves its thread, `channel.settled` settles one).
 */
export function useChannelThreads(
  burrow: string | null | undefined,
  conversationId: string | null | undefined,
  options: ChannelThreadsOptions = {},
): ChannelThreadsView {
  const { queries } = useWhombat();
  const { state, limit, enabled = true } = options;
  const on = !!burrow && !!conversationId && enabled;
  const factory = on
    ? queries.channels.threadsInfinite({
        params: { burrow, conversationId: conversationId as never },
        query: { ...(state ? { state } : {}), ...(limit ? { limit } : {}) },
      })
    : null;
  const q = useInfiniteQuery<
    ChannelThreadsResponse,
    Error,
    InfiniteData<ChannelThreadsResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: factory?.queryKey ?? ['whombat', 'channels.threads', 'waiting'],
    queryFn: factory?.queryFn ?? (() => Promise.resolve({ threads: [], next: null })),
    initialPageParam: undefined,
    getNextPageParam: (p) => p.next ?? undefined,
    enabled: !!factory,
    retry: false,
  });
  useSubscription(on ? topics.conversation(conversationId as string) : null);
  const pages = q.data?.pages;
  const threads = useMemo(() => {
    if (!pages) return NO_THREADS;
    const seen = new Set<string>();
    return pages.flatMap((p) => p.threads).filter((t) => !seen.has(t.rootId) && !!seen.add(t.rootId));
  }, [pages]);
  return {
    threads,
    isLoading: !!factory && q.isLoading,
    error: q.error ?? null,
    hasMore: !!q.hasNextPage,
    loadingMore: q.isFetchingNextPage,
    loadMore: () => void q.fetchNextPage(),
    refetch: () => void q.refetch(),
    settledCount: pages?.[0]?.settledCount,
    read: q,
    queryKey: factory?.queryKey ?? null,
  };
}

/**
 * Which of a channel's open threads have something new for the viewer (`channels.unread`), by first message; empty
 * while it loads.
 */
export function useChannelUnread(
  burrow: string | null | undefined,
  conversationId: string | null | undefined,
  enabled = true,
): ReadonlyMap<string, number> {
  const { data } = useChannelUnreadQuery(
    burrow && conversationId && enabled
      ? { params: { burrow, conversationId: conversationId as never } }
      : null,
    { retry: false },
  );
  return useMemo(() => threadUnreadCounts(data), [data]);
}

export interface ChannelThreadRef {
  conversationId: string;
  /** The thread's first message. */
  rootId: string;
}

/**
 * Reads a channel's thread up to a message (`channels.readThread`), for the viewer only: it stops showing as new at
 * once, its inbox rows are read, and the channel's badge takes the server's count. A failure asks again what is new.
 */
export function useReadChannelThread(burrow: string): (v: ChannelThreadRef & { messageId: string }) => void {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const readInbox = useReadInboxAt(burrow);
  return useCallback(
    ({ conversationId, rootId, messageId }) => {
      patchChannelUnread(qc, conversationId, (d) => withThreadRead(d, rootId));
      readInbox(conversationId, rootId);
      client
        .request(api.channels.readThread, {
          params: { burrow, conversationId: conversationId as never, rootId: rootId as never },
          body: { messageId: messageId as never },
        })
        .then(
          (result) => {
            if (result.status === 'ok') setChannelUnread(qc, conversationId, result.data.roomUnread);
          },
          () => invalidateChannelUnread(qc, conversationId),
        );
    },
    [client, qc, burrow, readInbox],
  );
}

/**
 * Marks a channel's thread unread for the viewer (`channels.markUnread`): it shows as new at once, and the channel's
 * badge takes the server's count; a failure asks again what is new.
 */
export function useMarkChannelThreadUnread(burrow: string): (v: ChannelThreadRef) => void {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useCallback(
    ({ conversationId, rootId }) => {
      patchChannelUnread(qc, conversationId, (d) =>
        d.threads.some((t) => t.rootId === rootId)
          ? d
          : { ...d, threads: [{ rootId: rootId as never, unread: 1 }, ...d.threads] },
      );
      client
        .request(api.channels.markUnread, {
          params: { burrow, conversationId: conversationId as never, rootId: rootId as never },
        })
        .then(
          (result) => {
            if (result.status !== 'ok') return;
            setChannelUnread(qc, conversationId, result.data.roomUnread);
            const { unread } = result.data;
            patchChannelUnread(qc, conversationId, (d) =>
              unread > 0
                ? { ...d, threads: d.threads.map((t) => (t.rootId === rootId ? { ...t, unread } : t)) }
                : withThreadRead(d, rootId),
            );
          },
          () => invalidateChannelUnread(qc, conversationId),
        );
    },
    [client, qc, burrow],
  );
}

/** What a settle's mutation keeps to put things back. */
const SETTLE_SNAPSHOT = ['messages.list', 'messages.thread', 'messages.get', 'channels.threads'] as const;

/**
 * Settle a channel's thread for everyone, or open it again (`channels.settle`): the lists move it before the Whombat
 * answers, as its `channel.settled` frame does on everyone's devices; a refusal or a failure undoes the provisional move and
 * hands the error to `onRefused`.
 */
export function useSettleChannelThread(
  burrow: string,
  options: { onRefused?: (result: unknown, settled: boolean) => void } = {},
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<ResponseData<typeof api.channels.settle>>,
    Error,
    ChannelThreadRef & { settled: boolean },
    { rollback: () => void; settlement: ReturnType<typeof trackThreadSettlement> }
  >({
    mutationFn: ({ conversationId, rootId, settled }) =>
      client.request(api.channels.settle, {
        params: { burrow, conversationId: conversationId as never, rootId: rootId as never },
        body: { settled },
      }),
    onMutate: ({ conversationId, rootId, settled }) => {
      const snap = snapshot(qc, SETTLE_SNAPSHOT);
      const deleted = cacheSyncState(qc).tombstones;
      const optimistic = settled ? { at: new Date().toISOString(), how: 'person' as const } : null;
      const settlement = trackThreadSettlement(qc, rootId, optimistic);
      applyChannelThreadSettle(
        qc,
        {
          conversationId,
          rootId,
          settled: optimistic,
          optimistic: true,
        },
        deleted,
      );
      return {
        rollback: captureSettlementRollback(qc, snap, rootId, deleted),
        settlement,
      };
    },
    onSuccess: (result, input, context) => {
      if (result.status === 'ok') {
        const { thread } = result.data;
        const observed = context?.settlement.confirm(thread.settled ?? null, result.data.eventId);
        if (observed?.refresh)
          refreshMessageReads(qc, {
            id: thread.rootId,
            conversationId: thread.conversationId,
            threadRootId: null,
          });
        if (observed?.apply === false) return;
        return applyChannelThreadSettle(
          qc,
          {
            conversationId: thread.conversationId,
            rootId: thread.rootId,
            settled: observed ? observed.settled : (thread.settled ?? null),
            thread,
          },
          cacheSyncState(qc).tombstones,
        );
      }
      context?.settlement.refuse(context.rollback);
      options.onRefused?.(result, input.settled);
    },
    onError: (error, input, context) => {
      if (wentThrough(error)) {
        context?.settlement.stop();
        return;
      }
      context?.settlement.refuse(context.rollback);
      options.onRefused?.(error, input.settled);
    },
  });
}

/**
 * Whether the Whombat lets each person choose what they hear about a channel (session minor 27): only then do the apps
 * offer it (`useSetChannelNotify`). False while unknown.
 */
export function useChannelNotifyChoice(): boolean {
  return protocolAtLeast(useSessionProtocol(), VIEWING_MINOR);
}

/**
 * What the caller hears about a channel (`channels.setNotify`): every new message and reply, only mentions and their
 * own threads, or nothing; null goes back to the default. The list shows the choice at once and reads again after.
 */
export function useSetChannelNotify(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<ResponseData<typeof api.channels.setNotify>>,
    Error,
    { conversationId: string; notify: NotifyLevel | null },
    { snap: Snapshot }
  >({
    mutationFn: ({ conversationId, notify }) =>
      client.request(api.channels.setNotify, {
        params: { burrow, conversationId: conversationId as never },
        body: { notify },
      }),
    onMutate: ({ conversationId, notify }) => {
      const snap = snapshot(qc, ['channels.list'] as const);
      patchEndpoint<ChannelsListResponse>(qc, 'channels.list', (d) => ({
        ...d,
        channels: d.channels.map((c) => (c.id === conversationId ? { ...c, notify: notify ?? 'all' } : c)),
      }));
      return { snap };
    },
    onSuccess: (result, _input, context) => {
      if (result.status !== 'ok' && context) restore(qc, context.snap);
    },
    onError: (error, _input, context) => {
      if (!wentThrough(error) && context) restore(qc, context.snap);
    },
    onSettled: () => invalidateChannels(qc),
  });
}

/** Make a channel (the owner only, `channels.create`); the list reads again when it is made. */
export function useCreateChannel(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<CommitResult<ResponseData<typeof api.channels.create>>, Error, CreateChannelBody>({
    mutationFn: (body) => client.request(api.channels.create, { params: { burrow }, body }),
    onSuccess: (result) => {
      if (result.status === 'ok') invalidateChannels(qc);
    },
  });
}

/**
 * Rename a channel, change its topic or when the assistant answers there, or archive it or bring it back (the owner
 * only, `channels.update`); the list reads again after.
 */
export function useUpdateChannel(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<ResponseData<typeof api.channels.update>>,
    Error,
    { conversationId: string } & UpdateChannelBody
  >({
    mutationFn: ({ conversationId, ...body }) =>
      client.request(api.channels.update, {
        params: { burrow, conversationId: conversationId as never },
        body,
      }),
    onSettled: () => invalidateChannels(qc),
  });
}

/**
 * Whether the Whombat deletes channels for good (`channels.delete`, minor 125): an app offers Delete on an archived
 * channel only then.
 */
export function useChannelDelete(): boolean {
  return protocolAtLeast(useSessionProtocol(), CHANNEL_DELETE_MINOR);
}

/**
 * Deletes an archived channel for good (`channels.delete`, the owner's): the lists read again whatever the answer, as
 * its `channels.changed` frame makes everyone's devices do.
 */
export function useDeleteChannel(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    CommitResult<ResponseData<typeof api.channels.delete>>,
    Error,
    { conversationId: string }
  >({
    mutationFn: ({ conversationId }) =>
      client.request(api.channels.delete, { params: { burrow, conversationId: conversationId as never } }),
    onSettled: () => invalidateChannels(qc),
  });
}
