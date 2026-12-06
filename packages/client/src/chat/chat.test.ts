import {
  dehydrate,
  hydrate,
  type InfiniteData,
  InfiniteQueryObserver,
  QueryClient,
  QueryObserver,
} from '@tanstack/query-core';
import {
  api,
  type ChatSummary,
  type ChatThread,
  type ChatThreadsResponse,
  type ThreadView,
} from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import {
  applyRealtimeEvent,
  applySendReceipt,
  applyThreadSettle,
  removeMessageEverywhere,
  upsertMessageEverywhere,
} from '../query/apply';
import { applyChannelThreadSettle } from '../query/channels';
import { trackThreadSettlement } from '../query/chatThreads';
import { invalidateForResync } from '../query/connect';
import { infiniteEndpointKey, queryKeys } from '../query/keys';
import { message, t } from '../test/fixtures';
import {
  CHAT_SHELL_PATHS,
  chatLinkPath,
  chatLinkTarget,
  chatLinkUnknown,
  chatRedirectPath,
  chatRoomsOf,
  parseChatShellLink,
  roomOfConversation,
  startedChatPath,
} from './rooms';
import { threadPagesWithMessage, threadPagesWithout, threadRows, threadTitle } from './threads';

const TZ = 'Europe/Amsterdam';

const summary = (id: string, o: Partial<ChatSummary> = {}): ChatSummary => ({
  id: id as never,
  title: id,
  lastAt: t(0),
  unread: 0,
  default: false,
  ...o,
});

const thread = (rootId: string, o: Partial<ChatThread> = {}): ChatThread => ({
  conversationId: 'cnv_chat' as never,
  room: 'chat',
  rootId: rootId as never,
  authorId: 'prn_mara' as never,
  text: `About ${rootId}`,
  subject: null,
  createdAt: t(0),
  replyCount: 0,
  lastAt: t(0),
  working: false,
  ...o,
});

describe('the rooms (app chat-channel.md AP-2400)', () => {
  it('finds the Chat and the Feedback room by their room, an older default chat as the Chat', () => {
    const rooms = chatRoomsOf([
      summary('cnv_task', { room: 'task' }),
      summary('cnv_fb', { room: 'feedback', unread: 2 }),
      summary('cnv_chat', { room: 'chat', default: true, unread: 1 }),
    ]);
    expect([rooms.chat?.id, rooms.chat?.unread, rooms.feedback?.id, rooms.feedback?.unread]).toEqual([
      'cnv_chat',
      1,
      'cnv_fb',
      2,
    ]);
    expect(chatRoomsOf([summary('cnv_dm', { default: true })]).chat?.id).toBe('cnv_dm');
    expect(chatRoomsOf([summary('cnv_fb', { room: 'feedback', archivedAt: t(1) })]).feedback).toBeNull();
    expect(roomOfConversation(rooms, 'cnv_fb')).toBe('feedback');
    expect(roomOfConversation(rooms, 'cnv_task')).toBeNull();
  });

  it('sends old chat addresses to the room they are now, and a started chat to its thread', () => {
    const started = { conversation: { id: 'cnv_chat' }, message: { id: 'msg_root', threadRootId: null } };
    expect(startedChatPath(started)).toBe('/chat?thread=msg_root');
    const rooms = chatRoomsOf([
      summary('cnv_fb', { room: 'feedback' }),
      summary('cnv_chat', { default: true }),
    ]);
    expect(chatRedirectPath(rooms, 'cnv_fb')).toBe('/feedback');
    expect(chatRedirectPath(rooms, 'cnv_old')).toBe('/chat');
    expect(chatRedirectPath(rooms, null)).toBe('/chat');
    expect(chatRedirectPath(rooms, 'cnv_fb', 'msg_r')).toBe('/feedback?thread=msg_r');
  });

  it('opens a chat link to a channel in that channel, at its thread and message', () => {
    const rooms = chatRoomsOf([
      summary('cnv_fb', { room: 'feedback' }),
      summary('cnv_chat', { default: true }),
    ]);
    const channels = [{ id: 'cnv_general' }, { id: 'cnv_shop' }];
    const open = (o: { id: string | null; thread?: string; message?: string; member?: boolean }) =>
      chatLinkPath(chatLinkTarget({ rooms, channels, member: o.member ?? false, ...o }));
    // The owner and a member land in the channel, its thread and the reply in it.
    expect(open({ id: 'cnv_shop' })).toBe('/channels/cnv_shop');
    expect(open({ id: 'cnv_shop', thread: 'msg_root' })).toBe('/channels/cnv_shop?thread=msg_root');
    expect(open({ id: 'cnv_shop', thread: 'msg_root', message: 'msg_reply', member: true })).toBe(
      '/channels/cnv_shop?thread=msg_root#msg_reply',
    );
    // A first message is its own thread there.
    expect(open({ id: 'cnv_general', message: 'msg_root' })).toBe('/channels/cnv_general?thread=msg_root');
    // A member never lands in the owner's rooms.
    expect(open({ id: 'cnv_chat', member: true })).toBe('/channels');
    expect(open({ id: null, member: true })).toBe('/channels');
    // The owner's own rooms as before.
    expect(open({ id: 'cnv_fb' })).toBe('/feedback');
    expect(open({ id: 'cnv_chat', thread: 'msg_r', message: 'msg_x' })).toBe('/chat?thread=msg_r#msg_x');
    expect(open({ id: 'cnv_old' })).toBe('/chat');
    // Channels not known (an older Whombat, a list that didn't answer): the rooms.
    expect(chatLinkPath(chatLinkTarget({ rooms, channels: null, member: false, id: 'cnv_shop' }))).toBe(
      '/chat',
    );
  });

  it('reads the channels again for a chat link to an id it doesn’t know', () => {
    const rooms = chatRoomsOf([
      summary('cnv_fb', { room: 'feedback' }),
      summary('cnv_chat', { default: true }),
    ]);
    const channels = [{ id: 'cnv_general' }];
    const unknown = (id: string | null, list: readonly { id: string }[] | null = channels) =>
      chatLinkUnknown({ rooms, channels: list, id });
    expect(unknown('cnv_new')).toBe(true);
    expect(unknown('cnv_general')).toBe(false);
    expect(unknown('cnv_chat')).toBe(false);
    expect(unknown('cnv_fb')).toBe(false);
    expect(unknown(null)).toBe(false);
    // Without channels (an older Whombat) there is nothing to read again.
    expect(unknown('cnv_new', null)).toBe(false);
    // A member has no rooms of the owner's: any id not among the channels is read again.
    expect(chatLinkUnknown({ rooms: chatRoomsOf(undefined), channels, id: 'cnv_chat' })).toBe(true);
  });

  it('reads the Chat shell’s links', () => {
    expect(parseChatShellLink('/chat?thread=msg_a')).toEqual({
      place: 'room',
      room: 'chat',
      thread: 'msg_a',
    });
    expect(parseChatShellLink('/feedback')).toEqual({ place: 'room', room: 'feedback', thread: null });
    expect(parseChatShellLink('/connections?x=1')).toEqual({ place: 'dashboard' });
    // The Dashboard's address in older messages opens Connections (AP-2501).
    expect(parseChatShellLink('/dashboard/')).toEqual({ place: 'dashboard' });
    expect(CHAT_SHELL_PATHS.dashboard).toBe('/connections');
    expect(parseChatShellLink('/chats/cnv_a')).toBeNull();
  });
});

describe('the Threads list (AP-2407)', () => {
  it('says replies and the last one, or when it was asked', () => {
    const now = Date.parse(t(30));
    const [replied, fresh] = threadRows(
      [
        thread('msg_a', { replyCount: 4, lastAt: t(28), text: '**Why** is pve-02 warm?\nmore' }),
        thread('msg_b', { createdAt: t(25), lastAt: t(25), working: true }),
      ],
      now,
      TZ,
    );
    expect([replied?.href, replied?.text, replied?.replies]).toEqual([
      '/chat?thread=msg_a',
      'Why is pve-02 warm?',
      '4 replies',
    ]);
    expect(replied?.when).toMatch(/^Last reply/);
    expect([fresh?.replies, fresh?.when, fresh?.working]).toEqual([null, '11:25', true]);
    expect(threadTitle('\n# Title\nrest')).toBe('Title');
  });
});

describe('a new message in a Threads list (AP-2408)', () => {
  const scope = { room: 'chat' as const };

  it('starts a thread at the top for a new top-level message of the room, about the list’s subject only', () => {
    const pages = [[thread('msg_a')]];
    const m = message('msg_new', { conversationId: 'cnv_chat' as never, text: 'Firmware?', createdAt: t(5) });
    expect(threadPagesWithMessage(pages, m, scope, 'chat')?.[0]?.map((x) => x.rootId)).toEqual([
      'msg_new',
      'msg_a',
    ]);
    expect(threadPagesWithMessage(pages, m, scope, 'feedback')).toBe(pages);
    const about = { ...scope, subjectKind: 'server', subjectId: 'pve-02' };
    expect(threadPagesWithMessage(pages, m, about, 'chat')).toBe(pages);
    const onPve = { ...m, subject: { kind: 'server' as const, id: 'pve-02', name: 'pve-02' } };
    expect(threadPagesWithMessage(pages, onPve, about, 'chat')?.[0]?.[0]?.subject?.id).toBe('pve-02');
  });

  it('moves a replied thread to the top once, and an agent’s reply ends its work', () => {
    const pages = [[thread('msg_a')], [thread('msg_b', { working: true })]];
    const reply = message('msg_r', {
      conversationId: 'cnv_chat' as never,
      threadRootId: 'msg_b' as never,
      authorId: 'prn_neo' as never,
      createdAt: t(3),
    });
    const next = threadPagesWithMessage(pages, reply, scope, 'chat', (id) => id === 'prn_neo');
    expect(next?.map((p) => p.map((x) => [x.rootId, x.replyCount, x.working]))).toEqual([
      [
        ['msg_b', 1, false],
        ['msg_a', 0, false],
      ],
      [],
    ]);
    // The same reply again (the send's answer, then the event) changes nothing.
    expect(threadPagesWithMessage(next ?? [], reply, scope, 'chat')).toBe(next);
  });

  it('reads the list again when the root counts a new reply with the same time', () => {
    const root = thread('msg_a', { replyCount: 1, lastAt: t(3) });
    const recounted = message(root.rootId, { text: root.text, replyCount: 2, lastReplyAt: root.lastAt });
    expect(threadPagesWithMessage([[root]], recounted, scope, 'chat')).toBeNull();
  });

  it('asks again for a reply to a thread it hasn’t loaded', () => {
    const reply = message('msg_r', { threadRootId: 'msg_old' as never, createdAt: t(3) });
    expect(threadPagesWithMessage([[thread('msg_a')]], reply, scope, 'chat')).toBeNull();
    expect(threadPagesWithMessage([[thread('msg_a')]], reply, scope, null)).toEqual([[thread('msg_a')]]);
  });

  it('keeps untouched pages when a thread is added, edited, moved or removed', () => {
    const pages = [[thread('msg_a')], [thread('msg_b')], [thread('msg_c')], [thread('msg_d')]];
    const original = structuredClone(pages);
    const added = threadPagesWithMessage(pages, message('msg_new'), scope, 'chat');
    expect(added?.[0]?.[0]?.rootId).toBe('msg_new');
    expect(added?.slice(1).every((page, i) => page === pages[i + 1])).toBe(true);
    const edited = threadPagesWithMessage(pages, message('msg_c', { text: 'New title' }), scope, 'chat');
    expect(edited?.[2]?.[0]?.text).toBe('New title');
    expect(edited?.[0]).toBe(pages[0]);
    expect(edited?.[1]).toBe(pages[1]);
    expect(edited?.[3]).toBe(pages[3]);
    const replied = threadPagesWithMessage(
      pages,
      message('msg_r', { threadRootId: 'msg_c' as never, createdAt: t(3) }),
      scope,
      'chat',
    );
    expect(replied?.[0]?.[0]).toMatchObject({ rootId: 'msg_c', replyCount: 1 });
    expect(replied?.[2]).toEqual([]);
    expect(replied?.[1]).toBe(pages[1]);
    expect(replied?.[3]).toBe(pages[3]);
    const removed = threadPagesWithout(pages, 'msg_c');
    expect(removed?.[2]).toEqual([]);
    expect(removed?.[0]).toBe(pages[0]);
    expect(removed?.[1]).toBe(pages[1]);
    expect(removed?.[3]).toBe(pages[3]);
    expect(threadPagesWithout(pages, 'msg_unknown')).toBeNull();
    expect(pages).toEqual(original);
  });

  it('removes overlapping copies while moving a thread, and edits every loaded copy', () => {
    const duplicate = thread('msg_b');
    const pages = [[thread('msg_a'), duplicate], [duplicate, thread('msg_c')], [thread('msg_d')]];
    const edited = threadPagesWithMessage(pages, message('msg_b', { text: 'Updated' }), scope, 'chat');
    expect(edited?.[0]?.[1]?.text).toBe('Updated');
    expect(edited?.[1]?.[0]?.text).toBe('Updated');
    expect(edited?.[2]).toBe(pages[2]);
    const reply = message('msg_r', { threadRootId: 'msg_b' as never, createdAt: t(3) });
    const moved = threadPagesWithMessage(pages, reply, scope, 'chat');
    expect(moved?.flat().map((t) => t.rootId)).toEqual(['msg_b', 'msg_a', 'msg_c', 'msg_d']);
    expect(moved?.[2]).toBe(pages[2]);
    expect(threadPagesWithMessage(moved ?? [], reply, scope, 'chat')).toBe(moved);
    const removed = threadPagesWithout(pages, 'msg_b');
    expect(removed?.flat().map((t) => t.rootId)).toEqual(['msg_a', 'msg_c', 'msg_d']);
    expect(removed?.[2]).toBe(pages[2]);
  });

  it('keeps settled lists still except for an existing root’s title', () => {
    const pages = [[thread('msg_a')], [thread('msg_b')]];
    const settled = { ...scope, state: 'settled' as const };
    expect(threadPagesWithMessage(pages, message('msg_new'), settled, 'chat')).toBe(pages);
    expect(
      threadPagesWithMessage(
        pages,
        message('msg_r', { threadRootId: 'msg_b' as never, createdAt: t(3) }),
        settled,
        'chat',
      ),
    ).toBe(pages);
    const edited = threadPagesWithMessage(pages, message('msg_b', { text: 'Updated' }), settled, 'chat');
    expect(edited?.[1]?.[0]?.text).toBe('Updated');
    expect(edited?.[0]).toBe(pages[0]);
    expect(threadPagesWithMessage([], message('msg_new'), scope, 'chat')?.[0]?.[0]?.rootId).toBe('msg_new');
    // A settled root the open list no longer has stays out of it.
    const open = { ...scope, state: 'open' as const };
    const root = message('msg_b', { settled: { at: t(4), how: 'person' } });
    expect(threadPagesWithMessage([[thread('msg_a')]], root, open, 'chat')).toEqual([[thread('msg_a')]]);
  });

  it('places an older root it hasn’t loaded by its last activity, not at the top (a reaction or an edit of it)', () => {
    const pages = [[thread('msg_a', { lastAt: t(10) }), thread('msg_b', { lastAt: t(8) })]];
    const old = message('msg_old', { createdAt: t(1), text: 'Old question' });
    // More threads wait on the next page: an older thread belongs there, not on this one.
    expect(threadPagesWithMessage(pages, old, scope, 'chat')).toBe(pages);
    // The whole list is loaded: it goes where its last activity puts it.
    const all = threadPagesWithMessage(pages, old, scope, 'chat', undefined, true);
    expect(all?.flat().map((x) => x.rootId)).toEqual(['msg_a', 'msg_b', 'msg_old']);
    const between = message('msg_mid', { createdAt: t(1), lastReplyAt: t(9), replyCount: 2 });
    expect(
      threadPagesWithMessage(pages, between, scope, 'chat')
        ?.flat()
        .map((x) => x.rootId),
    ).toEqual(['msg_a', 'msg_mid', 'msg_b']);
    // A new question is the newest activity: it starts at the top.
    const fresh = message('msg_new', { createdAt: t(11) });
    expect(threadPagesWithMessage(pages, fresh, scope, 'chat')?.[0]?.[0]?.rootId).toBe('msg_new');
  });

  it('keeps every cached list current from realtime and drops a deleted root', () => {
    const qc = new QueryClient();
    qc.setQueryData(queryKeys.endpoint(api.chats.list, { params: { burrow: 'burrow-hq' } }), {
      chats: [summary('cnv_chat', { default: true, room: 'chat' })],
    });
    const key = infiniteEndpointKey(api.chats.threads, {
      params: { burrow: 'burrow-hq' },
      query: { room: 'chat' },
    });
    qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, {
      pages: [{ threads: [thread('msg_a')], next: null }],
      pageParams: [undefined],
    });
    applyRealtimeEvent(qc, {
      type: 'message.created',
      message: message('msg_new', { conversationId: 'cnv_chat' as never, createdAt: t(9) }),
    } as never);
    const roots = () =>
      qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key)?.pages[0]?.threads.map((x) => x.rootId);
    expect(roots()).toEqual(['msg_new', 'msg_a']);
    // `chats.start`'s answer (and the send's) go the same way: no second copy.
    upsertMessageEverywhere(qc, message('msg_new', { conversationId: 'cnv_chat' as never, createdAt: t(9) }));
    expect(roots()).toEqual(['msg_new', 'msg_a']);
    applyRealtimeEvent(qc, {
      type: 'message.deleted',
      conversationId: 'cnv_chat',
      messageId: 'msg_a',
    } as never);
    expect(roots()).toEqual(['msg_new']);
  });

  it.each([
    ['chat', 'idle'],
    ['channel', 'idle'],
    ['chat', 'refreshing'],
    ['channel', 'refreshing'],
    ['chat', 'loading an older page'],
    ['channel', 'loading an older page'],
    ['chat', 'refreshing after deletion'],
    ['channel', 'refreshing after deletion'],
  ] as const)('settles a sent root in %s Threads while %s', async (room, mode) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const params = { burrow: 'burrow-hq' };
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const posted = message('msg_posted', { conversationId, text: 'New chat', createdAt: t(4) });
    qc.setQueryData(queryKeys.chats.list({ params }), {
      chats: [summary(conversationId, { default: true, room: 'chat' })],
    });
    const key =
      room === 'chat'
        ? infiniteEndpointKey(api.chats.threads, { params })
        : infiniteEndpointKey(api.channels.threads, { params: { ...params, conversationId } });
    const paging = mode === 'loading an older page';
    const deleted = mode === 'refreshing after deletion';
    const first = {
      threads: [thread('msg_first', { conversationId, lastAt: t(2) })],
      next: paging ? 'older' : null,
    };
    const older = { threads: [thread('msg_older', { conversationId, lastAt: t(-1) })], next: null };
    qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, {
      pages: [first],
      pageParams: [undefined],
    });
    let finishRead!: (page: ChatThreadsResponse) => void;
    const response = new Promise<ChatThreadsResponse>((resolve) => {
      finishRead = resolve;
    });
    const queryFn = vi.fn(async (): Promise<ChatThreadsResponse> => {
      throw new Error('Try again');
    });
    if (mode !== 'idle') queryFn.mockImplementationOnce(() => response);
    const list = new InfiniteQueryObserver(qc, {
      queryKey: key,
      staleTime: Infinity,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page: ChatThreadsResponse) => page.next ?? undefined,
      queryFn,
    });
    const stop = list.subscribe(() => {});
    const rows = () =>
      qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key)?.pages.flatMap((page) => page.threads);
    try {
      const read = mode === 'idle' ? undefined : paging ? list.fetchNextPage() : list.refetch();
      if (read) await expect.poll(() => queryFn.mock.calls.length).toBe(1);
      await qc.fetchQuery({
        queryKey: queryKeys.messages.list({ params: { ...params, conversationId } }),
        queryFn: async () => ({ messages: [posted], before: null, hasMore: false }),
      });
      applySendReceipt(qc, posted);
      expect(rows()?.[0]).toMatchObject({ rootId: posted.id, text: posted.text });
      if (deleted) removeMessageEverywhere(qc, conversationId, posted.id);
      if (read) {
        finishRead(paging ? older : first);
        await read;
      }
      await expect.poll(() => list.getCurrentResult().status).toBe('error');
      expect(rows()?.map((row) => row.rootId)).toEqual([
        ...(deleted ? [] : [posted.id]),
        'msg_first',
        ...(paging ? ['msg_older'] : []),
      ]);
    } finally {
      finishRead(first);
      stop();
      qc.clear();
    }
  });

  it.each([
    ['chat', 'refreshing'],
    ['channel', 'refreshing'],
    ['chat', 'loading an older page'],
    ['channel', 'loading an older page'],
    ['chat', 'reading an updated count'],
    ['channel', 'reading an updated count'],
    ['chat', 'reading the new row before its count'],
    ['channel', 'reading the new row before its count'],
    ['chat', 'settling after the send receipt'],
    ['channel', 'settling after the send receipt'],
    ['chat', 'paging when settling after the send receipt'],
    ['channel', 'paging when settling after the send receipt'],
    ['chat', 'settling without a send receipt'],
    ['channel', 'settling without a send receipt'],
  ] as const)('keeps the order and count of a %s Settled list while %s', async (room, mode) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const params = { burrow: 'burrow-hq' };
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const posted = message('msg_posted', { conversationId, createdAt: t(1) });
    const settled = { at: t(5), how: 'person' } as const;
    const query = { state: 'settled' } as const;
    qc.setQueryData(queryKeys.chats.list({ params }), {
      chats: [summary(conversationId, { default: true, room: 'chat' })],
    });
    const key =
      room === 'chat'
        ? infiniteEndpointKey(api.chats.threads, { params, query })
        : infiniteEndpointKey(api.channels.threads, { params: { ...params, conversationId }, query });
    const receiptFirst =
      mode === 'settling after the send receipt' || mode === 'paging when settling after the send receipt';
    const paging = mode === 'loading an older page' || mode === 'paging when settling after the send receipt';
    const first = {
      threads: [thread('msg_first', { conversationId, lastAt: t(2), settled: { at: t(3), how: 'person' } })],
      next: paging ? 'older' : null,
      settledCount: paging ? 2 : 1,
    };
    const older = {
      threads: [thread('msg_older', { conversationId, lastAt: t(0), settled: { at: t(2), how: 'person' } })],
      next: null,
    };
    qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, { pages: [first], pageParams: [undefined] });
    qc.setQueryData(queryKeys.messages.list({ params: { ...params, conversationId } }), {
      messages: [posted],
      before: null,
      hasMore: false,
    });
    let finishRead!: (page: ChatThreadsResponse) => void;
    const response = new Promise<ChatThreadsResponse>((resolve) => {
      finishRead = resolve;
    });
    const queryFn = vi
      .fn(async (): Promise<ChatThreadsResponse> => {
        throw new Error('Try again');
      })
      .mockImplementationOnce(() => response);
    const list = new InfiniteQueryObserver(qc, {
      queryKey: key,
      staleTime: Infinity,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page: ChatThreadsResponse) => page.next ?? undefined,
      queryFn,
    });
    const stop = list.subscribe(() => {});
    const pages = () => qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key)?.pages;
    const rows = () => pages()?.flatMap((page) => page.threads.map((row) => row.rootId));
    try {
      const read = paging ? list.fetchNextPage() : list.refetch();
      await expect.poll(() => queryFn.mock.calls.length).toBe(1);
      if (receiptFirst) applySendReceipt(qc, posted);
      applyRealtimeEvent(
        qc,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', conversationId, rootId: posted.id, settled }
          : { type: 'channel.settled', conversationId, rootId: posted.id, settled },
      );
      expect(rows()).toEqual([posted.id, 'msg_first']);
      const count = first.settledCount + 1;
      expect(pages()?.[0]?.settledCount).toBe(count);
      if (!receiptFirst && mode !== 'settling without a send receipt') applySendReceipt(qc, posted);
      let raw = paging ? older : first;
      if (mode === 'reading an updated count') raw = { ...first, settledCount: count };
      if (mode === 'reading the new row before its count')
        raw = { ...first, threads: [thread(posted.id, { conversationId, settled }), ...first.threads] };
      finishRead(raw);
      await read;
      expect.soft(rows()).toEqual([posted.id, 'msg_first', ...(paging ? ['msg_older'] : [])]);
      expect(pages()?.[0]?.settledCount).toBe(count);
      await expect.poll(() => list.getCurrentResult().status).toBe('error');
    } finally {
      finishRead(first);
      stop();
      qc.clear();
    }
  });

  it.each([
    ['chat', 'first read'],
    ['channel', 'first read'],
    ['chat', 'first read with only Open cached'],
    ['channel', 'first read with only Open cached'],
    ['chat', 'settle then delete during the first read'],
    ['channel', 'settle then reopen during the first read'],
    ['chat', 'bulk settle during the first read'],
    ['channel', 'bulk settle during the first read'],
    ['chat', 'partial page carrying the earlier count'],
    ['channel', 'partial page carrying the earlier count'],
    ['chat', 'reopen during refresh'],
    ['channel', 'reopen during refresh'],
    ['chat', 'reopen with an updated count'],
    ['channel', 'reopen with an updated count'],
    ['chat', 'reopen during the first read'],
    ['channel', 'reopen during the first read'],
  ] as const)('keeps a %s Settled list current through %s', async (room, mode) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const params = { burrow: 'burrow-hq' };
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const settled = { at: t(5), how: 'person' } as const;
    const firstReopen = mode === 'reopen during the first read';
    const reopen = firstReopen || mode === 'reopen during refresh' || mode === 'reopen with an updated count';
    const bulk = mode === 'bulk settle during the first read';
    const deleted = mode === 'settle then delete during the first read';
    const reopenedAgain = mode === 'settle then reopen during the first read';
    const openOnly = mode === 'first read with only Open cached' || deleted || reopenedAgain;
    const first = mode === 'first read' || bulk || firstReopen || openOnly;
    const partial = mode === 'partial page carrying the earlier count';
    const root = message('msg_target', { conversationId, settled: reopen ? settled : null });
    const row = thread(root.id, { conversationId, settled });
    const otherRows = first
      ? []
      : Array.from({ length: partial ? 10 : 1 }, (_, index) =>
          thread(`msg_prior_${index}`, { conversationId, settled: { at: t(-index), how: 'person' } }),
        );
    const options = { state: 'settled', ...(partial ? { limit: 10 } : {}) } as const;
    const key =
      room === 'chat'
        ? infiniteEndpointKey(api.chats.threads, { params, query: options })
        : infiniteEndpointKey(api.channels.threads, {
            params: { ...params, conversationId },
            query: options,
          });
    const before: ChatThreadsResponse = {
      threads: reopen ? [row, ...otherRows] : otherRows,
      next: partial ? t(-9) : null,
      settledCount: partial ? 40 : otherRows.length + Number(reopen),
    };
    if (!first)
      qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, { pages: [before], pageParams: [undefined] });
    if (openOnly) {
      const open = { state: 'open' } as const;
      const openKey =
        room === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params, query: open })
          : infiniteEndpointKey(api.channels.threads, { params: { ...params, conversationId }, query: open });
      qc.setQueryData<InfiniteData<ChatThreadsResponse>>(openKey, {
        pages: [{ threads: [{ ...row, settled: null }], next: null, settledCount: 0 }],
        pageParams: [undefined],
      });
    } else {
      qc.setQueryData(queryKeys.messages.get({ params: { ...params, messageId: root.id } }), {
        message: root,
      });
    }
    let finish!: (page: ChatThreadsResponse) => void;
    const held = new Promise<ChatThreadsResponse>((resolve) => {
      finish = resolve;
    });
    const bulkRow = thread('msg_also_settled', { conversationId, settled });
    const queryFn = vi
      .fn(async (): Promise<ChatThreadsResponse> => {
        if (bulk) return { threads: [row, bulkRow], next: null, settledCount: 2 };
        throw new Error('Try again');
      })
      .mockImplementationOnce(() => held);
    const list = new InfiniteQueryObserver(qc, {
      queryKey: key,
      staleTime: Infinity,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page: ChatThreadsResponse) => page.next ?? undefined,
      queryFn,
    });
    const stop = list.subscribe(() => {});
    const shown = () => qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key)?.pages[0];
    try {
      const read = list.refetch({ cancelRefetch: false });
      await expect.poll(() => queryFn.mock.calls.length).toBe(1);
      const change = {
        conversationId,
        rootId: bulk ? null : root.id,
        settled: bulk || reopen ? null : settled,
      };
      applyRealtimeEvent(
        qc,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', ...change }
          : { type: 'channel.settled', ...change },
      );
      if (reopen) applyRealtimeEvent(qc, { type: 'message.updated', message: { ...root, settled: null } });
      if (deleted) applyRealtimeEvent(qc, { type: 'message.deleted', conversationId, messageId: root.id });
      if (reopenedAgain)
        applyRealtimeEvent(qc, { type: 'channel.settled', conversationId, rootId: root.id, settled: null });
      let raw = partial ? { ...before, threads: [row, ...otherRows.slice(0, 9)], next: t(-8) } : before;
      if (reopenedAgain) raw = { ...before, threads: [row], settledCount: 1 };
      finish(mode === 'reopen with an updated count' ? { ...raw, settledCount: 1 } : raw);
      await read;
      if (bulk) {
        await expect.poll(() => shown()?.settledCount).toBe(2);
        expect(shown()?.threads.map((item) => item.rootId)).toEqual([root.id, bulkRow.rootId]);
      } else {
        const visible =
          reopen || deleted || reopenedAgain
            ? otherRows
            : [row, ...otherRows.slice(0, partial ? 9 : undefined)];
        expect.soft(shown()?.threads.map((item) => item.rootId)).toEqual(visible.map((item) => item.rootId));
        expect(shown()?.settledCount).toBe(partial ? 41 : firstReopen || deleted || reopenedAgain ? 0 : 1);
        await expect.poll(() => list.getCurrentResult().status).toBe('error');
      }
    } finally {
      finish(before);
      stop();
      qc.clear();
    }
  });

  it.each([
    ['chat', 'settle'],
    ['channel', 'settle'],
    ['chat', 'reopen'],
    ['channel', 'reopen'],
    ['chat', 'reopen through a reply link'],
    ['channel', 'reopen through a reply link'],
    ['chat', 'later settle through a reply link'],
    ['channel', 'later settle through a reply link'],
    ['chat', 'later settle after a local settle and reopen'],
    ['channel', 'later settle after a local settle and reopen'],
  ] as const)('keeps a confirmed %s %s in an open thread during refresh', async (room, action) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const params = { burrow: 'burrow-hq' };
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const mark = { at: t(5), how: 'person' } as const;
    const settled = action === 'settle' ? mark : null;
    const root = message('msg_root', { conversationId, settled: action === 'settle' ? null : mark });
    const first = action.endsWith('reply link');
    const pending = action === 'later settle after a local settle and reopen';
    const later =
      action === 'later settle through a reply link' || pending ? { at: t(8), how: 'quiet' as const } : null;
    const reply = message('msg_reply', { conversationId, threadRootId: root.id });
    const key = queryKeys.messages.thread({ params: { ...params, messageId: first ? reply.id : root.id } });
    const before: ThreadView = {
      root,
      replies: [reply],
      conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    if (!first) qc.setQueryData(key, before);
    if (later)
      qc.setQueryData(queryKeys.messages.get({ params: { ...params, messageId: root.id } }), {
        message: root,
      });
    let finish!: (view: ThreadView) => void;
    const held = new Promise<ThreadView>((resolve) => {
      finish = resolve;
    });
    const queryFn = vi
      .fn(async (): Promise<ThreadView> => {
        throw new Error('Try again');
      })
      .mockImplementationOnce(() => held);
    const observer = new QueryObserver(qc, { queryKey: key, queryFn });
    const stop = observer.subscribe(() => {});
    const live = (state: ThreadView['root']['settled']) =>
      applyRealtimeEvent(
        qc,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', conversationId, rootId: root.id, settled: state ?? null }
          : { type: 'channel.settled', conversationId, rootId: root.id, settled: state ?? null },
      );
    const provisional = {
      conversationId,
      rootId: root.id,
      settled: { at: t(12), how: 'person' },
      optimistic: true,
    } as const;
    const command = pending ? trackThreadSettlement(qc, root.id, provisional.settled) : undefined;
    try {
      const reading = observer.refetch({ cancelRefetch: false });
      if (pending) {
        if (room === 'chat') applyThreadSettle(qc, { room, ...provisional });
        else applyChannelThreadSettle(qc, provisional);
        live(mark);
      }
      live(settled);
      applyRealtimeEvent(qc, { type: 'message.updated', message: { ...root, settled } });
      if (!first) expect(qc.getQueryData(key)?.root.settled).toEqual(settled);
      finish(later ? { ...before, root: { ...root, settled: later } } : before);
      await reading;
      await expect.poll(() => observer.getCurrentResult().status).toBe('error');
      expect(qc.getQueryData(key)?.root.settled).toEqual(later ?? settled);
    } finally {
      command?.stop();
      finish(before);
      stop();
      qc.clear();
    }
  });

  it.each([
    ['chat', 'settle'],
    ['channel', 'settle'],
    ['chat', 'reopen'],
    ['channel', 'reopen'],
    ['chat', 'reopen before a bulk settle'],
    ['channel', 'reopen before a bulk settle'],
  ] as const)('keeps a %s %s when an older History page contains the root', async (room, action) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const params = { burrow: 'burrow-hq' };
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
    const mark = { at: t(5), how: 'person' } as const;
    const settled = action === 'settle' ? mark : null;
    const bulk = action === 'reopen before a bulk settle' ? { at: t(8), how: 'quiet' as const } : null;
    const root = message('msg_root', { conversationId, settled: action === 'settle' ? null : mark });
    if (action === 'settle')
      qc.setQueryData(queryKeys.messages.get({ params: { ...params, messageId: root.id } }), {
        message: root,
      });
    const newer = message('msg_newer', { conversationId, createdAt: t(9) });
    const input = { params: { ...params, conversationId } };
    const key = infiniteEndpointKey(api.messages.list, input);
    const first = { messages: [newer], before: 'older', hasMore: true };
    const older = { messages: [bulk ? { ...root, settled: bulk } : root], before: null, hasMore: false };
    qc.setQueryData(key, { pages: [first], pageParams: [undefined] });
    let finish!: (page: typeof older) => void;
    const held = new Promise<typeof older>((resolve) => {
      finish = resolve;
    });
    const queryFn = vi
      .fn(async (): Promise<typeof first | typeof older> => {
        throw new Error('Try again');
      })
      .mockImplementationOnce(() => held);
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: key,
      queryFn,
      staleTime: Infinity,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.before ?? undefined,
    });
    const stop = observer.subscribe(() => {});
    try {
      const reading = observer.fetchNextPage();
      const change = { conversationId, rootId: root.id, settled };
      applyRealtimeEvent(
        qc,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', ...change }
          : { type: 'channel.settled', ...change },
      );
      applyRealtimeEvent(qc, { type: 'message.updated', message: { ...root, settled } });
      if (bulk)
        applyRealtimeEvent(
          qc,
          room === 'chat'
            ? { type: 'chat.settled', room: 'chat', conversationId, rootId: null, settled: bulk }
            : { type: 'channel.settled', conversationId, rootId: null, settled: bulk },
        );
      finish(older);
      await reading;
      expect(observer.getCurrentResult().data?.pages[1]?.messages).toEqual([
        { ...root, settled: bulk ?? settled },
      ]);
      await expect.poll(() => observer.getCurrentResult().status).toBe('error');
    } finally {
      finish(older);
      stop();
      qc.clear();
    }
  });

  it.each([
    ['chat', true],
    ['chat', false],
    ['channel', true],
    ['channel', false],
  ] as const)(
    'updates the %s Settled count after deleting the only row during a refresh (stale row %s)',
    async (room, staleRow) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
      const root = thread('msg_root', { conversationId, settled: { at: t(2), how: 'person' } });
      const params = { burrow: 'burrow-hq' };
      const query = { state: 'settled' } as const;
      const key =
        room === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params, query })
          : infiniteEndpointKey(api.channels.threads, { params: { ...params, conversationId }, query });
      const page: ChatThreadsResponse = { threads: [root], next: null, settledCount: 1 };
      qc.setQueryData(key, { pages: [page], pageParams: [undefined] });
      let finish!: (page: ChatThreadsResponse) => void;
      const held = new Promise<ChatThreadsResponse>((resolve) => {
        finish = resolve;
      });
      const queryFn = vi
        .fn(async (): Promise<ChatThreadsResponse> => {
          throw new Error('Try again');
        })
        .mockImplementationOnce(() => held);
      const observer = new InfiniteQueryObserver(qc, {
        queryKey: key,
        queryFn,
        staleTime: Infinity,
        initialPageParam: undefined,
        getNextPageParam: () => undefined,
      });
      const stop = observer.subscribe(() => {});
      try {
        const reading = observer.refetch();
        applyRealtimeEvent(qc, {
          type: 'message.deleted',
          conversationId: root.conversationId,
          messageId: root.rootId,
        });
        expect
          .soft(observer.getCurrentResult().data?.pages[0])
          .toMatchObject({ threads: [], settledCount: 0 });
        finish(staleRow ? page : { ...page, threads: [] });
        await reading;
        await expect.poll(() => observer.getCurrentResult().status).toBe('error');
        expect(observer.getCurrentResult().data?.pages[0]).toMatchObject({ threads: [], settledCount: 0 });
      } finally {
        finish(page);
        stop();
        qc.clear();
      }
    },
  );

  it.each([
    ['chat', 'cached shelves'],
    ['channel', 'cached shelves'],
    ['chat', 'Open refreshed'],
    ['channel', 'Open refreshed'],
    ['chat', 'Open refreshed with the same count'],
    ['channel', 'Open refreshed with the same count'],
    ['chat', 'Open paged'],
    ['channel', 'Open paged'],
    ['chat', 'only Open cached'],
    ['channel', 'only Open cached'],
  ] as const)(
    'updates the %s Settled count when a reply reopens a thread with %s',
    async (room, scenario) => {
      const qc = new QueryClient();
      const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
      const params = { burrow: 'burrow-hq' };
      const key = (state: 'open' | 'settled') =>
        room === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params, query: { state } })
          : infiniteEndpointKey(api.channels.threads, {
              params: { ...params, conversationId },
              query: { state },
            });
      const settled = { at: t(2), how: 'person' } as const;
      const root = message('msg_root', { conversationId, settled });
      const reply = message('msg_reply', { conversationId, threadRootId: root.id, createdAt: t(4) });
      qc.setQueryData(queryKeys.chats.list({ params }), {
        chats: [summary(conversationId, { room: 'chat' })],
      });
      const row = thread(root.id, { conversationId, settled });
      const other = { ...row, rootId: 'msg_other' };
      const sameCount = scenario === 'Open refreshed with the same count';
      const paged = scenario === 'Open paged';
      const settledCached = scenario !== 'only Open cached' && !sameCount;
      for (const state of ['open', 'settled'] as const) {
        if (state === 'settled' && !settledCached) continue;
        qc.setQueryData(key(state), {
          pages: [
            {
              threads: state === 'settled' ? [row, other] : sameCount ? [{ ...other, settled: null }] : [],
              next: paged && state === 'open' ? t(2) : null,
              settledCount: sameCount ? 1 : 2,
            },
          ],
          pageParams: [undefined],
        });
      }
      applyRealtimeEvent(qc, { type: 'message.created', message: reply });
      applyRealtimeEvent(qc, {
        type: 'message.updated',
        message: { ...root, settled: null, replyCount: 1, lastReplyAt: reply.createdAt },
      });
      if (scenario === 'Open refreshed' || sameCount) {
        await qc.fetchQuery({
          queryKey: key('open'),
          queryFn: async () => ({
            pages: [{ threads: [{ ...row, settled: null }], next: null, settledCount: 1 }],
            pageParams: [undefined],
          }),
        });
      } else if (paged) {
        const observer = new InfiniteQueryObserver(qc, {
          queryKey: key('open'),
          queryFn: async () => ({ threads: [], next: null }),
          initialPageParam: undefined as string | undefined,
          getNextPageParam: (page: { next: string | null }) => page.next ?? undefined,
        });
        const result = await observer.fetchNextPage();
        expect(result.data?.pages).toHaveLength(2);
      }
      const change = { conversationId, rootId: root.id, settled: null };
      applyRealtimeEvent(
        qc,
        room === 'chat'
          ? { type: 'chat.settled', room: 'chat', ...change }
          : { type: 'channel.settled', ...change },
      );
      if (settledCached)
        expect(qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key('settled'))?.pages[0]).toMatchObject({
          threads: [{ rootId: other.rootId }],
          settledCount: 1,
        });
      expect(qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key('open'))?.pages[0]).toMatchObject({
        threads: [{ rootId: root.id }],
        settledCount: 1,
      });
    },
  );

  it.each(['edited', 'deleted'] as const)(
    'refreshes a live thread row when its latest reply is %s',
    async (change) => {
      const qc = new QueryClient();
      const key = infiniteEndpointKey(api.chats.threads, {
        params: { burrow: 'burrow-hq' },
        query: { room: 'chat', state: 'open' },
      });
      const root = thread('msg_a', { text: 'Original question' });
      const last = { at: t(3), authorId: root.authorId, text: 'Original answer' };
      const initial = { ...root, lastAt: last.at, replyCount: 1, last };
      const corrected =
        change === 'edited' ? { ...initial, last: { ...last, text: 'Updated answer' } } : root;
      const paged = (row: ChatThread): InfiniteData<ChatThreadsResponse> => ({
        pages: [{ threads: [row], next: null }],
        pageParams: [undefined],
      });
      qc.setQueryData(key, paged(initial));
      const queryFn = vi.fn(async () => paged(corrected));
      const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity });
      const off = observer.subscribe(() => {});
      try {
        if (change === 'edited') {
          applyRealtimeEvent(qc, {
            type: 'message.updated',
            message: message('msg_reply', {
              threadRootId: root.rootId,
              authorId: last.authorId,
              createdAt: last.at,
              editedAt: t(4),
              text: 'Updated answer',
            }),
          });
        } else {
          applyRealtimeEvent(qc, {
            type: 'message.deleted',
            conversationId: root.conversationId,
            messageId: message('msg_reply').id,
          });
          applyRealtimeEvent(qc, {
            type: 'message.updated',
            message: message(root.rootId, { text: root.text, replyCount: 0, lastReplyAt: null }),
          });
        }
        await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(paged(corrected)));
        expect(queryFn).toHaveBeenCalledOnce();
      } finally {
        off();
        qc.clear();
      }
    },
  );

  it('finds the surviving preview when replies at the same time leave a stale count', async () => {
    const qc = new QueryClient();
    const key = infiniteEndpointKey(api.chats.threads, { params: { burrow: 'burrow-hq' } });
    const at = t(4);
    const root = thread('msg_a', {
      replyCount: 1,
      lastAt: at,
      last: { at, authorId: 'prn_mara', text: 'First reply' },
    });
    const paged = (row: ChatThread): InfiniteData<ChatThreadsResponse> => ({
      pages: [{ threads: [row], next: null }],
      pageParams: [undefined],
    });
    qc.setQueryData(key, paged(root));
    const corrected = paged({ ...root, last: { at, authorId: 'prn_mara', text: 'Surviving reply' } });
    const queryFn = vi.fn(async () => corrected);
    const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity });
    const off = observer.subscribe(() => {});
    try {
      applyRealtimeEvent(qc, {
        type: 'message.created',
        message: message('msg_second', { threadRootId: root.rootId, text: 'Surviving reply', createdAt: at }),
      });
      const deleted = {
        type: 'message.deleted' as const,
        conversationId: root.conversationId,
        messageId: 'msg_first',
      };
      applyRealtimeEvent(qc, deleted);
      // The server recounted after the deletion. Both the time and the count match the stale row.
      applyRealtimeEvent(qc, {
        type: 'message.updated',
        message: message(root.rootId, { text: root.text, replyCount: 1, lastReplyAt: at }),
      });
      await expect.poll(() => observer.getCurrentResult().data).toEqual(corrected);
      // The local confirmation and a replay both reuse the refreshed list.
      removeMessageEverywhere(qc, deleted.conversationId, deleted.messageId);
      applyRealtimeEvent(qc, deleted);
      await Promise.resolve();
      expect(queryFn).toHaveBeenCalledOnce();
    } finally {
      off();
      qc.clear();
    }
  });

  it('catches up when a deletion arrives before the first list answer', async () => {
    const qc = new QueryClient();
    const key = infiniteEndpointKey(api.chats.threads, { params: { burrow: 'burrow-hq' } });
    const root = thread('msg_a');
    let finishFirst!: (data: InfiniteData<ChatThreadsResponse>) => void;
    const first = new Promise<InfiniteData<ChatThreadsResponse>>((resolve) => {
      finishFirst = resolve;
    });
    const fresh = { pages: [{ threads: [], next: null }], pageParams: [undefined] };
    const queryFn = vi
      .fn(async (): Promise<InfiniteData<ChatThreadsResponse>> => fresh)
      .mockImplementationOnce(() => first);
    const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity });
    const off = observer.subscribe(() => {});
    const old = { pages: [{ threads: [root], next: null }], pageParams: [undefined] };
    try {
      const readInFlight = observer.refetch();
      const removed = {
        type: 'message.deleted' as const,
        conversationId: root.conversationId,
        messageId: root.rootId,
      };
      applyRealtimeEvent(qc, removed);
      finishFirst(old);
      await readInFlight;
      applyRealtimeEvent(qc, removed);
      await expect.poll(() => observer.getCurrentResult().data).toEqual(fresh);
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      finishFirst(old);
      off();
      qc.clear();
    }
  });

  it.each(['chat', 'channel'] as const)('catches up an edit during the first %s list read', async (kind) => {
    const qc = new QueryClient();
    const burrow = 'burrow-hq';
    const conversationId = kind === 'chat' ? 'cnv_chat' : 'cnv_channel';
    const key =
      kind === 'chat'
        ? infiniteEndpointKey(api.chats.threads, { params: { burrow } })
        : infiniteEndpointKey(api.channels.threads, { params: { burrow, conversationId } });
    const last = { at: t(4), authorId: 'prn_mara', text: 'Original answer' };
    const root = thread('msg_a', { conversationId, lastAt: last.at, replyCount: 1, last });
    const page = (row: ChatThread): InfiniteData<ChatThreadsResponse> => ({
      pages: [{ threads: [row], next: null }],
      pageParams: [undefined],
    });
    let finishFirst!: (data: InfiniteData<ChatThreadsResponse>) => void;
    const first = new Promise<InfiniteData<ChatThreadsResponse>>((resolve) => {
      finishFirst = resolve;
    });
    const fresh = page({ ...root, last: { ...last, text: 'Updated answer' } });
    const queryFn = vi.fn(async () => fresh).mockImplementationOnce(() => first);
    const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity });
    const off = observer.subscribe(() => {});
    try {
      applyRealtimeEvent(
        qc,
        {
          type: 'message.updated',
          message: message('msg_reply', {
            conversationId,
            threadRootId: root.rootId,
            createdAt: last.at,
            editedAt: t(5),
            text: 'Updated answer',
          }),
        },
        { topic: `conv:${conversationId}` },
      );
      finishFirst(page(root));
      await expect.poll(() => observer.getCurrentResult().data).toEqual(fresh);
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      finishFirst(page(root));
      off();
      qc.clear();
    }
  });

  it.each(['chat', 'channel'] as const)(
    'keeps an edited title when a %s list refresh returns old data',
    async (kind) => {
      const qc = new QueryClient();
      const burrow = 'burrow-hq';
      const conversationId = kind === 'chat' ? 'cnv_chat' : 'cnv_channel';
      const key =
        kind === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params: { burrow } })
          : infiniteEndpointKey(api.channels.threads, { params: { burrow, conversationId } });
      const root = thread('msg_a', { conversationId, text: 'Original title' });
      const edited = { ...root, text: 'Updated title' };
      const page = (row: ChatThread): InfiniteData<ChatThreadsResponse> => ({
        pages: [{ threads: [row], next: null }],
        pageParams: [undefined],
      });
      let finishRead!: (data: InfiniteData<ChatThreadsResponse>) => void;
      const held = new Promise<InfiniteData<ChatThreadsResponse>>((resolve) => {
        finishRead = resolve;
      });
      const queryFn = vi.fn(async () => page(edited)).mockImplementationOnce(() => held);
      qc.setQueryData(key, page(root));
      const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity });
      const off = observer.subscribe(() => {});
      try {
        const read = observer.refetch();
        applyRealtimeEvent(qc, {
          type: 'message.updated',
          message: message(root.rootId, { conversationId, text: edited.text, editedAt: t(5) }),
        });
        expect(observer.getCurrentResult().data).toEqual(page(edited));
        finishRead(page(root));
        await read;
        await expect.poll(() => observer.getCurrentResult().data).toEqual(page(edited));
        expect(queryFn).toHaveBeenCalledTimes(2);
      } finally {
        finishRead(page(root));
        off();
        qc.clear();
      }
    },
  );

  it('keeps a deleted root gone when an earlier edit is confirmed locally', async () => {
    const qc = new QueryClient();
    const params = { burrow: 'burrow-hq' };
    const key = infiniteEndpointKey(api.chats.threads, { params });
    const root = thread('msg_a');
    qc.setQueryData(queryKeys.chats.list({ params }), {
      chats: [summary(root.conversationId, { room: 'chat' })],
    });
    qc.setQueryData(key, { pages: [{ threads: [root], next: null }], pageParams: [undefined] });
    const empty = { pages: [{ threads: [], next: null }], pageParams: [undefined] };
    const observer = new QueryObserver(qc, {
      queryKey: key,
      queryFn: async () => empty,
      staleTime: Infinity,
    });
    const off = observer.subscribe(() => {});
    try {
      applyRealtimeEvent(qc, {
        type: 'message.deleted',
        conversationId: root.conversationId,
        messageId: root.rootId,
      });
      await expect.poll(() => qc.isFetching()).toBe(0);
      expect(observer.getCurrentResult().data).toEqual(empty);
      upsertMessageEverywhere(
        qc,
        message(root.rootId, { text: 'Edit sent before the deletion', editedAt: t(5) }),
      );
      expect(observer.getCurrentResult().data).toEqual(empty);
    } finally {
      off();
      qc.clear();
    }
  });

  it.each(['send', 'edit'] as const)('keeps a newer title when an earlier %s is confirmed', (command) => {
    const qc = new QueryClient();
    const key = infiniteEndpointKey(api.chats.threads, { params: { burrow: 'burrow-hq' } });
    const root = thread('msg_a', { text: 'First title' });
    qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, {
      pages: [{ threads: [root], next: null }],
      pageParams: [undefined],
    });
    const title = () => qc.getQueryData<InfiniteData<ChatThreadsResponse>>(key)?.pages[0]?.threads[0]?.text;
    applyRealtimeEvent(qc, {
      type: 'message.updated',
      message: message(root.rootId, {
        conversationId: root.conversationId,
        text: 'Latest title',
        editedAt: t(5),
      }),
    });
    expect(title()).toBe('Latest title');
    upsertMessageEverywhere(
      qc,
      message(root.rootId, {
        conversationId: root.conversationId,
        text: 'Earlier title',
        editedAt: command === 'send' ? null : t(4),
      }),
    );
    expect(title()).toBe('Latest title');
    qc.clear();
  });

  it.each(['chat', 'channel'] as const)(
    'updates the title in Settled without putting a %s thread back in Open',
    (room) => {
      const qc = new QueryClient();
      const burrow = 'burrow-hq';
      const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
      const original = message('msg_root', { conversationId, text: 'Original title' });
      const edited = { ...original, text: 'Edited title', editedAt: t(4) };
      const settled = { at: t(5), how: 'person' } as const;
      const listKey = (state: 'open' | 'settled') =>
        room === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params: { burrow }, query: { state } })
          : infiniteEndpointKey(api.channels.threads, {
              params: { burrow, conversationId },
              query: { state },
            });
      const page = (threads: ChatThread[]): InfiniteData<ChatThreadsResponse> => ({
        pages: [{ threads, next: null }],
        pageParams: [undefined],
      });
      qc.setQueryData(queryKeys.chats.list({ params: { burrow } }), {
        chats: [summary('cnv_chat', { room: 'chat' })],
      });
      qc.setQueryData(listKey('open'), page([thread(original.id, { conversationId, text: original.text })]));
      qc.setQueryData(listKey('settled'), page([]));
      const messageKey = queryKeys.messages.get({ params: { burrow, messageId: original.id } });
      qc.setQueryData(messageKey, { message: original });
      const rows = (state: 'open' | 'settled') =>
        qc.getQueryData<InfiniteData<ChatThreadsResponse>>(listKey(state))?.pages[0]?.threads;

      const change = { conversationId, rootId: original.id, settled };
      applyRealtimeEvent(
        qc,
        room === 'chat' ? { type: 'chat.settled', room, ...change } : { type: 'channel.settled', ...change },
      );
      expect(rows('open')).toEqual([]);
      upsertMessageEverywhere(qc, edited, { before: original, change: 'edit' });
      expect(qc.getQueryData(messageKey)?.message).toMatchObject({ text: edited.text, settled });
      expect(rows('settled')).toEqual([
        expect.objectContaining({ rootId: original.id, text: edited.text, settled }),
      ]);
      expect(rows('open')).toEqual([]);
      qc.clear();
    },
  );

  it.each(['read', 'restored'] as const)(
    'keeps a newer title from a %s thread list on confirmation',
    async (source) => {
      const qc = new QueryClient();
      const key = infiniteEndpointKey(api.chats.threads, { params: { burrow: 'burrow-hq' } });
      const root = thread('msg_a', { text: 'Latest title' });
      const latest: InfiniteData<ChatThreadsResponse> = {
        pages: [{ threads: [root], next: null }],
        pageParams: [undefined],
      };
      if (source === 'restored') {
        const previous = new QueryClient();
        previous.setQueryData(key, latest);
        hydrate(qc, dehydrate(previous));
        previous.clear();
      }
      const read = vi.fn(async () => latest);
      const list = new QueryObserver(qc, { queryKey: key, queryFn: read, staleTime: Infinity });
      const stop = list.subscribe(() => {});
      try {
        await expect.poll(() => list.getCurrentResult().data).toEqual(latest);
        const readCount = read.mock.calls.length;
        upsertMessageEverywhere(
          qc,
          message(root.rootId, {
            conversationId: root.conversationId,
            text: 'Earlier title',
            editedAt: null,
          }),
        );
        expect(list.getCurrentResult().data).toEqual(latest);
        await expect.poll(() => read.mock.calls.length).toBe(readCount + 1);
        expect(list.getCurrentResult().data).toEqual(latest);
      } finally {
        stop();
        qc.clear();
      }
    },
  );

  it.each(['send', 'edit'] as const)(
    'keeps a newer edit read after reconnect on an earlier %s confirmation',
    async (command) => {
      const qc = new QueryClient();
      const burrow = 'burrow-hq';
      const original = message('msg_a', { text: 'Earlier title' });
      const latest = { ...original, editedAt: t(5), text: 'Latest title' };
      const view = (root: typeof original): ThreadView => ({
        root,
        replies: [],
        conversationId: root.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      });
      const page = (text: string): InfiniteData<ChatThreadsResponse> => ({
        pages: [
          { threads: [thread(original.id, { conversationId: original.conversationId, text })], next: null },
        ],
        pageParams: [undefined],
      });
      const list = new QueryObserver(qc, {
        queryKey: infiniteEndpointKey(api.chats.threads, { params: { burrow } }),
        queryFn: async () => page(latest.text),
        initialData: page(original.text),
        staleTime: Infinity,
      });
      const pane = new QueryObserver(qc, {
        queryKey: queryKeys.messages.thread({ params: { burrow, messageId: original.id } }),
        queryFn: async () => view(latest),
        initialData: view(original),
        staleTime: Infinity,
      });
      const stops = [list.subscribe(() => {}), pane.subscribe(() => {})];
      try {
        invalidateForResync(qc, { reason: 'snapshot', topics: [`conv:${original.conversationId}`] });
        await expect
          .poll(() => [list.getCurrentResult().data, pane.getCurrentResult().data])
          .toEqual([page(latest.text), view(latest)]);
        upsertMessageEverywhere(qc, { ...original, editedAt: command === 'send' ? null : t(4) });
        expect.soft(list.getCurrentResult().data).toEqual(page(latest.text));
        expect(pane.getCurrentResult().data).toEqual(view(latest));
      } finally {
        for (const stop of stops) stop();
        qc.clear();
      }
    },
  );

  it('keeps the saved message in open views when its creation arrives late', async () => {
    const qc = new QueryClient();
    const params = { burrow: 'burrow-hq' };
    const original = message('msg_root', { text: 'Original' });
    const saved = {
      ...original,
      text: 'Saved edit',
      editedAt: t(3),
      pinnedAt: t(4),
      pinnedById: original.authorId,
      settled: { at: t(5), how: 'person' } as const,
      replyCount: 2,
    };
    const detail = queryKeys.messages.thread({ params: { ...params, messageId: original.id } });
    const pins = queryKeys.conversations.pins({
      params: { ...params, conversationId: original.conversationId },
    });
    const history = queryKeys.messages.list({
      params: { ...params, conversationId: original.conversationId },
    });
    await qc.fetchQuery({
      queryKey: detail,
      queryFn: async () => ({
        root: saved,
        replies: [],
        conversationId: saved.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      }),
    });
    await qc.fetchQuery({ queryKey: pins, queryFn: async () => ({ messages: [saved] }) });
    qc.setQueryData(history, { messages: [], before: null, hasMore: false });
    applyRealtimeEvent(qc, { type: 'message.created', message: original }, { at: t(6) });
    expect.soft(qc.getQueryData(detail)?.root).toEqual(saved);
    expect.soft(qc.getQueryData(pins)?.messages).toEqual([saved]);
    expect(qc.getQueryData(history)?.messages).toEqual([saved]);
  });

  it.each(['pinned', 'unpinned'] as const)(
    'checks a live update that disagrees with a message read as %s',
    async (state) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      const params = { burrow: 'burrow-hq' };
      const open = message('msg_root', {
        text: 'Saved edit',
        editedAt: t(3),
        pinnedAt: null,
        pinnedById: null,
      });
      const pinned = { ...open, pinnedAt: t(4), pinnedById: open.authorId };
      const latest = state === 'pinned' ? pinned : open;
      const earlier = state === 'pinned' ? open : pinned;
      const detail = queryKeys.messages.thread({ params: { ...params, messageId: open.id } });
      const pins = queryKeys.conversations.pins({
        params: { ...params, conversationId: open.conversationId },
      });
      const readThread = vi.fn(
        async (): Promise<ThreadView> => ({
          root: latest,
          replies: [],
          conversationId: latest.conversationId,
          where: 'Chat',
          topic: null,
          more: null,
        }),
      );
      const readPins = vi.fn(async () => ({ messages: state === 'pinned' ? [latest] : [] }));
      await qc.fetchQuery({ queryKey: detail, queryFn: readThread });
      await qc.fetchQuery({ queryKey: pins, queryFn: readPins });
      const stopThread = new QueryObserver(qc, { queryKey: detail, queryFn: readThread }).subscribe(() => {});
      const stopPins = new QueryObserver(qc, { queryKey: pins, queryFn: readPins }).subscribe(() => {});
      try {
        applyRealtimeEvent(qc, { type: 'message.updated', message: earlier }, { at: t(6) });
        await expect.poll(() => qc.getQueryData(detail)?.root.pinnedAt ?? null).toBe(latest.pinnedAt);
        expect(qc.getQueryData(pins)?.messages.map((row) => row.id)).toEqual(
          state === 'pinned' ? [open.id] : [],
        );
        expect(readThread).toHaveBeenCalledTimes(2);
        expect(readPins).toHaveBeenCalledTimes(2);
      } finally {
        stopThread();
        stopPins();
        qc.clear();
      }
    },
  );

  it('catches up a newer live edit after a recovery read returns an older copy', async () => {
    const qc = new QueryClient();
    const first = message('msg_root', { text: 'First edit', editedAt: t(2) });
    const second = { ...first, text: 'Second edit', editedAt: t(3) };
    const view = (root: typeof first): ThreadView => ({
      root,
      replies: [],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    });
    let finish!: (data: ThreadView) => void;
    const held = new Promise<ThreadView>((resolve) => {
      finish = resolve;
    });
    const read = vi.fn(async () => view(second)).mockImplementationOnce(() => held);
    const pane = new QueryObserver(qc, {
      queryKey: queryKeys.messages.thread({ params: { burrow: 'burrow-hq', messageId: first.id } }),
      queryFn: read,
      initialData: view(first),
      staleTime: Infinity,
    });
    const stop = pane.subscribe(() => {});
    try {
      upsertMessageEverywhere(qc, { ...first, text: 'Before editing', editedAt: null });
      await expect.poll(() => read.mock.calls.length).toBe(1);
      applyRealtimeEvent(qc, { type: 'message.updated', message: second });
      expect(pane.getCurrentResult().data?.root.text).toBe(second.text);
      finish(view(first));
      await expect.poll(() => read.mock.calls.length).toBe(2);
      await expect.poll(() => pane.getCurrentResult().data?.root.text).toBe(second.text);
    } finally {
      finish(view(first));
      stop();
      qc.clear();
    }
  });

  it.each(['message', 'thread'] as const)('catches up a live edit during the first %s read', async (kind) => {
    const qc = new QueryClient();
    const original = message('msg_root', { text: 'Original' });
    const edited = { ...original, text: 'Edited while loading', editedAt: t(3) };
    const params = { burrow: 'burrow-hq', messageId: original.id };
    const key =
      kind === 'message' ? queryKeys.messages.get({ params }) : queryKeys.messages.thread({ params });
    const data = (m: typeof original) =>
      kind === 'message'
        ? { message: m }
        : { root: m, replies: [], conversationId: m.conversationId, where: 'Chat', topic: null, more: null };
    let finish!: (value: ReturnType<typeof data>) => void;
    const held = new Promise<ReturnType<typeof data>>((resolve) => {
      finish = resolve;
    });
    const read = vi.fn(async () => data(edited)).mockImplementationOnce(() => held);
    const detail = new QueryObserver(qc, { queryKey: key, queryFn: read, staleTime: Infinity });
    const stop = detail.subscribe(() => {});
    try {
      applyRealtimeEvent(qc, { type: 'message.updated', message: edited });
      finish(data(original));
      await expect.poll(() => detail.getCurrentResult().data).toEqual(data(edited));
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      finish(data(original));
      stop();
      qc.clear();
    }
  });

  it('updates both cached thread views on a live edit to a reply', () => {
    const qc = new QueryClient();
    const root = message('msg_root');
    const reply = message('msg_reply', { threadRootId: root.id, text: 'Original' });
    const view: ThreadView = {
      root,
      replies: [reply],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    const byId = (messageId: string) =>
      queryKeys.messages.thread({ params: { burrow: 'burrow-hq', messageId } });
    qc.setQueryData(byId(root.id), view);
    qc.setQueryData(byId(reply.id), view);
    const edited = { ...reply, text: 'Edited reply', editedAt: t(4) };
    applyRealtimeEvent(qc, { type: 'message.updated', message: edited });
    expect(qc.getQueryData(byId(root.id))?.replies).toEqual([edited]);
    expect(qc.getQueryData(byId(reply.id))?.replies).toEqual([edited]);
    qc.clear();
  });

  it('catches up a first thread read requested by a different reply ID', async () => {
    const qc = new QueryClient();
    const root = message('msg_root');
    const anchor = message('msg_linked', { threadRootId: root.id });
    const reply = message('msg_reply', { threadRootId: root.id, text: 'Original' });
    const view: ThreadView = {
      root,
      replies: [anchor, reply],
      conversationId: root.conversationId,
      where: 'Chat',
      topic: null,
      more: null,
    };
    const edited = { ...reply, text: 'Edited reply', editedAt: t(4) };
    const fresh = { ...view, replies: [anchor, edited] };
    let finish!: (data: ThreadView) => void;
    const held = new Promise<ThreadView>((resolve) => {
      finish = resolve;
    });
    const read = vi.fn(async () => fresh).mockImplementationOnce(() => held);
    const pane = new QueryObserver(qc, {
      queryKey: queryKeys.messages.thread({ params: { burrow: 'burrow-hq', messageId: anchor.id } }),
      queryFn: read,
      staleTime: Infinity,
    });
    const stop = pane.subscribe(() => {});
    try {
      applyRealtimeEvent(qc, { type: 'message.updated', message: edited });
      finish(view);
      await expect.poll(() => pane.getCurrentResult().data).toEqual(fresh);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      finish(view);
      stop();
      qc.clear();
    }
  });

  it.each([true, false])(
    'keeps a deleted reply out after an older thread read (already visible: %s)',
    async (visible) => {
      const qc = new QueryClient();
      const original = message('msg_root');
      const anchor = message('msg_linked', { threadRootId: original.id });
      const reply = message('msg_reply', { threadRootId: original.id });
      const view: ThreadView = {
        root: original,
        replies: [anchor, reply],
        conversationId: original.conversationId,
        where: 'Chat',
        topic: null,
        more: null,
      };
      const updated: ThreadView = { ...view, replies: [anchor] };
      let finish!: (data: ThreadView) => void;
      const held = new Promise<ThreadView>((resolve) => {
        finish = resolve;
      });
      const read = vi.fn(async () => updated).mockImplementationOnce(() => held);
      const detail = new QueryObserver(qc, {
        queryKey: queryKeys.messages.thread({ params: { burrow: 'burrow-hq', messageId: anchor.id } }),
        queryFn: read,
        initialData: visible ? view : updated,
        staleTime: Infinity,
      });
      const stop = detail.subscribe(() => {});
      try {
        const older = detail.refetch();
        applyRealtimeEvent(qc, {
          type: 'message.deleted',
          conversationId: original.conversationId,
          messageId: reply.id,
        });
        expect(detail.getCurrentResult().data?.replies).toEqual([anchor]);
        finish(view);
        await older;
        await expect.poll(() => detail.getCurrentResult().data).toEqual(updated);
        expect(read).toHaveBeenCalledTimes(2);
      } finally {
        finish(view);
        stop();
        qc.clear();
      }
    },
  );

  it('keeps an unpinned message out of a fetched pins list on an earlier edit receipt', async () => {
    const qc = new QueryClient();
    const earlier = message('msg_pin', { pinnedAt: t(2), editedAt: t(3) });
    const params = { burrow: 'burrow-hq', conversationId: earlier.conversationId };
    const pins = new QueryObserver(qc, {
      queryKey: queryKeys.conversations.pins({ params }),
      queryFn: async () => ({ messages: [] }),
      staleTime: Infinity,
    });
    const stop = pins.subscribe(() => {});
    try {
      await expect.poll(() => pins.getCurrentResult().data?.messages).toEqual([]);
      upsertMessageEverywhere(qc, earlier);
      expect(pins.getCurrentResult().data?.messages).toEqual([]);
    } finally {
      stop();
      qc.clear();
    }
  });

  it('does not restore ignored options when a More detail receipt arrives later', () => {
    const qc = new QueryClient();
    const before = message('msg_question', { asks: true, suggestions: ['Yes'] });
    const answered = { ...before, asks: false, suggestions: [] };
    const key = queryKeys.messages.get({ params: { burrow: 'burrow-hq', messageId: before.id } });
    qc.setQueryData(key, { message: before });
    applyRealtimeEvent(qc, { type: 'message.updated', message: answered });
    upsertMessageEverywhere(qc, {
      ...before,
      more: { hint: 'More about the result', requestedById: 'prn_mara', requestedAt: t(4) },
    });
    expect(qc.getQueryData(key)?.message).toEqual(answered);
    qc.clear();
  });

  it.each(['chat', 'channel'] as const)(
    'keeps the %s title in step with the message when the edit clock moves back',
    async (room) => {
      const qc = new QueryClient();
      const burrow = 'burrow-hq';
      const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_general';
      const key =
        room === 'chat'
          ? infiniteEndpointKey(api.chats.threads, { params: { burrow } })
          : infiniteEndpointKey(api.channels.threads, { params: { burrow, conversationId } });
      const first = message('msg_root', { conversationId, text: 'First edit', editedAt: t(8) });
      const second = { ...first, text: 'Second edit', editedAt: t(7) };
      const page = (text: string): InfiniteData<ChatThreadsResponse> => ({
        pages: [{ threads: [thread(first.id, { conversationId, text })], next: null }],
        pageParams: [undefined],
      });
      const list = new QueryObserver(qc, {
        queryKey: key,
        queryFn: async () => page(second.text),
        initialData: page(first.text),
        staleTime: Infinity,
      });
      const detail = new QueryObserver(qc, {
        queryKey: queryKeys.messages.get({ params: { burrow, messageId: first.id } }),
        queryFn: async () => ({ message: second }),
        initialData: { message: first },
        staleTime: Infinity,
      });
      const stops = [list.subscribe(() => {}), detail.subscribe(() => {})];
      try {
        applyRealtimeEvent(qc, { type: 'message.updated', message: first }, { at: t(9) });
        upsertMessageEverywhere(qc, second);
        applyRealtimeEvent(qc, { type: 'message.updated', message: second }, { at: t(10) });
        await expect.poll(() => detail.getCurrentResult().data?.message).toEqual(second);
        expect.soft(list.getCurrentResult().data).toEqual(page(second.text));
        upsertMessageEverywhere(qc, first);
        expect(detail.getCurrentResult().data?.message).toEqual(second);
      } finally {
        for (const stop of stops) stop();
        qc.clear();
      }
    },
  );

  it.each([false, true])(
    'preserves a newer pinned copy read from the server on an earlier receipt (pinned: %s)',
    async (pinned) => {
      const qc = new QueryClient();
      const earlier = message('msg_pin', {
        text: 'Earlier title',
        editedAt: t(3),
        pinnedAt: pinned ? t(2) : null,
      });
      const latest = { ...earlier, text: 'Latest title', editedAt: t(5), pinnedAt: t(4) };
      const params = { burrow: 'burrow-hq', conversationId: earlier.conversationId };
      qc.setQueryData(queryKeys.messages.list({ params }), {
        messages: [earlier],
        before: null,
        hasMore: false,
      });
      const pins = new QueryObserver(qc, {
        queryKey: queryKeys.conversations.pins({ params }),
        queryFn: async () => ({ messages: [latest] }),
        staleTime: Infinity,
      });
      const stop = pins.subscribe(() => {});
      try {
        await expect.poll(() => pins.getCurrentResult().data?.messages).toEqual([latest]);
        upsertMessageEverywhere(qc, earlier);
        expect(pins.getCurrentResult().data?.messages).toEqual([latest]);
      } finally {
        stop();
        qc.clear();
      }
    },
  );

  it.each(['edit', 'waiting edit', 'resync'] as const)(
    'lets loading an earlier page finish after a %s',
    async (change) => {
      const qc = new QueryClient();
      const params = { burrow: 'burrow-hq' };
      const open = infiniteEndpointKey(api.chats.threads, { params, query: { state: 'open' } });
      const all = infiniteEndpointKey(api.chats.threads, { params });
      const feedback = infiniteEndpointKey(api.chats.threads, { params, query: { room: 'feedback' } });
      const last = { at: t(4), authorId: 'prn_mara', text: 'Original answer' };
      const root = thread('msg_a', {
        replyCount: 1,
        lastAt: last.at,
        last,
        waiting: change === 'waiting edit',
      });
      const next = t(3);
      const first = { threads: [root], next };
      const older = { threads: [thread('msg_old')], next: null };
      const corrected = { threads: [{ ...root, last: { ...last, text: 'Updated answer' } }], next };
      const paged = (page: ChatThreadsResponse): InfiniteData<ChatThreadsResponse> => ({
        pages: [page],
        pageParams: [null],
      });
      qc.setQueryData(open, paged(first));
      qc.setQueryData(all, paged(first));
      qc.setQueryData(feedback, paged({ threads: [], next: null }));
      let finishEarlier!: (page: ChatThreadsResponse) => void;
      const earlier = new Promise<ChatThreadsResponse>((resolve) => {
        finishEarlier = resolve;
      });
      let earlierSignal: AbortSignal | undefined;
      const pagingRead = vi.fn(({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => {
        if (pageParam === null) return Promise.resolve(corrected);
        earlierSignal ??= signal;
        return earlier;
      });
      const paging = new InfiniteQueryObserver(qc, {
        queryKey: open,
        initialPageParam: null as string | null,
        getNextPageParam: (page) => page.next,
        queryFn: pagingRead,
        staleTime: Infinity,
      });
      const allRead = vi.fn(async () => paged(corrected));
      const feedbackRead = vi.fn(async () => paged({ threads: [], next: null }));
      const stops = [
        paging.subscribe(() => {}),
        new QueryObserver(qc, { queryKey: all, queryFn: allRead, staleTime: Infinity }).subscribe(() => {}),
        new QueryObserver(qc, { queryKey: feedback, queryFn: feedbackRead, staleTime: Infinity }).subscribe(
          () => {},
        ),
      ];
      try {
        const readEarlier = paging.fetchNextPage();
        expect(earlierSignal).toBeDefined();
        if (change === 'resync') {
          invalidateForResync(qc, { reason: 'snapshot', topics: [`conv:${root.conversationId}`] });
        } else {
          applyRealtimeEvent(qc, {
            type: 'message.updated',
            message: message('msg_reply', {
              threadRootId: root.rootId,
              createdAt: t(4),
              editedAt: t(5),
              text: 'Updated answer',
            }),
          });
        }
        await Promise.resolve();
        expect.soft(earlierSignal?.aborted).toBe(false);
        expect.soft(allRead).toHaveBeenCalledOnce();
        expect.soft(feedbackRead).toHaveBeenCalledTimes(change === 'edit' ? 0 : 1);
        finishEarlier(older);
        await readEarlier;
        await expect.poll(() => paging.getCurrentResult().data?.pages).toEqual([corrected, older]);
        expect(pagingRead.mock.calls.map(([{ pageParam }]) => pageParam)).toEqual([next, null, next]);
        expect(allRead).toHaveBeenCalledOnce();
      } finally {
        finishEarlier(older);
        for (const stop of stops) stop();
        qc.clear();
      }
    },
  );

  it.each(['an existing read', 'the catch-up read'])(
    'refreshes again if Load earlier replaces %s',
    async (replaced) => {
      const qc = new QueryClient();
      const key = infiniteEndpointKey(api.chats.threads, { params: { burrow: 'burrow-hq' } });
      const root = thread('msg_a');
      const next = t(3);
      const first = { threads: [root], next };
      const older = { threads: [thread('msg_old')], next: null };
      const corrected = { threads: [{ ...root, text: 'Updated title' }], next };
      qc.setQueryData(key, { pages: [first], pageParams: [null] });
      let finishFirst!: (page: ChatThreadsResponse) => void;
      let finishEarlier!: (page: ChatThreadsResponse) => void;
      const firstRead = new Promise<ChatThreadsResponse>((resolve) => {
        finishFirst = resolve;
      });
      const earlier = new Promise<ChatThreadsResponse>((resolve) => {
        finishEarlier = resolve;
      });
      let topSignal: AbortSignal | undefined;
      const refreshed: (string | null)[] = [];
      const pagingRead = ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => {
        if (pageParam === null && !topSignal) {
          topSignal = signal;
          return firstRead;
        }
        if (pageParam === next && !refreshed.length) return earlier;
        refreshed.push(pageParam);
        return Promise.resolve(pageParam === null ? corrected : older);
      };
      const paging = new InfiniteQueryObserver(qc, {
        queryKey: key,
        staleTime: Infinity,
        initialPageParam: null as string | null,
        getNextPageParam: (page) => page.next,
        queryFn: pagingRead,
      });
      const off = paging.subscribe(() => {});
      try {
        const top = replaced === 'an existing read' ? paging.refetch() : null;
        invalidateForResync(qc, { reason: 'snapshot', topics: [`conv:${root.conversationId}`] });
        await Promise.resolve();
        expect(topSignal).toBeDefined();
        const loadEarlier = paging.fetchNextPage();
        expect(topSignal?.aborted).toBe(true);
        finishEarlier(older);
        await Promise.all([top, loadEarlier]);
        await expect.poll(() => paging.getCurrentResult().data?.pages).toEqual([corrected, older]);
        expect(refreshed).toEqual([null, next]);
      } finally {
        finishFirst(first);
        finishEarlier(older);
        off();
        qc.clear();
      }
    },
  );

  it.each([
    ['chat', 'edited'],
    ['channel', 'edited'],
    ['chat', 'live edit'],
    ['channel', 'live edit'],
    ['chat', 'deleted'],
    ['channel', 'deleted'],
  ] as const)('keeps a %s row %s when an older page lands and the refresh fails', async (room, change) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const burrow = 'burrow-hq';
    const conversationId = room === 'chat' ? 'cnv_chat' : 'cnv_channel';
    const key =
      room === 'chat'
        ? infiniteEndpointKey(api.chats.threads, { params: { burrow } })
        : infiniteEndpointKey(api.channels.threads, { params: { burrow, conversationId } });
    const root = thread('msg_root', { conversationId, text: 'Original' });
    const next = t(3);
    const first = { threads: [root], next };
    const older = { threads: [thread('msg_old', { conversationId })], next: null };
    qc.setQueryData(queryKeys.chats.list({ params: { burrow } }), {
      chats: [summary('cnv_chat', { room: 'chat' })],
    });
    qc.setQueryData(key, { pages: [first], pageParams: [null] });
    let finish!: (page: ChatThreadsResponse) => void;
    const olderRead = new Promise<ChatThreadsResponse>((resolve) => {
      finish = resolve;
    });
    const read = vi
      .fn(async (): Promise<ChatThreadsResponse> => {
        throw new Error('Try again');
      })
      .mockImplementationOnce(() => olderRead);
    const paging = new InfiniteQueryObserver(qc, {
      queryKey: key,
      queryFn: read,
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.next,
      staleTime: Infinity,
    });
    const stop = paging.subscribe(() => {});
    const rows = () => paging.getCurrentResult().data?.pages.map((page) => page.threads);
    const current = change !== 'deleted' ? [{ ...root, text: 'Edited' }] : [];
    try {
      const readEarlier = paging.fetchNextPage();
      if (change !== 'deleted') {
        const before = message(root.rootId, { conversationId, text: root.text });
        const edited = { ...before, text: 'Edited', editedAt: t(4) };
        if (change === 'live edit') applyRealtimeEvent(qc, { type: 'message.updated', message: edited });
        else upsertMessageEverywhere(qc, edited, { before, change: 'edit' });
      } else {
        applyRealtimeEvent(qc, { type: 'message.deleted', conversationId, messageId: root.rootId });
      }
      expect(rows()).toEqual([current]);
      finish(older);
      await readEarlier;
      await expect.poll(() => read.mock.calls.length).toBe(2);
      expect(rows()).toEqual([current, older.threads]);
    } finally {
      finish(older);
      stop();
      qc.clear();
    }
  });

  it('reads the lists again when a message may change what a thread waits for', () => {
    const setup = (row: ChatThread) => {
      const qc = new QueryClient();
      const key = infiniteEndpointKey(api.chats.threads, {
        params: { burrow: 'burrow-hq' },
        query: { room: 'chat' },
      });
      qc.setQueryData<InfiniteData<ChatThreadsResponse>>(key, {
        pages: [{ threads: [row], next: null }],
        pageParams: [undefined],
      });
      const stale = () => qc.getQueryState(key)?.isInvalidated === true;
      const reply = (id: string, o: Record<string, unknown> = {}) =>
        applyRealtimeEvent(qc, {
          type: 'message.created',
          message: message(id, {
            conversationId: 'cnv_chat' as never,
            threadRootId: 'msg_a' as never,
            createdAt: t(9),
            ...o,
          }),
        } as never);
      return { stale, reply };
    };
    // The person answers in a thread that waits for them: it may wait no more.
    const answered = setup(thread('msg_a', { waiting: true, questionOnly: true }));
    answered.reply('msg_answer');
    expect(answered.stale()).toBe(true);
    // The agent asks in a thread that waited for nothing: it waits now.
    const asked = setup(thread('msg_a'));
    asked.reply('msg_question', { authorId: 'prn_dusty', asks: true });
    expect(asked.stale()).toBe(true);
    // A plain reply in a thread that waits for nothing changes nothing there.
    const plain = setup(thread('msg_a'));
    plain.reply('msg_plain');
    expect(plain.stale()).toBe(false);
  });
});
