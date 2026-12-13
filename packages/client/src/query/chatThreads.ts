import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/query-core';
import {
  type ChatRoom,
  type ChatSummary,
  type ChatThread,
  type ChatThreadsResponse,
  chatSummaryRoom,
  type Message,
  type ThreadSettle,
  type ThreadTitle,
} from '@whombat/core';
import { sameThreadSettle, threadAbout, threadPagesSettled, withSettledCount } from '../chat/settle';
import {
  type ListedThread,
  placedByActivity,
  type ThreadListFilter,
  type ThreadMessagePatch,
  threadOfMessage,
  threadPagesWithMessage,
  threadPagesWithout,
} from '../chat/threads';
import { withThreadTitle } from '../chat/title';
import {
  cachedData,
  cachedMessagesWithId,
  cachedPrincipals,
  endpointQueries,
  invalidateAfterFetch,
  messageInRead,
  onQueryCacheUpdated,
  patchQueryData,
  preserveDuringRead,
} from './cache';
import { type ParsedKey, parseKey } from './keys';
import { mapList, mapMessagesIn, mapPages } from './reducers';

type ThreadPages = InfiniteData<ChatThreadsResponse>;
type ListedThreadPages = InfiniteData<{
  threads: ListedThread[];
  next: string | null;
  settledCount?: number;
}>;

export type ThreadCachePatch = ThreadMessagePatch & { trackReopen?: boolean };
const openThreadCounts = new WeakMap<
  Query,
  { firstPageReads: number; openings: Map<string, { before: number; firstPageReads: number }> }
>();
const watchingOpenThreadCounts = new WeakSet<QueryClient>();

/** A reply can put the now open root in the list before the event that changes its count. */
export function rememberOpenThreadCount(
  qc: QueryClient,
  query: Query,
  data: ListedThreadPages,
  pages: readonly ListedThread[][],
  message: Message,
): void {
  const count = data.pages[0]?.settledCount;
  if (
    count === undefined ||
    parseKey(query.queryKey)?.query.state !== 'open' ||
    message.threadRootId ||
    message.settled ||
    rowInThreadList(data, message.id) ||
    !pages.some((page) => page.some((row) => row.rootId === message.id))
  )
    return;
  let counts = openThreadCounts.get(query);
  if (!counts) {
    counts = { firstPageReads: 0, openings: new Map() };
    openThreadCounts.set(query, counts);
  }
  counts.openings.set(message.id, { before: count, firstPageReads: counts.firstPageReads });
  if (watchingOpenThreadCounts.has(qc)) return;
  watchingOpenThreadCounts.add(qc);
  onQueryCacheUpdated(qc, (event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
    // Loading an older page reuses the first page's count.
    if (event.query.state.fetchMeta?.fetchMore) return;
    const counts = openThreadCounts.get(event.query);
    if (counts) counts.firstPageReads++;
  });
}

function cachedRoomOf(qc: QueryClient, conversationId: string): ChatRoom | null {
  for (const { data } of cachedData<{ chats: ChatSummary[] }>(qc, 'chats.list')) {
    const summary = data.chats.find((chat) => chat.id === conversationId);
    if (!summary) continue;
    const room = chatSummaryRoom(summary);
    return room === 'task' ? null : room;
  }
  return null;
}

const roomOfList = (key: ParsedKey): ChatRoom => (key.query.room as ChatRoom | undefined) ?? 'chat';

function rowInThreadList(data: unknown, rootId: string): ListedThread | undefined {
  return (data as Partial<ListedThreadPages> | undefined)?.pages
    ?.flatMap((page) => page.threads)
    .find((row) => row.rootId === rootId);
}

export function snapshotThreadTitles(qc: QueryClient, rootId: string): Map<Query, string> {
  const titles = new Map<Query, string>();
  for (const endpoint of ['chats.threads', 'channels.threads']) {
    for (const query of endpointQueries(qc, endpoint)) {
      const title = rowInThreadList(query.state.data, rootId)?.text;
      if (title !== undefined) titles.set(query, title);
    }
  }
  return titles;
}

/** An edit changes the title an older page shows for a row that still belongs in the list. */
export function preserveThreadTitle(qc: QueryClient, query: Query, rootId: string, previous?: string): void {
  const before = previous ?? rowInThreadList(query.state.data, rootId)?.text;
  if (before === undefined) return;
  preserveDuringRead(qc, query, Symbol(), (response, current) => {
    const shown = rowInThreadList(current, rootId)?.text;
    if (shown === undefined || shown === before) return response;
    return mapPages(response as ThreadPages, (page) => {
      const threads = mapList(page.threads, (row) =>
        row.rootId === rootId && row.text === before ? { ...row, text: shown } : row,
      );
      return threads === page.threads ? page : { ...page, threads };
    });
  });
}

function hasConversation(data: ThreadPages | ChatThreadsResponse, conversationId: string): boolean {
  const pages = 'pages' in data ? data.pages : [data];
  return pages.some((page) => page.threads.some((thread) => thread.conversationId === conversationId));
}

/** The lists that may show a conversation when a message must be reread. */
export function chatThreadQueriesForConversation(qc: QueryClient, conversationId: string): Query[] {
  const room = cachedRoomOf(qc, conversationId);
  return endpointQueries(qc, 'chats.threads').filter((query) => {
    const key = parseKey(query.queryKey);
    if (!key) return false;
    if (room) return roomOfList(key) === room;
    const data = query.state.data as ThreadPages | ChatThreadsResponse | undefined;
    return data ? hasConversation(data, conversationId) : query.state.fetchStatus !== 'idle';
  });
}

/** An earlier list response can omit a confirmed root that still belongs in the cached list. */
export function preserveSentThreadRoot(
  qc: QueryClient,
  message: Message,
  deleted: ReadonlySet<string>,
): void {
  if (message.threadRootId) return;
  const queries = [
    ...chatThreadQueriesForConversation(qc, message.conversationId),
    ...endpointQueries(qc, 'channels.threads', { conversationId: message.conversationId }),
  ];
  for (const query of queries) {
    if (!rowInThreadList(query.state.data, message.id)) continue;
    preserveThreadListRow(qc, query, message.id, deleted);
  }
}

function preserveThreadListRow(
  qc: QueryClient,
  query: Query,
  rootId: string,
  deleted: ReadonlySet<string>,
): void {
  const state = parseKey(query.queryKey)?.query.state;
  preserveDuringRead(qc, query, rootId, (response, current) => {
    const row = rowInThreadList(current, rootId);
    if (!row || deleted.has(rootId)) return response;
    if ((state === 'settled' && !row.settled) || (state === 'open' && row.settled)) return response;
    const listed = rowInThreadList(response, rootId);
    if (listed && !listed.settled) return response;
    const data = response as ListedThreadPages;
    let pages = data.pages.map((page) => page.threads);
    if (!listed) {
      const complete = data.pages.at(-1)?.next == null;
      const placed =
        row.settled && state === 'settled'
          ? threadPagesSettled(
              pages,
              { rootId: row.rootId, settled: row.settled, thread: row },
              { state },
              complete,
            )
          : placedByActivity(pages, row, complete);
      if (!placed?.some((page) => page.some((thread) => thread.rootId === rootId))) return response;
      pages = placed;
    }
    const visibleSettled = row.settled
      ? new Set(
          pages
            .flat()
            .filter((thread) => thread.settled)
            .map((thread) => thread.rootId),
        ).size
      : 0;
    const cachedCount = (current as ListedThreadPages).pages[0]?.settledCount ?? 0;
    return mapPages(data, (page, index) => {
      const threads = pages[index] ?? page.threads;
      const next = threads === page.threads ? page : { ...page, threads };
      if (index !== 0 || !row.settled || page.settledCount === undefined) return next;
      // The row and count can come from different snapshots. Carry over a missing increment or count the shown rows.
      const carried = listed ? page.settledCount : Math.min(cachedCount, page.settledCount + 1);
      const count = Math.max(page.settledCount, visibleSettled, carried);
      return withSettledCount(next, count - page.settledCount);
    });
  });
}

interface ListSettlement {
  rootId: string;
  conversationId?: string;
  settled: ThreadSettle | null;
  previous: ThreadSettle | null | undefined;
  thread?: ListedThread;
  optimistic?: boolean;
  deleted?: ReadonlySet<string>;
}

interface LiveSettlement {
  settled: ThreadSettle | null;
  conversationId: string;
  bulk: symbol | undefined;
  eventId: string | undefined;
}

interface SettlementLayer {
  optimistic: ThreadSettle | null;
  observe?: (change: LiveSettlement) => void;
  rollback?: () => void;
  replacedByReceipt?: boolean;
}

const pendingSettlements = new WeakMap<QueryClient, Map<string, SettlementLayer[]>>();
const bulkSettlements = new WeakMap<QueryClient, Map<string, symbol>>();

export function observeBulkSettlement(qc: QueryClient, conversationId: string): void {
  let conversations = bulkSettlements.get(qc);
  if (!conversations) {
    conversations = new Map();
    bulkSettlements.set(qc, conversations);
  }
  conversations.set(conversationId, Symbol());
}

function bulkSettlementVersion(qc: QueryClient, conversationId?: string): symbol | undefined {
  return conversationId ? bulkSettlements.get(qc)?.get(conversationId) : undefined;
}

export function observeLiveSettlement(
  qc: QueryClient,
  rootId: string,
  conversationId: string,
  settled: ThreadSettle | null,
  eventId?: string,
): void {
  const layers = pendingSettlements.get(qc)?.get(rootId);
  if (!layers) return;
  const change = { settled, conversationId, bulk: bulkSettlementVersion(qc, conversationId), eventId };
  for (const layer of layers) layer.observe?.(change);
}

function confirmedSettle(
  qc: QueryClient,
  rootId: string,
  mark: ThreadSettle | null | undefined,
): ThreadSettle | undefined {
  if (!mark) return undefined;
  for (const layer of pendingSettlements.get(qc)?.get(rootId) ?? []) {
    // The device's optimistic time cannot order server settlements.
    if (sameThreadSettle(mark, layer.optimistic)) return undefined;
  }
  return mark;
}

const settlementMessageReads = new Set([
  'messages.list',
  'messages.thread',
  'messages.get',
  'conversations.pins',
]);

function settledRootInRead(query: Query, data: unknown, rootId: string) {
  const endpoint = query.queryKey[1];
  if (endpoint === 'chats.threads' || endpoint === 'channels.threads') return rowInThreadList(data, rootId);
  if (typeof endpoint === 'string' && settlementMessageReads.has(endpoint))
    return messageInRead(data, rootId);
  return undefined;
}

interface SettlementReadStart {
  live: LiveSettlement;
  bulk: symbol | undefined;
  order: number;
}

/** Record server transitions while a local command awaits its receipt. */
export function trackThreadSettlement(qc: QueryClient, rootId: string, optimistic: ThreadSettle | null) {
  let threads = pendingSettlements.get(qc);
  if (!threads) {
    threads = new Map();
    pendingSettlements.set(qc, threads);
  }
  let layers = threads.get(rootId);
  if (!layers) {
    layers = [];
    threads.set(rootId, layers);
  }
  let latest: LiveSettlement | undefined;
  const transitions: LiveSettlement[] = [];
  const reads = new WeakMap<Query, SettlementReadStart>();
  let readOrder = 0;
  let lastRead: (SettlementReadStart & { settled: ThreadSettle | null }) | undefined;
  const layer: SettlementLayer = {
    optimistic,
    observe(change) {
      latest = change;
      transitions.push(change);
    },
  };
  layers.push(layer);
  const stopReading = onQueryCacheUpdated(qc, (event) => {
    if (!latest || event.type !== 'updated') return;
    const { query, action } = event;
    const bulk = bulkSettlementVersion(qc, latest.conversationId);
    if (action.type === 'fetch') {
      reads.set(query, { live: latest, bulk, order: ++readOrder });
    } else if (action.type === 'success' && !action.manual) {
      const start = reads.get(query);
      reads.delete(query);
      if (!start || start.live !== latest || start.bulk !== bulk || start.order < (lastRead?.order ?? 0))
        return;
      const root = settledRootInRead(query, action.data, rootId);
      if (root) lastRead = { ...start, settled: root.settled ?? null };
    }
  });
  const stopObserving = () => {
    stopReading();
    delete layer.observe;
  };
  const forgetEmpty = () => {
    if (!layers.length && threads.get(rootId) === layers) threads.delete(rootId);
  };
  const finish = () => {
    stopObserving();
    const index = layers.indexOf(layer);
    if (index < 0) return false;
    layers.splice(0, index + 1);
    forgetEmpty();
    return true;
  };
  const applyReceipt = (settled: ThreadSettle | null, refresh = false) => {
    // Applying a receipt replaces the provisional writes of commands still waiting on this root.
    for (const pending of layers) pending.replacedByReceipt = true;
    return { apply: true, refresh, settled };
  };
  return {
    stop: finish,
    refuse(rollback: () => void) {
      stopObserving();
      if (!layers.includes(layer)) return;
      if (latest || layer.replacedByReceipt) {
        finish();
        return;
      }
      // Undo can capture another command's provisional state. Roll back failed layers newest first.
      layer.rollback = rollback;
      for (let last = layers.at(-1); last?.rollback; last = layers.at(-1)) {
        layers.pop();
        last.rollback();
      }
      forgetEmpty();
    },
    confirm(settled: ThreadSettle | null, eventId?: string) {
      if (!finish()) return { apply: false, refresh: true, settled };
      if (!latest) return applyReceipt(settled);
      const sawReceipt = transitions.some((state) =>
        eventId && state.eventId
          ? eventId === state.eventId
          : settled !== null && sameThreadSettle(state.settled, settled),
      );
      const bulk = bulkSettlementVersion(qc, latest.conversationId);
      const afterBulkReopen = !eventId && !settled && !latest.settled && latest.bulk !== bulk;
      if (lastRead?.live === latest && lastRead.bulk === bulk && (sawReceipt || afterBulkReopen)) {
        return applyReceipt(lastRead.settled, !sameThreadSettle(lastRead.settled, settled));
      }
      const matches = sameThreadSettle(latest.settled, settled);
      // The response reads the row after the command commits, so its body can include another change.
      const receiptIsLatest = eventId !== undefined && eventId === latest.eventId;
      if (matches || !sawReceipt || receiptIsLatest) return applyReceipt(settled, !matches);
      return { apply: false, refresh: true, settled };
    },
  };
}

const settlesDuringRead = new WeakMap<Promise<unknown>, Map<string, string>>();

/** A reopen has no timestamp of its own. Remember any settle the read could still contain. */
function observeSettleDuringRead(
  query: Query,
  { rootId, settled, optimistic }: ListSettlement,
  before?: ThreadSettle | null,
): string | undefined {
  const request = query.promise;
  if (!request) return undefined;
  let observed = settlesDuringRead.get(request);
  let newest = observed?.get(rootId);
  if (optimistic) return newest;
  const mark = settled ?? before;
  if (mark && (!newest || Date.parse(mark.at) > Date.parse(newest))) newest = mark.at;
  if (!newest) return undefined;
  if (!observed) {
    observed = new Map();
    settlesDuringRead.set(request, observed);
  }
  observed.set(rootId, newest);
  return newest;
}

/** A settle or reopen also changes the root shown in message views. */
export function updateMessageReadsForSettlement(
  qc: QueryClient,
  change: ListSettlement,
): Message | undefined {
  const { rootId, settled, previous, thread, optimistic, deleted } = change;
  const cached = cachedMessagesWithId(qc, rootId).next();
  const root = cached.done ? undefined : cached.value;
  const conversationId = root?.conversationId ?? thread?.conversationId ?? change.conversationId;
  const scope = conversationId ? { conversationId } : undefined;
  for (const query of [
    ...endpointQueries(qc, 'messages.list', scope),
    ...endpointQueries(qc, 'messages.thread'),
    ...endpointQueries(qc, 'messages.get', { messageId: rootId }),
    ...(optimistic ? [] : endpointQueries(qc, 'conversations.pins', scope)),
  ]) {
    const shown = messageInRead(query.state.data, rootId);
    const history = query.queryKey[1] === 'messages.list';
    const reading = query.state.fetchStatus !== 'idle';
    // History may be paging in the root. A thread view with a different known root cannot show it.
    if (!shown && (optimistic || !reading || (!history && query.state.data !== undefined))) continue;
    const before = confirmedSettle(qc, rootId, shown?.settled ?? previous ?? root?.settled);
    if (reading) {
      const observed = observeSettleDuringRead(query, change, before);
      const bulk = bulkSettlementVersion(qc, conversationId);
      preserveDuringRead(qc, query, `settlement:${rootId}`, (response, current) => {
        if (deleted?.has(rootId)) return response;
        const read = messageInRead(response, rootId);
        const latest = messageInRead(current, rootId);
        if (!read || read.deletedAt || (!latest && optimistic)) return response;
        const now = latest ? (latest.settled ?? null) : settled;
        if (sameThreadSettle(read.settled, now)) return response;
        const latestTime = now?.at ?? observed ?? before?.at;
        if (read.settled) {
          if (latestTime && Date.parse(read.settled.at) > Date.parse(latestTime)) return response;
          // A later bulk event may account for a settle this device had never seen.
          if (!now && !latestTime && bulk !== bulkSettlementVersion(qc, conversationId)) return response;
        }
        return mapMessagesIn(response, (m) => (m.id === rootId ? { ...m, settled: now } : m));
      });
      if (
        !optimistic &&
        (shown || (history && conversationId) || parseKey(query.queryKey)?.params.messageId === rootId)
      )
        invalidateAfterFetch(qc, [query]);
    }
    if (shown && !shown.deletedAt && !sameThreadSettle(shown.settled, settled))
      patchQueryData(
        qc,
        query,
        mapMessagesIn(query.state.data, (m) => (m.id === rootId ? { ...m, settled } : m)),
      );
  }
  return root;
}

function replaceThreadRows(
  data: ListedThreadPages,
  pages: readonly ListedThread[][],
  countDelta = 0,
): ListedThreadPages {
  return mapPages(data, (page, index) => {
    const threads = pages[index] ?? page.threads;
    const next = threads === page.threads ? page : { ...page, threads };
    return index === 0 ? withSettledCount(next, countDelta) : next;
  });
}

function rollbackThreadRows(
  data: ListedThreadPages,
  before: ListedThreadPages,
  optimistic: ListedThreadPages,
  rootId: string,
  state: ThreadListFilter['state'],
): ListedThreadPages {
  const current = rowInThreadList(data, rootId);
  const applied = rowInThreadList(optimistic, rootId);
  if (!!current !== !!applied || !sameThreadSettle(current?.settled, applied?.settled)) return data;
  const original = rowInThreadList(before, rootId);
  const pages = data.pages.map((page) => page.threads);
  const restored = original
    ? threadPagesSettled(
        pages,
        { rootId, settled: original.settled ?? null, thread: current ?? original },
        { state },
        data.pages.at(-1)?.next === null,
      )
    : threadPagesWithout(pages, rootId);
  const oldCount = before.pages[0]?.settledCount;
  const optimisticCount = optimistic.pages[0]?.settledCount;
  const delta = oldCount !== undefined && optimisticCount !== undefined ? oldCount - optimisticCount : 0;
  return replaceThreadRows(data, restored ?? pages, delta);
}

/** Undo only the root and count this command changed, keeping later edits and deletions. */
export function captureSettlementRollback(
  qc: QueryClient,
  snapshots: readonly [QueryKey, unknown][],
  rootId: string,
  deleted: ReadonlySet<string>,
): () => void {
  const cache = qc.getQueryCache();
  const affected = snapshots.flatMap(([queryKey, before]) => {
    const query = cache.find({ queryKey, exact: true });
    const optimistic = query?.state.data;
    return query && before !== undefined && optimistic !== undefined && before !== optimistic
      ? [{ query, before, optimistic }]
      : [];
  });
  return () => {
    if (deleted.has(rootId)) return;
    const touched: Query[] = [];
    for (const { query, before, optimistic } of affected) {
      if (cache.get(query.queryHash) !== query || query.state.data === undefined) continue;
      touched.push(query);
      const current = query.state.data;
      const key = parseKey(query.queryKey);
      if (key?.endpointId === 'chats.threads' || key?.endpointId === 'channels.threads') {
        preserveDuringRead(qc, query, `settled:${rootId}`, (response) => response);
        preserveDuringRead(qc, query, `settled count:${rootId}`, (response) => response);
        const next = rollbackThreadRows(
          current as ListedThreadPages,
          before as ListedThreadPages,
          optimistic as ListedThreadPages,
          rootId,
          key.query.state as ThreadListFilter['state'],
        );
        if (next !== current) patchQueryData(qc, query, next);
      } else {
        preserveDuringRead(qc, query, `settlement:${rootId}`, (response) => response);
        const original = messageInRead(before, rootId);
        const applied = messageInRead(optimistic, rootId);
        if (!original || !applied) continue;
        const next = mapMessagesIn(current, (m) =>
          m.id === rootId && !m.deletedAt && sameThreadSettle(m.settled, applied.settled)
            ? { ...m, settled: original.settled }
            : m,
        );
        if (next !== current) patchQueryData(qc, query, next);
      }
    }
    invalidateAfterFetch(qc, touched);
  };
}

const settledRows = (data: ListedThreadPages) =>
  new Set(data.pages.flatMap((page) => page.threads.filter((row) => row.settled).map((row) => row.rootId)))
    .size;

/** Count the rows that remain after removing a thread from a complete Settled list. */
export function withCompleteSettledCount<
  Page extends { threads: { rootId: string }[]; next: string | null; settledCount?: number },
>(data: InfiniteData<Page>, state: unknown): InfiniteData<Page> {
  if (state !== 'settled' || data.pages.at(-1)?.next !== null) return data;
  const count = new Set(data.pages.flatMap((page) => page.threads.map((row) => row.rootId))).size;
  return mapPages(data, (page, index) =>
    index === 0 && page.settledCount !== undefined ? withSettledCount(page, count - page.settledCount) : page,
  );
}

/** Chat and channel lists use the same filters, paging order and count during a settle. */
export function updateListsForSettlement(
  qc: QueryClient,
  queries: readonly Query[],
  change: ListSettlement,
  inScope: (key: ParsedKey) => boolean = () => true,
): void {
  const { rootId, settled, previous, thread, optimistic } = change;
  for (const query of queries) {
    const key = parseKey(query.queryKey);
    if (!key?.infinite || !inScope(key)) continue;
    const counts = openThreadCounts.get(query);
    const opening = optimistic ? undefined : counts?.openings.get(rootId);
    if (!optimistic) counts?.openings.delete(rootId);
    const data = query.state.data as ListedThreadPages | undefined;
    if (data && !('pages' in data)) continue;
    const filter: ThreadListFilter = {
      subjectKind: (key.query.subjectKind as string | undefined) ?? null,
      subjectId: (key.query.subjectId as string | undefined) ?? null,
      state: (key.query.state as ThreadListFilter['state']) ?? null,
    };
    if (thread && !threadAbout(filter, thread)) continue;
    const row = rowInThreadList(data, rootId);
    const before = row ? (row.settled ?? null) : previous;
    const delta = before === undefined ? 0 : Number(!!settled) - Number(!!before);
    let counted = thread || (!filter.subjectKind && !filter.subjectId) ? delta : 0;
    if (!optimistic && !settled && filter.state === 'open' && row && !row.settled) {
      if (
        opening &&
        opening.firstPageReads === counts?.firstPageReads &&
        opening.before === data?.pages[0]?.settledCount
      )
        counted = -1;
      else if (opening || previous) invalidateAfterFetch(qc, [query]);
    }
    if (query.state.fetchStatus !== 'idle' && (data || !optimistic))
      preserveThreadSettlement(qc, query, filter, change, counted);
    if (!data) continue;
    const pages = data.pages.map((page) => page.threads);
    const next = threadPagesSettled(pages, change, filter, data.pages.at(-1)?.next == null);
    if (next === null || previous === undefined) invalidateAfterFetch(qc, [query]);
    const updated = replaceThreadRows(data, next ?? pages, counted);
    if (updated !== data) patchQueryData(qc, query, updated);
  }
}

function preserveThreadSettlement(
  qc: QueryClient,
  query: Query,
  filter: ThreadListFilter,
  change: ListSettlement,
  counted: number,
): void {
  const { rootId, settled, previous, thread, optimistic, deleted } = change;
  const before = confirmedSettle(qc, rootId, previous);
  const observed = observeSettleDuringRead(query, change, before);
  preserveDuringRead(qc, query, `settled:${rootId}`, (response, current) => {
    if (deleted?.has(rootId)) return response;
    const data = response as ListedThreadPages;
    const listed = rowInThreadList(response, rootId);
    const cached = rowInThreadList(current, rootId);
    const fromFirstRead = current === undefined && !optimistic && thread;
    const row = cached ?? (fromFirstRead ? { ...thread, settled } : undefined);
    const now = row ? (row.settled ?? null) : settled;
    const latestTime = now?.at ?? observed ?? before?.at;
    if (listed?.settled && (!latestTime || Date.parse(listed.settled.at) > Date.parse(latestTime)))
      return response;
    const belongs = filter.state === 'settled' ? !!now : !filter.state || !now;
    if (belongs ? !row : !listed) return response;
    const pages = data.pages.map((page) => page.threads);
    const next = threadPagesSettled(
      pages,
      { rootId, settled: now, thread: listed ?? row },
      filter,
      data.pages.at(-1)?.next == null,
    );
    if (!next) return response;
    const updated = replaceThreadRows(data, next);
    if (filter.state !== 'settled') return updated;
    // The first complete shelf shows every row, even when the box counted before a reopen.
    if (!belongs && current === undefined) return withCompleteSettledCount(updated, filter.state);
    const visible = settledRows(updated);
    return mapPages(updated, (page, index) => {
      if (index !== 0 || page.settledCount === undefined) return page;
      return belongs ? withSettledCount(page, Math.max(0, visible - page.settledCount)) : page;
    });
  });
  if (counted !== 0) {
    // The box can count before or after it reads the rows. Carry an observed change only when the count is behind.
    preserveDuringRead(qc, query, `settled count:${rootId}`, (response, current) => {
      if (deleted?.has(rootId)) return response;
      const data = response as ListedThreadPages;
      const cached = (current as ListedThreadPages | undefined)?.pages[0]?.settledCount;
      const read = rowInThreadList(response, rootId);
      if (counted < 0 && read?.settled && previous && Date.parse(read.settled.at) > Date.parse(previous.at))
        return response;
      return mapPages(data, (page, index) => {
        if (index !== 0 || page.settledCount === undefined || cached === undefined) return page;
        const missing = (cached - page.settledCount) * counted > 0;
        if (!missing) return page;
        const visible = counted < 0 ? settledRows(data) : 0;
        return withSettledCount(page, Math.max(visible, page.settledCount + counted) - page.settledCount);
      });
    });
  }
  if (!optimistic) invalidateAfterFetch(qc, [query]);
}

/** Apply an incoming message to the thread rows or reread a list that needs an authoritative preview. */
export function patchChatThreads(
  qc: QueryClient,
  message: Message,
  patch: ThreadCachePatch,
  previousTitles?: ReadonlyMap<Query, string>,
): void {
  const queries = endpointQueries(qc, 'chats.threads');
  if (!queries.length) return;
  const room = cachedRoomOf(qc, message.conversationId);
  const stale: Query[] = [];
  let principals: Map<string, { kind: string }> | undefined;
  const agent = (id: string) => {
    principals ??= cachedPrincipals(qc);
    return principals.get(id)?.kind === 'agent';
  };
  for (const query of queries) {
    const key = parseKey(query.queryKey);
    if (!key) continue;
    const data = query.state.data as ThreadPages | ChatThreadsResponse | undefined;
    if (!data) {
      if (query.state.fetchStatus !== 'idle' && (!room || roomOfList(key) === room)) stale.push(query);
      continue;
    }
    if (!key.infinite || !('pages' in data)) continue;
    const scope = {
      room: roomOfList(key),
      subjectKind: (key.query.subjectKind as string | undefined) ?? null,
      subjectId: (key.query.subjectId as string | undefined) ?? null,
      state: (key.query.state as 'open' | 'settled' | undefined) ?? null,
    };
    const messageRoom = room ?? (hasConversation(data, message.conversationId) ? scope.room : null);
    const title = previousTitles?.get(query) ?? patch.title;
    const pages = threadPagesWithMessage(
      data.pages.map((page) => page.threads),
      message,
      scope,
      messageRoom,
      agent,
      data.pages.at(-1)?.next == null,
      { ...patch, title },
    );
    if (pages === null) {
      stale.push(query);
      continue;
    }
    if (!message.threadRootId && (patch.previewOnly || message.editedAt) && title !== false)
      preserveThreadTitle(qc, query, message.id, typeof title === 'string' ? title : undefined);
    const changed = pages.some((page, index) => page !== data.pages[index]?.threads);
    // The edit can predate a response containing a row we do not have yet.
    if (query.state.fetchStatus !== 'idle' && (changed || (patch.previewOnly && messageRoom === scope.room)))
      stale.push(query);
    if (!changed) continue;
    if (patch.trackReopen) rememberOpenThreadCount(qc, query, data, pages, message);
    patchQueryData(qc, query, {
      ...data,
      pages: data.pages.map((page, index) =>
        page.threads === pages[index] ? page : { ...page, threads: pages[index] ?? [] },
      ),
    });
  }
  invalidateAfterFetch(qc, stale);
}

/** Remove a deleted root at once. The delete can also change the remaining rows' previews, counts or order. */
export function removeFromChatThreads(
  qc: QueryClient,
  conversationId: string,
  messageId: string,
  refresh: boolean,
): void {
  // The first page may already be on its way with the deleted root.
  if (refresh) invalidateAfterFetch(qc, chatThreadQueriesForConversation(qc, conversationId));
  for (const query of endpointQueries(qc, 'chats.threads')) {
    const key = parseKey(query.queryKey);
    if (!key) continue;
    const data = query.state.data as ThreadPages | ChatThreadsResponse | undefined;
    if (!data || !('pages' in data)) continue;
    const pages = threadPagesWithout(
      data.pages.map((page) => page.threads),
      messageId,
    );
    if (!pages) continue;
    const updated = {
      ...data,
      pages: data.pages.map((page, index) =>
        page.threads === pages[index] ? page : { ...page, threads: pages[index] ?? [] },
      ),
    };
    patchQueryData(qc, query, withCompleteSettledCount(updated, key.query.state));
  }
}

/** A thread settling or opening again (`applyThreadSettle`): its room, its first message, how it is now. */
export interface ThreadSettleChange {
  room: ChatRoom;
  rootId: string;
  conversationId?: string;
  settled: ThreadSettle | null;
  /** The thread as the server answered it (`chats.settle`): what a list it joins shows. */
  thread?: ChatThread;
  optimistic?: boolean;
}

/**
 * A thread settled or opened again (Whombat chat-settle.md CHS-01, CHS-05; app chat-settle.md AP-6158) in every cached
 * read: its first message (the room folds it, the thread shows the settled line), and the room's Threads lists — in
 * place in a list of every thread, out of `open` and into `settled` or back (`threadPagesSettled`), the first page's
 * `settledCount` up or down once. The same change twice changes nothing, so a settle shown at once and its frame agree.
 * A list it belongs in but can't place reads again. Also used optimistically by `useSettleThread`.
 */
export function applyThreadSettle(
  qc: QueryClient,
  change: ThreadSettleChange,
  deleted?: ReadonlySet<string>,
): void {
  const { room, rootId, settled } = change;
  if (deleted?.has(rootId)) return;
  // How it was before, from the lists or its first message: the count moves only on a real change.
  let previous: ThreadSettle | null | undefined;
  let known: ChatThread | undefined = change.thread;
  for (const { data } of cachedData<InfiniteData<ChatThreadsResponse>>(qc, 'chats.threads')) {
    if (!('pages' in data)) continue;
    const t = data.pages.flatMap((p) => p.threads).find((x) => x.rootId === rootId);
    if (!t) continue;
    // A reply can put the root in Open before its settlement event reaches the shelf.
    if (previous === undefined || (!settled && t.settled)) previous = t.settled ?? null;
    known ??= t;
  }
  const root = updateMessageReadsForSettlement(qc, { ...change, previous, thread: known, deleted });
  if (previous === undefined && root) previous = root.settled ?? null;
  if (!known && root) known = { ...threadOfMessage(root, room), settled };
  updateListsForSettlement(
    qc,
    endpointQueries(qc, 'chats.threads'),
    {
      ...change,
      previous,
      thread: known,
      deleted,
    },
    (key) => roomOfList(key) === room,
  );
}

/** The pages with one thread's title changed, or the same pages when it isn't in them or nothing changed. */
function titledPages(data: ListedThreadPages, rootId: string, title: ThreadTitle | null): ListedThreadPages {
  return mapPages(data, (page) => {
    const threads = mapList(page.threads, (row) =>
      row.rootId === rootId ? withThreadTitle(row, title) : row,
    );
    return threads === page.threads ? page : { ...page, threads };
  });
}

/**
 * A thread got a title, or a person renamed it (Whombat thread-titles.md; `thread.titled`, `chats.renameThread`): every
 * cached Chat, Feedback and channel list shows it in place, and a list being read keeps it when an answer that started
 * before the change comes back. The same change twice changes nothing.
 */
export function applyThreadTitle(
  qc: QueryClient,
  change: { rootId: string; title: ThreadTitle | null },
): void {
  const { rootId, title } = change;
  for (const endpoint of ['chats.threads', 'channels.threads']) {
    for (const query of endpointQueries(qc, endpoint)) {
      const data = query.state.data as ListedThreadPages | undefined;
      if (!data || !('pages' in data)) continue;
      const next = titledPages(data, rootId, title);
      if (next !== data) patchQueryData(qc, query, next);
      preserveDuringRead(qc, query, `title:${rootId}`, (response) =>
        response && typeof response === 'object' && 'pages' in response
          ? titledPages(response as ListedThreadPages, rootId, title)
          : response,
      );
    }
  }
}

/** A thread's title as a cached list has it now (undefined when no list has the thread): to put it back on a refusal. */
export function cachedThreadTitle(qc: QueryClient, rootId: string): ThreadTitle | null | undefined {
  for (const endpoint of ['chats.threads', 'channels.threads'])
    for (const query of endpointQueries(qc, endpoint)) {
      const row = rowInThreadList(query.state.data, rootId);
      if (row) return row.title ?? null;
    }
  return undefined;
}
