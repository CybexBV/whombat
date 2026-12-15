/**
 * Saved reads: which of a Whombat's reads an app may keep on the device so it opens at once, also offline, and in what
 * form (docs/platform/plan.md, Apps). Web and phone apply this one policy when they write a copy and again when they read
 * one back, so an update never shows a read that an earlier version kept but this one would not. Each platform names its
 * own list of endpoints, which can only narrow `SAVED_READ_ENDPOINTS`, and supplies the storage: encrypted, and scoped to
 * its account and box.
 *
 * A copy holds answers the box confirmed, and nothing else:
 * - no read of archived rooms, channels or chats, no settled or server threads, and no archived row or conversation;
 * - nothing that exists only on this device: messages and threads still on their way (`msg_local-…`);
 * - no read whose last refresh failed: one that couldn't reach the box keeps the version the copy already held, one the
 *   box refused (access lost, gone) leaves the copy;
 * - nothing of a Home box, which keeps its own data.
 * Lists keep their newest page, a pinned widget's line fewer readings, and only the conversations on screen and the
 * most recent ones; when the copy is still too large, the tabs' reads go first and then the least important
 * conversations.
 */
import {
  type DehydratedState,
  dehydrate,
  isCancelledError,
  type Query,
  type QueryClient,
  type QueryKey,
  type QueryState,
} from '@tanstack/query-core';
import { ApiError, NetworkError } from '../http/errors';
import { API_ENDPOINT_BY_OP } from '../session/op-names';
import {
  DeadlineExceededError,
  type DisconnectReason,
  NotDeliveredError,
  OutcomeUnknownError,
  SessionClosedError,
} from '../session/types';
import { type ParsedKey, parseKey } from './keys';
import { OPTIMISTIC_PREFIX } from './optimistic';

type DehydratedQuery = DehydratedState['queries'][number];

/**
 * Every read an app may keep: what its first screens open with. None carries a secret: titles, the start of messages,
 * counts, what needs the person, servers' states and the pinned widgets' readings. Nothing from the Vault, sign-ins,
 * settings, devices, Finance, mail, search or a Home box.
 */
export const SAVED_READ_ENDPOINTS: ReadonlySet<string> = new Set([
  'me.get',
  'burrows.get',
  'conversations.bootstrap',
  'conversations.list',
  'conversations.get',
  'messages.list',
  'messages.thread',
  'notifications.inbox',
  'agent.get',
  'chats.list',
  'chats.threads',
  'chats.unread',
  'channels.list',
  'home.overview',
  'hosts.status',
  'codeProjects.list',
]);

/**
 * The tabs' reads, in the order they leave a copy that is too large: they never push out what a copy held before them
 * (the conversations).
 */
export const SAVED_TAB_READS = [
  'home.overview',
  'chats.threads',
  'chats.unread',
  'chats.list',
  'hosts.status',
  'codeProjects.list',
] as const;

/** The conversations (and threads) whose newest messages are kept: those on screen first, then the most recent. */
export const SAVED_CONVERSATIONS = 6;

/** A pinned widget's line keeps at most this many readings, spread over its whole day. */
export const SAVED_WIDGET_POINTS = 96;

/** What one platform keeps: its own endpoints, never more than `SAVED_READ_ENDPOINTS`. */
export interface SavedReadPolicy {
  readonly endpoints: ReadonlySet<string>;
}

/** A platform's policy. Endpoints outside `SAVED_READ_ENDPOINTS` are left out: a platform can only keep fewer. */
export function savedReadPolicy(endpoints: Iterable<string>): SavedReadPolicy {
  return { endpoints: new Set([...endpoints].filter((id) => SAVED_READ_ENDPOINTS.has(id))) };
}

const MESSAGE_READS: ReadonlySet<string> = new Set(['messages.list', 'messages.thread']);

const isUnsentId = (v: unknown) => typeof v === 'string' && v.startsWith(OPTIMISTIC_PREFIX);

/**
 * The read behind a key when the policy may keep it, else null: an endpoint of the platform's, asked the way a first
 * screen asks it.
 */
export function savedReadKey(policy: SavedReadPolicy, queryKey: QueryKey): ParsedKey | null {
  const key = parseKey(queryKey);
  if (!key || !policy.endpoints.has(key.endpointId)) return null;
  // Archived rooms, channels and task chats are read on the pages that show them.
  if (key.query.archived !== undefined && key.query.archived !== false) return null;
  // Chat's open threads, as its tab opens with: not the settled ones, nor those about one server or connection.
  if (
    key.endpointId === 'chats.threads' &&
    (key.query.state !== 'open' || key.query.subjectKind !== undefined || key.query.subjectId !== undefined)
  )
    return null;
  // A thread or message that exists only on this device until it is sent.
  if (Object.values(key.params).some(isUnsentId)) return null;
  return key;
}

const TRANSIENT_CLOSES: ReadonlySet<DisconnectReason> = new Set([
  'offline',
  'appliance_offline',
  'busy',
  'lost',
  'rekey',
]);

/** The box answered, but about itself (busy, starting, a fault), not about the read. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['rate_limited', 'unavailable', 'internal']);

/**
 * True when a failure is the box's own answer about the read (refused, gone, not allowed any more), or something this
 * policy doesn't know: the read may not be the person's to see any more. False when the box was never reached, its
 * answer was lost, or it was too busy to answer.
 */
export function failureRefused(error: unknown): boolean {
  if (error instanceof ApiError) return !TRANSIENT_CODES.has(error.code);
  if (
    error instanceof NetworkError ||
    error instanceof NotDeliveredError ||
    error instanceof DeadlineExceededError ||
    error instanceof OutcomeUnknownError ||
    isCancelledError(error)
  )
    return false;
  if (error instanceof SessionClosedError) return !TRANSIENT_CLOSES.has(error.reason);
  return true;
}

type SavedState = Pick<QueryState, 'status' | 'data' | 'error' | 'dataUpdatedAt' | 'errorUpdatedAt'>;

/**
 * What a read's state allows: `answer`, the box's answer, kept as it is now; `carry`, a refresh that failed without
 * reaching the box, so the copy keeps the version it held (if any); `drop`, nothing to keep, or the box refused.
 */
export type SavedReadVerdict = 'answer' | 'carry' | 'drop';

function stateVerdict(state: SavedState): SavedReadVerdict {
  // A tab may have no local answer even though another tab saved one.
  if (state.status === 'error') return failureRefused(state.error) ? 'drop' : 'carry';
  if (state.data === undefined) return 'drop';
  // A refresh failed after the data was read (a phone's copy from before this policy marked such a read answered).
  const failedSince = (state.errorUpdatedAt ?? 0) > (state.dataUpdatedAt ?? 0);
  if (state.status === 'success') return failedSince ? 'carry' : 'answer';
  return 'drop';
}

/** What the policy does with a cached read now. */
export function savedReadVerdict(
  policy: SavedReadPolicy,
  query: { queryKey: QueryKey; state: SavedState },
): SavedReadVerdict {
  if (!savedReadKey(policy, query.queryKey)) return 'drop';
  const verdict = stateVerdict(query.state);
  if (verdict === 'answer' && archivedRead(query.state.data)) return 'drop';
  return verdict;
}

/** True when a read may be written from the cache as it is now. */
export function shouldSaveRead(
  policy: SavedReadPolicy,
  query: { queryKey: QueryKey; state: SavedState },
): boolean {
  return savedReadVerdict(policy, query) === 'answer';
}

/* The data as it is kept ----------------------------------------------------------------------------------------- */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);

/** An archived channel, conversation, task chat or row. */
function isArchived(v: unknown): boolean {
  if (!isRec(v)) return false;
  if (v.archived === true || (typeof v.archivedAt === 'string' && v.archivedAt !== '')) return true;
  return isRec(v.chat) && typeof v.chat.archivedAt === 'string' && v.chat.archivedAt !== '';
}

/** A message or thread row that exists only on this device until it is sent. */
const isUnsent = (v: unknown) => isRec(v) && (isUnsentId(v.id) || isUnsentId(v.rootId));

/** A read whose subject itself is archived (a task chat's conversation). */
function archivedRead(data: unknown): boolean {
  return isArchived(data) || (isRec(data) && isArchived(data.conversation));
}

/**
 * Leaves out rows still on their way and archived rows, copying only what it changes: without such a row the value
 * itself comes back, so the phone's save stays cheap.
 */
function withoutLeftOut(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const v: unknown = value[i];
      const drop = isUnsent(v) || isArchived(v);
      const next = drop ? v : withoutLeftOut(v, depth + 1);
      if (!out && (drop || next !== v)) out = value.slice(0, i);
      if (out && !drop) out.push(next);
    }
    return out ?? value;
  }
  const record = value as Rec;
  let out: Rec | null = null;
  for (const k of Object.keys(record)) {
    const next = withoutLeftOut(record[k], depth + 1);
    if (next === record[k]) continue;
    out ??= { ...record };
    out[k] = next;
  }
  return out ?? value;
}

/** An infinite list keeps only its newest page (the one a list opens at). */
function firstPageOnly(data: unknown): unknown {
  const d = data as { pages?: unknown[]; pageParams?: unknown[] } | undefined;
  if (!d || !Array.isArray(d.pages) || d.pages.length <= 1) return data;
  return { ...d, pages: d.pages.slice(0, 1), pageParams: (d.pageParams ?? []).slice(0, 1) };
}

/** Every `n`th reading of a line, its first and last always: the same day drawn with fewer points. */
function thinned<T>(points: readonly T[], most: number): readonly T[] {
  if (points.length <= most) return points;
  const step = (points.length - 1) / (most - 1);
  return Array.from({ length: most }, (_, i) => points[Math.round(i * step)] as T);
}

/**
 * The Overview with its pinned widgets' lines thinned: a day of readings every minute is thousands of points a widget,
 * while the copy only bridges the moment until the Overview is read again.
 */
function slimOverview(data: unknown): unknown {
  const d = data as { widgets?: { points?: unknown[] }[] } | undefined;
  if (!d || !Array.isArray(d.widgets)) return data;
  if (!d.widgets.some((w) => Array.isArray(w.points) && w.points.length > SAVED_WIDGET_POINTS)) return data;
  return {
    ...d,
    widgets: d.widgets.map((w) =>
      Array.isArray(w.points) && w.points.length > SAVED_WIDGET_POINTS
        ? { ...w, points: thinned(w.points, SAVED_WIDGET_POINTS) }
        : w,
    ),
  };
}

/** A read's data as a copy keeps it: its newest page, thinned widgets, no rows on their way or archived. */
export function savedReadData(endpointId: string, data: unknown): unknown {
  const page = firstPageOnly(data);
  return withoutLeftOut(endpointId === 'home.overview' ? slimOverview(page) : page);
}

/** The conversations a read shows as archived: their messages aren't kept either. */
function addArchivedConversations(endpointId: string, data: unknown, into: Set<string>): void {
  if (!SAVED_READ_ENDPOINTS.has(endpointId) || !isRec(data)) return;
  if (isRec(data.conversation) && isArchived(data.conversation) && typeof data.conversation.id === 'string')
    into.add(data.conversation.id);
  for (const list of Object.values(data)) {
    if (!Array.isArray(list)) continue;
    for (const row of list) if (isArchived(row) && typeof row.id === 'string') into.add(row.id);
  }
}

function messagesOfArchived(key: ParsedKey, archived: ReadonlySet<string>): boolean {
  if (!MESSAGE_READS.has(key.endpointId) || archived.size === 0) return false;
  const id = key.params.conversationId;
  return typeof id === 'string' && archived.has(id);
}

/** The entry a copy writes for a read: the kept data, as an answer at rest (no refresh on its way, no failure). */
function savedEntry(entry: DehydratedQuery, endpointId: string): DehydratedQuery {
  const data = savedReadData(endpointId, entry.state.data);
  const { state } = entry;
  const atRest =
    state.fetchStatus === 'idle' &&
    state.fetchFailureCount === 0 &&
    state.fetchFailureReason === null &&
    state.fetchMeta === null;
  if (data === state.data && atRest) return entry;
  return {
    ...entry,
    state: {
      ...state,
      data,
      fetchStatus: 'idle',
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: null,
    },
  };
}

/* Writing a copy ------------------------------------------------------------------------------------------------- */

/** One read a copy writes. */
export interface SavedReadPart {
  hash: string;
  endpointId: string;
  /** The entry as written (and as the next save carries it when the read's refresh can't reach the box). */
  entry: DehydratedQuery;
  /** `entry` as JSON. */
  json: string;
  /** For a conversation, its place among those kept (0 most important); otherwise -1. */
  rank: number;
  /** For a tab's read, its place in `SAVED_TAB_READS`; otherwise -1. */
  tab: number;
}

export interface CollectSavedReadsOptions {
  /** When each conversation was last opened or changed in this run (by query hash). */
  opened?: ReadonlyMap<string, number>;
  /** The entries the copy on the device holds (by query hash): kept for a read whose refresh couldn't reach the box. */
  previous?: ReadonlyMap<string, DehydratedQuery>;
  /** Reads another session saw refused. Wait for this session to check them again. */
  awaitingRefresh?: WeakSet<Query>;
  /** At most this many conversations (default `SAVED_CONVERSATIONS`). */
  conversations?: number;
}

/**
 * The reads a copy would write now, each serialized once, before any is left out for size (`trimSavedReads`). Leaves the
 * cached data as it is.
 */
export function collectSavedReads(
  qc: QueryClient,
  policy: SavedReadPolicy,
  options: CollectSavedReadsOptions = {},
): SavedReadPart[] {
  const previous = options.previous;
  const all = qc.getQueryCache().getAll();
  const archived = new Set<string>();
  for (const q of all) {
    const key = parseKey(q.queryKey);
    if (key && q.state.data !== undefined) addArchivedConversations(key.endpointId, q.state.data, archived);
  }
  const verdicts = new Map<Query, { key: ParsedKey; verdict: 'answer' | 'carry' }>();
  for (const q of all) {
    const key = savedReadKey(policy, q.queryKey);
    if (!key || options.awaitingRefresh?.has(q) || messagesOfArchived(key, archived)) continue;
    const verdict = savedReadVerdict(policy, q);
    if (verdict === 'answer' || (verdict === 'carry' && previous?.has(q.queryHash)))
      verdicts.set(q, { key, verdict });
  }
  const candidates = [...verdicts.keys()];
  const kept = keptConversations(candidates, options.opened, options.conversations ?? SAVED_CONVERSATIONS);
  const answered = new Set(
    candidates.filter((q) => verdicts.get(q)?.verdict === 'answer').map((q) => q.queryHash),
  );
  const conversation = (q: Query) => MESSAGE_READS.has(verdicts.get(q)?.key.endpointId ?? '');
  const fresh =
    answered.size === 0
      ? []
      : dehydrate(qc, {
          shouldDehydrateQuery: (q) =>
            answered.has(q.queryHash) && (!conversation(q) || kept.has(q.queryHash)),
          shouldDehydrateMutation: () => false,
        }).queries;
  const byHash = new Map(fresh.map((e) => [e.queryHash, e]));
  const parts: SavedReadPart[] = [];
  for (const q of candidates) {
    if (conversation(q) && !kept.has(q.queryHash)) continue;
    const { key, verdict } = verdicts.get(q) as { key: ParsedKey; verdict: 'answer' | 'carry' };
    const raw = verdict === 'answer' ? byHash.get(q.queryHash) : previous?.get(q.queryHash);
    if (!raw) continue;
    const entry = verdict === 'answer' ? savedEntry(raw, key.endpointId) : raw;
    parts.push({
      hash: q.queryHash,
      endpointId: key.endpointId,
      entry,
      json: JSON.stringify(entry),
      rank: kept.get(q.queryHash) ?? -1,
      tab: (SAVED_TAB_READS as readonly string[]).indexOf(key.endpointId),
    });
  }
  return parts;
}

/**
 * The conversations worth keeping, most important first: on screen now, then the one opened or changed most recently.
 * A live update changes what a read shows without changing when it was read, so `opened` counts too.
 */
function keptConversations(
  queries: readonly Query[],
  opened: ReadonlyMap<string, number> | undefined,
  most: number,
): Map<string, number> {
  const recent = (q: Query) => Math.max(opened?.get(q.queryHash) ?? 0, q.state.dataUpdatedAt);
  const ranked = queries
    .filter((q) => MESSAGE_READS.has(parseKey(q.queryKey)?.endpointId ?? ''))
    .sort((a, b) => {
      const shown = Number(b.getObserversCount() > 0) - Number(a.getObserversCount() > 0);
      return shown || recent(b) - recent(a);
    })
    .slice(0, most);
  return new Map(ranked.map((q, i) => [q.queryHash, i]));
}

/** The JSON characters the parts take in a copy's list of queries (each with its separator). */
export function savedReadsSize(parts: readonly SavedReadPart[]): number {
  return parts.reduce((n, p) => n + p.json.length + 1, 0);
}

/**
 * The parts that fit in `room` JSON characters: the tabs' reads leave first, the Overview first of them, then the
 * least important conversation, one at a time. Null when even that doesn't fit: nothing is kept then.
 */
export function trimSavedReads(parts: readonly SavedReadPart[], room: number): SavedReadPart[] | null {
  let size = savedReadsSize(parts);
  let keep = [...parts];
  const leaving = [
    ...parts.filter((p) => p.tab >= 0).sort((a, b) => a.tab - b.tab),
    ...parts.filter((p) => p.rank >= 0).sort((a, b) => b.rank - a.rank),
  ];
  for (const out of leaving) {
    if (size <= room) break;
    keep = keep.filter((p) => p !== out);
    size -= out.json.length + 1;
  }
  return size <= room ? keep : null;
}

/* Reading a copy back -------------------------------------------------------------------------------------------- */

/**
 * The entries of a saved copy the policy still keeps, as a copy keeps them, whatever version wrote it: an earlier
 * copy's archived, unsent, failed or no longer allowed reads stay on the device unread.
 */
export function restorableSavedReads(
  policy: SavedReadPolicy,
  queries: readonly unknown[],
): DehydratedQuery[] {
  const entries = queries.filter(
    (q): q is DehydratedQuery =>
      isRec(q) && Array.isArray(q.queryKey) && typeof q.queryHash === 'string' && isRec(q.state),
  );
  const archived = new Set<string>();
  for (const e of entries) {
    const key = parseKey(e.queryKey);
    if (key && e.state.data !== undefined) addArchivedConversations(key.endpointId, e.state.data, archived);
  }
  const out: DehydratedQuery[] = [];
  for (const e of entries) {
    const key = savedReadKey(policy, e.queryKey);
    if (!key || messagesOfArchived(key, archived)) continue;
    if (savedReadVerdict(policy, e) !== 'answer') continue;
    out.push(savedEntry(e, key.endpointId));
  }
  return out;
}

/* ETags (the web keeps each kept read's last answer with its ETag) ------------------------------------------------ */

let opByEndpoint: Map<string, string> | null = null;

/** The operation a session sends for an endpoint id (its key path in `api`, usually the same). */
function opOf(endpointId: string): string {
  opByEndpoint ??= new Map([...API_ENDPOINT_BY_OP].map(([op, ep]) => [ep.id, op]));
  return opByEndpoint.get(endpointId) ?? endpointId;
}

/**
 * The key a session keeps a read's ETag under (`<op>\n<params and query as JSON>`, `secure-requests.ts`), for the read
 * cached under `queryKey` (an infinite list: its first page).
 */
export function savedReadEtagKey(queryKey: QueryKey): string | null {
  const key = parseKey(queryKey);
  if (!key) return null;
  return `${opOf(key.endpointId)}\n${JSON.stringify({ params: key.params, query: key.query })}`;
}

/** The endpoint id of a session's ETag key. */
export function etagEndpoint(etagKey: string): string {
  const sep = etagKey.indexOf('\n');
  const op = sep === -1 ? etagKey : etagKey.slice(0, sep);
  return API_ENDPOINT_BY_OP.get(op)?.id ?? op;
}

/* Unconfirmed changes -------------------------------------------------------------------------------------------- */

/**
 * True while a change made on this device waits for the box (a message being sent, an approval decided, a pin): the
 * cache shows it already, a copy written now would show it as confirmed. A copy waits until it is answered.
 */
export function changesUnconfirmed(qc: QueryClient): boolean {
  return qc.isMutating() > 0;
}
