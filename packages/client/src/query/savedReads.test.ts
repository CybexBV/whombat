/** The saved-read policy web and phone share: what a copy keeps, in what form, and what a copy read back may show. */
import { CancelledError, type DehydratedState, MutationObserver, QueryClient } from '@tanstack/query-core';
import { type AnyEndpoint, api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../http/errors';
import { apiOpName } from '../session/op-names';
import {
  ConnectionLostError,
  DeadlineExceededError,
  NotDeliveredError,
  OutcomeUnknownError,
  SessionClosedError,
} from '../session/types';
import { endpointKey, infiniteEndpointKey } from './keys';
import {
  changesUnconfirmed,
  collectSavedReads,
  etagEndpoint,
  failureRefused,
  restorableSavedReads,
  SAVED_READ_ENDPOINTS,
  SAVED_WIDGET_POINTS,
  type SavedReadPart,
  savedReadEtagKey,
  savedReadKey,
  savedReadPolicy,
  trimSavedReads,
} from './savedReads';

type Entry = DehydratedState['queries'][number];

const ALL = savedReadPolicy(SAVED_READ_ENDPOINTS);
const B = { burrow: 'burrow-hq' };
const key = (id: string, params: object = B, query: object = {}, infinite = false) => [
  'whombat',
  id,
  params,
  query,
  ...(infinite ? ['infinite'] : []),
];
const list = (conversationId: string) => key('messages.list', { ...B, conversationId }, {}, true);
const page = (...messages: object[]) => ({ pages: [{ messages }], pageParams: [undefined] });

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

async function fail(qc: QueryClient, queryKey: unknown[], error: unknown) {
  await qc.fetchQuery({ queryKey, queryFn: () => Promise.reject(error) }).catch(() => {});
}

const ids = (parts: readonly { queryKey: readonly unknown[] }[] | readonly SavedReadPart[]) =>
  parts.map((p) => ('entry' in p ? p.entry.queryKey : p.queryKey)[1]).sort();

const forbidden = () => new ApiError(403, 'forbidden', 'Not yours.', null, 'messages.list');

describe('which reads a platform keeps', () => {
  it('only ever narrows the shared list', () => {
    const policy = savedReadPolicy(['me.get', 'vault.list', 'homeBox', 'settings.ai']);
    expect([...policy.endpoints]).toEqual(['me.get']);
  });

  it('keeps reads asked the way a first screen asks them', () => {
    expect(savedReadKey(ALL, key('chats.threads', B, { room: 'chat', state: 'open' }, true))).not.toBeNull();
    expect(savedReadKey(ALL, key('chats.list', B, { archived: false }))).not.toBeNull();
    // Archived rooms, channels and task chats, settled threads and a server's own threads.
    expect(savedReadKey(ALL, key('chats.list', B, { archived: true }))).toBeNull();
    expect(savedReadKey(ALL, key('channels.list', B, { archived: true }))).toBeNull();
    expect(savedReadKey(ALL, key('chats.threads', B, { room: 'chat', state: 'settled' }))).toBeNull();
    expect(savedReadKey(ALL, key('chats.threads', B, { room: 'chat' }))).toBeNull();
    expect(
      savedReadKey(ALL, key('chats.threads', B, { room: 'chat', state: 'open', subjectKind: 'server' })),
    ).toBeNull();
    expect(
      savedReadKey(ALL, key('chats.threads', B, { room: 'chat', state: 'open', subjectId: 's1' })),
    ).toBeNull();
    // A thread that exists only on this device.
    expect(savedReadKey(ALL, key('messages.thread', { ...B, messageId: 'msg_local-abc' }))).toBeNull();
    // A Home box's reads, and anything not built by `endpointKey`.
    expect(savedReadKey(ALL, ['whombat', 'homeBox', { call: 'overview' }, {}])).toBeNull();
    expect(
      savedReadKey(savedReadPolicy(['homeBox']), ['whombat', 'homeBox', { call: 'overview' }, {}]),
    ).toBeNull();
    expect(savedReadKey(ALL, ['whombat', 'typing', { conversationId: 'c' }])).toBeNull();
  });

  it('tells a refusal from a box that could not be reached', () => {
    expect(failureRefused(forbidden())).toBe(true);
    expect(failureRefused(new ApiError(404, 'not_found', 'Gone.', null, 'conversations.get'))).toBe(true);
    expect(failureRefused(new SessionClosedError('revoked'))).toBe(true);
    expect(failureRefused(new SessionClosedError('not_enrolled'))).toBe(true);
    expect(failureRefused(new Error('something else'))).toBe(true);
    expect(failureRefused(new ApiError(503, 'unavailable', 'Starting.', null, 'home.overview'))).toBe(false);
    expect(failureRefused(new ApiError(429, 'rate_limited', 'Busy.', null, 'home.overview'))).toBe(false);
    expect(failureRefused(new NetworkError('me.get', null))).toBe(false);
    expect(failureRefused(new NotDeliveredError('me.get', 'r1'))).toBe(false);
    expect(failureRefused(new ConnectionLostError('me.get', 'r1'))).toBe(false);
    expect(failureRefused(new DeadlineExceededError('me.get', 'r1'))).toBe(false);
    expect(failureRefused(new OutcomeUnknownError('me.get', 'r1'))).toBe(false);
    expect(failureRefused(new SessionClosedError('lost'))).toBe(false);
    expect(failureRefused(new SessionClosedError('offline'))).toBe(false);
    expect(failureRefused(new CancelledError())).toBe(false);
  });
});

describe('writing a copy', () => {
  it('keeps the box’s answers as a copy keeps them, and leaves the cache as it is', () => {
    const qc = client();
    const threads = {
      pages: [
        {
          threads: [
            { rootId: 'msg_1', title: 'Kept' },
            { rootId: 'msg_local-t', title: 'On its way' },
          ],
          next: 'c1',
        },
        { threads: [{ rootId: 'msg_old' }], next: null },
      ],
      pageParams: [undefined, 'c1'],
    };
    qc.setQueryData(key('chats.threads', B, { room: 'chat', state: 'open' }, true), threads);
    qc.setQueryData(key('chats.list'), {
      chats: [
        { id: 'cv_1', title: 'Open' },
        { id: 'cv_2', title: 'Archived', archivedAt: '2026-12-01T00:00:00Z' },
      ],
    });
    qc.setQueryData(key('channels.list'), {
      channels: [
        { id: 'ch_1', archived: false },
        { id: 'ch_2', archived: true },
      ],
    });
    const points = Array.from({ length: 600 }, (_, i) => ({ t: i }));
    qc.setQueryData(key('home.overview'), { widgets: [{ id: 'w', points }] });
    qc.setQueryData(key('vault.list'), { entries: [{ secret: 'never' }] });
    qc.setQueryData(['whombat', 'homeBox', { call: 'devices' }, {}], { devices: [{ id: 'heat-pump' }] });

    const parts = collectSavedReads(qc, ALL);
    expect(ids(parts)).toEqual(['channels.list', 'chats.list', 'chats.threads', 'home.overview']);
    const json = parts.map((p) => p.json).join();
    for (const left of ['msg_local-t', 'msg_old', 'cv_2', 'ch_2', 'never', 'heat-pump'])
      expect(json).not.toContain(left);
    const overview = parts.find((p) => p.endpointId === 'home.overview')?.entry.state.data as {
      widgets: { points: unknown[] }[];
    };
    expect(overview.widgets[0]?.points).toHaveLength(SAVED_WIDGET_POINTS);
    // The cache keeps everything.
    expect(qc.getQueryData(key('chats.threads', B, { room: 'chat', state: 'open' }, true))).toBe(threads);
    expect(
      qc.getQueryData<{ widgets: { points: unknown[] }[] }>(key('home.overview'))?.widgets[0]?.points,
    ).toBe(points);
  });

  it('leaves out an archived task chat and its messages', () => {
    const qc = client();
    qc.setQueryData(key('conversations.get', { ...B, conversationId: 'cv_task' }), {
      conversation: { id: 'cv_task', chat: { title: 'Old task', archivedAt: '2026-12-01T00:00:00Z' } },
    });
    qc.setQueryData(list('cv_task'), page({ id: 'msg_task' }));
    // Listed as archived by a read that isn't kept itself.
    qc.setQueryData(key('chats.list', B, { archived: true }), {
      chats: [{ id: 'cv_old', archivedAt: '2026-11-01' }],
    });
    qc.setQueryData(list('cv_old'), page({ id: 'msg_old' }));
    qc.setQueryData(list('cv_live'), page({ id: 'msg_live' }));
    const parts = collectSavedReads(qc, ALL);
    expect(parts.map((p) => (p.entry.queryKey[2] as { conversationId: string }).conversationId)).toEqual([
      'cv_live',
    ]);
  });

  it('writes an interrupted refresh as the answer it had, at rest', async () => {
    const qc = client();
    qc.setQueryData(key('agent.get'), { agent: { handle: 'neo' } });
    const query = qc.getQueryCache().find({ queryKey: key('agent.get') });
    query?.setState({
      fetchStatus: 'fetching',
      fetchFailureCount: 1,
      fetchFailureReason: new Error('retrying'),
    });
    const [part] = collectSavedReads(qc, ALL);
    expect(part?.entry.state).toMatchObject({
      status: 'success',
      fetchStatus: 'idle',
      fetchFailureCount: 0,
      fetchFailureReason: null,
      data: { agent: { handle: 'neo' } },
    });
  });

  it('a refresh that failed: keeps the version held when the box couldn’t be reached, none when it refused', async () => {
    const qc = client();
    qc.setQueryData(key('agent.get'), { agent: { handle: 'held' } });
    qc.setQueryData(list('cv_1'), page({ id: 'msg_1' }));
    const previous = new Map(collectSavedReads(qc, ALL).map((p) => [p.hash, p.entry]));
    // Live updates moved on, then a refresh failed: nothing of the failed read is written as it is now.
    qc.setQueryData(key('agent.get'), { agent: { handle: 'unconfirmed' } });
    await fail(qc, key('agent.get'), new NetworkError('agent.get', null));
    await fail(qc, list('cv_1'), forbidden());
    const parts = collectSavedReads(qc, ALL, { previous });
    expect(ids(parts)).toEqual(['agent.get']);
    expect(parts[0]?.entry.state.data).toEqual({ agent: { handle: 'held' } });
    // Without a version held, the read isn't kept.
    expect(collectSavedReads(qc, ALL)).toEqual([]);
    // A cancelled refresh that fell back after a failure counts the same.
    qc.setQueryData(key('me.get'), { id: 'me' });
    const me = qc.getQueryCache().find({ queryKey: key('me.get') });
    me?.setState({ errorUpdatedAt: (me.state.dataUpdatedAt ?? 0) + 10 });
    expect(ids(collectSavedReads(qc, ALL, { previous }))).toEqual(['agent.get']);
  });

  it('too large: the tabs’ reads go first, then the least important conversations; still too large: nothing', () => {
    const part = (endpointId: string, size: number, rank = -1, tab = -1): SavedReadPart => ({
      hash: `${endpointId}${rank}`,
      endpointId,
      entry: {} as Entry,
      json: 'x'.repeat(size - 1),
      rank,
      tab,
    });
    const parts = [
      part('me.get', 10),
      part('chats.threads', 10, -1, 1),
      part('home.overview', 10, -1, 0),
      part('messages.list', 10, 0),
      part('messages.list', 10, 1),
    ];
    expect(trimSavedReads(parts, 50)).toHaveLength(5);
    expect(trimSavedReads(parts, 40)?.map((p) => p.endpointId)).not.toContain('home.overview');
    expect(trimSavedReads(parts, 30)?.map((p) => p.endpointId)).toEqual([
      'me.get',
      'messages.list',
      'messages.list',
    ]);
    expect(trimSavedReads(parts, 20)?.map((p) => p.hash)).toEqual(['me.get-1', 'messages.list0']);
    expect(trimSavedReads(parts, 9)).toBeNull();
  });

  it('knows while a change made here waits for the box', async () => {
    const qc = client();
    let answer: () => void = () => {};
    const answered = new Promise<void>((ok) => (answer = ok));
    const send = new MutationObserver(qc, { mutationFn: () => answered });
    expect(changesUnconfirmed(qc)).toBe(false);
    const done = send.mutate();
    expect(changesUnconfirmed(qc)).toBe(true);
    answer();
    await done;
    expect(changesUnconfirmed(qc)).toBe(false);
  });
});

describe('reading a copy back', () => {
  const entry = (queryKey: unknown[], data: unknown, state: Partial<Entry['state']> = {}): Entry => ({
    queryKey,
    queryHash: JSON.stringify(queryKey),
    dehydratedAt: 1,
    state: {
      data,
      dataUpdateCount: 1,
      dataUpdatedAt: 100,
      error: null,
      errorUpdateCount: 0,
      errorUpdatedAt: 0,
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: null,
      isInvalidated: false,
      status: 'success',
      fetchStatus: 'idle',
      ...state,
    },
  });

  it('shows only what this version keeps, whatever version wrote the copy', () => {
    const phone = savedReadPolicy([
      'me.get',
      'chats.list',
      'messages.list',
      'messages.thread',
      'conversations.get',
    ]);
    const copy: unknown[] = [
      entry(key('me.get'), { id: 'me' }),
      // An earlier phone kept a read whose refresh failed (perhaps refused) as if answered.
      entry(key('chats.list'), { chats: [] }, { errorUpdatedAt: 200, errorUpdateCount: 1 }),
      entry(key('chats.list', B, { archived: true }), {
        chats: [{ id: 'cv_old', archivedAt: '2026-11-01' }],
      }),
      entry(list('cv_old'), page({ id: 'msg_archived' })),
      entry(key('messages.thread', { ...B, messageId: 'msg_local-x' }), { messages: [] }),
      entry(['whombat', 'homeBox', { call: 'overview' }, {}], { rooms: [] }),
      entry(key('vault.list'), { entries: [] }),
      entry(key('hosts.status'), { servers: [] }),
      entry(
        key('conversations.get', { ...B, conversationId: 'cv_p' }),
        { conversation: { id: 'cv_p' } },
        {
          status: 'pending',
        },
      ),
      entry(list('cv_1'), {
        pages: [{ messages: [{ id: 'msg_1' }, { id: 'msg_local-y' }] }, { messages: [{ id: 'msg_0' }] }],
        pageParams: [null, 'msg_1'],
      }),
      { queryKey: 'not a key' },
      null,
    ];
    const kept = restorableSavedReads(phone, copy);
    expect(ids(kept)).toEqual(['me.get', 'messages.list']);
    expect(kept.find((q) => q.queryKey[1] === 'messages.list')?.state.data).toEqual({
      pages: [{ messages: [{ id: 'msg_1' }] }],
      pageParams: [null],
    });
    // The web keeps the servers' states; the phone doesn't.
    expect(ids(restorableSavedReads(ALL, copy))).toContain('hosts.status');
  });
});

describe('ETags', () => {
  const endpoint = (id: string) =>
    Object.values(api as unknown as Record<string, Record<string, AnyEndpoint>>)
      .flatMap((group) => Object.values(group))
      .find((ep) => ep.id === id) as AnyEndpoint;
  // As the session keys them (`secure-requests.ts`): the operation, then the parsed params and query as JSON.
  const sessionKey = (ep: AnyEndpoint, params: object, query: object) =>
    `${apiOpName(ep)}\n${JSON.stringify({ params: ep.params.parse(params), query: ep.query.parse(query) })}`;

  it('names the same entry the session keeps a read’s answer under', () => {
    const me = endpoint('me.get');
    expect(savedReadEtagKey(endpointKey(me))).toBe(sessionKey(me, {}, {}));
    const messages = endpoint('messages.list');
    const params = { burrow: 'burrow-hq', conversationId: 'cnv_1' };
    // An infinite list's first page.
    expect(savedReadEtagKey(infiniteEndpointKey(messages, { params }))).toBe(
      sessionKey(messages, params, { before: undefined }),
    );
    const threads = endpoint('chats.threads');
    const query = { room: 'chat', state: 'open' };
    expect(savedReadEtagKey(infiniteEndpointKey(threads, { params: B, query } as never))).toBe(
      sessionKey(threads, B, { ...query, before: undefined }),
    );
    for (const id of SAVED_READ_ENDPOINTS) expect(etagEndpoint(`${apiOpName(endpoint(id))}\n{}`)).toBe(id);
  });
});
