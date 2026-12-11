// @vitest-environment jsdom
import { type InfiniteData, QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type ApprovalResponse,
  api,
  type ChatThreadsResponse,
  GuideCard,
  type MessagePage,
  PINS_MAX,
  type ThreadView,
} from '@whombat/core';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { channelThreadOfMessage, threadOfMessage } from '../chat/threads';
import { createClient } from '../http/client';
import { applyRealtimeEvent, createCacheSyncState } from '../query/apply';
import { queryKeys } from '../query/keys';
import { createQueries } from '../query/options';
import type { Realtime } from '../realtime/realtime';
import { createFakeAppliance } from '../session/fake';
import { createFakeSession } from '../session/fake-session';
import { createSecureSession } from '../session/secure';
import { OutcomeRedactedError } from '../session/types';
import { approval, BURROW, bootstrap, message, t } from '../test/fixtures';
import { drivenRealtime, fakeClient } from '../test/session';
import { useSettleChannelThread } from './channels';
import { useSettleThread } from './chat';
import { useSetThreadRuntime } from './chatRuntime';
import { useSessionProtocol, WhombatClientProvider } from './context';
import { useSaveMessageFile } from './files';
import {
  useDecideApproval,
  useEditMessage,
  useGuideAct,
  usePinMessage,
  useReaction,
  useSendMessage,
} from './mutations';
import { useMessagesInfinite, usePins, useThread } from './queries';
import { useRealtimeStatus, useSubscription, useTyping } from './realtime';

const B = { burrow: BURROW };
const CONV = { ...B, conversationId: 'cnv_chat' };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Responder = (url: string, init: RequestInit) => Response | Promise<Response>;

function setup(respond: Responder = () => json({})) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => respond(url, init));
  const client = fakeClient(fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(queryKeys.conversations.bootstrap({ params: B }), bootstrap());
  const realtime = drivenRealtime();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} realtime={realtime} queryClient={queryClient}>
      {children}
    </WhombatClientProvider>
  );
  return { fetch, client, queryClient, realtime, wrapper };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const messagesKey = queryKeys.messages.list({ params: CONV });
const ids = (qc: QueryClient) => qc.getQueryData(messagesKey)?.messages.map((m) => m.id);

describe('realtime hooks', () => {
  it('connects while mounted, subscribes by ref count and applies events to the cache', () => {
    const { wrapper, queryClient, realtime } = setup();
    queryClient.setQueryData(messagesKey, { messages: [], before: null, hasMore: false });
    const { result, rerender, unmount } = renderHook(
      ({ on }: { on: boolean }) => {
        useSubscription(on ? ['conv:cnv_chat'] : null);
        useSubscription(on ? 'conv:cnv_chat' : undefined);
        return useRealtimeStatus();
      },
      { wrapper, initialProps: { on: true } },
    );
    expect(result.current).toBe('connecting');
    act(() => realtime.open());
    expect(result.current).toBe('open');
    expect(realtime.topics()).toEqual(['conv:cnv_chat']);
    act(() => realtime.event('conv:cnv_chat', { type: 'message.created', message: message('msg_1') }));
    expect(ids(queryClient)).toEqual(['msg_1']);
    rerender({ on: false });
    expect(realtime.topics()).toEqual([]);
    unmount();
    expect((realtime as Realtime).status()).toBe('closed');
  });

  it('typing entries expire and the viewer is excluded', () => {
    vi.useFakeTimers({ now: Date.parse(t(30)) });
    try {
      const { wrapper, realtime } = setup();
      const { result } = renderHook(
        () => {
          useSubscription('conv:cnv_chat');
          return useTyping('cnv_chat');
        },
        { wrapper },
      );
      act(() => realtime.open());
      const typing = (principalId: string) => {
        const at = new Date().toISOString();
        realtime.event(
          'conv:cnv_chat',
          {
            type: 'typing',
            conversationId: 'cnv_chat',
            threadRootId: null,
            principalId,
            active: true,
            expiresAt: new Date(Date.now() + 6000).toISOString(),
          },
          at,
        );
      };
      act(() => {
        typing('prn_banjo');
        typing('prn_mara');
      });
      expect(result.current.typing.map((e) => e.principalId)).toEqual(['prn_banjo']);
      act(() => vi.advanceTimersByTime(4000));
      act(() => typing('prn_banjo')); // refreshed
      act(() => vi.advanceTimersByTime(4000));
      expect(result.current.typing.map((e) => e.principalId)).toEqual(['prn_banjo']);
      act(() => vi.advanceTimersByTime(2100));
      expect(result.current.typing).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('optimistic mutations', () => {
  it.each([
    ['chat', [0, 1]],
    ['channel', [0, 1]],
    ['chat', [1, 0]],
    ['channel', [1, 0]],
  ] as const)('leaves %s open when Settle and Undo are refused in order %j', async (room, order) => {
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const root = message('msg_root', { conversationId, settled: null });
    const thread = queryKeys.messages.thread({ params: { ...B, messageId: root.id } });
    const started = [deferred<void>(), deferred<void>()] as const;
    const receipt = [deferred<Response>(), deferred<Response>()] as const;
    const { queryClient, wrapper } = setup((_url, init) => {
      if (init.method === 'GET') return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      const index = JSON.parse(String(init.body)).settled ? 0 : 1;
      started[index].resolve();
      return receipt[index].promise;
    });
    queryClient.setQueryData(thread, {
      root,
      replies: [],
      conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    const { result } = renderHook(
      () => {
        const chat = useSettleThread(BURROW);
        const channel = useSettleChannelThread(BURROW);
        return (settled: boolean) =>
          (room === 'chat'
            ? chat.mutateAsync({ room, rootId: root.id, settled })
            : channel.mutateAsync({ conversationId, rootId: root.id, settled })
          ).catch(() => {});
      },
      { wrapper },
    );
    const pending: Promise<unknown>[] = [];
    for (const index of [0, 1] as const) {
      await act(async () => {
        pending.push(result.current(index === 0));
        await started[index].promise;
      });
    }
    expect(queryClient.getQueryData(thread)?.root.settled).toBeNull();
    for (const index of order) {
      await act(async () => {
        receipt[index].resolve(json({ error: { code: 'conflict', message: 'Still working' } }, 409));
        await pending[index];
      });
    }
    expect(queryClient.getQueryData(thread)?.root.settled).toBeNull();
  });

  it.each([
    ['chat', 'successful reopen'],
    ['channel', 'successful reopen'],
    ['chat', 'later settle after a successful reopen'],
    ['channel', 'later settle after a successful reopen'],
    ['chat', 'a reopen receipt carrying an intervening Settle'],
    ['channel', 'a reopen receipt carrying an intervening Settle'],
    ['chat', 'a reopen receipt carrying a newer Settle'],
    ['channel', 'a reopen receipt carrying a newer Settle'],
    ['chat', 'newer read after Settle'],
    ['channel', 'newer read after Settle'],
    ['chat', 'newer bulk read after Open again'],
    ['channel', 'newer bulk read after Open again'],
    ['chat', 'refusal after a different edit and deletion'],
    ['channel', 'refusal after a different edit and deletion'],
  ] as const)('keeps the correct %s state after %s', async (room, scenario) => {
    const refused = scenario === 'refusal after a different edit and deletion';
    const laterSettle = scenario === 'later settle after a successful reopen';
    const interveningSettle = scenario === 'a reopen receipt carrying an intervening Settle';
    const newerReceipt = scenario === 'a reopen receipt carrying a newer Settle';
    const reopens =
      scenario === 'successful reopen' ||
      laterSettle ||
      interveningSettle ||
      newerReceipt ||
      scenario === 'newer bulk read after Open again';
    const reopenEvent = 'evt_local-reopen';
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const first = { at: t(1), how: 'person' } as const;
    const saved = { at: t(5), how: 'person' } as const;
    const newer = { at: t(8), how: 'person' } as const;
    const root = message('msg_root', { conversationId, settled: reopens ? first : null });
    const edited = message('msg_edited', { conversationId, text: 'Before' });
    const deleted = message('msg_deleted', { conversationId });
    const receipt = deferred<Response>();
    const entered = deferred<void>();
    let serverView: ThreadView | undefined;
    const { client, queryClient, wrapper, realtime } = setup((_url, init) => {
      if (init.method === 'GET')
        return serverView
          ? json(serverView)
          : json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      entered.resolve();
      return receipt.promise;
    });
    const params = { ...B, messageId: root.id };
    const conversation = { ...B, conversationId };
    const thread = queryKeys.messages.thread({ params });
    const history = queryKeys.messages.list({ params: conversation });
    const view: ThreadView = { root, replies: [], conversationId, where: 'Chat', topic: null, more: null };
    queryClient.setQueryData(thread, view);
    queryClient.setQueryData(history, { messages: [root, edited, deleted], before: null, hasMore: false });
    const queries = createQueries(client);
    const read = new QueryObserver(queryClient, {
      ...queries.messages.thread({ params }),
      staleTime: Infinity,
    });
    const readHistory = new QueryObserver(queryClient, {
      ...queries.messages.list({ params: conversation }),
      staleTime: Infinity,
    });
    const stop = read.subscribe(() => {});
    const stopHistory = readHistory.subscribe(() => {});
    const convTopic = `conv:${conversationId}`;
    const topic = room === 'chat' ? 'me:prn_mara' : convTopic;
    const { result, unmount } = renderHook(
      () => {
        useSubscription([topic, convTopic]);
        const chat = useSettleThread(BURROW);
        const channel = useSettleChannelThread(BURROW);
        return room === 'chat'
          ? () => chat.mutateAsync({ room, rootId: root.id, settled: !reopens })
          : () => channel.mutateAsync({ conversationId, rootId: root.id, settled: !reopens });
      },
      { wrapper },
    );
    const live = (
      state: ThreadView['root']['settled'],
      at: string,
      rootId: string | null = root.id,
      eventId?: string,
    ) => {
      const change = { rootId, conversationId, settled: state ?? null, eventId };
      realtime.event(
        topic,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', ...change }
          : { type: 'channel.settled', ...change },
        at,
      );
    };
    try {
      let pending: Promise<unknown> | undefined;
      await act(async () => {
        pending = result.current();
        if (refused) pending = pending.catch(() => {});
        await entered.promise;
      });
      if (refused) {
        act(() => {
          realtime.event(
            convTopic,
            { type: 'message.updated', message: { ...edited, text: 'After', editedAt: t(4) } },
            t(4),
          );
          realtime.event(convTopic, { type: 'message.deleted', conversationId, messageId: deleted.id }, t(6));
        });
        const messages = queryClient.getQueryData(history)?.messages;
        expect(messages?.map((m) => m.id)).not.toContain(deleted.id);
        expect(messages?.find((m) => m.id === edited.id)?.text).toBe('After');
      } else if (scenario === 'successful reopen' || laterSettle || interveningSettle || newerReceipt) {
        act(() => {
          live(null, t(3), root.id, scenario === 'successful reopen' ? 'evt_other-reopen' : reopenEvent);
          if (!newerReceipt) live(newer, t(8), root.id, 'evt_other-settle');
          if (interveningSettle) live(null, t(9), root.id, 'evt_final-reopen');
        });
        expect(queryClient.getQueryData(thread)?.root.settled).toEqual(
          interveningSettle || newerReceipt ? null : newer,
        );
      } else {
        serverView = { ...view, root: { ...root, settled: newer } };
        if (reopens) {
          act(() => {
            live(null, t(3));
            live(newer, t(8), null);
          });
        } else {
          act(() => live(saved, t(5)));
          await read.refetch();
        }
        await waitFor(() => expect(queryClient.getQueryData(thread)?.root.settled).toEqual(newer));
        serverView = undefined;
      }

      const committed = {
        ...root,
        settled: interveningSettle || newerReceipt ? newer : reopens ? null : saved,
      };
      await act(async () => {
        receipt.resolve(
          refused
            ? json({ error: { code: 'conflict', message: 'Still working' } }, 409)
            : json({
                thread:
                  room === 'chat' ? threadOfMessage(committed, 'chat') : channelThreadOfMessage(committed),
                ...(scenario === 'successful reopen' || laterSettle || interveningSettle || newerReceipt
                  ? { eventId: reopenEvent }
                  : {}),
              }),
        );
        await pending;
      });
      expect(queryClient.getQueryData(thread)?.root.settled).toEqual(
        refused || scenario === 'successful reopen' || interveningSettle ? null : newer,
      );
      if (refused) {
        await waitFor(() => expect(readHistory.getCurrentResult().status).toBe('error'));
        const messages = queryClient.getQueryData(history)?.messages;
        expect.soft(messages?.map((m) => m.id)).not.toContain(deleted.id);
        expect(messages?.find((m) => m.id === edited.id)?.text).toBe('After');
      }
    } finally {
      stop();
      stopHistory();
      unmount();
      queryClient.clear();
    }
  });

  it.each([
    ['chat', 'later reopen'],
    ['channel', 'later reopen'],
    ['chat', 'reopen before a successful settle'],
    ['channel', 'reopen before a successful settle'],
    ['chat', 'refused settle'],
    ['channel', 'refused settle'],
    ['chat', 'refusal after a live settle'],
    ['channel', 'refusal after a live settle'],
  ] as const)('keeps the correct %s settlement after a %s', async (room, scenario) => {
    const refusedAfterLive = scenario === 'refusal after a live settle';
    const refused = scenario === 'refused settle' || refusedAfterLive;
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const root = message('msg_root', {
      conversationId,
      pinnedAt: t(1),
      pinnedById: 'prn_mara',
      settled: null,
    });
    const settled = { at: t(5), how: 'person' } as const;
    const committed = { ...root, settled };
    const receipt = deferred<Response>();
    const entered = deferred<void>();
    const { queryClient, wrapper, realtime } = setup((_url, init) => {
      if (init.method === 'GET') return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      entered.resolve();
      return receipt.promise;
    });
    const thread = queryKeys.messages.thread({ params: { ...B, messageId: root.id } });
    const pins = queryKeys.conversations.pins({ params: { ...B, conversationId } });
    const filter = { state: 'settled' } as const;
    const shelf =
      room === 'chat'
        ? queryKeys.infinite(api.chats.threads, { params: B, query: filter })
        : queryKeys.infinite(api.channels.threads, { params: { ...B, conversationId }, query: filter });
    queryClient.setQueryData(thread, {
      root,
      replies: [],
      conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    queryClient.setQueryData(pins, { messages: [root] });
    queryClient.setQueryData<InfiniteData<ChatThreadsResponse>>(shelf, {
      pages: [{ threads: [], next: null, settledCount: 0 }],
      pageParams: [undefined],
    });
    const topic = room === 'chat' ? 'me:prn_mara' : `conv:${conversationId}`;
    const { result } = renderHook(
      () => {
        useSubscription(topic);
        return { chat: useSettleThread(BURROW), channel: useSettleChannelThread(BURROW) };
      },
      { wrapper },
    );
    const live = (state: ThreadView['root']['settled'], at: string) => {
      const change = { rootId: root.id, conversationId, settled: state ?? null };
      realtime.event(
        topic,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', ...change }
          : { type: 'channel.settled', ...change },
        at,
      );
    };
    let pending: Promise<unknown> | undefined;
    await act(async () => {
      pending =
        room === 'chat'
          ? result.current.chat.mutateAsync({ room: 'chat', rootId: root.id, settled: true })
          : result.current.channel.mutateAsync({ conversationId, rootId: root.id, settled: true });
      if (refused) pending = pending.catch(() => {});
      await entered.promise;
    });
    expect(queryClient.getQueryData(thread)?.root.settled?.how).toBe('person');
    if (refused) {
      if (refusedAfterLive) act(() => live(settled, t(5)));
      await act(async () => {
        receipt.resolve(json({ error: { code: 'conflict', message: 'Still working' } }, 409));
        await pending;
      });
      const expected = refusedAfterLive ? settled : null;
      expect.soft(queryClient.getQueryData(thread)?.root.settled).toEqual(expected);
      expect.soft(queryClient.getQueryData(pins)?.messages[0]?.settled).toEqual(expected);
      if (!refusedAfterLive) {
        queryClient.removeQueries({ queryKey: thread, exact: true });
        act(() => live(settled, t(6)));
      }
      expect(queryClient.getQueryData<InfiniteData<ChatThreadsResponse>>(shelf)?.pages[0]).toMatchObject({
        settledCount: 1,
        threads: [{ rootId: root.id }],
      });
      return;
    }
    act(() => {
      if (scenario === 'later reopen') live(settled, t(5));
      live(null, t(scenario === 'later reopen' ? 6 : 4));
    });
    const row = room === 'chat' ? threadOfMessage(committed, 'chat') : channelThreadOfMessage(committed);
    await act(async () => {
      receipt.resolve(json({ thread: row }));
      await pending;
    });
    expect(queryClient.getQueryData(thread)?.root.settled).toEqual(
      scenario === 'later reopen' ? null : settled,
    );
    expect(queryClient.getQueryData<InfiniteData<ChatThreadsResponse>>(shelf)?.pages[0]?.settledCount).toBe(
      scenario === 'later reopen' ? 0 : 1,
    );
    if (scenario === 'later reopen') expect(queryClient.getQueryState(thread)?.isInvalidated).toBe(true);
  });

  it('shows a successfully edited message even if the follow-up read fails', async () => {
    const original = message('msg_edited', { text: 'Original words', editedAt: t(8) });
    const saved = { ...original, text: 'Saved words', editedAt: t(7) };
    const { wrapper, queryClient } = setup((_url, init) =>
      init.method === 'PATCH'
        ? json({ message: saved })
        : json({ error: { code: 'internal', message: 'Unavailable' } }, 500),
    );
    queryClient.setQueryData(messagesKey, { messages: [original], before: null, hasMore: false });
    const { result } = renderHook(() => useEditMessage(BURROW), { wrapper });
    await act(() => result.current.mutateAsync({ messageId: original.id, text: saved.text }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([saved]);
  });

  it('updates a thread and its title when their starting text differs from history', async () => {
    const history = message('msg_root', { text: 'History text', editedAt: t(2) });
    const root = { ...history, text: 'Thread text', editedAt: t(3) };
    const saved = { ...root, text: 'Saved edit', editedAt: t(4) };
    const { client, wrapper, queryClient } = setup((_url, init) =>
      init.method === 'PATCH'
        ? json({ message: saved })
        : json({ error: { code: 'unavailable', message: 'Try again' } }, 503),
    );
    const input = { params: { ...B, messageId: root.id } };
    const thread = queryKeys.messages.thread(input);
    const threads = createQueries(client).chats.threadsInfinite({ params: B }).queryKey;
    queryClient.setQueryData(messagesKey, { messages: [history], before: null, hasMore: false });
    queryClient.setQueryData(thread, {
      root,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    queryClient.setQueryData(threads, {
      pages: [{ threads: [threadOfMessage(root, 'chat')], next: null }],
      pageParams: [undefined],
    });
    const { result } = renderHook(
      () => {
        useThread(input, { staleTime: Infinity });
        return useEditMessage(BURROW);
      },
      { wrapper },
    );
    await act(() => result.current.mutateAsync({ messageId: root.id, text: saved.text }));
    expect(queryClient.getQueryData(thread)?.root).toEqual(saved);
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([saved]);
    expect(queryClient.getQueryData(threads)?.pages[0]?.threads[0]?.text).toBe(saved.text);
  });

  it('shows two successive saved edits even while Pins is closed', async () => {
    const original = message('msg_edited', { text: 'Original', pinnedAt: t(1) });
    const pins = queryKeys.conversations.pins({ params: CONV });
    const replies = [
      { ...original, text: 'First edit', editedAt: t(2) },
      { ...original, text: 'Second edit', editedAt: t(3) },
    ];
    let edits = 0;
    const { wrapper, queryClient } = setup((_url, init) =>
      init.method === 'PATCH'
        ? json({ message: replies[edits++] })
        : json({ error: { code: 'internal', message: 'Unavailable' } }, 500),
    );
    queryClient.setQueryData(messagesKey, { messages: [original], before: null, hasMore: false });
    queryClient.setQueryData(pins, { messages: [original] });
    const { result } = renderHook(() => useEditMessage(BURROW), { wrapper });
    for (const saved of replies)
      await act(() => result.current.mutateAsync({ messageId: original.id, text: saved.text }));
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([replies[1]]);
    expect(queryClient.getQueryData(pins)?.messages).toEqual([replies[1]]);
  });

  it('keeps a later reaction when confirming an edit to the same message', async () => {
    const original = message('msg_edited', { text: 'Original' });
    const saved = { ...original, text: 'Edited', editedAt: t(5) };
    const later = {
      ...saved,
      reactions: [{ value: '👍', count: 1, mine: false, principalIds: ['prn_banjo'] }],
    };
    const pending = deferred<Response>();
    const started = deferred<void>();
    const { wrapper, queryClient, realtime } = setup(() => {
      started.resolve();
      return pending.promise;
    });
    queryClient.setQueryData(messagesKey, { messages: [original], before: null, hasMore: false });
    const { result } = renderHook(
      () => {
        useSubscription('conv:cnv_chat');
        return useEditMessage(BURROW);
      },
      { wrapper },
    );
    await act(async () => {
      const mutation = result.current.mutateAsync({ messageId: original.id, text: saved.text });
      await started.promise;
      realtime.event('conv:cnv_chat', { type: 'message.updated', message: later });
      expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([later]);
      pending.resolve(json({ message: saved }));
      await mutation;
    });
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([later]);
  });

  it.each(['pin', 'unpin'] as const)(
    'does not undo a later pins read when a %s receipt arrives',
    async (action) => {
      const pending = deferred<Response>();
      const started = deferred<void>();
      const { wrapper, queryClient } = setup(() => {
        started.resolve();
        return pending.promise;
      });
      const original = message('msg_pin', { pinnedAt: action === 'unpin' ? t(2) : null });
      const receipt = { ...original, pinnedAt: action === 'pin' ? t(3) : null };
      const later = { ...original, pinnedAt: action === 'unpin' ? t(4) : null };
      const pins = queryKeys.conversations.pins({ params: CONV });
      queryClient.setQueryData(messagesKey, { messages: [original], before: null, hasMore: false });
      queryClient.setQueryData(pins, { messages: original.pinnedAt ? [original] : [] });
      const { result } = renderHook(() => usePinMessage(BURROW), { wrapper });
      await act(async () => {
        const mutation = result.current.mutateAsync({ messageId: original.id, pinned: action === 'pin' });
        await started.promise;
        queryClient.setQueryData(pins, { messages: later.pinnedAt ? [later] : [] });
        queryClient.setQueryData(messagesKey, { messages: [later], before: null, hasMore: false });
        pending.resolve(json({ message: receipt }));
        await mutation;
      });
      expect(queryClient.getQueryData(pins)?.messages).toEqual(later.pinnedAt ? [later] : []);
      expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([later]);
    },
  );

  it.each(['before-command', 'before-receipt', 'after-receipt'] as const)(
    'keeps a successful pin visible across a read started around the command (%s)',
    async (mode) => {
      const root = message('msg_root');
      const reply = message('msg_pin', { threadRootId: root.id, pinnedAt: null });
      const pending = deferred<Response>();
      const started = deferred<void>();
      const old = deferred<Response>();
      const read = vi
        .fn((): Response | Promise<Response> =>
          json({ error: { code: 'unavailable', message: 'Try again' } }, 503),
        )
        .mockImplementationOnce(() => old.promise);
      const { queryClient, wrapper } = setup((_url, init) => {
        if (init.method === 'PUT') {
          started.resolve();
          return pending.promise;
        }
        return read();
      });
      const input = { params: { ...B, messageId: root.id } };
      const key = queryKeys.messages.thread(input);
      const view: ThreadView = {
        root,
        replies: [reply],
        conversationId: root.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      };
      queryClient.setQueryData(key, view);
      const pinned = { ...reply, pinnedAt: t(4), pinnedById: 'prn_mara' };
      const { result } = renderHook(
        () => ({
          thread: useThread(input, { staleTime: Infinity }),
          command: usePinMessage(BURROW),
        }),
        { wrapper },
      );
      let olderRead: Promise<unknown> | undefined;
      if (mode === 'before-command')
        await act(async () => {
          olderRead = result.current.thread.refetch();
        });
      await act(async () => {
        const mutation = result.current.command.mutateAsync({ messageId: reply.id, pinned: true });
        await started.promise;
        expect(queryClient.getQueryData(key)?.replies[0]?.pinnedAt).toBeTruthy();
        if (mode !== 'before-command') olderRead = result.current.thread.refetch();
        if (mode !== 'after-receipt') {
          old.resolve(json(view));
          await olderRead;
        }
        pending.resolve(json({ message: pinned }));
        await mutation;
        if (mode === 'after-receipt') {
          expect(queryClient.getQueryData(key)?.replies[0]?.pinnedAt).toBe(pinned.pinnedAt);
          old.resolve(json(view));
          await olderRead;
        }
      });
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(queryClient.getQueryData(key)?.replies[0]).toMatchObject({
        pinnedAt: pinned.pinnedAt,
        pinnedById: pinned.pinnedById,
      });
    },
  );

  it('keeps a successful pin in views that held different edits of the message', async () => {
    const root = message('msg_root', { text: 'Original', pinnedAt: null, pinnedById: null });
    const edited = { ...root, text: 'Edited', editedAt: t(4) };
    const pinned = { ...edited, pinnedAt: t(5), pinnedById: 'prn_mara' };
    const view: ThreadView = {
      root: edited,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    const read = vi.fn(() => json({ error: { code: 'unavailable', message: 'Try again' } }, 503));
    const { queryClient, wrapper } = setup((_url, init) =>
      init.method === 'PUT' ? json({ message: pinned }) : read(),
    );
    const input = { params: { ...B, messageId: root.id } };
    const key = queryKeys.messages.thread(input);
    const pins = queryKeys.conversations.pins({ params: CONV });
    queryClient.setQueryData(key, view);
    queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
    queryClient.setQueryData(pins, { messages: [] });
    const { result } = renderHook(
      () => {
        useThread(input, { staleTime: Infinity });
        return usePinMessage(BURROW);
      },
      { wrapper },
    );
    await act(() => result.current.mutateAsync({ messageId: root.id, pinned: true }));
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(queryClient.getQueryData(key)?.root).toEqual(pinned);
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([
      { ...pinned, text: root.text, editedAt: root.editedAt },
    ]);
    expect(queryClient.getQueryData(pins)?.messages.map((m) => [m.id, m.pinnedAt])).toEqual([
      [root.id, pinned.pinnedAt],
    ]);
  });

  it.each(['refused', 'confirmed', 'confirmed during read', 'confirmed after clock moved back'] as const)(
    'settles a %s pin with a full cached Pins pane',
    async (outcome) => {
      const root = message('msg_target', { pinnedAt: null, pinnedById: null });
      const backdated = outcome === 'confirmed after clock moved back';
      const pinned = { ...root, pinnedAt: t(backdated ? 0 : PINS_MAX + 1), pinnedById: 'prn_mara' };
      const cached = Array.from({ length: PINS_MAX }, (_, i) =>
        message(`msg_pin_${i}`, { pinnedAt: t(PINS_MAX - i), pinnedById: 'prn_mara' }),
      );
      const pending = deferred<Response>();
      const started = deferred<void>();
      const older = deferred<Response>();
      const reading = deferred<void>();
      let holdOlderRead = outcome === 'confirmed during read';
      const { queryClient, wrapper } = setup((_url, init) => {
        if (init.method === 'PUT') {
          started.resolve();
          return pending.promise;
        }
        if (holdOlderRead) {
          holdOlderRead = false;
          reading.resolve();
          return older.promise;
        }
        return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      });
      const input = { params: CONV };
      const pins = queryKeys.conversations.pins(input);
      queryClient.setQueryData(pins, { messages: cached });
      queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
      const { result } = renderHook(
        () => {
          usePins(input, { staleTime: Infinity });
          return usePinMessage(BURROW);
        },
        { wrapper },
      );
      await act(async () => {
        let earlier: Promise<unknown> | undefined;
        if (outcome === 'confirmed during read') {
          earlier = queryClient.refetchQueries({ queryKey: pins });
          await reading.promise;
        }
        const mutation = result.current
          .mutateAsync({ messageId: root.id, pinned: true })
          .catch((error: unknown) => error);
        await started.promise;
        expect(queryClient.getQueryData(pins)?.messages).toEqual(cached);
        if (outcome !== 'refused') {
          pending.resolve(json({ message: pinned }));
          expect(await mutation).toMatchObject({ status: 'ok' });
          const shown = queryClient.getQueryData(pins)?.messages.find((m) => m.id === root.id);
          if (earlier) {
            older.resolve(json({ messages: cached }));
            await earlier;
          }
          expect(shown).toEqual(pinned);
        } else {
          pending.resolve(json({ error: { code: 'conflict', message: 'Unpin one first' } }, 409));
          expect(await mutation).toMatchObject({ status: 409 });
        }
      });
      await waitFor(() => expect(queryClient.getQueryState(pins)?.status).toBe('error'));
      const retained = cached.slice(0, -1);
      expect(queryClient.getQueryData(pins)?.messages).toEqual(
        outcome === 'refused' ? cached : backdated ? [...retained, pinned] : [pinned, ...retained],
      );
      expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([
        outcome !== 'refused' ? pinned : root,
      ]);
    },
  );

  it('rolls back a refused unpin when its only cached copy was in Pins', async () => {
    const root = message('msg_pinned', { pinnedAt: t(3), pinnedById: 'prn_mara' });
    const started = deferred<void>();
    const pending = deferred<Response>();
    const { queryClient, wrapper } = setup(() => {
      started.resolve();
      return pending.promise;
    });
    const pins = queryKeys.conversations.pins({ params: CONV });
    queryClient.setQueryData(pins, { messages: [root] });
    const { result } = renderHook(() => usePinMessage(BURROW), { wrapper });
    await act(async () => {
      const mutation = result.current
        .mutateAsync({ messageId: root.id, pinned: false })
        .catch((error: unknown) => error);
      await started.promise;
      expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
      pending.resolve(json({ error: { code: 'forbidden', message: 'Permission denied' } }, 403));
      expect(await mutation).toMatchObject({ status: 403 });
    });
    expect(queryClient.getQueryData(pins)?.messages).toEqual([root]);
  });

  it('rolls back both overlapping actions when Pin and then Unpin are refused', async () => {
    const root = message('msg_target', { pinnedAt: null, pinnedById: null });
    const first = deferred<Response>();
    const second = deferred<Response>();
    const firstStarted = deferred<void>();
    const secondStarted = deferred<void>();
    const forbidden = () => json({ error: { code: 'forbidden', message: 'Permission denied' } }, 403);
    let writingPin = true;
    const { queryClient, wrapper } = setup((_url, init) => {
      if (init.method !== 'PUT') return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      if (writingPin) {
        writingPin = false;
        firstStarted.resolve();
        return first.promise;
      }
      secondStarted.resolve();
      return second.promise;
    });
    const input = { params: CONV };
    const pins = queryKeys.conversations.pins(input);
    queryClient.setQueryData(pins, { messages: [] });
    queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
    const { result } = renderHook(
      () => {
        usePins(input, { staleTime: Infinity });
        return { pin: usePinMessage(BURROW), unpin: usePinMessage(BURROW) };
      },
      { wrapper },
    );
    let pin: Promise<unknown> | undefined;
    let unpin: Promise<unknown> | undefined;
    await act(async () => {
      pin = result.current.pin.mutateAsync({ messageId: root.id, pinned: true }).catch((e: unknown) => e);
      await firstStarted.promise;
    });
    expect(queryClient.getQueryData(pins)?.messages.map((m) => m.id)).toEqual([root.id]);
    await act(async () => {
      unpin = result.current.unpin
        .mutateAsync({ messageId: root.id, pinned: false })
        .catch((e: unknown) => e);
    });
    await act(async () => {
      first.resolve(forbidden());
      expect(await pin).toMatchObject({ status: 403 });
      await secondStarted.promise;
      second.resolve(forbidden());
      expect(await unpin).toMatchObject({ status: 403 });
    });
    await waitFor(() => expect(queryClient.getQueryState(pins)?.status).toBe('error'));
    expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([root]);
  });

  it('keeps an unpin read after a pin echo and an intervening live edit', async () => {
    const root = message('msg_target', { text: 'Original', pinnedAt: null, pinnedById: null });
    const saved = { ...root, pinnedAt: t(3), pinnedById: 'prn_mara' };
    const edited = { ...saved, text: 'Edited', editedAt: t(4) };
    const unpinned = { ...edited, pinnedAt: null, pinnedById: null };
    const started = deferred<void>();
    const pending = deferred<Response>();
    const reading = deferred<void>();
    const response = deferred<Response>();
    let firstRead = true;
    const { client, queryClient, wrapper, realtime } = setup((url, init) => {
      if (init.method === 'PUT') {
        started.resolve();
        return pending.promise;
      }
      if (!url.endsWith('/pins') && firstRead) {
        firstRead = false;
        reading.resolve();
        return response.promise;
      }
      return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
    });
    const pins = queryKeys.conversations.pins({ params: CONV });
    queryClient.setQueryData(pins, { messages: [] });
    queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
    const { result } = renderHook(
      () => {
        usePins({ params: CONV }, { staleTime: Infinity });
        useSubscription('conv:cnv_chat');
        return usePinMessage(BURROW);
      },
      { wrapper },
    );
    await act(async () => {
      const mutation = result.current.mutateAsync({ messageId: root.id, pinned: true });
      await started.promise;
      realtime.event('conv:cnv_chat', { type: 'message.updated', message: saved }, t(3));
      const read = queryClient.fetchQuery(createQueries(client).messages.list({ params: CONV }));
      await reading.promise;
      realtime.event('conv:cnv_chat', { type: 'message.updated', message: edited }, t(4));
      response.resolve(json({ messages: [unpinned], before: null, hasMore: false }));
      await read;
      pending.resolve(json({ message: saved }));
      await mutation;
    });
    await waitFor(() => expect(queryClient.getQueryState(pins)?.status).toBe('error'));
    expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([unpinned]);
  });

  it.each([
    'live unpin',
    'live unpin during read',
    'repin read in history',
    'history read already in flight',
    'unpin read after a live edit',
  ] as const)('keeps the pin state from %s when local Unpin is refused', async (source) => {
    const root = message('msg_target', { pinnedAt: t(2), pinnedById: 'prn_mara' });
    const edited = { ...root, text: 'Edited elsewhere', editedAt: t(3) };
    const unpinned = {
      ...(source === 'unpin read after a live edit' ? edited : root),
      pinnedAt: null,
      pinnedById: null,
    };
    const repinned = { ...root, pinnedAt: t(4), pinnedById: 'prn_banjo' };
    const started = deferred<void>();
    const pending = deferred<Response>();
    const reading = deferred<void>();
    const older = deferred<Response>();
    let holdFirstPinsRead = source === 'live unpin during read';
    let holdHistory = source === 'history read already in flight';
    const { client, queryClient, wrapper, realtime } = setup((url, init) => {
      if (init.method === 'PUT') {
        started.resolve();
        return pending.promise;
      }
      if (url.endsWith('/pins') && holdFirstPinsRead) {
        holdFirstPinsRead = false;
        reading.resolve();
        return older.promise;
      }
      if (!url.endsWith('/pins')) {
        if (holdHistory) {
          holdHistory = false;
          reading.resolve();
          return older.promise;
        }
        if (source === 'repin read in history')
          return json({ messages: [repinned], before: null, hasMore: false });
        if (source === 'unpin read after a live edit')
          return json({ messages: [unpinned], before: null, hasMore: false });
      }
      return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
    });
    const input = { params: CONV };
    const pins = queryKeys.conversations.pins(input);
    queryClient.setQueryData(pins, { messages: [root] });
    queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
    const { result } = renderHook(
      () => {
        useSubscription('conv:cnv_chat');
        return { pins: usePins(input, { staleTime: Infinity }), pin: usePinMessage(BURROW) };
      },
      { wrapper },
    );
    await act(async () => {
      const history = createQueries(client).messages.list(input);
      let earlier: Promise<unknown> | undefined;
      if (source === 'history read already in flight') {
        earlier = queryClient.fetchQuery(history);
        await reading.promise;
      }
      const mutation = result.current.pin
        .mutateAsync({ messageId: root.id, pinned: false })
        .catch((error: unknown) => error);
      await started.promise;
      if (source === 'live unpin during read') {
        earlier = result.current.pins.refetch();
        await reading.promise;
      }
      if (source === 'repin read in history') await queryClient.fetchQuery(history);
      if (source === 'history read already in flight') {
        older.resolve(json({ messages: [unpinned], before: null, hasMore: false }));
        await earlier;
      }
      if (source === 'unpin read after a live edit') {
        realtime.event('conv:cnv_chat', { type: 'message.updated', message: edited }, t(3));
        expect(queryClient.getQueryData(pins)?.messages).toEqual([edited]);
        await queryClient.fetchQuery(history);
      }
      if (source === 'live unpin' || source === 'live unpin during read')
        realtime.event('conv:cnv_chat', { type: 'message.updated', message: unpinned }, t(3));
      pending.resolve(json({ error: { code: 'forbidden', message: 'Permission denied' } }, 403));
      expect(await mutation).toMatchObject({ status: 403 });
      if (source === 'live unpin during read') {
        older.resolve(json({ messages: [root] }));
        await earlier;
      }
    });
    await waitFor(() => expect(queryClient.getQueryState(pins)?.status).toBe('error'));
    expect(queryClient.getQueryData(pins)?.messages).toEqual(
      source === 'repin read in history' ? [repinned] : [],
    );
    expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([
      source === 'repin read in history' ? repinned : unpinned,
    ]);
  });

  it.each([
    ['pin', 'edit'],
    ['unpin', 'edit'],
    ['pin', 'late edit'],
    ['pin', 'unrelated message'],
    ['pin', 'unpin'],
    ['pin', 'pin then unpin'],
    ['unpin', 'repin'],
    ['unpin', 'repin before commit'],
    ['pin', 'read before commit'],
    ['pin', 'pin read in history'],
    ['pin', 'read pin then unpin'],
    ['pin', 'read after pin echo'],
    ['pin', 'live unpin during read'],
  ] as const)(
    'settles %s when a live edit overlaps the command and the cache last saw %s',
    async (action, last) => {
      const pinning = action === 'pin';
      const root = message('msg_target', {
        text: 'Original',
        pinnedAt: pinning ? null : t(2),
        pinnedById: pinning ? null : 'prn_mara',
      });
      const edited = { ...root, text: 'Edited while Pin was pending', editedAt: t(4) };
      const saved = { ...edited, pinnedAt: pinning ? t(5) : null, pinnedById: pinning ? 'prn_mara' : null };
      const later =
        last === 'repin' || last === 'repin before commit' ? { ...edited, pinnedAt: t(6) } : edited;
      const started = deferred<void>();
      const pending = deferred<Response>();
      const older = deferred<void>();
      const historyStarted = deferred<void>();
      const pinsStarted = deferred<void>();
      const pinsOrHistory = (url: string, m: typeof root) =>
        url.endsWith('/pins')
          ? json({ messages: m.pinnedAt ? [m] : [] })
          : json({ messages: [m], before: null, hasMore: false });
      const readOlder = async (url: string) => {
        (url.endsWith('/pins') ? pinsStarted : historyStarted).resolve();
        await older.promise;
        return pinsOrHistory(url, saved);
      };
      let respondToRead: ((url: string) => Response | Promise<Response>) | undefined;
      const { client, queryClient, wrapper, realtime } = setup((url, init) => {
        if (init.method === 'PUT') {
          started.resolve();
          return pending.promise;
        }
        return respondToRead?.(url) ?? json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      });
      const input = { params: CONV };
      const pins = queryKeys.conversations.pins(input);
      queryClient.setQueryData(pins, { messages: root.pinnedAt ? [root] : [] });
      queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
      const { result } = renderHook(
        () => {
          useSubscription('conv:cnv_chat');
          return { pins: usePins(input, { staleTime: Infinity }), pin: usePinMessage(BURROW) };
        },
        { wrapper },
      );
      const readBoth = () =>
        Promise.all([
          result.current.pins.refetch(),
          queryClient.fetchQuery(createQueries(client).messages.list(input)),
        ]);
      await act(async () => {
        const mutation = result.current.pin.mutateAsync({ messageId: root.id, pinned: pinning });
        await started.promise;
        realtime.event(
          'conv:cnv_chat',
          { type: 'message.updated', message: edited },
          t(last === 'late edit' ? 8 : 4),
        );
        expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([edited]);
        if (last === 'unrelated message')
          realtime.event('conv:cnv_chat', { type: 'message.created', message: message('msg_other') }, t(4));
        if (last === 'pin then unpin' || last === 'read after pin echo' || last === 'live unpin during read')
          realtime.event('conv:cnv_chat', { type: 'message.updated', message: saved }, t(4));
        if (last === 'pin then unpin')
          realtime.event('conv:cnv_chat', { type: 'message.updated', message: later }, t(4));
        if (last === 'repin')
          realtime.event('conv:cnv_chat', { type: 'message.updated', message: saved }, t(5));
        if (last === 'unpin' || last === 'repin')
          realtime.event('conv:cnv_chat', { type: 'message.updated', message: later }, t(6));
        if (last === 'repin before commit') {
          respondToRead = (url) => pinsOrHistory(url, later);
          await queryClient.fetchQuery(createQueries(client).messages.list(input));
          expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([later]);
        }
        if (last === 'pin read in history') {
          respondToRead = (url) => pinsOrHistory(url, saved);
          await queryClient.fetchQuery(createQueries(client).messages.list(input));
          expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
        }
        if (last === 'read pin then unpin') {
          respondToRead = (url) => pinsOrHistory(url, saved);
          await readBoth();
          expect(queryClient.getQueryData(pins)?.messages).toEqual([saved]);
        }
        if (['read before commit', 'read pin then unpin', 'read after pin echo'].includes(last)) {
          respondToRead = (url) => pinsOrHistory(url, edited);
          await readBoth();
        }
        if (last === 'live unpin during read') {
          respondToRead = readOlder;
          const reads = readBoth();
          await Promise.all([historyStarted.promise, pinsStarted.promise]);
          realtime.event('conv:cnv_chat', { type: 'message.updated', message: later }, t(6));
          expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
          respondToRead = undefined;
          older.resolve();
          await reads;
          expect(queryClient.getQueryData(pins)?.messages).toEqual([]);
          expect(queryClient.getQueryData(messagesKey)?.messages).toEqual([later]);
        }
        respondToRead = undefined;
        pending.resolve(json({ message: saved }));
        await mutation;
      });
      await waitFor(() => expect(queryClient.getQueryState(pins)?.status).toBe('error'));
      const current = [
        'edit',
        'late edit',
        'unrelated message',
        'read before commit',
        'pin read in history',
        'repin before commit',
      ].includes(last)
        ? saved
        : later;
      expect(queryClient.getQueryData(pins)?.messages).toEqual(current.pinnedAt ? [current] : []);
      expect(queryClient.getQueryData(messagesKey)?.messages.find((m) => m.id === root.id)).toEqual(current);
    },
  );

  it.each(['before', 'during'] as const)(
    'rolls back a refused pin in a thread first read %s the request',
    async (when) => {
      const root = message('msg_root', { pinnedAt: null, pinnedById: null });
      const view: ThreadView = {
        root,
        replies: [],
        conversationId: root.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      };
      const started = deferred<void>();
      const response = deferred<Response>();
      const reading = deferred<void>();
      const old = deferred<Response>();
      const { client, queryClient, wrapper } = setup((_url, init) => {
        if (init.method === 'PUT') {
          started.resolve();
          return response.promise;
        }
        reading.resolve();
        return old.promise;
      });
      queryClient.setQueryData(messagesKey, { messages: [root], before: null, hasMore: false });
      const { result } = renderHook(() => usePinMessage(BURROW), { wrapper });
      const thread = createQueries(client).messages.thread({ params: { ...B, messageId: root.id } });
      await act(async () => {
        let read: ReturnType<typeof queryClient.fetchQuery> | undefined;
        if (when === 'before') {
          read = queryClient.fetchQuery(thread);
          await reading.promise;
        }
        const mutation = result.current
          .mutateAsync({ messageId: root.id, pinned: true })
          .catch((error: unknown) => error);
        await started.promise;
        read ??= queryClient.fetchQuery(thread);
        old.resolve(json(view));
        await read;
        expect(queryClient.getQueryData(thread.queryKey)?.root.pinnedAt).toEqual(expect.any(String));
        response.resolve(json({ error: { code: 'forbidden', message: 'Permission denied' } }, 403));
        expect(await mutation).toMatchObject({ status: 403 });
      });
      expect(queryClient.getQueryData(messagesKey)?.messages[0]?.pinnedAt).toBeNull();
      expect(queryClient.getQueryData(thread.queryKey)?.root.pinnedAt).toBeNull();
    },
  );

  it.each(['confirmed while Pins reads the repin', 'refused after opening Pins'] as const)(
    'settles Unpin %s',
    async (mode) => {
      const root = message('msg_target', { pinnedAt: t(2), pinnedById: 'prn_mara' });
      const repinned = { ...root, pinnedAt: t(3), pinnedById: 'prn_banjo' };
      const unpinned = { ...root, pinnedAt: null, pinnedById: null };
      const confirmed = mode === 'confirmed while Pins reads the repin';
      const started = deferred<void>();
      const pending = deferred<Response>();
      const reading = deferred<void>();
      const older = deferred<Response>();
      let firstPinsRead = true;
      const { client, queryClient, wrapper } = setup((url, init) => {
        if (init.method === 'PUT') {
          started.resolve();
          return pending.promise;
        }
        if (!url.endsWith('/pins')) return json({ messages: [repinned], before: null, hasMore: false });
        if (firstPinsRead) {
          firstPinsRead = false;
          reading.resolve();
          return older.promise;
        }
        return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
      });
      const queries = createQueries(client);
      const pins = queries.conversations.pins({ params: CONV });
      const history = queries.messages.list({ params: CONV });
      queryClient.setQueryData(history.queryKey, { messages: [root], before: null, hasMore: false });
      if (confirmed) queryClient.setQueryData(pins.queryKey, { messages: [root] });
      const { result } = renderHook(() => usePinMessage(BURROW), { wrapper });
      await act(async () => {
        const mutation = result.current
          .mutateAsync({ messageId: root.id, pinned: false })
          .catch((error: unknown) => error);
        await started.promise;
        if (confirmed) await queryClient.fetchQuery(history);
        const read = queryClient.fetchQuery(pins);
        await reading.promise;
        if (!confirmed) {
          older.resolve(json({ messages: [] }));
          await read;
          await queryClient.fetchQuery(history);
        }
        pending.resolve(
          confirmed
            ? json({ message: unpinned })
            : json({ error: { code: 'forbidden', message: 'Permission denied' } }, 403),
        );
        expect(await mutation).toMatchObject({ status: confirmed ? 'ok' : 403 });
        if (confirmed) {
          older.resolve(json({ messages: [repinned] }));
          await read;
        }
        await expect(queryClient.fetchQuery(pins)).rejects.toMatchObject({ status: 503 });
      });
      expect(queryClient.getQueryData(pins.queryKey)?.messages).toEqual(confirmed ? [] : [repinned]);
      expect(queryClient.getQueryData(history.queryKey)?.messages).toEqual([confirmed ? unpinned : repinned]);
    },
  );

  it.each([
    ['pin', 'before'],
    ['pin', 'after'],
    ['unpin', 'before'],
    ['unpin', 'after'],
  ] as const)('settles %s in an older History page arriving %s the receipt', async (action, when) => {
    const pinning = action === 'pin';
    const root = message('msg_target', {
      pinnedAt: pinning ? null : t(2),
      pinnedById: pinning ? null : 'prn_mara',
    });
    const saved = { ...root, pinnedAt: pinning ? t(4) : null, pinnedById: pinning ? 'prn_mara' : null };
    const newer = message('msg_newer', { createdAt: t(3) });
    const pending = deferred<Response>();
    const started = deferred<void>();
    const response = deferred<Response>();
    const reading = deferred<void>();
    let firstRead = true;
    const { queryClient, wrapper } = setup((_url, init) => {
      if (init.method === 'PUT') {
        started.resolve();
        return pending.promise;
      }
      if (firstRead) {
        firstRead = false;
        reading.resolve();
        return response.promise;
      }
      return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
    });
    const input = { params: CONV };
    const history = queryKeys.infinite(api.messages.list, input);
    queryClient.setQueryData<InfiniteData<MessagePage>>(history, {
      pages: [{ messages: [newer], before: 'older', hasMore: true }],
      pageParams: [undefined],
    });
    const threadInput = { params: { ...B, messageId: root.id } };
    const thread = queryKeys.messages.thread(threadInput);
    queryClient.setQueryData(thread, {
      root,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    const { result } = renderHook(
      () => ({ history: useMessagesInfinite(input, { staleTime: Infinity }), pin: usePinMessage(BURROW) }),
      { wrapper },
    );
    await act(async () => {
      const read = result.current.history.fetchNextPage();
      await reading.promise;
      const mutation = result.current.pin.mutateAsync({ messageId: root.id, pinned: pinning });
      await started.promise;
      const finishPage = () => response.resolve(json({ messages: [root], before: null, hasMore: false }));
      if (when === 'before') {
        finishPage();
        await read;
      }
      pending.resolve(json({ message: saved }));
      await mutation;
      if (when === 'after') {
        finishPage();
        await read;
      }
    });
    await waitFor(() => expect(queryClient.getQueryState(history)?.status).toBe('error'));
    expect(queryClient.getQueryData(thread)?.root).toEqual(saved);
    expect(
      queryClient.getQueryData<InfiniteData<MessagePage>>(history)?.pages.map((p) => p.messages),
    ).toEqual([[newer], [saved]]);
  });

  it.each([false, true])(
    'keeps a confirmed edit through an older read (live edit before it: %s)',
    async (live) => {
      const root = message('msg_root', { text: 'Original' });
      const saved = { ...root, text: 'Edited', editedAt: t(4) };
      const view: ThreadView = {
        root,
        replies: [],
        conversationId: root.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      };
      const old = deferred<Response>();
      const read = vi
        .fn((): Response | Promise<Response> =>
          json({ error: { code: 'unavailable', message: 'Try again' } }, 503),
        )
        .mockImplementationOnce(() => old.promise);
      const { queryClient, wrapper } = setup((_url, init) =>
        init.method === 'GET' ? read() : json({ message: saved }),
      );
      const input = { params: { ...B, messageId: root.id } };
      const key = queryKeys.messages.thread(input);
      queryClient.setQueryData(key, view);
      const { result } = renderHook(
        () => ({
          thread: useThread(input, { staleTime: Infinity }),
          edit: useEditMessage(BURROW),
        }),
        { wrapper },
      );
      await act(async () => {
        void result.current.thread.refetch();
      });
      if (live)
        act(() =>
          applyRealtimeEvent(queryClient, {
            type: 'message.updated',
            message: { ...root, text: 'Edited on another device', editedAt: t(3) },
          }),
        );
      await act(() => result.current.edit.mutateAsync({ messageId: root.id, text: saved.text }));
      expect(queryClient.getQueryData(key)?.root.text).toBe(saved.text);
      await act(async () => old.resolve(json(view)));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(queryClient.getQueryData(key)?.root).toEqual(saved);
    },
  );

  it('guide act: sends a form’s values once and keeps them nowhere (AG-03)', async () => {
    const bodies: unknown[] = [];
    const { wrapper, queryClient } = setup((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ ok: true });
    });
    const card = GuideCard.parse({
      kind: 'guide',
      guide: 'google_app',
      node: 'step_5.external.email',
      title: 'Paste the client',
      state: 'open',
      blocks: [
        {
          type: 'form',
          id: 'app',
          fields: [{ id: 'clientSecret', label: 'Client secret', kind: 'secret' }],
          submitLabel: 'Save',
        },
      ],
    });
    queryClient.setQueryData(messagesKey, {
      messages: [message('msg_g', { card })],
      before: null,
      hasMore: false,
    });
    const { result } = renderHook(() => useGuideAct(BURROW), { wrapper });
    await act(() =>
      result.current.mutateAsync({
        messageId: 'msg_g',
        actionId: 'app',
        values: { clientSecret: 'GOCSPX-s3cret' },
      }),
    );
    expect(bodies).toEqual([{ actionId: 'app', values: { clientSecret: 'GOCSPX-s3cret' } }]);
    // TanStack keeps the variables in its mutation cache after it settles: the secret must not be in there.
    const kept = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    );
    expect(kept).toContain('msg_g');
    expect(kept).not.toContain('GOCSPX-s3cret');
    const variables = queryClient.getMutationCache().getAll()[0]?.state.variables as
      | { sealed?: { take(): unknown } }
      | undefined;
    expect(variables?.sealed?.take()).toBeUndefined();
  });

  it('send message: carries the Chat box’s choice, and a resend repeats it (CT-469, AP-2684)', async () => {
    const bodies: Record<string, unknown>[] = [];
    const { session, appliance } = createFakeSession({
      account: { id: 'acc_mara', name: 'Mara' },
      handle: async (_op, input) => {
        bodies.push((input as { body: Record<string, unknown> }).body);
        return { status: 201, body: { message: message('msg_9'), dispatches: [] } };
      },
      session: { deadlineMs: 50, backoff: { initialMs: 2, maxMs: 5 } },
    });
    const client = createClient({ session, validateResponses: false });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(queryKeys.conversations.bootstrap({ params: B }), bootstrap());
    queryClient.setQueryData(messagesKey, { messages: [], before: null, hasMore: false });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const { result } = renderHook(() => useSendMessage({ burrow: BURROW, conversationId: 'cnv_chat' }), {
      wrapper,
    });
    const runtime = { provider: 'codex', effort: 'high' } as const;
    // Not delivered (the Whombat can't be reached): an error, and nothing arrived.
    appliance.faults.offline(true);
    act(() => result.current.mutate({ text: 'Check the UPS', clientId: 'c-rt', runtime }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(bodies).toEqual([]);
    appliance.faults.offline(false);
    act(() => result.current.mutate({ text: 'Check the UPS', clientId: 'c-rt' }));
    await waitFor(() => expect(result.current.data?.status).toBe('ok'));
    expect(bodies.map((b) => b.runtime)).toEqual([runtime]);
    session.close();
  });

  it.each([
    'ready',
    'refreshing',
    'loading',
    'refreshing-with-reaction',
    'refreshing-with-edit',
    'refreshing-with-pin',
  ] as const)('confirms a reply in the sending view while it is %s', async (mode) => {
    const earlyRead = mode !== 'ready';
    const root = message('msg_root');
    const anchor = message('msg_anchor', { threadRootId: root.id, createdAt: t(1) });
    const saved = message('msg_reply', {
      threadRootId: root.id,
      text: 'Reply',
      clientId: 'sending',
      createdAt: t(2),
    });
    const newer = {
      ...saved,
      reactions: [{ value: '👍', count: 1, mine: false, principalIds: [anchor.authorId] }],
      ...(mode === 'refreshing-with-edit' ? { text: 'Saved edit', editedAt: t(3) } : {}),
      ...(mode === 'refreshing-with-pin' ? { pinnedAt: t(4), pinnedById: 'prn_banjo' } : {}),
    };
    const view: ThreadView = {
      root,
      replies: [anchor],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    const send = deferred<Response>();
    const sending = deferred<void>();
    const older = deferred<Response>();
    const reread = vi.fn((): Response | Promise<Response> =>
      json({ error: { code: 'unavailable', message: 'Try again' } }, 503),
    );
    if (earlyRead) reread.mockImplementationOnce(() => older.promise);
    const { wrapper, queryClient } = setup((_url, init) => {
      if (init.method === 'POST') {
        sending.resolve();
        return send.promise;
      }
      return reread();
    });
    const input = { params: { ...B, messageId: root.id } };
    const rootKey = queryKeys.messages.thread(input);
    const aliasKey = queryKeys.messages.thread({ params: { ...B, messageId: anchor.id } });
    if (mode !== 'loading') queryClient.setQueryData(rootKey, view);
    const { result } = renderHook(
      () => {
        useThread(input, { staleTime: Infinity });
        return useSendMessage({ ...CONV, threadRootId: root.id });
      },
      { wrapper },
    );
    if (mode.startsWith('refreshing')) {
      await act(async () => {
        void queryClient.refetchQueries({ queryKey: rootKey });
      });
    }
    if (earlyRead) await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
    await act(async () => {
      const mutation = result.current.mutateAsync({ text: saved.text, clientId: 'sending' });
      await sending.promise;
      if (mode !== 'loading')
        expect(queryClient.getQueryData(rootKey)?.replies.map((m) => m.id)).toContain('msg_local-sending');
      await queryClient.fetchQuery({
        queryKey: aliasKey,
        queryFn: async () => ({ ...view, replies: [anchor, newer] }),
      });
      send.resolve(json({ message: saved, dispatches: [] }, 201));
      await mutation;
    });
    if (mode !== 'loading')
      expect(queryClient.getQueryData(rootKey)?.replies.map((m) => m.id)).toEqual([anchor.id, saved.id]);
    if (earlyRead)
      await act(async () =>
        older.resolve(
          json(mode.startsWith('refreshing-with-') ? { ...view, replies: [anchor, saved] } : view),
        ),
      );
    await waitFor(() => expect(reread).toHaveBeenCalledTimes(earlyRead ? 2 : 1));
    expect(queryClient.getQueryData(rootKey)?.replies.map((m) => m.id)).toEqual([anchor.id, saved.id]);
    expect(queryClient.getQueryData(rootKey)?.replies[1]).toEqual(newer);
    expect(queryClient.getQueryData(aliasKey)?.replies).toEqual([anchor, newer]);
  });

  it.each([false, true])(
    'keeps a deleted reply out while a follow-up read is pending (explicit state: %s)',
    async (explicit) => {
      const root = message('msg_root');
      const reply = message('msg_deleted', { threadRootId: root.id });
      const fresh: ThreadView = {
        root,
        replies: [],
        conversationId: root.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      };
      const older = deferred<Response>();
      const recovery = deferred<Response>();
      const response = vi.fn(() => recovery.promise).mockImplementationOnce(() => older.promise);
      const { queryClient, realtime, wrapper } = setup(response);
      const input = { params: { ...B, messageId: root.id } };
      const key = queryKeys.messages.thread(input);
      queryClient.setQueryData(key, fresh);
      const { result } = renderHook(
        () => {
          useSubscription(`conv:${root.conversationId}`);
          return useThread(input, { staleTime: Infinity });
        },
        { wrapper },
      );
      try {
        await act(async () => {
          void result.current.refetch();
        });
        expect(response).toHaveBeenCalledTimes(1);
        await act(async () => {
          const deletion = {
            type: 'message.deleted',
            conversationId: root.conversationId,
            messageId: reply.id,
          } as const;
          if (explicit) applyRealtimeEvent(queryClient, deletion, {}, createCacheSyncState());
          else realtime.event(`conv:${root.conversationId}`, deletion);
          older.resolve(json({ ...fresh, replies: [reply] }));
        });
        await waitFor(() => expect(response).toHaveBeenCalledTimes(2));
        expect(queryClient.getQueryData(key)?.replies).toEqual([]);
      } finally {
        await act(async () => recovery.resolve(json(fresh)));
      }
    },
  );

  it('loads older messages without restoring a deleted post from a reused page', async () => {
    const removed = message('msg_removed');
    const survivor = message('msg_survivor', { createdAt: t(3) });
    const older = message('msg_older', { createdAt: t(-1) });
    const page = { messages: [removed, survivor], before: 'older', hasMore: true };
    const response = deferred<Response>();
    const read = vi
      .fn((): Response | Promise<Response> =>
        json({ error: { code: 'unavailable', message: 'Try again' } }, 503),
      )
      .mockImplementationOnce(() => response.promise);
    const { queryClient, realtime, wrapper } = setup(read);
    const key = queryKeys.infinite(api.messages.list, { params: CONV });
    queryClient.setQueryData<InfiniteData<MessagePage>>(key, { pages: [page], pageParams: [undefined] });
    const { result } = renderHook(
      () => {
        useSubscription(`conv:${removed.conversationId}`);
        return useMessagesInfinite({ params: CONV }, { staleTime: Infinity });
      },
      { wrapper },
    );
    const messages = () =>
      queryClient.getQueryData<InfiniteData<MessagePage>>(key)?.pages.map((p) => p.messages.map((m) => m.id));
    let fetch: Promise<unknown> | undefined;
    await act(async () => {
      fetch = result.current.fetchNextPage();
    });
    expect(read).toHaveBeenCalledTimes(1);
    act(() =>
      realtime.event(`conv:${removed.conversationId}`, {
        type: 'message.deleted',
        conversationId: removed.conversationId,
        messageId: removed.id,
      }),
    );
    expect(messages()).toEqual([[survivor.id]]);
    await act(async () => {
      response.resolve(json({ messages: [older], before: null, hasMore: false }));
      await fetch;
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(messages()).toEqual([[survivor.id], [older.id]]);
  });

  it.each([
    'receipt and echo',
    'live edit',
    'live edit without a cached copy',
    'live edit already in another read',
    'live edit after another read saw the first edit',
    'live edit with an intermediate edit in History',
    'newer read without a cached copy',
  ] as const)('keeps an edit from %s in an older History page', async (source) => {
    const root = message('msg_target', { text: 'Before' });
    const intermediate = { ...root, text: 'First edit', editedAt: t(3) };
    const saved = { ...root, text: 'After', editedAt: t(4) };
    const readMessage =
      source === 'newer read without a cached copy'
        ? { ...saved, text: 'Edited again', editedAt: t(6) }
        : source === 'live edit with an intermediate edit in History'
          ? intermediate
          : root;
    const newer = message('msg_newer', { createdAt: t(3) });
    const reading = deferred<void>();
    const older = deferred<Response>();
    let firstRead = true;
    const { queryClient, wrapper, realtime } = setup((_url, init) => {
      if (init.method === 'PATCH') return json({ message: saved });
      if (firstRead) {
        firstRead = false;
        reading.resolve();
        return older.promise;
      }
      return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
    });
    const input = { params: CONV };
    const history = queryKeys.infinite(api.messages.list, input);
    queryClient.setQueryData<InfiniteData<MessagePage>>(history, {
      pages: [{ messages: [newer], before: 'older', hasMore: true }],
      pageParams: [undefined],
    });
    const thread = queryKeys.messages.thread({ params: { ...B, messageId: root.id } });
    const view = (root: ThreadView['root']): ThreadView => ({
      root,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    const cached =
      source === 'receipt and echo' ||
      source === 'live edit' ||
      source === 'live edit with an intermediate edit in History';
    if (cached) queryClient.setQueryData(thread, view(root));
    const otherRead =
      source === 'live edit already in another read'
        ? saved
        : source === 'live edit after another read saw the first edit'
          ? intermediate
          : undefined;
    const { result } = renderHook(
      () => {
        useSubscription('conv:cnv_chat');
        return {
          history: useMessagesInfinite(input, { staleTime: Infinity }),
          edit: useEditMessage(BURROW),
        };
      },
      { wrapper },
    );
    await act(async () => {
      const request = result.current.history.fetchNextPage();
      await reading.promise;
      if (otherRead) await queryClient.fetchQuery({ queryKey: thread, queryFn: async () => view(otherRead) });
      if (source === 'receipt and echo')
        await result.current.edit.mutateAsync({ messageId: root.id, text: saved.text });
      realtime.event('conv:cnv_chat', { type: 'message.updated', message: saved }, t(5));
      older.resolve(json({ messages: [readMessage], before: null, hasMore: false }));
      await request;
    });
    if (cached || otherRead) expect(queryClient.getQueryData(thread)?.root.text).toBe(saved.text);
    expect(queryClient.getQueryData<InfiniteData<MessagePage>>(history)?.pages[1]?.messages).toEqual([
      source === 'newer read without a cached copy' ? readMessage : saved,
    ]);
  });

  it.each([
    ['edit', 'while History refreshes'],
    ['pin', 'while History refreshes'],
    ['edit', 'after History finishes'],
    ['pin', 'after History finishes'],
  ] as const)('keeps newer message fields after an earlier live %s %s', async (kind, when) => {
    const root = message('msg_target');
    const earlier =
      kind === 'edit'
        ? { ...root, text: 'First edit', editedAt: t(4) }
        : { ...root, pinnedAt: t(4), pinnedById: root.authorId };
    const newer =
      kind === 'edit' ? { ...earlier, text: 'Second edit', editedAt: t(7) } : { ...earlier, pinnedAt: t(7) };
    const page = { messages: [newer], before: null, hasMore: false };
    const response = deferred<Response>();
    let firstRead = when === 'while History refreshes';
    const { fetch, queryClient, wrapper, realtime } = setup(() => {
      if (firstRead) {
        firstRead = false;
        return response.promise;
      }
      return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
    });
    const input = { params: CONV };
    const history = queryKeys.infinite(api.messages.list, input);
    const threadInput = { params: { ...B, messageId: root.id } };
    const thread = queryKeys.messages.thread(threadInput);
    queryClient.setQueryData<InfiniteData<MessagePage>>(history, { pages: [page], pageParams: [undefined] });
    queryClient.setQueryData(thread, {
      root: newer,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    const { result } = renderHook(
      () => {
        useSubscription('conv:cnv_chat');
        useThread(threadInput, { staleTime: Infinity });
        return useMessagesInfinite(input, { staleTime: Infinity });
      },
      { wrapper },
    );
    await act(async () => {
      const read = firstRead ? result.current.refetch() : undefined;
      realtime.event('conv:cnv_chat', { type: 'message.updated', message: earlier }, t(9));
      response.resolve(json(page));
      await read;
    });
    expect
      .soft(queryClient.getQueryData<InfiniteData<MessagePage>>(history)?.pages[0]?.messages)
      .toEqual([newer]);
    expect(queryClient.getQueryData(thread)?.root).toEqual(newer);
    await waitFor(() => expect(fetch.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it.each([
    'first pin',
    'pin already in another read',
    'unpin after a live pin',
    'unpin after two live pins',
    'unpin after another view read the pin',
    'second unpin after another view read the first pin',
    'newer pin in the response',
    'different pin in the response after unpin',
  ] as const)('reconciles an older History page with a %s', async (source) => {
    const root = message('msg_target');
    const pinned = { ...root, pinnedAt: t(4), pinnedById: root.authorId };
    const newerPin = { ...pinned, pinnedAt: t(7) };
    const newer = message('msg_newer', { createdAt: t(3) });
    const pinInOtherView =
      source === 'unpin after another view read the pin' ||
      source === 'second unpin after another view read the first pin';
    const twice =
      source === 'unpin after two live pins' ||
      source === 'second unpin after another view read the first pin';
    const unpin =
      source === 'unpin after a live pin' ||
      twice ||
      pinInOtherView ||
      source === 'different pin in the response after unpin';
    const readNewer =
      source === 'newer pin in the response' || source === 'different pin in the response after unpin';
    const reading = deferred<void>();
    const older = deferred<Response>();
    const { queryClient, wrapper, realtime } = setup(
      vi
        .fn((): Response | Promise<Response> => {
          return json({ error: { code: 'unavailable', message: 'Try again' } }, 503);
        })
        .mockImplementationOnce(() => {
          reading.resolve();
          return older.promise;
        }),
    );
    const input = { params: CONV };
    const history = queryKeys.infinite(api.messages.list, input);
    queryClient.setQueryData<InfiniteData<MessagePage>>(history, {
      pages: [{ messages: [newer], before: 'older', hasMore: true }],
      pageParams: [undefined],
    });
    const { result } = renderHook(
      () => {
        useSubscription('conv:cnv_chat');
        return useMessagesInfinite(input, { staleTime: Infinity });
      },
      { wrapper },
    );
    await act(async () => {
      const request = result.current.fetchNextPage();
      await reading.promise;
      if (source === 'pin already in another read' || pinInOtherView)
        await queryClient.fetchQuery({
          queryKey: queryKeys.messages.get({ params: { ...B, messageId: root.id } }),
          queryFn: async () => ({ message: pinned }),
        });
      if (!pinInOtherView)
        realtime.event('conv:cnv_chat', { type: 'message.updated', message: pinned }, t(5));
      if (unpin) realtime.event('conv:cnv_chat', { type: 'message.updated', message: root }, t(6));
      if (twice) {
        realtime.event('conv:cnv_chat', { type: 'message.updated', message: newerPin }, t(8));
        realtime.event('conv:cnv_chat', { type: 'message.updated', message: root }, t(9));
      }
      const readMessage = readNewer ? newerPin : unpin ? pinned : root;
      older.resolve(json({ messages: [readMessage], before: null, hasMore: false }));
      await request;
    });
    const shown = queryClient.getQueryData<InfiniteData<MessagePage>>(history)?.pages[1]?.messages[0];
    expect(shown?.id).toBe(root.id);
    expect(shown?.pinnedAt ?? null).toBe(readNewer ? newerPin.pinnedAt : unpin ? null : pinned.pinnedAt);
    if (source === 'different pin in the response after unpin')
      expect(queryClient.getQueryState(history)?.isInvalidated).toBe(true);
  });

  it('send message: rolls back when blocked, and when it fails', async () => {
    const reply = deferred<Response>();
    let offline = false;
    const { wrapper, queryClient } = setup(() => {
      if (offline) throw new TypeError('offline');
      return reply.promise;
    });
    queryClient.setQueryData(messagesKey, { messages: [message('msg_1')], before: null, hasMore: false });
    const { result } = renderHook(() => useSendMessage({ burrow: BURROW, conversationId: 'cnv_chat' }), {
      wrapper,
    });
    act(() => result.current.mutate({ text: 'Refund €24,00' }));
    await waitFor(() => expect(ids(queryClient)).toHaveLength(2));
    reply.resolve(
      json(
        {
          error: { code: 'blocked', message: 'Not one of your keys' },
          blocked: true,
          keyNeeded: { id: 'messages.external', label: 'Message customers' },
          eventId: 'evt_9d77',
        },
        403,
      ),
    );
    await waitFor(() => expect(result.current.data?.status).toBe('blocked'));
    expect(ids(queryClient)).toEqual(['msg_1']);
    offline = true;
    act(() => result.current.mutate({ text: 'Hello?' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(ids(queryClient)).toEqual(['msg_1']);
  });

  it('send message: went through without its answer (CT-195) — kept on screen, and what is shown is fetched again', async () => {
    const appliance = createFakeAppliance({
      handle: async () => ({ status: 201, body: { message: message('msg_sent') } }),
    });
    appliance.faults.loseAfterCommit(1, 'redacted');
    const session = createSecureSession({
      connector: appliance.connector,
      backoff: { initialMs: 2, maxMs: 5 },
    });
    try {
      const client = createClient({ session, validateResponses: false });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(queryKeys.conversations.bootstrap({ params: B }), bootstrap());
      queryClient.setQueryData(messagesKey, { messages: [message('msg_1')], before: null, hasMore: false });
      const inbox = queryKeys.notifications.inbox({ params: B });
      queryClient.setQueryData(inbox, {
        sections: [],
        counts: { all: 0, needs_you: 0, mentions: 0, agents: 0 },
        unread: 0,
      });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <WhombatClientProvider client={client} queryClient={queryClient}>
          {children}
        </WhombatClientProvider>
      );
      const { result } = renderHook(() => useSendMessage({ burrow: BURROW, conversationId: 'cnv_chat' }), {
        wrapper,
      });
      act(() => result.current.mutate({ text: 'Sent, answer lost' }));
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error?.name).toBe('OutcomeRedactedError');
      // Not taken back to the composer: it was sent.
      expect(ids(queryClient)).toHaveLength(2);
      // Something changed that nobody saw: everything is fetched again (AP-580).
      await waitFor(() => expect(queryClient.getQueryState(inbox)?.isInvalidated).toBe(true));
      expect(appliance.stats().executed.get('messages.send')).toBe(1);
    } finally {
      session.close();
    }
  });

  it('answers lost together that went through make one refetch, not one each', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { wrapper, queryClient } = setup();
      renderHook(() => null, { wrapper });
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const lost = (n: number) =>
        queryClient
          .getMutationCache()
          .build(queryClient, {
            mutationFn: () =>
              Promise.reject(new OutcomeRedactedError('messages.send', `req_${n}`, 'completed')),
          })
          .execute(undefined)
          .catch(() => {});
      await Promise.all([lost(1), lost(2), lost(3)]);
      expect(invalidate).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reaction: optimistic toggle, server reactions win, rollback on error', async () => {
    let fail = false;
    const { wrapper, queryClient } = setup(() =>
      fail
        ? json({ error: { code: 'internal', message: 'boom' } }, 500)
        : json({ reactions: [{ value: 'finally', count: 5, mine: true, principalIds: ['prn_mara'] }] }),
    );
    queryClient.setQueryData(messagesKey, {
      messages: [
        message('msg_1', {
          reactions: [{ value: 'finally', count: 3, mine: false, principalIds: ['prn_banjo'] }],
        }),
      ],
      before: null,
      hasMore: false,
    });
    const reactions = () => queryClient.getQueryData(messagesKey)?.messages[0]?.reactions;
    const { result } = renderHook(() => useReaction(BURROW), { wrapper });
    await act(() => result.current.mutateAsync({ messageId: 'msg_1', value: 'finally', on: true }));
    expect(reactions()?.[0]?.count).toBe(5);
    fail = true;
    const before = reactions();
    await act(async () => {
      await result.current.mutateAsync({ messageId: 'msg_1', value: '+1', on: true }).catch(() => {});
    });
    expect(reactions()).toEqual(before);
  });

  it('reaction: cancels only its own conversation’s messages.list and recovers it afterwards', async () => {
    // cancelQueries defaults to revert:true, which leaves a cancelled query permanently
    // fetchStatus:'idle' with nothing to retry it. Reacting must not cancel every conversation's
    // in-flight messages.list fetch (e.g. a resync recovering messages missed during a disconnect
    // elsewhere), and whatever it does cancel must be invalidated once the mutation settles.
    const { wrapper, queryClient } = setup(() =>
      json({ reactions: [{ value: 'finally', count: 1, mine: true, principalIds: ['prn_mara'] }] }),
    );
    const otherKey = queryKeys.messages.list({ params: { ...B, conversationId: 'cnv_general' } });
    queryClient.setQueryData(messagesKey, {
      messages: [message('msg_1', { conversationId: 'cnv_chat' })],
      before: null,
      hasMore: false,
    } satisfies MessagePage);
    queryClient.setQueryData(otherKey, { messages: [], before: null, hasMore: false } satisfies MessagePage);
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const { result } = renderHook(() => useReaction(BURROW), { wrapper });
    await act(() => result.current.mutateAsync({ messageId: 'msg_1', value: 'finally', on: true }));
    const cancelled = cancelSpy.mock.calls[0]?.[0] as { queryKey?: unknown } | undefined;
    expect(cancelled?.queryKey).toEqual(queryKeys.scope('messages.list', { conversationId: 'cnv_chat' }));
    expect(queryClient.getQueryState(messagesKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);
  });

  it('approval decide: rollback invalidates every snapshotted endpoint, not just the approval', async () => {
    // Restore() writes every snapshotted query back to its pre-mutation value with setQueryData, which
    // can silently overwrite a realtime update (e.g. audit.appended) that landed while the undo/decide
    // request was in flight. The rollback must invalidate everything it just restored, not only the
    // approval itself, so a mounted screen refetches server truth instead of being stuck on stale data.
    const reply = deferred<Response>();
    const { wrapper, queryClient } = setup(() => reply.promise);
    const modal = queryKeys.approvals.get({ params: { ...B, number: 12 } });
    queryClient.setQueryData(modal, { approval: approval(), eventId: null } satisfies ApprovalResponse);
    const inbox = queryKeys.notifications.inbox({ params: B });
    queryClient.setQueryData(inbox, {
      sections: [],
      counts: { all: 0, needs_you: 0, mentions: 0, agents: 0 },
      unread: 0,
    });
    const audit = queryKeys.audit.list({ params: B });
    queryClient.setQueryData(audit, {
      events: [],
      counts: { all: 0, code: 0, asks: 0, blocked: 0, keys: 0, vault: 0, messages: 0 },
      before: null,
      hasMore: false,
    });
    const { result } = renderHook(() => useDecideApproval(BURROW), { wrapper });
    act(() => result.current.mutate({ number: 12, decision: 'approve' }));
    await waitFor(() => expect(queryClient.getQueryData(modal)?.approval.state).toBe('approved'));
    reply.resolve(json({ error: { code: 'conflict', message: 'Already executed' } }, 409));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(queryClient.getQueryState(inbox)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(audit)?.isInvalidated).toBe(true);
  });

  it('approval decide: says which version of the card the person saw', async () => {
    const bodies: unknown[] = [];
    const { wrapper, queryClient } = setup((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ error: { code: 'conflict', message: 'This card just changed.' } }, 409);
    });
    const shown = 'a'.repeat(64);
    const modal = queryKeys.approvals.get({ params: { ...B, number: 12 } });
    queryClient.setQueryData(modal, {
      approval: { ...approval(), actionHash: shown },
      eventId: null,
    } satisfies ApprovalResponse);
    const { result } = renderHook(() => useDecideApproval(BURROW), { wrapper });
    act(() => result.current.mutate({ number: 12, decision: 'approve' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(bodies[0]).toMatchObject({ decision: 'approve', seen: shown });
  });
});

describe('Save to Files on a message’s file (CT-312, AP-834)', () => {
  const file = (inFiles: boolean) => ({
    id: 'att_fonts',
    name: 'fonts.zip',
    contentType: 'application/zip',
    size: 2048,
    url: '/api/v1/burrows/burrow-hq/attachments/att_fonts',
    kind: 'file' as const,
    width: null,
    height: null,
    inFiles,
  });
  const inFiles = (qc: QueryClient) => qc.getQueryData(messagesKey)?.messages[0]?.attachments[0]?.inFiles;

  it('says In Files at once, and goes back with the Whombat’s words when it refuses', async () => {
    const reply = deferred<Response>();
    const bodies: unknown[] = [];
    const { wrapper, queryClient } = setup((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply.promise;
    });
    queryClient.setQueryData(messagesKey, {
      messages: [message('msg_f', { attachments: [file(false)] })],
      before: null,
      hasMore: false,
    });
    const { result } = renderHook(() => useSaveMessageFile(BURROW), { wrapper });
    act(() => result.current.mutate({ attachmentId: 'att_fonts' }));
    await waitFor(() => expect(inFiles(queryClient)).toBe(true));
    reply.resolve(json({ error: { code: 'forbidden', message: 'Only people save files.' } }, 403));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe('Only people save files.');
    expect(inFiles(queryClient)).toBe(false);
    expect(bodies).toEqual([{ attachmentId: 'att_fonts', folder: '' }]);
  });
});

describe('a Chat thread’s choice (CR-02, AP-2682)', () => {
  const runtimeKey = queryKeys.chats.runtime({ params: B, query: { thread: 'msg_root' } });
  const thread = (qc: QueryClient) => qc.getQueryData(runtimeKey)?.thread;
  const seed = (qc: QueryClient) =>
    qc.setQueryData(runtimeKey, {
      assistantId: 'prn_neo' as never,
      assistantName: 'Neo',
      default: { provider: 'claude' },
      thread: null,
      providers: [],
    });

  it('shows at once and keeps the Whombat’s answer', async () => {
    const reply = deferred<Response>();
    const bodies: unknown[] = [];
    const { wrapper, queryClient } = setup((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply.promise;
    });
    seed(queryClient);
    const { result } = renderHook(() => useSetThreadRuntime(BURROW), { wrapper });
    act(() => result.current.mutate({ rootId: 'msg_root', runtime: { provider: 'codex', effort: 'high' } }));
    await waitFor(() => expect(thread(queryClient)).toEqual({ provider: 'codex', effort: 'high' }));
    reply.resolve(json({ thread: { provider: 'codex', effort: 'high', fast: true } }));
    await waitFor(() =>
      expect(thread(queryClient)).toEqual({ provider: 'codex', effort: 'high', fast: true }),
    );
    expect(bodies).toEqual([{ runtime: { provider: 'codex', effort: 'high' } }]);
  });

  it('goes back with the Whombat’s words when it refuses', async () => {
    const reply = deferred<Response>();
    const refused = vi.fn();
    const { wrapper, queryClient } = setup(() => reply.promise);
    seed(queryClient);
    const { result } = renderHook(() => useSetThreadRuntime(BURROW, { onRefused: refused }), { wrapper });
    act(() => result.current.mutate({ rootId: 'msg_root', runtime: { provider: 'codex' } }));
    await waitFor(() => expect(thread(queryClient)).toEqual({ provider: 'codex' }));
    reply.resolve(
      json({ error: { code: 'forbidden', message: 'ChatGPT isn’t set up on this Whombat.' } }, 403),
    );
    await waitFor(() => expect(refused).toHaveBeenCalledWith('ChatGPT isn’t set up on this Whombat.'));
    expect(thread(queryClient)).toBeNull();
  });
});

describe('useSessionProtocol', () => {
  it('follows the negotiated welcome version and updates when a box rolls back', async () => {
    const { session, appliance } = createFakeSession({
      account: { id: 'acc_mara', name: 'Mara' },
      handle: async () => ({ status: 200, body: {} }),
      session: { backoff: { initialMs: 2, maxMs: 5 } },
    });
    const client = createClient({ session, validateResponses: false });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    );
    const { result } = renderHook(() => useSessionProtocol(), { wrapper });
    expect(result.current).toBeNull();

    act(() => session.connect());
    await waitFor(() => expect(result.current).toEqual(SESSION_PROTOCOL));

    // Simulate a rollback to minor 2: reconnect picks up the older welcome version.
    appliance.faults.protocolMinor(2);
    appliance.faults.restart();
    await waitFor(() => expect(result.current).toEqual({ major: 5, minor: 2 }));

    session.close();
  });
});
