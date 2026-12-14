/**
 * High-speed Client Inbox, Log Merge, and Persisted Saved Reads prototypes (`platform: 'node-v8-web'`).
 *
 * Variant 12a:
 * - Bounded locale cache of deep-frozen `clientTree(locale, area)` trees (preserving `'pseudo'` QA locale).
 * - DST-safe 7-day `zonedInstant` epoch buckets for `doneWhen` calendar day boundaries, falling back to
 *   pooled `Intl.DateTimeFormat` whenever a bucket's span is not 86,400,000 ms (spring-forward 23h or
 *   fall-back 25h DST days) or for older dates.
 * - Single-pass `inboxRowsFast` avoiding per-row i18n tree rebuilds and quadratic handoff list copies.
 *
 * Variant 12b:
 * - `SavedReadsJsonCache` (`WeakMap` keyed on `(q.state.data, endpointId)`) caching ONLY
 *   `(savedReadData, JSON.stringify(savedReadData))` — ALWAYS interpolating fresh `dehydratedAt`,
 *   `dataUpdatedAt`, `dataUpdateCount`, and envelope metadata (so 304 structural-sharing refetches
 *   never go stale!) and ALWAYS re-running cross-query `archived` + `savedReadVerdict` eligibility.
 * - Pure immutable `mergeLogLinesFast` with O(N+K) ascending disjoint fast path and binary-search
 *   dedup/merge, preserving exact ref-return on no-op, intra-incoming duplicate `seq` retention,
 *   and the 500-line cap.
 */

import { type DehydratedState, dehydrate, type Query, type QueryClient } from '@tanstack/query-core';
import {
  type InboxRow,
  type InboxRowOptions,
  plainLinks,
  type RowStatus,
  type RowStatusKind,
  splitRepoTitle,
  threadIconFields,
} from '@whombat/client/chat/inbox';
import { canSettle } from '@whombat/client/chat/settle';
import { threadTitle } from '@whombat/client/chat/threads';
import { currentStep, T3_CODE_NAME } from '@whombat/client/handoff';
import { CHAT_AREA_WORDS } from '@whombat/client/i18n/messages/chatWork/chat';
import { WORK_AREA_WORDS } from '@whombat/client/i18n/messages/chatWork/work';
import { type ReadTree, readTree, type WordTreeSource } from '@whombat/client/i18n/tree';
import { type ParsedKey, parseKey } from '@whombat/client/query/keys';
import {
  type CollectSavedReadsOptions,
  SAVED_CONVERSATIONS,
  SAVED_READ_ENDPOINTS,
  SAVED_TAB_READS,
  type SavedReadPart,
  type SavedReadPolicy,
  savedReadData,
  savedReadKey,
  savedReadsSize,
  savedReadVerdict,
  trimSavedReads,
} from '@whombat/client/query/savedReads';
import {
  type ChatThread,
  chatThreadHref,
  daysAgo,
  formatClock,
  formatDate,
  formatLocaleOf,
  formatShortWeekday,
  type Handoff,
  type HandoffOutcome,
  interpolate,
  type MessageCatalog,
  type RunLogLine,
  shortWeekdayName,
  toDate,
  zonedInstant,
  zonedParts,
} from '@whombat/core';

type DehydratedQuery = DehydratedState['queries'][number];

/* Variant 12a: Deep-frozen bounded clientTree cache --------------------------------------------- */

const MAX_CACHED_LOCALES = 16;
const DEFAULT_LOCALE_KEY = '__default__';

type WordArea<T extends WordTreeSource> = {
  en: MessageCatalog;
  nl: MessageCatalog;
  prefix: string;
  tree: T;
};

const treeCaches = new WeakMap<object, Map<string, unknown>>();

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj as Record<string, unknown>)) {
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

/**
 * Bounded per-area cache of deep-frozen word trees, keyed by exact locale string
 * (preserving `'pseudo'`, `'en'`, `'nl'`, etc.).
 */
export function clientTreeCached<T extends WordTreeSource>(
  locale: string | null | undefined,
  area: WordArea<T>,
): ReadTree<T> {
  const key = typeof locale === 'string' ? locale : DEFAULT_LOCALE_KEY;
  let byLocale = treeCaches.get(area);
  if (!byLocale) {
    byLocale = new Map<string, unknown>();
    treeCaches.set(area, byLocale);
  }
  const hit = byLocale.get(key);
  if (hit !== undefined) return hit as ReadTree<T>;

  const built = deepFreeze(readTree({ en: area.en, nl: area.nl }, area.prefix, area.tree, locale));
  if (byLocale.size >= MAX_CACHED_LOCALES) {
    const oldest = byLocale.keys().next().value;
    if (oldest !== undefined) byLocale.delete(oldest);
  }
  byLocale.set(key, built);
  return built;
}

/* Variant 12a: DST-safe 7-day zonedInstant buckets + pooled Intl.DateTimeFormat ----------------- */

const DAY_MS = 86_400_000;
const pooledDtf = new Map<string, Intl.DateTimeFormat>();

function getPooledDtf(
  cacheKey: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  let dtf = pooledDtf.get(cacheKey);
  if (!dtf) {
    if (pooledDtf.size >= 64) {
      const oldest = pooledDtf.keys().next().value;
      if (oldest !== undefined) pooledDtf.delete(oldest);
    }
    dtf = new Intl.DateTimeFormat(locale, options);
    pooledDtf.set(cacheKey, dtf);
  }
  return dtf;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`);

interface DayBucket {
  startMs: number;
  endMs: number;
  isRegular24h: boolean;
  weekdayLabel: string;
}

/**
 * Reusable DST-safe `doneWhen` formatter for a single `(now, timeZone, locale)` render pass.
 * Precomputes 7 calendar-day boundaries via `zonedInstant`. Any bucket whose duration differs from
 * 86,400,000 ms (spring-forward 23h or fall-back 25h DST transition) falls back to pooled
 * `Intl.DateTimeFormat` so wall-clock times and weekdays remain 100% exact across DST transitions.
 */
export class DoneWhenFormatter {
  readonly #nowDate: Date;
  readonly #timeZone: string;
  readonly #locale: string | null | undefined;
  readonly #nowYear: number;
  readonly #yearStartMs: number;
  readonly #nextYearStartMs: number;
  readonly #buckets: readonly DayBucket[];
  readonly #formatLoc: string;

  constructor(now: Date | number, timeZone: string, locale?: string | null) {
    this.#nowDate = toDate(now);
    this.#timeZone = timeZone;
    this.#locale = locale;
    this.#formatLoc = locale ? formatLocaleOf(locale) : 'en-US';

    const today = zonedParts(this.#nowDate, timeZone);
    this.#nowYear = today.year;

    const localMidnight = (offsetDays: number): { ms: number; weekday: number } => {
      const noon = new Date(Date.UTC(today.year, today.month - 1, today.day + offsetDays, 12));
      const y = noon.getUTCFullYear();
      const m = noon.getUTCMonth() + 1;
      const d = noon.getUTCDate();
      const inst = zonedInstant({ year: y, month: m, day: d }, '00:00', timeZone);
      return { ms: inst.getTime(), weekday: noon.getUTCDay() };
    };

    const tomorrow = localMidnight(1);
    const mids: { ms: number; weekday: number }[] = new Array(7);
    for (let k = 0; k < 7; k++) {
      mids[k] = localMidnight(-k);
    }

    const weekdayDtf = locale
      ? getPooledDtf(`wd|${this.#formatLoc}|${timeZone}`, this.#formatLoc, { weekday: 'short', timeZone })
      : null;

    const buckets: DayBucket[] = new Array(7);
    for (let k = 0; k < 7; k++) {
      const cur = mids[k] as { ms: number; weekday: number };
      const endMs = k === 0 ? tomorrow.ms : (mids[k - 1] as { ms: number }).ms;
      const isRegular24h = endMs - cur.ms === DAY_MS;
      // Midday inside the bucket guarantees the right calendar date even near midnight DST shifts.
      const sampleMs = cur.ms + Math.floor((endMs - cur.ms) / 2);
      const weekdayLabel = weekdayDtf
        ? weekdayDtf.format(new Date(sampleMs)).replace(/\.$/, '')
        : shortWeekdayName(cur.weekday);
      buckets[k] = { startMs: cur.ms, endMs, isRegular24h, weekdayLabel };
    }
    this.#buckets = buckets;

    this.#yearStartMs = zonedInstant({ year: today.year, month: 1, day: 1 }, '00:00', timeZone).getTime();
    this.#nextYearStartMs = zonedInstant(
      { year: today.year + 1, month: 1, day: 1 },
      '00:00',
      timeZone,
    ).getTime();
  }

  format(at: string): string {
    const t = Date.parse(at);
    if (!Number.isFinite(t)) {
      throw new RangeError(`Invalid date: ${String(at)}`);
    }
    const today = this.#buckets[0] as DayBucket;

    // Today (daysAgo === 0)
    if (t >= today.startMs && t < today.endMs) {
      if (today.isRegular24h) {
        const mins = Math.floor((t - today.startMs) / 60_000);
        return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
      }
      return this.#formatClockFallback(t);
    }

    // Future instant (daysAgo <= 0 -> clock)
    if (t >= today.endMs) {
      return this.#formatClockFallback(t);
    }

    // Within the last 6 calendar days (1 <= daysAgo < 7 -> short weekday)
    for (let k = 1; k < 7; k++) {
      const b = this.#buckets[k] as DayBucket;
      if (t >= b.startMs && t < b.endMs) {
        if (b.isRegular24h) return b.weekdayLabel;
        return this.#formatWeekdayFallback(t);
      }
    }

    // Older than 6 days -> localized date (using pooled Intl.DateTimeFormat)
    return this.#formatDateFallback(t);
  }

  #formatClockFallback(t: number): string {
    const d = new Date(t);
    const days = daysAgo(d, this.#nowDate, this.#timeZone);
    if (days <= 0) return formatClock(d, this.#timeZone);
    if (days < 7) return this.#formatWeekdayDirect(d);
    return this.#formatDateDirect(d, t);
  }

  #formatWeekdayFallback(t: number): string {
    const d = new Date(t);
    const days = daysAgo(d, this.#nowDate, this.#timeZone);
    if (days <= 0) return formatClock(d, this.#timeZone);
    if (days < 7) return this.#formatWeekdayDirect(d);
    return this.#formatDateDirect(d, t);
  }

  #formatWeekdayDirect(d: Date): string {
    if (!this.#locale) return formatShortWeekday(d, this.#timeZone);
    const dtf = getPooledDtf(`wd|${this.#formatLoc}|${this.#timeZone}`, this.#formatLoc, {
      weekday: 'short',
      timeZone: this.#timeZone,
    });
    return dtf.format(d).replace(/\.$/, '');
  }

  #formatDateFallback(t: number): string {
    return this.#formatDateDirect(new Date(t), t);
  }

  #formatDateDirect(d: Date, t: number): string {
    if (!this.#locale) {
      return formatDate(d, this.#timeZone, { now: this.#nowDate });
    }
    // Check year cheaply using precomputed year bounds, falling back to zonedParts near Jan 1 boundaries.
    const margin = DAY_MS;
    let sameYear: boolean;
    if (t >= this.#yearStartMs + margin && t < this.#nextYearStartMs - margin) {
      sameYear = true;
    } else if (t < this.#yearStartMs - margin || t >= this.#nextYearStartMs + margin) {
      sameYear = false;
    } else {
      sameYear = zonedParts(d, this.#timeZone).year === this.#nowYear;
    }
    const cacheKey = `dt|${this.#formatLoc}|${this.#timeZone}|${sameYear ? '1' : '0'}`;
    const dtf = getPooledDtf(cacheKey, this.#formatLoc, {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
      timeZone: this.#timeZone,
    });
    return dtf.format(d).replace(/\.$/, '');
  }
}

/* Variant 12a: Fast inboxRows using cached frozen trees + DoneWhenFormatter --------------------- */

const msOf = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

const ENDED_KIND: Record<HandoffOutcome, RowStatusKind> = {
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

/** Drop-in high-speed replacement for `inboxRows` (Variant 12a). */
export function inboxRowsFast(
  threads: readonly ChatThread[],
  unread: ReadonlyMap<string, number>,
  o: InboxRowOptions,
): InboxRow[] {
  const chatTree = clientTreeCached(o.locale, CHAT_AREA_WORDS);
  const workTree = clientTreeCached(o.locale, WORK_AREA_WORDS);
  const w = chatTree.inbox;
  const stageWorking = chatTree.stage.working;
  const hw = workTree.handoff;
  const t3 = T3_CODE_NAME;
  const workingAgentWords = interpolate(stageWorking, { assistant: o.agentName });
  const t3WorkingWords = interpolate(w.t3Working, { t3 });
  const t3FinishingWords = interpolate(hw.lineFinishing, { t3 });
  const t3AskedWords = interpolate(hw.lineAsked, { t3, agentName: o.agentName });
  const t3ApproveWords = interpolate(hw.approve, { t3 });

  const doneWhenFmt = new DoneWhenFormatter(o.now, o.timeZone, o.locale);

  const byRoot = new Map<string, Handoff[]>();
  const handoffs = o.handoffs;
  if (handoffs) {
    for (let i = 0; i < handoffs.length; i++) {
      const h = handoffs[i] as Handoff;
      if (!h.rootId) continue;
      let list = byRoot.get(h.rootId);
      if (!list) {
        list = [];
        byRoot.set(h.rootId, list);
      }
      list.push(h);
    }
  }

  const whoOf = (id: string): string => {
    if (id === o.me) return w.you;
    if (id === o.agentId) return o.agentName;
    return o.nameOf?.(id) || w.someone;
  };

  const computeStatus = (t: ChatThread, handed: readonly Handoff[], live: boolean): RowStatus | null => {
    let needsOk: Handoff | undefined;
    let lastDoing: Handoff | undefined;
    let activeCount = 0;
    for (let i = 0; i < handed.length; i++) {
      const h = handed[i] as Handoff;
      if (h.state === 'ended') continue;
      activeCount++;
      if (needsOk === undefined && h.state === 'needs_ok') needsOk = h;
      if (h.state !== 'checks') lastDoing = h;
    }
    if (t.waiting || needsOk) {
      const line =
        !t.waiting && needsOk
          ? needsOk.asks
            ? interpolate(hw.approveAsks, { t3, asks: needsOk.asks })
            : t3ApproveWords
          : null;
      return { kind: 'waiting', words: w.waitingForYou, named: false, since: null, line };
    }
    if (t.working || live) {
      return { kind: 'working', words: workingAgentWords, named: true, since: null, line: null };
    }
    if (lastDoing) {
      const step = currentStep(lastDoing);
      const said =
        lastDoing.state === 'finishing'
          ? t3FinishingWords
          : lastDoing.state === 'asked'
            ? t3AskedWords
            : t3WorkingWords;
      return {
        kind: 'working',
        words: said,
        named: true,
        since: lastDoing.state === 'working' ? msOf(lastDoing.since) : null,
        line: lastDoing.state === 'asked' ? lastDoing.asks : (step?.text ?? null),
      };
    }
    if (activeCount > 0) {
      return { kind: 'checks', words: w.waitingChecks, named: false, since: null, line: null };
    }
    if (t.handedOver) {
      return { kind: 'working', words: w.working, named: false, since: null, line: null };
    }
    const job = t.job ?? null;
    let outcome: HandoffOutcome | null = job?.outcome ?? null;
    let endedAt = msOf(job?.endedAt);
    for (let i = 0; i < handed.length; i++) {
      const h = handed[i] as Handoff;
      if (h.state !== 'ended' || !h.outcome) continue;
      const at = msOf(h.endedAt);
      if (at !== null && (endedAt === null || at > endedAt)) {
        outcome = h.outcome;
        endedAt = at;
      }
    }
    if (!outcome || endedAt === null) return null;
    const wrote = t.last && t.last.authorId === o.me ? msOf(t.last.at) : null;
    if (wrote !== null && wrote > endedAt) return null;
    const kind = ENDED_KIND[outcome];
    const said = kind === 'done' ? w.done : kind === 'failed' ? w.didntFinish : w.stopped;
    return { kind, words: said, named: false, since: null, line: null };
  };

  const rows: InboxRow[] = new Array(threads.length);
  const EMPTY_HANDED: readonly Handoff[] = [];

  for (let i = 0; i < threads.length; i++) {
    const t = threads[i] as ChatThread;
    const last = t.last;
    let who: string | null;
    let line: string;
    if (last) {
      who = whoOf(last.authorId);
      line = plainLinks(last.text);
    } else if (t.authorId === o.me) {
      who = null;
      line = t.working ? '' : w.noReply;
    } else {
      who = null;
      line = interpolate(w.fromLine, { name: whoOf(t.authorId) });
    }
    const title =
      t.title?.text ||
      plainLinks(threadTitle(t.text)) ||
      (t.authorId === o.me ? w.yourMessage : interpolate(w.messageFrom, { name: whoOf(t.authorId) }));
    const split = splitRepoTitle(title, t.repo?.name);
    const handed = byRoot.get(t.rootId) ?? EMPTY_HANDED;
    const live = o.live?.(t.rootId) ?? false;
    const status = computeStatus(t, handed, live);
    let hasActiveWorkHandoff = false;
    let hasNeedsOkHandoff = false;
    for (let k = 0; k < handed.length; k++) {
      const st = (handed[k] as Handoff).state;
      if (st === 'needs_ok') hasNeedsOkHandoff = true;
      else if (st !== 'ended') hasActiveWorkHandoff = true;
    }
    const working = t.working || live || !!t.handedOver || hasActiveWorkHandoff;
    const waiting = !!t.waiting || status?.kind === 'waiting';

    rows[i] = {
      rootId: t.rootId,
      href: chatThreadHref(t.room, t.rootId),
      title,
      renamed: t.title?.by === 'person',
      who,
      line,
      when: doneWhenFmt.format(t.lastAt),
      unread: t.rootId === o.openRootId ? 0 : (unread.get(t.rootId) ?? 0),
      waiting,
      working,
      status,
      settleable: canSettle(t) && !working && !hasNeedsOkHandoff,
      markable: t.authorId !== o.me || (!!last && last.authorId !== o.me) || t.replyCount > 0,
      shownWho: last && last.authorId === o.agentId ? null : who,
      titleHead: split.head,
      titleTail: split.tail,
      ...threadIconFields(t),
    };
  }
  return rows;
}

/* Variant 12b: WeakMap savedReadData JSON cache + fresh metadata interpolation ------------------ */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const MESSAGE_READS: ReadonlySet<string> = new Set(['messages.list', 'messages.thread']);

function isArchived(v: unknown): boolean {
  if (!isRec(v)) return false;
  if (v.archived === true || (typeof v.archivedAt === 'string' && v.archivedAt !== '')) return true;
  return isRec(v.chat) && typeof v.chat.archivedAt === 'string' && v.chat.archivedAt !== '';
}

function addArchivedConversations(endpointId: string, data: unknown, into: Set<string>): void {
  if (!SAVED_READ_ENDPOINTS.has(endpointId) || !isRec(data)) return;
  if (isRec(data.conversation) && isArchived(data.conversation) && typeof data.conversation.id === 'string') {
    into.add(data.conversation.id);
  }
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

interface CachedDataEntry {
  readonly data: unknown;
  readonly dataJson: string | undefined;
}

const STANDARD_ENTRY_KEYS = new Set(['dehydratedAt', 'state', 'queryKey', 'queryHash']);
const STANDARD_STATE_KEYS = new Set([
  'data',
  'dataUpdateCount',
  'dataUpdatedAt',
  'error',
  'errorUpdateCount',
  'errorUpdatedAt',
  'fetchFailureCount',
  'fetchFailureReason',
  'fetchMeta',
  'isInvalidated',
  'status',
  'fetchStatus',
]);

function hasOnlyStandardKeys(obj: object, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (!allowed.has(keys[i] as string)) return false;
  }
  return true;
}

/**
 * WeakMap cache keyed on `(q.state.data, endpointId)` that caches ONLY `savedReadData` and its
 * `JSON.stringify` output. Fresh envelope metadata (`dehydratedAt`, `dataUpdatedAt`, `dataUpdateCount`,
 * etc.) is ALWAYS interpolated on every call so 304 structural-sharing refetches never go stale.
 */
export class SavedReadsJsonCache {
  readonly #cache = new WeakMap<object, Map<string, CachedDataEntry>>();

  getDataEntry(endpointId: string, rawData: unknown): CachedDataEntry {
    if (rawData === null || typeof rawData !== 'object') {
      const data = savedReadData(endpointId, rawData);
      return { data, dataJson: data === undefined ? undefined : JSON.stringify(data) };
    }
    let byEndpoint = this.#cache.get(rawData);
    if (!byEndpoint) {
      byEndpoint = new Map<string, CachedDataEntry>();
      this.#cache.set(rawData, byEndpoint);
    }
    const hit = byEndpoint.get(endpointId);
    if (hit !== undefined) return hit;

    const data = savedReadData(endpointId, rawData);
    const entry: CachedDataEntry = {
      data,
      dataJson: data === undefined ? undefined : JSON.stringify(data),
    };
    byEndpoint.set(endpointId, entry);
    return entry;
  }
}

function serializeEntryWithCachedData(entry: DehydratedQuery, dataJson: string | undefined): string {
  const s = entry.state;
  // Verify exact standard TanStack Query key shape; fall back to JSON.stringify if any unexpected keys exist.
  if (!hasOnlyStandardKeys(entry, STANDARD_ENTRY_KEYS) || !hasOnlyStandardKeys(s, STANDARD_STATE_KEYS)) {
    return JSON.stringify(entry);
  }
  const entryKeys = Object.keys(entry);
  const stateKeys = Object.keys(s);

  // Build `state` JSON in exact key insertion order of `entry.state`, interpolating cached `dataJson`.
  const stateParts: string[] = [];
  for (let i = 0; i < stateKeys.length; i++) {
    const k = stateKeys[i] as keyof typeof s;
    if (k === 'data') {
      if (dataJson !== undefined) stateParts.push(`"data":${dataJson}`);
    } else if (k === 'fetchFailureCount') {
      stateParts.push('"fetchFailureCount":0');
    } else if (k === 'fetchFailureReason') {
      stateParts.push('"fetchFailureReason":null');
    } else if (k === 'fetchMeta') {
      stateParts.push('"fetchMeta":null');
    } else if (k === 'fetchStatus') {
      stateParts.push('"fetchStatus":"idle"');
    } else {
      const val = s[k];
      if (val !== undefined) {
        stateParts.push(`${JSON.stringify(k)}:${JSON.stringify(val)}`);
      }
    }
  }
  const stateJson = `{${stateParts.join(',')}}`;

  const entryParts: string[] = [];
  for (let i = 0; i < entryKeys.length; i++) {
    const k = entryKeys[i] as keyof DehydratedQuery;
    if (k === 'state') {
      entryParts.push(`"state":${stateJson}`);
    } else {
      const val = entry[k];
      if (val !== undefined) {
        entryParts.push(`${JSON.stringify(k)}:${JSON.stringify(val)}`);
      }
    }
  }
  return `{${entryParts.join(',')}}`;
}

/**
 * Drop-in high-speed replacement for `collectSavedReads` (Variant 12b).
 * Always re-runs cross-query `archived` detection, `savedReadVerdict`, and `keptConversations`.
 */
export function collectSavedReadsFast(
  qc: QueryClient,
  policy: SavedReadPolicy,
  cache: SavedReadsJsonCache,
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
    if (verdict === 'answer' || (verdict === 'carry' && previous?.has(q.queryHash))) {
      verdicts.set(q, { key, verdict });
    }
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

    if (verdict === 'answer') {
      const cached = cache.getDataEntry(key.endpointId, raw.state.data);
      const { state } = raw;
      const atRest =
        state.fetchStatus === 'idle' &&
        state.fetchFailureCount === 0 &&
        state.fetchFailureReason === null &&
        state.fetchMeta === null;
      const entry: DehydratedQuery =
        cached.data === state.data && atRest
          ? raw
          : {
              ...raw,
              state: {
                ...state,
                data: cached.data,
                fetchStatus: 'idle',
                fetchFailureCount: 0,
                fetchFailureReason: null,
                fetchMeta: null,
              },
            };
      const json = serializeEntryWithCachedData(entry, cached.dataJson);
      parts.push({
        hash: q.queryHash,
        endpointId: key.endpointId,
        entry,
        json,
        rank: kept.get(q.queryHash) ?? -1,
        tab: (SAVED_TAB_READS as readonly string[]).indexOf(key.endpointId),
      });
    } else {
      parts.push({
        hash: q.queryHash,
        endpointId: key.endpointId,
        entry: raw,
        json: JSON.stringify(raw),
        rank: kept.get(q.queryHash) ?? -1,
        tab: (SAVED_TAB_READS as readonly string[]).indexOf(key.endpointId),
      });
    }
  }
  return parts;
}

/** Realistic web snapshot budget matching `browserCache.ts`. */
export const WEB_SNAPSHOT_MAX_CHARS = 450_000;

export function serializeSavedReads(
  parts: readonly SavedReadPart[],
  now: number,
  maxChars = WEB_SNAPSHOT_MAX_CHARS,
): string | null {
  if (parts.length === 0) return null;
  const meta = JSON.stringify({
    v: 1,
    savedAt: now,
    scope: { accountId: 'acc_perf', boxId: 'box_perf' },
  });
  const head = `${meta.slice(0, -1)},"state":{"mutations":[],"queries":[`;
  const middle = ']},"etags":[]';
  const tail = '}';
  const shellChars = head.length + middle.length + tail.length;

  let kept: SavedReadPart[] | null = [...parts];
  if (shellChars + savedReadsSize(parts) > maxChars) {
    kept = trimSavedReads(parts, maxChars - shellChars);
  }
  if (!kept?.length) return null;
  const serialized = `${head}${kept.map((p) => p.json).join(',')}${middle}${tail}`;
  return serialized.length <= maxChars ? serialized : null;
}

/* Variant 12b: Pure immutable O(N+K) mergeLogLinesFast ------------------------------------------ */

function binarySearchSeq(sorted: readonly RunLogLine[], target: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const seq = (sorted[mid] as RunLogLine).seq;
    if (seq === target) return true;
    if (seq < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/**
 * Pure immutable drop-in replacement for `mergeLogLines` (Variant 12b).
 * - Fast O(N+K) path (zero `Set`, zero `sort`) when `lines` & `incoming` are non-decreasing and
 *   strictly disjoint (`incoming[0].seq > lines[lines.length - 1].seq`), directly slicing to `cap`.
 * - Preserves exact reference return on no-op, intra-incoming duplicate `seq` retention, and `cap`.
 */
export function mergeLogLinesFast(
  lines: readonly RunLogLine[],
  incoming: readonly RunLogLine[],
  cap = 500,
): RunLogLine[] {
  const kLen = incoming.length;
  if (kLen === 0) return lines as RunLogLine[];

  const nLen = lines.length;
  let linesSorted = true;
  for (let i = 1; i < nLen; i++) {
    if ((lines[i - 1] as RunLogLine).seq > (lines[i] as RunLogLine).seq) {
      linesSorted = false;
      break;
    }
  }

  if (linesSorted) {
    let incomingSorted = true;
    for (let j = 1; j < kLen; j++) {
      if ((incoming[j - 1] as RunLogLine).seq > (incoming[j] as RunLogLine).seq) {
        incomingSorted = false;
        break;
      }
    }

    // Fast path 1: strictly ascending disjoint append (covers >99% of live log streaming ticks).
    if (
      incomingSorted &&
      (nLen === 0 || (incoming[0] as RunLogLine).seq > (lines[nLen - 1] as RunLogLine).seq)
    ) {
      const total = nLen + kLen;
      const drop = total > cap ? total - cap : 0;
      const keepLen = total - drop;
      const out = new Array<RunLogLine>(keepLen);
      let pos = 0;
      if (drop < nLen) {
        for (let i = drop; i < nLen; i++) out[pos++] = lines[i] as RunLogLine;
        for (let j = 0; j < kLen; j++) out[pos++] = incoming[j] as RunLogLine;
      } else {
        const incStart = drop - nLen;
        for (let j = incStart; j < kLen; j++) out[pos++] = incoming[j] as RunLogLine;
      }
      return out;
    }

    // Fast path 2: sorted `lines`, filter `incoming` via binary search (zero Set allocation) & two-pointer merge.
    const fresh: RunLogLine[] = [];
    for (let j = 0; j < kLen; j++) {
      const item = incoming[j] as RunLogLine;
      if (!binarySearchSeq(lines, item.seq)) fresh.push(item);
    }
    if (fresh.length === 0) return lines as RunLogLine[];
    if (!incomingSorted) fresh.sort((a, b) => a.seq - b.seq);

    const total = nLen + fresh.length;
    const drop = total > cap ? total - cap : 0;
    const out = new Array<RunLogLine>(total - drop);
    let i = 0;
    let j = 0;
    let seen = 0;
    let pos = 0;
    while (i < nLen && j < fresh.length) {
      const a = lines[i] as RunLogLine;
      const b = fresh[j] as RunLogLine;
      let pick: RunLogLine;
      if (a.seq <= b.seq) {
        pick = a;
        i++;
      } else {
        pick = b;
        j++;
      }
      if (seen >= drop) out[pos++] = pick;
      seen++;
    }
    while (i < nLen) {
      if (seen >= drop) out[pos++] = lines[i] as RunLogLine;
      i++;
      seen++;
    }
    while (j < fresh.length) {
      if (seen >= drop) out[pos++] = fresh[j] as RunLogLine;
      j++;
      seen++;
    }
    return out;
  }

  // Fallback for unsorted `lines`: exact baseline semantics.
  const known = new Set(lines.map((l) => l.seq));
  const fresh = incoming.filter((l) => !known.has(l.seq));
  if (!fresh.length) return lines as RunLogLine[];
  const merged = [...lines, ...fresh].sort((a, b) => a.seq - b.seq);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}
