/** Helpers for reading and patching Whombat entries in a TanStack `QueryClient`. */
import {
  focusManager,
  type InfiniteData,
  isCancelledError,
  matchQuery,
  notifyManager,
  type Query,
  type QueryCache,
  type QueryCacheNotifyEvent,
  type QueryClient,
  type QueryKey,
} from '@tanstack/query-core';
import type { Bootstrap, MeResponse, Message, MessagePage, Principal } from '@whombat/core';
import { endpointScope, type ParsedKey, parseKey, QUERY_ROOT } from './keys';

const endpointIndexes = new WeakMap<QueryCache, Map<string, Set<Query>>>();
const cacheUpdateListeners = new WeakMap<QueryCache, Set<(event: QueryCacheNotifyEvent) => void>>();

/** Keep endpoint lookups proportional to their entries, rather than every screen visited in this session. */
function endpointIndex(cache: QueryCache): Map<string, Set<Query>> {
  let index = endpointIndexes.get(cache);
  if (index) return index;
  index = new Map();
  const entries = index;
  const update = (query: Query, added: boolean) => {
    const [root, id] = query.queryKey;
    if (root !== QUERY_ROOT || typeof id !== 'string') return;
    const queries = entries.get(id);
    if (added) {
      // An earlier subscriber may have removed this query during the same notification.
      if (cache.get(query.queryHash) !== query) return;
      if (queries) queries.add(query);
      else entries.set(id, new Set([query]));
    } else if (queries) {
      queries.delete(query);
      if (!queries.size) entries.delete(id);
    }
  };
  for (const query of cache.getAll()) update(query, true);
  cache.subscribe((event) => {
    if (event.type === 'added' || event.type === 'removed') {
      update(event.query, event.type === 'added');
    }
    if (event.type === 'added' || event.type === 'updated') {
      const listeners = cacheUpdateListeners.get(cache);
      if (listeners) {
        for (const listener of listeners) listener(event);
      }
    }
  });
  endpointIndexes.set(cache, index);
  return index;
}

/**
 * Registers a listener for updated queries by using the endpoint index's single
 * cache subscription so extra cache subscribers are never added per consumer.
 */
export function onQueryCacheUpdated(
  qc: QueryClient,
  listener: (event: QueryCacheNotifyEvent) => void,
  { includeAdded = false }: { includeAdded?: boolean } = {},
): () => void {
  const cache = qc.getQueryCache();
  endpointIndex(cache);
  let set = cacheUpdateListeners.get(cache);
  if (!set) {
    set = new Set();
    cacheUpdateListeners.set(cache, set);
  }
  const notify = (event: QueryCacheNotifyEvent) => {
    if (includeAdded || event.type === 'updated') listener(event);
  };
  set.add(notify);
  return () => {
    set.delete(notify);
  };
}

/**
 * Apply `fn` to the data of every cached call of an endpoint. `fn` returns the data unchanged to skip;
 * queries without data are left alone.
 */
export function patchEndpoint<T>(
  qc: QueryClient,
  endpointId: string,
  fn: (data: T, key: ParsedKey, query: Query) => T,
  params?: Record<string, unknown>,
): void {
  for (const query of endpointQueries(qc, endpointId, params)) {
    const data = query.state.data as T | undefined;
    const key = parseKey(query.queryKey);
    if (data === undefined || !key) continue;
    const next = fn(data, key, query);
    if (next !== data) patchQueryData(qc, query, next);
  }
}

/** Patch a live read, and catch up if an older answer was already on its way. */
export function patchLiveEndpoint<T>(
  qc: QueryClient,
  endpointId: string,
  fn: (data: T, key: ParsedKey, query: Query) => T,
  params?: Record<string, unknown>,
): void {
  if (params)
    invalidateAfterFetch(
      qc,
      endpointQueries(qc, endpointId, params).filter(
        (query) => query.state.data === undefined && query.state.fetchStatus !== 'idle',
      ),
    );
  patchEndpoint<T>(
    qc,
    endpointId,
    (data, key, query) => {
      const next = fn(data, key, query);
      if (next !== data && query.state.fetchStatus !== 'idle') invalidateAfterFetch(qc, [query]);
      return next;
    },
    params,
  );
}

const refreshBatches = new WeakMap<QueryClient, Set<Query>>();
const pendingRefreshes = new WeakMap<Query, Promise<unknown>>();
const hiddenDeferred = new WeakMap<QueryClient, Set<Query>>();
const deferredClients = new Set<WeakRef<QueryClient>>();
const deferredClientRefs = new WeakMap<QueryClient, WeakRef<QueryClient>>();
let visibilityListening = false;
let focusUnsubscribe: (() => void) | null = null;

/** True while a browser tab is hidden or the app is out of focus; refetches wait until it returns. */
export function isDocumentHidden(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
  return !focusManager.isFocused();
}

function flushDeferredOnVisible(): void {
  if (isDocumentHidden()) return;
  for (const ref of [...deferredClients]) {
    deferredClients.delete(ref);
    const qc = ref.deref();
    if (!qc) continue;
    deferredClientRefs.delete(qc);
    const pending = hiddenDeferred.get(qc);
    hiddenDeferred.delete(qc);
    if (!pending?.size) continue;
    const cache = qc.getQueryCache();
    const toRefresh = [...pending].filter((q) => cache.get(q.queryHash) === q && q.state.isInvalidated);
    if (toRefresh.length) invalidateAfterFetch(qc, toRefresh);
  }
  if (deferredClients.size === 0) {
    if (visibilityListening && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', flushDeferredOnVisible);
      visibilityListening = false;
    }
    if (focusUnsubscribe) {
      focusUnsubscribe();
      focusUnsubscribe = null;
    }
  }
}

function deferUntilVisible(qc: QueryClient, queries: Iterable<Query>): void {
  let set = hiddenDeferred.get(qc);
  if (!set) {
    set = new Set();
    hiddenDeferred.set(qc, set);
  }
  for (const q of queries) set.add(q);
  let ref = deferredClientRefs.get(qc);
  if (!ref) {
    ref = new WeakRef(qc);
    deferredClientRefs.set(qc, ref);
  }
  deferredClients.add(ref);
  if (!visibilityListening && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', flushDeferredOnVisible);
    visibilityListening = true;
  }
  if (!focusUnsubscribe) {
    focusUnsubscribe = focusManager.subscribe(() => flushDeferredOnVisible());
  }
}

type ReadPatch = (response: unknown, current: unknown) => unknown;
interface PendingRead {
  request: Promise<unknown>;
  current: unknown;
  patches: Map<string | symbol, ReadPatch>;
}
const pendingReads = new WeakMap<Query, PendingRead>();
const preservingReads = new WeakSet<QueryClient>();

/** Keep a write visible if a read that was already on its way answers with older data. */
export function preserveDuringRead(
  qc: QueryClient,
  query: Query,
  key: string | symbol,
  patch: ReadPatch,
): void {
  const request = query.promise;
  if (!request || query.state.fetchStatus === 'idle') return;
  let reading = pendingReads.get(query);
  if (!reading || reading.request !== request) {
    reading = { request, current: query.state.data, patches: new Map() };
    pendingReads.set(query, reading);
  }
  reading.patches.set(key, patch);
  if (preservingReads.has(qc)) return;
  preservingReads.add(qc);
  onQueryCacheUpdated(qc, (event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    const reading = pendingReads.get(query);
    if (!reading) return;
    if (action.type === 'success' && !action.manual) {
      // An infinite read can reuse an earlier page without running its query function again.
      const current = query.state.data;
      const reconciled = preserveReadResponse(query, current);
      pendingReads.delete(query);
      if (reconciled !== current) patchQueryData(qc, query, reconciled);
    } else if (action.type === 'error') pendingReads.delete(query);
    else reading.current = query.state.data;
  });
}

export function preserveReadResponse<T>(query: Query | undefined, response: T): T {
  if (!query) return response;
  const reading = pendingReads.get(query);
  if (!reading || reading.request !== query.promise) return response;
  let value: unknown = response;
  for (const patch of reading.patches.values()) value = patch(value, reading.current);
  return value as T;
}

/** Batch refreshes from the same event, and let reads already on their way finish first. */
export function invalidateAfterFetch(qc: QueryClient, queries: readonly Query[]): void {
  if (!queries.length) return;
  let batch = refreshBatches.get(qc);
  if (!batch) {
    batch = new Set();
    refreshBatches.set(qc, batch);
    queueMicrotask(() => refreshInvalidated(qc));
  }
  for (const query of queries) {
    batch.add(query);
    query.invalidate();
  }
}

function refreshInvalidated(qc: QueryClient): void {
  const batch = refreshBatches.get(qc);
  refreshBatches.delete(qc);
  if (!batch) return;
  const cache = qc.getQueryCache();
  const ready = new Set<Query>();
  for (const query of batch) {
    if (cache.get(query.queryHash) !== query) continue;
    const pending = query.promise;
    if (!pending || query.state.fetchStatus === 'idle') {
      pendingRefreshes.delete(query);
      ready.add(query);
      continue;
    }
    if (pendingRefreshes.get(query) === pending) continue;
    pendingRefreshes.set(query, pending);
    const refresh = () => {
      if (pendingRefreshes.get(query) !== pending) return;
      pendingRefreshes.delete(query);
      // Pagination may replace the fetch we waited on. The new fetch can still leave an older page stale.
      if (cache.get(query.queryHash) === query) invalidateAfterFetch(qc, [query]);
    };
    void pending.then(refresh, refresh);
  }
  if (!ready.size) return;
  if (isDocumentHidden()) {
    deferUntilVisible(qc, ready);
    void qc.invalidateQueries(
      { predicate: (query) => ready.has(query), refetchType: 'none' },
      { cancelRefetch: false },
    );
    return;
  }
  void qc.invalidateQueries({ predicate: (query) => ready.has(query) }, { cancelRefetch: false });
  for (const query of ready) {
    const reading = query.promise;
    if (!reading || query.state.fetchStatus === 'idle') continue;
    void reading.catch((error: unknown) => {
      // Loading an older page can replace the follow-up itself. Read again after the page lands.
      if (isCancelledError(error) && query.promise !== reading && cache.get(query.queryHash) === query)
        invalidateAfterFetch(qc, [query]);
    });
  }
}

/**
 * Change what a cached read shows (a live update, a change made here) without counting it as read again.
 * `setQueryData` alone stamps the read as answered now, clears a failure and an invalidation: a list read days ago
 * that one live event touched then looked just read, and nothing asked for it again — not the read after a quiet
 * while, not the retry of a failed read, not the catch-up of a screen coming back into view. So the patch keeps
 * when the read was answered, its failure and its invalidation. A query without data gets it as before.
 */
export function patchQueryData(qc: QueryClient, query: Query, data: unknown): void {
  const { dataUpdatedAt, status, error, isInvalidated } = query.state;
  if (query.state.data === undefined) {
    qc.setQueryData(query.queryKey, data);
    return;
  }
  notifyManager.batch(() => {
    // Through `setQueryData` still: an answer on its way that is cancelled falls back to this data, not to before it.
    // It falls back to it as a success, though (query-core keeps that state privately): a failure or an invalidation
    // is lost then, and the read's old `dataUpdatedAt` is what still has it asked again on the next mount.
    qc.setQueryData(query.queryKey, data, { updatedAt: dataUpdatedAt });
    if (status !== 'success' || isInvalidated) query.setState({ status, error, isInvalidated });
  });
}

/** `patchQueryData` by key: a query no longer cached gets the data as `setQueryData` gives it. */
export function putQueryData(qc: QueryClient, queryKey: QueryKey, data: unknown): void {
  const query = qc.getQueryCache().find({ queryKey, exact: true });
  if (query) patchQueryData(qc, query, data);
  else qc.setQueryData(queryKey, data);
}

/**
 * Ask again every read on screen that is owed one and isn't being asked now: one that failed, or one marked to be read
 * again (a copy kept on the device, a change the live updates couldn't follow). For when the connection opens: those
 * would otherwise wait for their next retry, or for the person to leave and come back.
 */
export function refetchOwedReads(qc: QueryClient): Promise<void> {
  return qc
    .refetchQueries(
      {
        type: 'active',
        predicate: (q) =>
          q.state.fetchStatus === 'idle' && (q.state.status === 'error' || q.state.isInvalidated),
      },
      { cancelRefetch: false },
    )
    .catch(() => {});
}

/** Every cached query of an endpoint. */
export function endpointQueries(
  qc: QueryClient,
  endpointId: string,
  params?: Record<string, unknown>,
): Query[] {
  const queries = [...(endpointIndex(qc.getQueryCache()).get(endpointId) ?? [])];
  if (!params) return queries;
  const filters = { queryKey: endpointScope(endpointId, params) };
  return queries.filter((query) => matchQuery(filters, query));
}

/** Data of every cached call of an endpoint. */
export function cachedData<T>(qc: QueryClient, endpointId: string): { key: QueryKey; data: T }[] {
  return endpointQueries(qc, endpointId)
    .filter((q) => q.state.data !== undefined)
    .map((q) => ({ key: q.queryKey, data: q.state.data as T }));
}

/** The full copies of a message held in its conversation, thread, single-message reads or pins. */
export function* cachedMessagesWithId(qc: QueryClient, messageId: string): Generator<Message> {
  for (const id of ['messages.list', 'messages.thread', 'messages.get', 'conversations.pins']) {
    for (const { data } of cachedData(qc, id)) {
      const hit = messageInRead(data, messageId);
      if (hit) yield hit;
    }
  }
}

/** The full copy of a message in one of the message read shapes. */
export function messageInRead(data: unknown, messageId: string): Message | undefined {
  if (!data) return undefined;
  const read = data as Partial<
    MessagePage & InfiniteData<MessagePage> & { root: Message; replies: Message[]; message: Message }
  >;
  const isMessage = (m: Message) => m.id === messageId;
  return (
    read.pages?.find((p) => p.messages.some(isMessage))?.messages.find(isMessage) ??
    read.messages?.find(isMessage) ??
    (read.root?.id === messageId ? read.root : undefined) ??
    read.replies?.find(isMessage) ??
    (read.message?.id === messageId ? read.message : undefined)
  );
}

/** Burrow id for a burrow slug, from whatever the cache knows (bootstrap, burrow, memberships). */
export function burrowIdForSlug(qc: QueryClient, slug: unknown): string | null {
  if (typeof slug !== 'string') return null;
  for (const { data } of cachedData<Bootstrap>(qc, 'conversations.bootstrap')) {
    if (data.burrow.slug === slug) return data.burrow.id;
  }
  for (const { data } of cachedData<{ burrow: { id: string; slug: string } }>(qc, 'burrows.get')) {
    if (data.burrow.slug === slug) return data.burrow.id;
  }
  for (const { data } of cachedData<MeResponse>(qc, 'me.get')) {
    const m = data.memberships.find((x) => x.burrowSlug === slug);
    if (m) return m.burrowId;
  }
  return null;
}

/**
 * Does a cached call (by its `:burrow` param) belong to `burrowId`? Unknown on either side counts as a
 * match: the realtime socket is per burrow, so an unresolvable slug is almost always the current one.
 */
export function sameBurrow(qc: QueryClient, key: ParsedKey, burrowId: string | null | undefined): boolean {
  if (!burrowId) return true;
  const id = burrowIdForSlug(qc, key.params.burrow);
  return id === null || id === burrowId;
}

/** Every principal the cache knows (bootstrap of any burrow). */
export function cachedPrincipals(qc: QueryClient): Map<string, Principal> {
  const out = new Map<string, Principal>();
  for (const { data } of cachedData<Bootstrap>(qc, 'conversations.bootstrap')) {
    for (const p of data.principals) out.set(p.id, p);
  }
  return out;
}

/** The signed-in principal ids (one per cached bootstrap). */
export function cachedMe(qc: QueryClient, burrowId?: string | null): string | null {
  for (const { data } of cachedData<Bootstrap>(qc, 'conversations.bootstrap')) {
    if (!burrowId || data.burrow.id === burrowId) return data.me.id;
  }
  return null;
}
