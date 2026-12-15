/**
 * The last-seen burrow, kept between launches (AP-717): the app opens at once with Chat's threads, Home's overview, the
 * tab bar's badges, the conversations and the agent it showed last time while the connection comes up, and refreshes
 * them when it is. Only an allowlist of reads is kept (`PERSISTED_ENDPOINTS`): nothing from the Vault, sign-ins, tokens,
 * devices or settings — no secret ever reaches the disk — a conversation keeps its newest page of messages, Chat its
 * newest page of threads and a pinned widget a thinned line. Sealed in the `SecureBox` (encrypted, key in the
 * keystore) under the storage scope (`managed:<org>/<Whombat>`), with the account scope it was saved under: a session
 * that opens as another account (or with other permissions) drops it. A week-old copy isn't shown.
 *
 * Saved when the app goes to the background and otherwise at most once a minute (AP-928): realtime keeps changing the
 * cache, and each save serializes and seals the whole copy on the JS thread. Each read is serialized once (AP-929): the
 * size check adds up the parts, and the copy's JSON is put together from them. A save is skipped when no kept read
 * changed since the last one (a refetch that brought the same answer keeps the same data), and only the conversations
 * on screen and the few most recent are kept: the copy is what the next start decrypts and parses before its first
 * screen (docs/app/decisions/ios-crypto-speed.md).
 */
import { type DehydratedState, hydrate, type QueryClient } from '@tanstack/query-core';
import {
  changesUnconfirmed,
  collectSavedReads,
  parseKey,
  restorableSavedReads,
  SAVED_CONVERSATIONS,
  SAVED_WIDGET_POINTS,
  type SavedReadPart,
  savedReadPolicy,
  savedReadVerdict,
  shouldSaveRead,
  trimSavedReads,
} from '@whombat/client/query';
import { DEFAULT_LOCALE } from '@whombat/core/i18n';
import type { SecureBox } from './secureBox';
import { shortAge } from './syncLog';

type DehydratedQuery = DehydratedState['queries'][number];

/**
 * The reads the app opens with: the tabs' (Chat's threads and what is new in them, the rooms behind the tab bar's
 * badges, Home's overview and Needs you) and the conversations'. None carries a secret: titles, the start of messages,
 * counts, what needs the person and the pinned widgets' readings. Narrower than the web's: the shared policy
 * (`@whombat/client/query`, `savedReads.ts`) decides the rest, and never keeps more than this.
 */
export const PERSISTED_ENDPOINTS: ReadonlySet<string> = new Set([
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
  'home.overview',
  'codeProjects.list',
]);

const POLICY = savedReadPolicy(PERSISTED_ENDPOINTS);

/** A pinned widget's line keeps at most this many readings in the copy, spread over its whole day. */
export const KEPT_WIDGET_POINTS = SAVED_WIDGET_POINTS;

/** The file's name in the box. */
export const QUERY_CACHE_NAME = 'queries';
/** Older copies are dropped rather than shown. */
export const MAX_AGE_MS = 7 * 24 * 3600_000;
/**
 * A copy larger than this (JSON characters) keeps none of the tabs' reads, then fewer conversations, then none; a larger
 * one still isn't saved.
 */
export const MAX_CHARS = 400_000;
/** The conversations (and threads) whose newest messages are kept: those on screen first, then the most recent. */
export const KEPT_CONVERSATIONS = SAVED_CONVERSATIONS;

export interface PersistedQueries {
  v: 1;
  savedAt: number;
  /** The account scope (`scopeKey`) the data belongs to; null before the session said. */
  account: string | null;
  state: DehydratedState;
  locale?: string;
}

/**
 * True for a read the copy may write as it is now: on the list, asked the way a tab asks it, and answered by the box
 * (not archived, not on its way, no refresh failed since). A read whose refresh couldn't reach the box keeps the version
 * the copy already holds instead.
 */
export function shouldPersistQuery(query: Parameters<typeof shouldSaveRead>[1]): boolean {
  return shouldSaveRead(POLICY, query);
}

const isOverview = (queryKey: readonly unknown[]) => parseKey(queryKey)?.endpointId === 'home.overview';

const isMessages = (queryKey: readonly unknown[]) => {
  const id = parseKey(queryKey)?.endpointId;
  return id === 'messages.list' || id === 'messages.thread';
};

/**
 * What gets saved now, as the JSON of a `PersistedQueries`: the reads the policy keeps, newest pages only, the
 * `KEPT_CONVERSATIONS` most important conversations' messages; the least important of those are left out while that
 * is too large, and nothing is saved when it still is.
 */
export function snapshotJson(
  qc: QueryClient,
  account: string | null,
  now: number,
  opened: ReadonlyMap<string, number> = new Map(),
): string | null {
  return snapshot(qc, account, now, opened).json;
}

/** `snapshotJson`, and the entries the copy kept (by query hash). */
function snapshot(
  qc: QueryClient,
  account: string | null,
  now: number,
  opened: ReadonlyMap<string, number>,
  locale?: string,
  previous?: ReadonlyMap<string, DehydratedQuery>,
): { json: string | null; kept: Map<string, DehydratedQuery> } {
  const parts = collectSavedReads(qc, POLICY, { opened, ...(previous && { previous }) });
  // The copy around its reads: `{"v":1,…,"state":{"mutations":[],"queries":[` … `]}}`.
  const meta = JSON.stringify({ v: 1, savedAt: now, account, ...(locale && { locale }) } satisfies Omit<
    PersistedQueries,
    'state'
  >);
  const head = `${meta.slice(0, -1)},"state":{"mutations":[],"queries":[`;
  const tail = ']}}';
  const keep: SavedReadPart[] | null = parts.length
    ? trimSavedReads(parts, MAX_CHARS - head.length - tail.length)
    : null;
  // Nothing to keep, or too large: no copy.
  if (!keep?.length) return { json: null, kept: new Map() };
  return {
    json: `${head}${keep.map((p) => p.json).join(',')}${tail}`,
    kept: new Map(keep.map((p) => [p.hash, p.entry])),
  };
}

/** A saved copy that may be shown: this format, not too old. */
export function usableSnapshot(saved: PersistedQueries | null, now: number): PersistedQueries | null {
  if (saved?.v !== 1 || !saved.state || !Array.isArray(saved.state.queries)) return null;
  if (!(now - saved.savedAt < MAX_AGE_MS)) return null;
  return saved;
}

/** At most this often a change is saved while the app is in the foreground (AP-928). */
export const SAVE_EVERY_MS = 60_000;

export interface QueryPersister {
  /** Puts the saved copy into the cache (before the first screen). The account it was saved for, or null. */
  restore(): Promise<string | null>;
  /** Saves after changes, at most every `throttleMs`; returns the stop function. */
  start(): () => void;
  /** Saves now (going to the background). */
  flush(): Promise<void>;
  setLocale(locale: string): void;
}

export function createQueryPersister(input: {
  qc: QueryClient;
  box: SecureBox;
  /** The storage scope: `managed:<org>/<Whombat>`. */
  scope: string;
  /** The account scope now (`scopeKey` of the session's scope); null while it isn't known. */
  account: () => string | null;
  initialLocale?: Promise<string | null>;
  now?: () => number;
  throttleMs?: number;
  /** Notes what was read back at start (this phone's sync log). */
  log?: (text: string) => void;
}): QueryPersister {
  const { qc, box, scope } = input;
  const now = input.now ?? Date.now;
  const throttleMs = input.throttleMs ?? SAVE_EVERY_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let locale: string | undefined;
  let diskWork = Promise.resolve();
  const write = (work: () => Promise<void>) => {
    diskWork = diskWork.then(work).catch(() => {});
    return diskWork;
  };
  // Each kept read's data as last saved (or restored), by query hash: a refetch that brought the same answer keeps
  // the same data (structural sharing), so only a real change makes the copy out of date.
  let saved = new Map<string, unknown>();
  // The entries the copy on the phone holds, by query hash: a read whose refresh couldn't reach the box keeps its own.
  let held = new Map<string, DehydratedQuery>();
  // Nothing saved yet in this run (and nothing restored): the first save writes.
  let dirty = true;
  // The copy read back held reads this version leaves out: the next save, soon, writes it without them.
  let pruned = false;
  // The conversations kept in the last copy, and when each conversation was last opened or changed in this run.
  let keptLast = new Set<string>();
  const opened = new Map<string, number>();

  const remember = () => {
    saved = new Map(
      qc
        .getQueryCache()
        .getAll()
        .filter(shouldPersistQuery)
        .map((q) => [q.queryHash, q.state.data]),
    );
  };

  const save = async () => {
    timer = null;
    if (stopped || !dirty) return;
    // A change made here that the box hasn't answered yet would be saved as if it had: the save waits for the answer.
    if (changesUnconfirmed(qc)) return;
    // Nothing is saved before the session said whose data it is.
    const account = input.account();
    if (!account) return;
    dirty = false;
    pruned = false;
    const { json, kept } = snapshot(qc, account, now(), opened, locale, held);
    remember();
    held = kept;
    keptLast = new Set([...kept.values()].filter((q) => isMessages(q.queryKey)).map((q) => q.queryHash));
    // Nothing to keep, or too large to keep: the copy on the phone goes too, else every start opens with it however old
    // it gets.
    await write(async () => {
      if (json) await box.saveJson(scope, QUERY_CACHE_NAME, json);
      else await box.remove(scope, QUERY_CACHE_NAME);
    });
  };
  const later = () => {
    timer ??= setTimeout(() => void save(), throttleMs);
  };

  return {
    async restore() {
      const [loaded, cachedLocale] = await Promise.all([
        box.load<PersistedQueries>(scope, QUERY_CACHE_NAME).catch(() => null),
        input.initialLocale,
      ]);
      if (locale === undefined && input.initialLocale) locale = cachedLocale ?? DEFAULT_LOCALE;
      const saved = usableSnapshot(loaded, now());
      if (!saved) {
        if (loaded) input.log?.('copy not read back: too old or of another format');
        return null;
      }
      if ((saved.locale ?? DEFAULT_LOCALE) !== (locale ?? DEFAULT_LOCALE)) return null;
      // Checked again as it is read back: a copy an earlier version wrote may hold reads this one doesn't keep.
      const cache = qc.getQueryCache();
      const allowed = restorableSavedReads(POLICY, saved.state.queries);
      // A late disk read may have lost the race against an access refusal. It must not put
      // that answer back in the next snapshot, even if the next refresh is offline.
      const kept = allowed.filter((q) => {
        const current = cache.get(q.queryHash);
        return !current || current.state.status === 'pending' || savedReadVerdict(POLICY, current) !== 'drop';
      });
      if (kept.length !== allowed.length) void write(() => box.remove(scope, QUERY_CACHE_NAME));
      // Leave both live answers and live errors in place. A pending read can show its last answer.
      const queries = kept.filter((q) => {
        const now = cache.get(q.queryHash);
        return !now || now.state.status === 'pending';
      });
      try {
        hydrate(qc, { mutations: [], queries });
      } catch {
        return null;
      }
      // The copy is what the phone showed when it was saved, however recently it was read then (live updates kept
      // changing it after): each of its reads is owed a new one. A screen showing it asks as it opens or comes into
      // view, and the connection asks for those on screen as it opens (`refetchOwedReads`).
      for (const q of queries) cache.get(q.queryHash)?.invalidate();
      const left = saved.state.queries.length - kept.length;
      input.log?.(
        `copy read back: ${queries.length} reads${left ? `, ${left} left out` : ''}, saved ${shortAge(now() - saved.savedAt)} ago`,
      );
      // What was just read back is what the copy holds; reads it left out leave the phone with the next save.
      remember();
      held = new Map(kept.map((q) => [q.queryHash, q]));
      keptLast = new Set(kept.filter((q) => isMessages(q.queryKey)).map((q) => q.queryHash));
      pruned = left > 0;
      dirty = pruned;
      return saved.account;
    },
    start() {
      stopped = false;
      const off = qc.getQueryCache().subscribe((event) => {
        const q = event.query;
        if (event.type === 'observerAdded' && isMessages(q.queryKey)) {
          opened.set(q.queryHash, now());
          // A conversation the copy left out is now among the ones it keeps.
          if (q.state.status === 'success' && !keptLast.has(q.queryHash)) {
            dirty = true;
            later();
          }
          return;
        }
        if (event.type !== 'updated') return;
        const { type } = event.action;
        if (type !== 'success' && type !== 'error') return;
        const verdict = savedReadVerdict(POLICY, q);
        // A refusal must survive another offline refresh and an unrelated, possibly paused, change.
        if (verdict === 'drop' && held.delete(q.queryHash)) {
          dirty = true;
          if (changesUnconfirmed(qc) || !input.account()) {
            held.clear();
            void write(() => box.remove(scope, QUERY_CACHE_NAME));
          } else {
            if (timer) clearTimeout(timer);
            void save();
          }
          return;
        }
        if (verdict !== 'answer') return;
        if (saved.has(q.queryHash) && saved.get(q.queryHash) === q.state.data) return;
        if (isMessages(q.queryKey)) opened.set(q.queryHash, now());
        dirty = true;
        // Home's overview changes every minute (its time, the widgets' readings): it goes with the next other change, or
        // when the app goes to the background, rather than sealing the whole copy again each time.
        if (!isOverview(q.queryKey)) later();
      });
      // A save that waited for the box to answer a change made here goes once it has.
      const offChanges = qc.getMutationCache().subscribe((event) => {
        if (event.type === 'updated' && dirty && !changesUnconfirmed(qc)) later();
      });
      if (pruned) later();
      return () => {
        stopped = true;
        off();
        offChanges();
        if (timer) clearTimeout(timer);
        timer = null;
      };
    },
    setLocale(next) {
      if ((locale ?? DEFAULT_LOCALE) === next) return;
      locale = next;
      dirty = true;
      // The copy in the other language goes, and nothing of it is carried into the next one.
      held = new Map();
      void write(() => box.remove(scope, QUERY_CACHE_NAME));
    },
    async flush() {
      if (timer) clearTimeout(timer);
      await save();
      await diskWork;
    },
  };
}
