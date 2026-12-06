import {
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryKey,
  replaceEqualDeep,
} from '@tanstack/query-core';
import {
  type Message,
  type MessagePage,
  PINS_MAX,
  type SearchResponse,
  type ThreadView,
} from '@whombat/core';
import {
  cachedMessagesWithId,
  endpointQueries,
  invalidateAfterFetch,
  messageInRead,
  patchEndpoint,
  patchLiveEndpoint,
  patchQueryData,
  preserveDuringRead,
} from './cache';
import {
  chatThreadQueriesForConversation,
  snapshotThreadTitles,
  withCompleteSettledCount,
} from './chatThreads';
import { type ParsedKey, parseKey } from './keys';
import {
  mapMessagesIn,
  mapPages,
  reduceMessagePage,
  reduceMessagePages,
  reducePins,
  reduceThread,
  removeWhere,
  searchResultOf,
} from './reducers';

type MessageChange = 'edit' | 'ignore' | 'more' | 'pin';

export interface MessageReceiptOptions {
  before?: Message | null;
  change?: MessageChange;
  beforeReads?: ReadonlyMap<Query, Message>;
  beforeTitles?: ReadonlyMap<Query, string>;
}

/** A receipt can update the message seen when the command started, or agree with the cache already. */
export function conflictsWithMessageReads(
  qc: QueryClient,
  m: Message,
  options: MessageReceiptOptions,
): boolean {
  if (m.deletedAt || m.id.startsWith('msg_local-')) return false;
  const { before } = options;
  const same = (cached: Message, other: Message) => {
    const answers = cached.suggestions ?? [];
    const otherAnswers = other.suggestions ?? [];
    return (
      cached.text === other.text &&
      (cached.editedAt ?? null) === (other.editedAt ?? null) &&
      (cached.deletedAt ?? null) === (other.deletedAt ?? null) &&
      (cached.pinnedAt ?? null) === (other.pinnedAt ?? null) &&
      !!cached.asks === !!other.asks &&
      answers.length === otherAnswers.length &&
      answers.every((answer, i) => answer === otherAnswers[i]) &&
      cached.more?.requestedAt === other.more?.requestedAt
    );
  };
  for (const cached of cachedMessagesWithId(qc, m.id)) {
    if (!same(cached, m) && (!before || !same(cached, before))) return true;
  }
  return false;
}

/** A thread can be requested by its root or by one of its replies. */
export function patchThreadMessageReads(
  qc: QueryClient,
  patch: (view: ThreadView, key: ParsedKey, query: Query) => ThreadView,
): void {
  invalidateAfterFetch(
    qc,
    endpointQueries(qc, 'messages.thread').filter(
      (query) => query.state.data === undefined && query.state.fetchStatus !== 'idle',
    ),
  );
  patchLiveEndpoint(qc, 'messages.thread', patch);
}

/** Insert or replace a message in its full reads. A send can fill a view that is still missing its server copy. */
export function patchMessageReads(
  qc: QueryClient,
  m: Message,
  { live = true, insertOnly = false }: { live?: boolean; insertOnly?: boolean } = {},
): void {
  const patch = live ? patchLiveEndpoint : patchEndpoint;
  const merge =
    <T>(reduce: (data: T) => T) =>
    (data: T) =>
      insertOnly && messageInRead(data, m.id) ? data : reduce(data);
  patch(
    qc,
    'messages.list',
    merge((data: MessagePage | InfiniteData<MessagePage>) =>
      'pages' in data ? reduceMessagePages(data, m) : reduceMessagePage(data, m),
    ),
    { conversationId: m.conversationId },
  );
  const thread = merge((view: ThreadView) => reduceThread(view, m));
  if (live) patchThreadMessageReads(qc, thread);
  else patch(qc, 'messages.thread', thread);
  patch(
    qc,
    'messages.get',
    merge(() => ({ message: m })),
    { messageId: m.id },
  );
}

type PinFields = Pick<Message, 'pinnedAt' | 'pinnedById'>;

const pinFields = (m: PinFields | undefined) => ({
  pinnedAt: m?.pinnedAt ?? null,
  pinnedById: m?.pinnedById ?? null,
});

function samePin(a: PinFields | undefined, b: PinFields | undefined): boolean {
  return (
    (a?.pinnedAt ?? null) === (b?.pinnedAt ?? null) && (a?.pinnedById ?? null) === (b?.pinnedById ?? null)
  );
}

const messageFields = (m: Message, change: MessageChange) => {
  switch (change) {
    case 'edit':
      return { text: m.text, editedAt: m.editedAt, mentions: m.mentions };
    case 'ignore':
      return { asks: m.asks, suggestions: m.suggestions };
    case 'more':
      return { more: m.more };
    case 'pin':
      return pinFields(m);
  }
};

/** A successful command only confirms the fields it writes. Other fields can have changed in the meantime. */
export function patchMessageCommandReads(
  qc: QueryClient,
  m: Message,
  { before, beforeReads, change }: MessageReceiptOptions & { change: MessageChange },
  deleted: ReadonlySet<string>,
): boolean {
  const saved = messageFields(m, change);
  const previousIn = (query: Query) => beforeReads?.get(query) ?? before;
  const key = Symbol(change);
  for (const query of fullMessageQueries(qc, m)) {
    const previous = previousIn(query);
    if (previous)
      preserveMessageFieldsInRead(qc, query, key, previous, change, deleted, {
        fallback: change === 'edit' ? m : undefined,
      });
  }
  let conflicted = false;
  const patch = <T>(data: T, _key: ParsedKey, query: Query): T => {
    const before = previousIn(query);
    const previous = before && messageFields(before, change);
    return mapMessagesIn(data, (current) => {
      if (current.id !== m.id) return current;
      const shown = messageFields(current, change);
      if (replaceEqualDeep(shown, saved) === shown) return current;
      if (!current.deletedAt && previous && replaceEqualDeep(shown, previous) === shown)
        return { ...current, ...saved };
      conflicted = true;
      return current;
    });
  };
  const conversation = { conversationId: m.conversationId };
  patchLiveEndpoint(qc, 'messages.list', patch, conversation);
  patchThreadMessageReads(qc, patch);
  patchLiveEndpoint(qc, 'messages.get', patch, { messageId: m.id });
  patchLiveEndpoint(qc, 'conversations.pins', patch, conversation);
  return conflicted;
}

/** Match thread views by their resolved root, including ones opened by a reply link. */
export function messageThreadQueries(qc: QueryClient, conversationId: string, rootId?: string): Query[] {
  return endpointQueries(qc, 'messages.thread').filter((query) => {
    const view = query.state.data as ThreadView | undefined;
    const requested = parseKey(query.queryKey)?.params.messageId;
    if (view)
      return (
        view.conversationId === conversationId && (!rootId || view.root.id === rootId || requested === rootId)
      );
    // Until the first read returns, a reply link's root and conversation are unknown.
    return query.state.fetchStatus !== 'idle';
  });
}

/** An older read can omit a post that the server has already confirmed. */
export function preserveSentMessage(
  qc: QueryClient,
  m: Message,
  receipt: Message,
  deleted: ReadonlySet<string>,
): void {
  const lists = m.threadRootId
    ? []
    : endpointQueries(qc, 'messages.list', { conversationId: m.conversationId });
  const threads = messageThreadQueries(qc, m.conversationId, m.threadRootId ?? m.id);
  const edit = Symbol('confirmed message edit');
  const pin = Symbol('confirmed message pin');
  for (const query of [...lists, ...threads]) {
    const first = query.state.data === undefined && !parseKey(query.queryKey)?.query.before;
    if (!first && !messageInRead(query.state.data, m.id)) continue;
    preserveDuringRead(qc, query, m.id, (response, current) => {
      // Deletion and other changes made after confirmation are reflected in the current data.
      const saved = current === undefined ? m : messageInRead(current, m.id);
      if (!saved || deleted.has(m.id)) return response;
      const read = messageInRead(response, m.id);
      if (read) {
        if (
          read.deletedAt ||
          replaceEqualDeep(read.reactions, receipt.reactions) !== read.reactions ||
          replaceEqualDeep(read.reactions, saved.reactions) === read.reactions
        )
          return response;
        return mapMessagesIn(response, (message) =>
          message.id === m.id ? { ...message, reactions: saved.reactions } : message,
        );
      }
      if (query.queryKey[1] === 'messages.thread') return reduceThread(response as ThreadView, saved);
      const page = response as MessagePage | InfiniteData<MessagePage>;
      return 'pages' in page ? reduceMessagePages(page, saved) : reduceMessagePage(page, saved);
    });
    preserveMessageFieldsInRead(qc, query, edit, receipt, 'edit', deleted);
    preserveMessageFieldsInRead(qc, query, pin, receipt, 'pin', deleted);
  }
}

type MessageLocation = Pick<Message, 'id' | 'conversationId' | 'threadRootId'>;

function fullMessageQueries(qc: QueryClient, m: MessageLocation): Query[] {
  const { conversationId, id } = m;
  return [
    ...endpointQueries(qc, 'messages.list', { conversationId }),
    ...messageThreadQueries(qc, conversationId, m.threadRootId ?? id),
    ...endpointQueries(qc, 'messages.get', { messageId: id }),
    ...endpointQueries(qc, 'conversations.pins', { conversationId }),
  ];
}

/** Each view can start an edit with a different copy of the message or its title. */
export function snapshotMessageEdit(qc: QueryClient, messageId: string) {
  const first = cachedMessagesWithId(qc, messageId).next();
  const before = first.done ? null : first.value;
  const beforeReads = new Map<Query, Message>();
  if (before) {
    for (const query of fullMessageQueries(qc, before)) {
      const message = messageInRead(query.state.data, messageId);
      if (message) beforeReads.set(query, message);
    }
  }
  const beforeTitles = before?.threadRootId ? undefined : snapshotThreadTitles(qc, messageId);
  return { before, beforeReads, beforeTitles };
}

function patchPins(data: { messages: Message[] }, m: Message, provisional: boolean): { messages: Message[] } {
  if (!m.pinnedAt || m.deletedAt || data.messages.length < PINS_MAX || messageInRead(data, m.id))
    return reducePins(data, m, m.conversationId);
  // A confirmed pin has a slot on the server. Keep it visible until the refresh identifies the removed row.
  if (provisional) return data;
  return reducePins({ ...data, messages: data.messages.slice(0, PINS_MAX - 1) }, m, m.conversationId);
}

const livePinsDuringRead = new WeakMap<Promise<unknown>, Map<string, PinFields[]>>();

export const messageEditTime = (message: Message): number =>
  message.editedAt ? Date.parse(message.editedAt) : Number.NEGATIVE_INFINITY;

/** Use newer fields already read from the box and keep live changes across overlapping reads. */
export function reconcileLiveMessage(
  qc: QueryClient,
  message: Message,
  deleted: ReadonlySet<string>,
): Message {
  if (message.deletedAt) return message;
  const queries = fullMessageQueries(qc, message);
  const pending = [...(pendingPins.get(qc) ?? [])].find((pin) => pin.before.id === message.id);
  const copies = queries.flatMap((view) => {
    const cached = messageInRead(view.state.data, message.id);
    return cached && !cached.deletedAt ? [cached] : [];
  });
  const savedPinStates = copies.filter(
    (cached) => !pending || !samePin(cached, pending.optimistic) || samePin(cached, pending.server),
  );
  const pins = savedPinStates.filter((cached) => cached.pinnedAt);
  let latest = message;
  for (const cached of copies) {
    if (messageEditTime(cached) > messageEditTime(latest))
      latest = { ...latest, ...messageFields(cached, 'edit') };
  }
  for (const cached of pins) {
    if (latest.pinnedAt && Date.parse(cached.pinnedAt ?? '') > Date.parse(latest.pinnedAt))
      latest = { ...latest, ...pinFields(cached) };
  }
  // An unpin can supersede an earlier pin that arrived through a read or a live update.
  const observedNow = message.pinnedAt ? [...pins, message] : pins;
  for (const query of queries) {
    const request = query.promise;
    if (!request || query.state.fetchStatus === 'idle') continue;
    const before = messageInRead(query.state.data, message.id) ?? latest;
    if (latest.editedAt)
      preserveMessageFieldsInRead(qc, query, `live edit:${message.id}`, before, 'edit', deleted, {
        liveSnapshot: latest,
      });
    let pinsByMessage = livePinsDuringRead.get(request);
    const observed = pinsByMessage?.get(message.id) ?? [];
    if (observedNow.length) {
      if (!pinsByMessage) {
        pinsByMessage = new Map();
        livePinsDuringRead.set(request, pinsByMessage);
      }
      for (const pin of observedNow) {
        if (!observed.some((existing) => samePin(existing, pin))) observed.push(pinFields(pin));
      }
      pinsByMessage.set(message.id, observed);
    }
    preserveMessageFieldsInRead(qc, query, `live pin:${message.id}`, before, 'pin', deleted, {
      liveSnapshot: latest,
      observedPins: observed,
    });
  }
  // A backward clock jump can make a later command look older. Ask the box for its current value.
  if (latest !== message) refreshMessageReads(qc, latest);
  // An unpin only says the pin is gone. It cannot order a delayed update against an earlier read.
  else if (savedPinStates.some((cached) => !!cached.pinnedAt !== !!message.pinnedAt)) {
    const affected = queries.filter(
      (query) => query.queryKey[1] === 'conversations.pins' || messageInRead(query.state.data, message.id),
    );
    invalidateAfterFetch(qc, affected);
  }
  return latest;
}

function patchPinInRead(
  qc: QueryClient,
  query: Query,
  m: Message,
  { expected, provisional = false }: { expected?: PinFields; provisional?: boolean } = {},
): void {
  const { data } = query.state;
  if (!data) return;
  const current = messageInRead(data, m.id);
  if (current?.deletedAt) return;
  if (expected && !samePin(current, expected)) return;
  const fields = pinFields(m);
  if (samePin(current, fields)) return;
  const next =
    query.queryKey[1] === 'conversations.pins'
      ? patchPins(data as { messages: Message[] }, { ...(current ?? m), ...fields }, provisional)
      : mapMessagesIn(data, (row) => (row.id === m.id ? { ...row, ...fields } : row));
  if (next !== data) patchQueryData(qc, query, next);
}

export function patchOptimisticPin(qc: QueryClient, message: Message): void {
  for (const query of fullMessageQueries(qc, message))
    patchPinInRead(qc, query, message, { provisional: true });
}

function preserveMessageFieldsInRead(
  qc: QueryClient,
  query: Query,
  key: string | symbol,
  before: Message,
  change: MessageChange,
  deleted: ReadonlySet<string>,
  {
    pendingPin: pin,
    observedPins,
    fallback,
    liveSnapshot,
  }: {
    pendingPin?: PendingPin;
    observedPins?: readonly PinFields[];
    fallback?: Message;
    liveSnapshot?: Message;
  } = {},
): void {
  const { id } = before;
  const changesPins = change === 'pin' && query.queryKey[1] === 'conversations.pins';
  const unpinned = changesPins ? { ...before, pinnedAt: null, pinnedById: null } : undefined;
  const previous = messageFields(before, change);
  const missing = liveSnapshot ?? fallback;
  preserveDuringRead(qc, query, key, (response, current) => {
    if (pin?.refused && !pin.server) return response;
    const older = messageInRead(response, id) ?? unpinned;
    if (!older || older.deletedAt || deleted.has(id)) return response;
    const readFields = messageFields(older, change);
    const seen = current === undefined && !missing ? cachedMessagesWithId(qc, id).next() : undefined;
    const currentMessage = seen?.done === false ? seen.value : messageInRead(current, id);
    const latest =
      currentMessage ?? (current !== undefined && changesPins ? unpinned : (missing ?? unpinned));
    if (!latest || latest.deletedAt) return response;
    const saved = messageFields(latest, change);
    if (replaceEqualDeep(readFields, saved) === readFields) return response;
    let order = Number.NaN;
    if (liveSnapshot && change === 'edit') order = messageEditTime(older) - messageEditTime(latest);
    if (liveSnapshot && change === 'pin')
      order = Date.parse(older.pinnedAt ?? '') - Date.parse(liveSnapshot.pinnedAt ?? '');
    // A read with later fields wins even when those fields already matched the cache before the live event.
    if (order > 0) return response;
    const sawEarlier =
      replaceEqualDeep(previous, readFields) === previous ||
      observedPins?.some((fields) => samePin(older, fields));
    if (!(order < 0) && !sawEarlier) {
      if (!liveSnapshot) return response;
      // An unpin has no timestamp. Keep a live pin while checking, or reread an unfamiliar pin after unpin.
      invalidateAfterFetch(qc, [query]);
      if (change !== 'pin' || !liveSnapshot.pinnedAt || older.pinnedAt) return response;
    }
    const provisional = !!pin && samePin(latest, pin.optimistic) && !samePin(latest, pin.server);
    if (pin && provisional && !pin.previous.has(query)) pin.previous.set(query, older);
    if (changesPins) {
      const next = patchPins(response as { messages: Message[] }, latest, provisional);
      if (pin && provisional && latest.pinnedAt && !older.pinnedAt && next === response)
        pin.fullPins.add(query);
      return next;
    }
    return mapMessagesIn(response, (m) => (m.id === id ? { ...m, ...saved } : m));
  });
}

type PendingPin = {
  key: symbol;
  before: Message;
  optimistic: Message;
  deleted: ReadonlySet<string>;
  previous: Map<Query, Message>;
  fullPins: Set<Query>;
  reads: Map<Query, { request: Promise<unknown>; observed?: PinFields }>;
  observed: PinFields[];
  refused: boolean;
  latest: Message;
  server?: Message;
  live?: Set<Query>;
};
const pendingPins = new WeakMap<QueryClient, Set<PendingPin>>();

function rememberServerPin(pin: PendingPin, message: Message, before = pin.before): void {
  if (message.deletedAt || !samePin(message, pin.server ?? before)) {
    pin.server = message;
    pin.observed.push(pinFields(message));
  } else if (pin.server) {
    pin.server = replaceEqualDeep(pin.server, message);
  }
}

/** Record other changes to the message without treating the device's receive time as a server version. */
export function observePendingPin(qc: QueryClient, message: Message): void {
  for (const pin of pendingPins.get(qc) ?? []) {
    if (pin.before.id !== message.id) continue;
    rememberServerPin(pin, message);
    pin.live =
      !pin.server && replaceEqualDeep(pin.latest, message) !== pin.latest
        ? new Set(fullMessageQueries(qc, message))
        : undefined;
    pin.latest = message;
  }
}

function registerPinRead(qc: QueryClient, query: Query, pin: PendingPin): void {
  const request = query.promise;
  if (!request || query.state.fetchStatus === 'idle' || pin.reads.get(query)?.request === request) return;
  pin.reads.set(query, { request, observed: pin.observed.at(-1) });
  if (!pin.server)
    preserveMessageFieldsInRead(
      qc,
      query,
      pin.key,
      pin.previous.get(query) ?? pin.before,
      'pin',
      pin.deleted,
      { pendingPin: pin },
    );
}

function pinBeforeSettlement(pin: PendingPin, query: Query, useOriginal: boolean): PinFields {
  const current = pinFields(messageInRead(query.state.data, pin.before.id));
  const original = pin.previous.get(query) ?? pin.before;
  if (useOriginal && samePin(current, original)) return original;
  if (pin.observed.some((fields) => samePin(current, fields))) return current;
  return pin.optimistic;
}

/** Reads overlapping a pin can answer with the previous state. Track any provisional fields they pick up. */
export function trackPendingPin(
  qc: QueryClient,
  before: Message,
  optimistic: Message,
  snapshots: readonly [QueryKey, unknown][],
  deleted: ReadonlySet<string>,
): { stop(): void; confirm(message: Message): void; rollback(): void } {
  let pins = pendingPins.get(qc);
  if (!pins) {
    pins = new Set();
    pendingPins.set(qc, pins);
  }
  const pin: PendingPin = {
    key: Symbol('pin'),
    before,
    optimistic,
    deleted,
    previous: new Map(),
    fullPins: new Set(),
    reads: new Map(),
    observed: [],
    refused: false,
    latest: before,
  };
  const original = new Map(snapshots);
  for (const query of fullMessageQueries(qc, before)) {
    const data = original.get(query.queryKey);
    const message = messageInRead(data, before.id);
    if (message) pin.previous.set(query, message);
    else if (data && query.queryKey[1] === 'conversations.pins') {
      pin.previous.set(query, { ...before, pinnedAt: null, pinnedById: null });
      if (optimistic.pinnedAt && (data as { messages: Message[] }).messages.length >= PINS_MAX)
        pin.fullPins.add(query);
    }
    registerPinRead(qc, query, pin);
  }
  pins.add(pin);
  const stop = () => pins.delete(pin);
  return {
    stop,
    confirm(message) {
      if (!stop()) return;
      if (message.deletedAt || pin.server?.deletedAt || deleted.has(message.id)) return;
      // The server can have been read before committing. A later change wins once the receipt's state was observed.
      const observedReceipt = pin.observed.some((fields) => samePin(message, fields));
      const saved = observedReceipt ? (pin.server ?? message) : message;
      const live =
        pin.latest.editedAt === message.editedAt && pin.latest.text === message.text ? pin.live : undefined;
      const key = Symbol('confirmed pin');
      for (const query of fullMessageQueries(qc, message)) {
        const expected = pinBeforeSettlement(
          pin,
          query,
          !!pin.server || !!live?.has(query) || pin.fullPins.has(query) || !pin.previous.has(query),
        );
        patchPinInRead(qc, query, saved, { expected });
        preserveMessageFieldsInRead(qc, query, key, { ...before, ...expected }, 'pin', deleted, {
          observedPins: [...pin.observed, pin.previous.get(query) ?? before],
          fallback: saved,
        });
      }
    },
    rollback() {
      if (!stop()) return;
      pin.refused = true;
      if (deleted.has(before.id) || pin.server?.deletedAt) return;
      const queries = pin.server ? fullMessageQueries(qc, before) : pin.previous.keys();
      const key = Symbol('pin rollback');
      for (const query of queries) {
        if (qc.getQueryCache().get(query.queryHash) !== query) continue;
        const expected = pinBeforeSettlement(pin, query, !!pin.server);
        const saved = pin.server ?? pin.previous.get(query) ?? before;
        patchPinInRead(qc, query, saved, { expected, provisional: !pin.server });
        if (pin.server)
          preserveMessageFieldsInRead(qc, query, key, { ...before, ...expected }, 'pin', deleted, {
            observedPins: [...pin.observed, pin.previous.get(query) ?? before],
            fallback: saved,
          });
      }
      refreshMessageReads(qc, before);
    },
  };
}

export function beginPinRead(qc: QueryClient, query: Query): void {
  for (const pin of pendingPins.get(qc) ?? []) {
    if (fullMessageQueries(qc, pin.before).includes(query)) registerPinRead(qc, query, pin);
  }
}

export function observePinRead(qc: QueryClient, query: Query, data: unknown): void {
  for (const pin of pendingPins.get(qc) ?? []) {
    const observed = pin.reads.get(query);
    // A server pin observed while this read was in flight can supersede its result.
    if (!observed || observed.request !== query.promise || pin.observed.at(-1) !== observed.observed)
      continue;
    const read = messageInRead(data, pin.before.id);
    if (!read && query.queryKey[1] !== 'conversations.pins') continue;
    const original = pin.previous.get(query) ?? pin.before;
    const snapshot = read ?? { ...(pin.server ?? original), pinnedAt: null, pinnedById: null };
    rememberServerPin(pin, snapshot, original);
  }
}

/** Drop messages already removed from a response, including pages an infinite read reused. */
export function withoutRemovedMessages<T>(
  endpointId: unknown,
  data: T,
  removed: ReadonlySet<string>,
  listState?: unknown,
): T {
  if (!removed.size) return data;
  if (endpointId === 'chats.threads' || endpointId === 'channels.threads') {
    type Page = { threads: { rootId: string }[]; next: string | null; settledCount?: number };
    const read = data as Page | InfiniteData<Page>;
    const filter = (page: Page): Page => {
      const threads = removeWhere(page.threads, (row) => removed.has(row.rootId));
      return threads === page.threads ? page : { ...page, threads };
    };
    if ('pages' in read) {
      const filtered = mapPages(read, filter);
      return withCompleteSettledCount(filtered, listState) as T;
    }
    return filter(read) as T;
  }
  const gone = (message: Message) => !message.deletedAt && removed.has(message.id);
  if (endpointId === 'messages.thread') {
    const view = data as ThreadView;
    const replies = removeWhere(view.replies, gone);
    return replies === view.replies ? data : { ...data, replies };
  }
  if (endpointId !== 'messages.list' && endpointId !== 'conversations.pins') return data;
  const read = data as InfiniteData<MessagePage> | { messages: Message[] };
  const filter = <P extends { messages: Message[] }>(page: P): P => {
    const messages = removeWhere(page.messages, gone);
    return messages === page.messages ? page : { ...page, messages };
  };
  return ('pages' in read ? mapPages(read, filter) : filter(read)) as T;
}

/** Reread the views that may still show this message or its thread row. */
export function refreshMessageReads(qc: QueryClient, m: MessageLocation): void {
  invalidateAfterFetch(qc, [
    ...fullMessageQueries(qc, m),
    ...chatThreadQueriesForConversation(qc, m.conversationId),
    ...endpointQueries(qc, 'channels.threads', { conversationId: m.conversationId }),
    ...endpointQueries(qc, 'search.query').filter(
      (query) => query.state.data && searchResultOf(query.state.data as SearchResponse, m.id),
    ),
  ]);
}
