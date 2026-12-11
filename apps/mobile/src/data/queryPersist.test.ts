/** The last-seen burrow kept between launches (AP-717): what is kept, and for whom. */
import { defaultCrypto } from '@libp2p/noise/crypto';
import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/query-core';
import { ApiError, NetworkError } from '@whombat/client';
import { SAVED_READ_ENDPOINTS } from '@whombat/client/query';
import { describe, expect, it, vi } from 'vitest';
import {
  createQueryPersister,
  KEPT_CONVERSATIONS,
  KEPT_WIDGET_POINTS,
  MAX_AGE_MS,
  MAX_CHARS,
  PERSISTED_ENDPOINTS,
  type PersistedQueries,
  QUERY_CACHE_NAME,
  SAVE_EVERY_MS,
  shouldPersistQuery,
  snapshotJson,
  usableSnapshot,
} from './queryPersist';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from './secureBox';

const key = (id: string, params: object = { burrow: 'burrow-hq' }, query: object = {}) => [
  'whombat',
  id,
  params,
  query,
];

function snapshotQueries(qc: QueryClient, account: string | null, now: number): PersistedQueries | null {
  const json = snapshotJson(qc, account, now);
  return json === null ? null : (JSON.parse(json) as PersistedQueries);
}

function seeded() {
  const qc = new QueryClient();
  qc.setQueryData(key('notifications.inbox'), { sections: [{ items: [{ id: 'nt_1' }] }] });
  qc.setQueryData(key('conversations.bootstrap'), { sidebar: { channels: [] } });
  qc.setQueryData(key('agent.get'), { agent: { handle: 'neo' } });
  qc.setQueryData(key('vault.list'), { entries: [{ id: 've_1', name: 'Stripe' }] });
  qc.setQueryData(key('signins.list'), { signins: [] });
  qc.setQueryData([...key('messages.list', { burrow: 'burrow-hq', conversationId: 'cv_1' }), 'infinite'], {
    pages: [
      { messages: [{ id: 'msg_2' }, { id: 'msg_local-abc', clientId: 'abc' }] },
      { messages: [{ id: 'msg_1' }] },
    ],
    pageParams: [undefined, 'msg_2'],
  });
  return qc;
}

describe('the last-seen burrow (AP-717)', () => {
  it('keeps the inbox, sidebar, the conversations’ newest pages and the agent — nothing from the Vault or sign-ins', () => {
    const snap = snapshotQueries(seeded(), 'org/dev/acc/1', 1000);
    const ids = snap?.state.queries.map((q) => q.queryKey[1]).sort();
    expect(ids).toEqual(['agent.get', 'conversations.bootstrap', 'messages.list', 'notifications.inbox']);
    expect(JSON.stringify(snap)).not.toContain('Stripe');
    // A conversation's newest page only, without messages still on their way.
    const list = snap?.state.queries.find((q) => q.queryKey[1] === 'messages.list');
    // As JSON keeps it: the first page's param (undefined) is null.
    expect(list?.state.data).toEqual({ pages: [{ messages: [{ id: 'msg_2' }] }], pageParams: [null] });
  });

  it('keeps only reads with an answer', () => {
    expect(shouldPersistQuery({ queryKey: key('agent.get'), state: { status: 'error' } } as never)).toBe(
      false,
    );
    expect(shouldPersistQuery({ queryKey: ['other'], state: { status: 'success' } } as never)).toBe(false);
  });

  it('keeps the phone’s own list, never more than the shared one, and nothing of a Home box', () => {
    for (const id of PERSISTED_ENDPOINTS) expect(SAVED_READ_ENDPOINTS.has(id)).toBe(true);
    const qc = seeded();
    qc.setQueryData(key('hosts.status'), { servers: [{ id: 'srv_web' }] });
    qc.setQueryData(key('channels.list'), { channels: [{ id: 'ch_1' }] });
    qc.setQueryData(['whombat', 'homeBox', { call: 'devices' }, {}], { devices: [{ id: 'heat-pump' }] });
    const json = snapshotJson(qc, 'acc', 1) ?? '';
    for (const left of ['srv_web', 'ch_1', 'heat-pump']) expect(json).not.toContain(left);
  });

  it('leaves out archived chats and a thread still on its way', () => {
    const qc = seeded();
    qc.setQueryData(key('chats.list', { burrow: 'burrow-hq' }, { archived: true }), {
      chats: [{ id: 'cv_old', archivedAt: '2026-11-01T00:00:00Z' }],
    });
    qc.setQueryData(key('messages.thread', { burrow: 'burrow-hq', messageId: 'msg_local-abc' }), {
      messages: [{ id: 'msg_local-abc' }],
    });
    const json = snapshotJson(qc, 'acc', 1) ?? '';
    expect(json).not.toContain('cv_old');
    expect(json).not.toContain('msg_local-abc');
  });

  it('a refresh that failed: the copy keeps what it held when the box couldn’t be reached, and drops it when refused', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      qc.setQueryData(key('conversations.bootstrap'), { sidebar: { channels: ['general'] } });
      qc.setQueryData(key('agent.get'), { agent: { handle: 'neo' } });
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc', throttleMs: 5 });
      await persister.flush();
      const stop = persister.start();
      const fail = (k: unknown[], error: unknown) =>
        qc.fetchQuery({ queryKey: k, queryFn: () => Promise.reject(error) }).catch(() => {});
      const bootstrapOf = async () =>
        (await box.load<PersistedQueries>('s', QUERY_CACHE_NAME))?.state.queries.find(
          (q) => q.queryKey[1] === 'conversations.bootstrap',
        );
      // Offline: the copy keeps the bootstrap it held while something else changes.
      await fail(key('conversations.bootstrap'), new NetworkError('conversations.bootstrap', null));
      qc.setQueryData(key('agent.get'), { agent: { handle: 'trinity' } });
      await persister.flush();
      expect((await bootstrapOf())?.state).toMatchObject({
        status: 'success',
        data: { sidebar: { channels: ['general'] } },
      });
      // The box refuses it now (access lost): it leaves the copy soon, with no other change needed.
      await fail(
        key('conversations.bootstrap'),
        new ApiError(403, 'forbidden', 'No.', null, 'conversations.bootstrap'),
      );
      await vi.advanceTimersByTimeAsync(10);
      expect(await bootstrapOf()).toBeUndefined();
      expect(await box.load('s', QUERY_CACHE_NAME)).toMatchObject({
        state: { queries: [{ state: { data: { agent: { handle: 'trinity' } } } }] },
      });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets a refused read even while an unrelated change is waiting for the box', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    const qc = seeded();
    const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc' });
    await persister.flush();
    const stop = persister.start();
    let confirmChange: () => void = () => {};
    const pending = new Promise<void>((ok) => (confirmChange = ok));
    const done = new MutationObserver(qc, { mutationFn: () => pending }).mutate();
    const fail = (error: unknown) =>
      qc.fetchQuery({ queryKey: key('agent.get'), queryFn: () => Promise.reject(error) }).catch(() => {});
    try {
      await fail(new ApiError(403, 'forbidden', 'No.', null, 'agent.get'));
      await persister.flush();
      expect(await box.load('s', QUERY_CACHE_NAME)).toBeNull();
      await fail(new NetworkError('agent.get', null));
      confirmChange();
      await done;
      await persister.flush();
      const saved = await box.load<PersistedQueries>('s', QUERY_CACHE_NAME);
      expect(saved?.state.queries.map((q) => q.queryKey[1])).toContain('notifications.inbox');
      expect(saved?.state.queries.map((q) => q.queryKey[1])).not.toContain('agent.get');
    } finally {
      confirmChange();
      await done;
      stop();
    }
  });

  it('waits for a change made here to be answered before it saves', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const saves = vi.spyOn(box, 'saveJson');
      const qc = new QueryClient();
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc', throttleMs: 5 });
      const stop = persister.start();
      let answer: () => void = () => {};
      const answered = new Promise<void>((ok) => (answer = ok));
      const done = new MutationObserver(qc, { mutationFn: () => answered }).mutate();
      // The pin shows at once, before the box said yes.
      qc.setQueryData(key('agent.get'), { agent: { handle: 'pinned, unconfirmed' } });
      await vi.advanceTimersByTimeAsync(30);
      await persister.flush();
      expect(saves).not.toHaveBeenCalled();
      qc.setQueryData(key('agent.get'), { agent: { handle: 'confirmed' } });
      answer();
      await done;
      await vi.advanceTimersByTimeAsync(30);
      expect(saves).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(await box.load('s', QUERY_CACHE_NAME))).toContain('confirmed');
      expect(JSON.stringify(await box.load('s', QUERY_CACHE_NAME))).not.toContain('unconfirmed');
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discards a saved copy in an old language and restores after it has been replaced', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    const scope = 'managed:org/dev';
    const qc = seeded();
    const persister = createQueryPersister({ qc, box, scope, account: () => 'account' });
    await persister.restore();
    await persister.flush();

    const otherLanguage = new QueryClient();
    const restoreDutch = createQueryPersister({
      qc: otherLanguage,
      box,
      scope,
      account: () => 'account',
      initialLocale: Promise.resolve('nl-NL'),
    });
    expect(await restoreDutch.restore()).toBeNull();
    expect(otherLanguage.getQueryCache().getAll()).toHaveLength(0);

    persister.setLocale('nl-NL');
    qc.removeQueries({ queryKey: key('notifications.inbox') });
    qc.setQueryData(key('home.overview'), { text: 'Alles in orde' });
    await persister.flush();
    expect(await restoreDutch.restore()).toBe('account');
    expect(otherLanguage.getQueryData(key('notifications.inbox'))).toBeUndefined();
    expect(otherLanguage.getQueryData(key('home.overview'))).toEqual({ text: 'Alles in orde' });
  });

  it('shows no copy older than a week, or of another format', () => {
    const snap = snapshotQueries(seeded(), 'acc', 0);
    expect(usableSnapshot(snap, MAX_AGE_MS - 1)).toBe(snap);
    expect(usableSnapshot(snap, MAX_AGE_MS)).toBeNull();
    expect(usableSnapshot({ ...(snap as NonNullable<typeof snap>), v: 2 as 1 }, 1)).toBeNull();
  });

  it('saves only once the session said whose data it is, and restores it on the next launch', async () => {
    const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
    const box = createSecureBox(deps);
    let account: string | null = null;
    const qc = seeded();
    const persister = createQueryPersister({ qc, box, scope: 'managed:org/dev', account: () => account });
    await persister.flush();
    expect(deps.stored.size).toBe(0);
    account = 'org/dev/acc_1/3';
    await persister.flush();
    expect(deps.stored.size).toBe(1);

    const next = new QueryClient();
    const again = createQueryPersister({ qc: next, box, scope: 'managed:org/dev', account: () => null });
    expect(await again.restore()).toBe('org/dev/acc_1/3');
    expect(next.getQueryData(key('agent.get'))).toEqual({ agent: { handle: 'neo' } });
    expect(next.getQueryData(key('vault.list'))).toBeUndefined();
    // Another Whombat on this phone has none.
    const other = createQueryPersister({
      qc: new QueryClient(),
      box,
      scope: 'managed:org/dev_2',
      account: () => null,
    });
    expect(await other.restore()).toBeNull();
    expect(await box.load('managed:org/dev', QUERY_CACHE_NAME)).not.toBeNull();
  });

  it('saves after a change, at most once per interval, and not after stop', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const qc = new QueryClient();
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc', throttleMs: 5 });
      const stop = persister.start();
      qc.setQueryData(key('agent.get'), { agent: null });
      qc.setQueryData(key('vault.list'), { entries: [] });
      await vi.advanceTimersByTimeAsync(30);
      expect(await box.load('s', QUERY_CACHE_NAME)).toMatchObject({ account: 'acc' });
      stop();
      await box.wipe();
      qc.setQueryData(key('agent.get'), { agent: { handle: 'x' } });
      await vi.advanceTimersByTimeAsync(30);
      expect(await box.load('s', QUERY_CACHE_NAME)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves realtime’s changes at most once a minute; going to the background saves at once (AP-928)', async () => {
    vi.useFakeTimers();
    try {
      const deps = memoryBoxDeps(defaultCrypto as unknown as BoxCrypto);
      const box = createSecureBox(deps);
      const saves = vi.spyOn(box, 'saveJson');
      const qc = new QueryClient();
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc' });
      const stop = persister.start();
      for (let i = 0; i < 20; i++) {
        qc.setQueryData(key('agent.get'), { agent: { handle: `a${i}` } });
        await vi.advanceTimersByTimeAsync(2000);
      }
      expect(saves).toHaveBeenCalledTimes(0);
      await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS - 40_000);
      expect(saves).toHaveBeenCalledTimes(1);
      qc.setQueryData(key('agent.get'), { agent: { handle: 'last' } });
      await persister.flush();
      expect(saves).toHaveBeenCalledTimes(2);
      expect(await box.load('s', QUERY_CACHE_NAME)).toMatchObject({
        state: { queries: [{ state: { data: { agent: { handle: 'last' } } } }] },
      });
      // The flush took the pending save's place.
      await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
      expect(saves).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the cached data as it is while it makes the copy', () => {
    const qc = seeded();
    const before = qc.getQueryData(key('agent.get'));
    snapshotJson(qc, 'acc', 1);
    expect(qc.getQueryData(key('agent.get'))).toBe(before);
    const list = qc.getQueryData<{ pages: { messages: { id: string }[] }[] }>([
      ...key('messages.list', { burrow: 'burrow-hq', conversationId: 'cv_1' }),
      'infinite',
    ]);
    expect(list?.pages[0]?.messages.map((m) => m.id)).toEqual(['msg_2', 'msg_local-abc']);
  });

  it('too large: the least important conversations go first; still too large: not kept', () => {
    const qc = seeded();
    const conversation = { burrow: 'burrow-hq', conversationId: 'cv_2' };
    qc.setQueryData([...key('messages.list', conversation), 'infinite'], {
      pages: [{ messages: [{ id: 'msg_big', text: 'x'.repeat(MAX_CHARS) }] }],
      pageParams: [undefined],
    });
    // cv_1 is on screen, so the large cv_2 is the one left out.
    const shown = new QueryObserver(qc, {
      queryKey: [...key('messages.list', { burrow: 'burrow-hq', conversationId: 'cv_1' }), 'infinite'],
      enabled: false,
    }).subscribe(() => {});
    const lean = snapshotQueries(qc, 'acc', 1);
    shown();
    expect(conversationsOf(lean)).toEqual(['cv_1']);
    qc.setQueryData(key('agent.get'), { agent: { handle: 'x'.repeat(MAX_CHARS) } });
    expect(snapshotJson(qc, 'acc', 1)).toBeNull();
  });

  it('keeps what today’s tabs open with: Chat’s threads, what is new, the rooms and the Overview', () => {
    const qc = new QueryClient();
    const chat = { room: 'chat', state: 'open', conversationId: 'cv_chat' };
    qc.setQueryData([...key('chats.threads', { burrow: 'burrow-hq' }, chat), 'infinite'], {
      pages: [
        { threads: [{ rootId: 'msg_new' }], next: 'c1' },
        { threads: [{ rootId: 'msg_old' }], next: null },
      ],
      pageParams: [undefined, 'c1'],
    });
    // The settled threads, and a server's own: read on pages opened on the way, not what a tab opens with.
    qc.setQueryData(
      [...key('chats.threads', { burrow: 'burrow-hq' }, { ...chat, state: 'settled' }), 'infinite'],
      { pages: [{ threads: [{ rootId: 'msg_settled' }], next: null }], pageParams: [undefined] },
    );
    qc.setQueryData(
      [
        ...key(
          'chats.threads',
          { burrow: 'burrow-hq' },
          { room: 'chat', subjectKind: 'server', subjectId: 's1' },
        ),
        'infinite',
      ],
      { pages: [{ threads: [{ rootId: 'msg_server' }], next: null }], pageParams: [undefined] },
    );
    qc.setQueryData(key('chats.unread', { burrow: 'burrow-hq' }, { room: 'chat' }), {
      conversationId: 'cv_chat',
      threads: [{ rootId: 'msg_new', unread: 2 }],
    });
    qc.setQueryData(key('chats.list'), { chats: [{ id: 'cv_chat', unread: 2 }] });
    qc.setQueryData(key('home.overview'), { needsYou: [{ id: 'ny_1' }], widgets: [] });
    const snap = snapshotQueries(qc, 'acc', 1);
    const ids = snap?.state.queries.map((q) => q.queryKey[1]).sort();
    expect(ids).toEqual(['chats.list', 'chats.threads', 'chats.unread', 'home.overview']);
    const threads = snap?.state.queries.find((q) => q.queryKey[1] === 'chats.threads');
    // The newest page only.
    expect(JSON.stringify(threads?.state.data)).toContain('msg_new');
    expect(JSON.stringify(threads?.state.data)).not.toContain('msg_old');
    expect(JSON.stringify(snap)).not.toContain('msg_settled');
    expect(JSON.stringify(snap)).not.toContain('msg_server');
  });

  it('keeps a pinned widget’s whole day with fewer readings, and leaves the cache as it is', () => {
    const qc = new QueryClient();
    const points = Array.from({ length: 1440 }, (_, i) => ({ t: `p${i}`, values: { cpu: i } }));
    const overview = {
      widgets: [
        { id: 'wg_1', points },
        { id: 'wg_2', points: points.slice(0, 3) },
      ],
    };
    qc.setQueryData(key('home.overview'), overview);
    const snap = snapshotQueries(qc, 'acc', 1);
    const kept = snap?.state.queries[0]?.state.data as typeof overview;
    expect(kept.widgets[0]?.points).toHaveLength(KEPT_WIDGET_POINTS);
    expect(kept.widgets[0]?.points[0]?.t).toBe('p0');
    expect(kept.widgets[0]?.points.at(-1)?.t).toBe('p1439');
    expect(kept.widgets[1]?.points).toHaveLength(3);
    expect(qc.getQueryData<typeof overview>(key('home.overview'))?.widgets[0]?.points).toHaveLength(1440);
  });

  it('near the limit, the tabs’ reads never push out the conversations: the Overview goes, then the threads', () => {
    const tabThreads = (text: string) =>
      [
        [...key('chats.threads', { burrow: 'burrow-hq' }, { room: 'chat', state: 'open' }), 'infinite'],
        { pages: [{ threads: [{ rootId: 'msg_t', text }], next: null }], pageParams: [undefined] },
      ] as const;
    const qc = seeded();
    // The conversations and the older reads fill the copy to about 3,500 characters below the limit.
    qc.setQueryData([...key('messages.list', { burrow: 'burrow-hq', conversationId: 'cv_2' }), 'infinite'], {
      pages: [{ messages: [{ id: 'msg_big', text: 'x'.repeat(MAX_CHARS - 6000) }] }],
      pageParams: [undefined],
    });
    expect(snapshotJson(qc, 'acc', 1)?.length).toBeLessThan(MAX_CHARS - 3000);
    qc.setQueryData(key('home.overview'), { needsYou: [{ id: 'o'.repeat(4000) }], widgets: [] });
    qc.setQueryData(key('chats.unread', { burrow: 'burrow-hq' }, { room: 'chat' }), { threads: [] });
    qc.setQueryData(...tabThreads('t'.repeat(4000)));
    const both = snapshotQueries(qc, 'acc', 1);
    const ids = (snap: PersistedQueries | null) => snap?.state.queries.map((q) => q.queryKey[1]) ?? [];
    expect(ids(both)).not.toContain('home.overview');
    expect(ids(both)).not.toContain('chats.threads');
    expect(ids(both)).toContain('chats.unread');
    expect(conversationsOf(both)).toEqual(['cv_1', 'cv_2']);
    // With room for the threads once the Overview is out, they stay.
    qc.setQueryData(...tabThreads('short'));
    const one = snapshotQueries(qc, 'acc', 1);
    expect(ids(one)).not.toContain('home.overview');
    expect(ids(one)).toContain('chats.threads');
    expect(conversationsOf(one)).toEqual(['cv_1', 'cv_2']);
  });

  it('saves for what it keeps only: not a server’s own threads, not the Overview alone (AP-928)', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const saves = vi.spyOn(box, 'saveJson');
      const qc = new QueryClient();
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc' });
      const stop = persister.start();
      for (let i = 0; i < 3; i++) {
        qc.setQueryData(
          [
            ...key(
              'chats.threads',
              { burrow: 'b' },
              { room: 'chat', state: 'open', subjectKind: 'server', subjectId: 's1' },
            ),
            'infinite',
          ],
          { pages: [{ threads: [{ rootId: `msg_${i}` }], next: null }], pageParams: [undefined] },
        );
        qc.setQueryData(key('home.overview'), { generatedAt: `t${i}`, widgets: [] });
        await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
      }
      expect(saves).toHaveBeenCalledTimes(0);
      // The next other change takes the Overview with it.
      qc.setQueryData(key('agent.get'), { agent: null });
      await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
      expect(saves).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(await box.load('s', QUERY_CACHE_NAME))).toContain('t2');
      // Going to the background saves the Overview alone too.
      qc.setQueryData(key('home.overview'), { generatedAt: 't9', widgets: [] });
      await persister.flush();
      expect(saves).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the conversations on screen and the most recent ones, not every one in the cache', () => {
    vi.useFakeTimers();
    try {
      const qc = new QueryClient();
      const total = KEPT_CONVERSATIONS + 3;
      for (let i = 0; i < total; i++) {
        vi.setSystemTime(1000 + i);
        qc.setQueryData([...key('messages.list', { burrow: 'b', conversationId: `cv_${i}` }), 'infinite'], {
          pages: [{ messages: [] }],
          pageParams: [undefined],
        });
      }
      // The oldest one is on screen.
      const off = new QueryObserver(qc, {
        queryKey: [...key('messages.list', { burrow: 'b', conversationId: 'cv_0' }), 'infinite'],
        enabled: false,
      }).subscribe(() => {});
      const kept = conversationsOf(snapshotQueries(qc, 'acc', 1));
      off();
      expect(kept).toHaveLength(KEPT_CONVERSATIONS);
      expect(kept).toContain('cv_0');
      expect(kept).toContain(`cv_${total - 1}`);
      expect(kept).not.toContain('cv_1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a save when nothing kept changed, also after a restore', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    const qc = seeded();
    const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc', throttleMs: 5 });
    const saves = vi.spyOn(box, 'saveJson');
    await persister.flush();
    await persister.flush();
    expect(saves).toHaveBeenCalledTimes(1);
    const stop = persister.start();
    // The same answer again (as a refetch that changed nothing brings it): the same data, no save.
    qc.setQueryData(key('agent.get'), (d: unknown) => d);
    await persister.flush();
    expect(saves).toHaveBeenCalledTimes(1);
    qc.setQueryData(key('agent.get'), { agent: { handle: 'trinity' } });
    await persister.flush();
    expect(saves).toHaveBeenCalledTimes(2);
    stop();

    const next = new QueryClient();
    const again = createQueryPersister({ qc: next, box, scope: 's', account: () => 'acc' });
    const nextSaves = vi.spyOn(box, 'saveJson');
    nextSaves.mockClear();
    expect(await again.restore()).toBe('acc');
    await again.flush();
    expect(nextSaves).not.toHaveBeenCalled();
  });
});

describe('a copy that can’t be kept or comes late', () => {
  it('too large to keep: the one on the phone goes, rather than opening every start', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    const qc = seeded();
    const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc', throttleMs: 1 });
    await persister.flush();
    expect(await box.load('s', QUERY_CACHE_NAME)).not.toBeNull();
    const stop = persister.start();
    qc.setQueryData(key('agent.get'), { agent: { handle: 'x'.repeat(MAX_CHARS) } });
    await persister.flush();
    stop();
    expect(await box.load('s', QUERY_CACHE_NAME)).toBeNull();
  });

  it('read back after the first screen: a read answered or failed meanwhile keeps that', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    const old = seeded();
    await createQueryPersister({ qc: old, box, scope: 's', account: () => 'acc' }).flush();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The bootstrap failed, the agent was answered, the inbox is still on its way.
    await qc
      .fetchQuery({
        queryKey: key('conversations.bootstrap'),
        queryFn: () => Promise.reject(new ApiError(403, 'forbidden', 'No.', null, 'conversations.bootstrap')),
      })
      .catch(() => {});
    qc.setQueryData(key('agent.get'), { agent: { handle: 'fresh' } });
    let answer: (v: unknown) => void = () => {};
    const inbox = qc.fetchQuery({
      queryKey: key('notifications.inbox'),
      queryFn: () => new Promise((ok) => (answer = ok)),
    });
    expect(await createQueryPersister({ qc, box, scope: 's', account: () => null }).restore()).toBe('acc');
    expect(qc.getQueryState(key('conversations.bootstrap'))?.status).toBe('error');
    await vi.waitFor(async () => expect(await box.load('s', QUERY_CACHE_NAME)).toBeNull());
    expect(qc.getQueryData(key('agent.get'))).toEqual({ agent: { handle: 'fresh' } });
    expect(qc.getQueryData(key('notifications.inbox'))).toEqual({ sections: [{ items: [{ id: 'nt_1' }] }] });
    answer({ sections: [] });
    await inbox;
    expect(qc.getQueryData(key('notifications.inbox'))).toEqual({ sections: [] });
  });
});

describe('a copy read back', () => {
  it('from an earlier version: what this one leaves out stays unread and leaves the phone with the next save', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const entry = (queryKey: unknown[], data: unknown, state: object = {}) => ({
        queryKey,
        queryHash: JSON.stringify(queryKey),
        state: {
          data,
          dataUpdatedAt: 100,
          errorUpdatedAt: 0,
          status: 'success',
          fetchStatus: 'idle',
          ...state,
        },
      });
      await box.saveJson(
        's',
        QUERY_CACHE_NAME,
        JSON.stringify({
          v: 1,
          savedAt: 1,
          account: 'acc',
          state: {
            mutations: [],
            queries: [
              entry(key('agent.get'), { agent: { handle: 'neo' } }),
              // Saved as an answer after its refresh failed, perhaps refused.
              entry(key('conversations.bootstrap'), { sidebar: 'refused' }, { errorUpdatedAt: 200 }),
              entry(key('chats.list', { burrow: 'burrow-hq' }, { archived: true }), { chats: ['archived'] }),
              entry(key('messages.thread', { burrow: 'burrow-hq', messageId: 'msg_local-x' }), {
                messages: ['unsent'],
              }),
              entry(['whombat', 'homeBox', { call: 'overview' }, {}], { rooms: ['home-box'] }),
            ],
          },
        }),
      );
      const qc = new QueryClient();
      const log: string[] = [];
      const persister = createQueryPersister({
        qc,
        box,
        scope: 's',
        account: () => 'acc',
        throttleMs: 5,
        log: (t) => log.push(t),
        now: () => 1000,
      });
      expect(await persister.restore()).toBe('acc');
      expect(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.queryKey[1]),
      ).toEqual(['agent.get']);
      expect(log.at(-1)).toContain('4 left out');
      const stop = persister.start();
      await vi.advanceTimersByTimeAsync(10);
      const json = JSON.stringify(await box.load('s', QUERY_CACHE_NAME));
      expect(json).toContain('neo');
      for (const left of ['refused', 'archived', 'unsent', 'home-box']) expect(json).not.toContain(left);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is owed a read however recently it was read before it was saved', async () => {
    const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
    // Saved a moment after it was read (live updates kept changing it): still the phone's copy, not an answer.
    await createQueryPersister({ qc: seeded(), box, scope: 's', account: () => 'acc' }).flush();
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 60 * 60_000 } } });
    await createQueryPersister({ qc, box, scope: 's', account: () => null }).restore();
    const state = qc.getQueryState(key('notifications.inbox'));
    expect(state?.data).toEqual({ sections: [{ items: [{ id: 'nt_1' }] }] });
    expect(state?.isInvalidated).toBe(true);
    // A screen that shows it asks for it as it opens, even inside the stale time.
    const queryFn = vi.fn(() => Promise.resolve({ sections: [] }));
    const off = new QueryObserver(qc, { queryKey: key('notifications.inbox'), queryFn }).subscribe(() => {});
    await vi.waitFor(() => expect(qc.getQueryData(key('notifications.inbox'))).toEqual({ sections: [] }));
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(qc.getQueryState(key('notifications.inbox'))?.isInvalidated).toBe(false);
    off();
  });
});

describe('opening a conversation the copy left out', () => {
  it('makes the copy out of date', async () => {
    vi.useFakeTimers();
    try {
      const box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
      const qc = new QueryClient();
      const listKey = (i: number) => [
        ...key('messages.list', { burrow: 'b', conversationId: `cv_${i}` }),
        'infinite',
      ];
      for (let i = 0; i <= KEPT_CONVERSATIONS; i++) {
        vi.setSystemTime(1000 + i);
        qc.setQueryData(listKey(i), { pages: [{ messages: [] }], pageParams: [undefined] });
      }
      const persister = createQueryPersister({ qc, box, scope: 's', account: () => 'acc' });
      const stop = persister.start();
      await persister.flush();
      const saves = vi.spyOn(box, 'saveJson');
      // The newest is kept already: opening it changes nothing; the oldest was left out.
      const a = new QueryObserver(qc, { queryKey: listKey(KEPT_CONVERSATIONS), enabled: false }).subscribe(
        () => {},
      );
      await persister.flush();
      expect(saves).not.toHaveBeenCalled();
      const b = new QueryObserver(qc, { queryKey: listKey(0), enabled: false }).subscribe(() => {});
      await persister.flush();
      expect(saves).toHaveBeenCalledTimes(1);
      expect(conversationsOf(await box.load<PersistedQueries>('s', QUERY_CACHE_NAME))).toContain('cv_0');
      a();
      b();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

function conversationsOf(snap: PersistedQueries | null): string[] {
  return (snap?.state.queries ?? [])
    .filter((q) => q.queryKey[1] === 'messages.list')
    .map((q) => String((q.queryKey[2] as { conversationId: string }).conversationId))
    .sort();
}
