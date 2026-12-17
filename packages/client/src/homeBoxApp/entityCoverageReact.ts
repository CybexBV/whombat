/**
 * Entity coverage in React (Home API 2.27, `migration.entities`, `docs/contracts/home-move-in.md`): the summary with who
 * may see or choose, the queue and the owner's entries a page at a time, one entry's checks, and the owner's preview
 * and confirmation of the next fixed list. Works in React DOM and React Native; `entityCoverage.ts` turns what it reads
 * into words.
 *
 * The summary and the queue are asked by owners and admins on any route; entries and the fixed list only by the owner
 * connected on the home network or the box's own Link. A preview's token stays in memory for the Home box that gave it
 * and is sent once, by the owner's Confirm, with a new request id. When that answer doesn't come, the same request
 * with the same token goes again only when the owner presses Try again, and only while the token holds; after that the
 * coverage is read again and the owner previews again. Nothing is sent again by itself.
 */
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ENTITY_BASELINE_CONFIRM_SECONDS,
  type EntityBaselineAccept,
  type EntityBaselinePreview,
  type EntityQueueBucket,
  type EntityRefusal,
  type EntityRow,
  entityBaselineConfirmInput,
  type HeldEntityBaselinePreview,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type MigrationEntitiesOutput,
  type RequestId,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeEntitiesAccess,
  type HomeEntityFilter,
  type HomeEntityQueueFilter,
  homeEntitiesAccess,
  homeEntitiesEntriesInput,
  homeEntitiesFreshUntil,
  homeEntitiesLocalRoute,
  homeEntitiesMayRead,
  homeEntitiesQueueInput,
  homeEntitiesSpoken,
  homeEntityPreviewInput,
} from './entityCoverage';
import { homeAppQueryKey } from './reactBase';

const CALL = 'migration.entities' as const;
const SUMMARY_KEY = homeAppQueryKey(CALL, { action: 'summary' });
/** Where a confirmation whose answer didn't come waits for Try again: outside the reads, so reading again keeps it. */
const PENDING_KEY = [QUERY_ROOT, 'homeBoxEntitiesPending'] as const;
/** A lost confirmation is kept no longer than its token could hold. */
const PENDING_KEPT_MS = ENTITY_BASELINE_CONFIRM_SECONDS * 1000 + 60_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The Home box refused a read or a change: nothing changed, and `revision` is the coverage's now. */
export class HomeEntitiesRefused extends Error {
  readonly why: EntityRefusal;
  readonly revision: number;
  constructor(why: EntityRefusal, revision: number) {
    super(`Home box entity coverage: ${why}`);
    this.name = 'HomeEntitiesRefused';
    this.why = why;
    this.revision = revision;
  }
}

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && !(error instanceof HomeEntitiesRefused) && failureCount < 1;
}

function isEntitiesRead(key: readonly unknown[], keepSummary: boolean): boolean {
  const c = key[2] as { call?: unknown } | undefined;
  if (key[0] !== QUERY_ROOT || key[1] !== 'homeBox' || c?.call !== CALL) return false;
  return !keepSummary || (key[3] as { action?: unknown } | undefined)?.action !== 'summary';
}

/** Reads the coverage again: every list and entry, and the summary too unless a change just answered with it. */
export function readHomeEntitiesAgain(qc: QueryClient, keepSummary = false): void {
  void qc.invalidateQueries({ predicate: (q) => isEntitiesRead(q.queryKey, keepSummary) });
}

function expect<S extends MigrationEntitiesOutput['status']>(
  out: MigrationEntitiesOutput,
  status: S,
): Extract<MigrationEntitiesOutput, { status: S }> {
  if (out.status === 'refused') throw new HomeEntitiesRefused(out.why, out.revision);
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<MigrationEntitiesOutput, { status: S }>;
}

/* The summary, and who may see or choose ------------------------------------------------------------------------- */

export interface HomeEntitiesOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * What a page shows of entity coverage now: `older` below 2.27, nothing for a member, else the summary with whether the
 * owner may open entries and move the fixed list. A summary worked out more than two minutes ago stops offering the
 * owner's choice on time (the page re-renders then); nothing reads again by itself, the person presses Read again.
 */
export function useHomeEntities(api: HomeAppApi | null, o: HomeEntitiesOptions) {
  const spoken = homeEntitiesSpoken(o.version);
  const mayRead = homeEntitiesMayRead(o.role);
  const summary = useQuery({
    queryKey: SUMMARY_KEY,
    queryFn: async (): Promise<MigrationEntitiesOutput> => {
      if (!api) throw unreachable();
      return api.call(CALL, { action: 'summary' });
    },
    enabled: api !== null && spoken && mayRead && o.enabled !== false,
    retry: retryReadOnce,
  });
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  // A new answer is judged against the clock as it is now.
  useEffect(() => {
    if (summary.dataUpdatedAt > 0) setNow(Date.now());
  }, [summary.dataUpdatedAt]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: who asks, or how, changed: judge the summary against the clock again
  useEffect(() => setNow(Date.now()), [o.connected, o.route, o.role]);
  const access: HomeEntitiesAccess = useMemo(
    () =>
      homeEntitiesAccess(o.version, summary.data ?? null, now, {
        role: o.role ?? null,
        route: o.route ?? null,
        connected: o.connected,
      }),
    [o.version, summary.data, now, o.role, o.route, o.connected],
  );
  const freshUntil =
    access.view === 'coverage' && access.current ? homeEntitiesFreshUntil(access.summary) : null;
  useEffect(() => {
    if (freshUntil === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, freshUntil - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [freshUntil]);
  const readAgain = useCallback(() => {
    setNow(Date.now());
    readHomeEntitiesAgain(qc);
  }, [qc]);
  return {
    access,
    /** The first read hasn't answered yet. */
    loading: spoken && mayRead && summary.isPending && summary.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: summary.data === undefined ? summary.error : null,
    reading: summary.isFetching,
    readAgain,
    now,
  };
}

/**
 * Whether the owner's part may be asked now: the owner, connected on the home network or the box's own Link. Offline a
 * page keeps what it read there and asks nothing.
 */
export function homeEntitiesOwnerMayAsk(
  o: Pick<HomeEntitiesOptions, 'role' | 'route' | 'connected'>,
): boolean {
  return o.role === 'owner' && o.connected && homeEntitiesLocalRoute(o.route);
}

/* Lists, a page at a time ---------------------------------------------------------------------------------------- */

type AnyPage = { revision: number; next: string | null };
/** How many times in a row a list starts over after the coverage changed under it, before it says so and stops. */
const RESTARTS_MAX = 3;

/**
 * One list a page at a time, in the Home box's order: `more` reads on while a page's cursor says there's more. When
 * the coverage changed under a cursor (`stale`), or pages and summary name different revisions, the list starts over
 * from the first page and says so (`restarted`).
 */
function useEntityPages<T>(
  api: HomeAppApi | null,
  status: 'queue' | 'entries',
  input: Record<string, unknown>,
  itemsOf: (page: AnyPage) => readonly T[],
  keyOf: (item: T) => string,
  revision: number | null,
  enabled: boolean,
) {
  const qc = useQueryClient();
  const key = homeAppQueryKey(CALL, input);
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }): Promise<AnyPage> => {
      if (!api) throw unreachable();
      const out = await api.call(CALL, { ...input, ...(pageParam ? { after: pageParam } : {}) } as never);
      return expect(out as MigrationEntitiesOutput, status) as unknown as AnyPage;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0]?.revision ?? null;
  const mixed = pages.some((p) => p.revision !== first);
  const staleCursor = query.error instanceof HomeEntitiesRefused && query.error.why === 'stale';
  const restarts = useRef(0);
  const [restarted, setRestarted] = useState(false);
  const keyText = JSON.stringify(key);
  useEffect(() => {
    if (query.isFetching) return;
    // The summary moved on: read the list from its start. The list moved on: read the summary.
    const behind = first !== null && revision !== null && first < revision;
    if (first !== null && revision !== null && first > revision)
      void qc.invalidateQueries({ queryKey: SUMMARY_KEY });
    if (!(staleCursor || mixed || behind)) {
      if (!query.isError) restarts.current = 0;
      return;
    }
    if (restarts.current >= RESTARTS_MAX) return;
    restarts.current += 1;
    setRestarted(true);
    void qc.resetQueries({ queryKey: JSON.parse(keyText), exact: true });
  }, [qc, keyText, staleCursor, mixed, first, revision, query.isFetching, query.isError]);
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const page of pages)
      for (const item of itemsOf(page)) {
        const k = keyOf(item);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(item);
        }
      }
    return out;
  }, [pages, itemsOf, keyOf]);
  return {
    items,
    /** The revision the pages were read at; null before the first page. */
    revision: mixed ? null : first,
    loading: query.isPending && query.fetchStatus !== 'idle',
    /** A failure other than a list that started over, while nothing or only part is shown. */
    error: staleCursor && restarts.current < RESTARTS_MAX ? null : query.error,
    hasMore: query.hasNextPage && enabled,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (enabled && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    /** The list started over because the coverage changed while it was read. */
    restarted,
    dismissRestarted: () => setRestarted(false),
    refetch: () => void query.refetch(),
  };
}
export type HomeEntityPages<T> = ReturnType<typeof useEntityPages<T>>;

type PageOf<S extends 'queue' | 'entries'> = Extract<MigrationEntitiesOutput, { status: S }>;
const bucketsOf = (p: AnyPage) => (p as PageOf<'queue'>).buckets;
const rowsOf = (p: AnyPage) => (p as PageOf<'entries'>).rows;
const byBucket = (b: EntityQueueBucket) =>
  JSON.stringify([
    b.tier,
    b.family,
    b.track,
    b.platform,
    b.domain,
    b.gap,
    b.phase,
    b.blocker,
    b.locality,
    b.unsupported,
  ]);
const byEntry = (r: EntityRow) => r.entry;

/** The queue's buckets, most urgent first: owners and admins, any route. Filters only narrow. */
export function useHomeEntityQueue(
  api: HomeAppApi | null,
  filter: HomeEntityQueueFilter,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homeEntitiesQueueInput(filter);
  return useEntityPages(api, 'queue', input, bucketsOf, byBucket, revision, enabled);
}

/** The owner's entries in the queue's order, independent ones last. Filters only narrow. */
export function useHomeEntityEntries(
  api: HomeAppApi | null,
  filter: HomeEntityFilter,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homeEntitiesEntriesInput(filter);
  return useEntityPages(api, 'entries', input, rowsOf, byEntry, revision, enabled);
}

/** One entry with every check it needs, read when opened (the owner's). */
export function useHomeEntity(api: HomeAppApi | null, entry: string | null) {
  return useQuery({
    queryKey: homeAppQueryKey(CALL, { action: 'entry', entry }),
    queryFn: async () => {
      if (!api || !entry) throw unreachable();
      return expect(await api.call(CALL, { action: 'entry', entry }), 'entry');
    },
    enabled: api !== null && entry !== null,
    retry: retryReadOnce,
  });
}

/* The owner's fixed list ------------------------------------------------------------------------------------------ */

type Held = HeldEntityBaselinePreview & { request: RequestId; revision: number };
type Pending = Held & { preview: EntityBaselinePreview };
type Saved = Extract<MigrationEntitiesOutput, { status: 'saved' }>;

export type HomeEntityBaselineFlow =
  | { status: 'idle' }
  | { status: 'previewing'; accept: EntityBaselineAccept }
  /**
   * What the next fixed list would be. `held`: its token is kept, so Confirm may send it once. `lapsed`: the token is
   * gone because it ran out or the coverage moved on since; the owner previews again.
   */
  | { status: 'preview'; preview: EntityBaselinePreview; held: boolean; lapsed: 'expired' | 'moved' | null }
  | { status: 'confirming'; preview: EntityBaselinePreview }
  /** Saved, or (`again`) already saved by this same request; the summary is the coverage now. */
  | { status: 'saved'; saved: Saved }
  /** Nothing changed; the coverage is read again before the owner previews again. */
  | { status: 'refused'; why: EntityRefusal; at: 'preview' | 'confirm' }
  /** No answer came: unknown whether it was saved. Try again sends the same request with the same token. */
  | { status: 'lost'; preview: EntityBaselinePreview }
  /** No answer came and the token ran out: the coverage is read again, and the owner checks what it says. */
  | { status: 'unknown' }
  /** The Home box answered with an error: nothing was saved. */
  | { status: 'failed'; error: unknown; at: 'preview' | 'confirm' };

/** Errors that leave it unknown whether the Home box got the confirmation. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/**
 * The owner's next fixed list, for one Home box: `preview` asks what it would be and keeps its token; `confirm` sends
 * that token once with a new request id; `retry` sends a lost confirmation again exactly as it was while its token
 * holds; `cancel` forgets a preview. A preview whose token ran out, or whose coverage moved past the revision it was
 * made at, can't be confirmed. Switching Home box drops the token at once.
 */
export function useHomeEntityBaseline(api: HomeAppApi | null, box: string, revision: number | null) {
  const qc = useQueryClient();
  const held = useRef<Held | null>(null);
  const pendingOf = useCallback((): Pending | null => {
    const p = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
    return p && p.box === box ? p : null;
  }, [qc, box]);
  const [state, setState] = useState<HomeEntityBaselineFlow>(() => {
    const p = pendingOf();
    return p ? { status: 'lost', preview: p.preview } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    qc.setQueryDefaults(PENDING_KEY, { gcTime: PENDING_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  // Another Home box: nothing of this one's preview or token goes with it.
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    held.current = null;
    const p = pendingOf();
    setState(p ? { status: 'lost', preview: p.preview } : { status: 'idle' });
  }, [box, pendingOf]);
  const hold = useCallback((p: Pending | null) => qc.setQueryData(PENDING_KEY, p), [qc]);

  const lapse = useCallback((why: 'expired' | 'moved') => {
    held.current = null;
    setState((s) => (s.status === 'preview' && !s.lapsed ? { ...s, held: false, lapsed: why } : s));
  }, []);
  // The token runs out at its time: Confirm stops being offered then, not when the owner presses it.
  const expiresAt =
    state.status === 'preview' && state.held && held.current ? Date.parse(held.current.expires) : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const id = setTimeout(() => lapse('expired'), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(id);
  }, [expiresAt, lapse]);
  // The coverage moved on since the preview: confirming it would only be refused as stale.
  const previewRevision = state.status === 'preview' && !state.lapsed ? state.preview.revision : null;
  useEffect(() => {
    if (previewRevision !== null && revision !== null && previewRevision !== revision) lapse('moved');
  }, [previewRevision, revision, lapse]);

  const preview = useCallback(
    async (at: number, accept: EntityBaselineAccept): Promise<HomeEntityBaselineFlow> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = box;
      inFlight.current = true;
      held.current = null;
      setState({ status: 'previewing', accept });
      let next: HomeEntityBaselineFlow;
      try {
        const out = await api.call(CALL, homeEntityPreviewInput(at, accept));
        if (boxRef.current !== from) return { status: 'idle' };
        if (out.status === 'preview') {
          held.current = {
            box: from,
            confirm: out.confirm,
            expires: out.expires,
            request: newControlRequest(),
            revision: out.revision,
          };
          next = { status: 'preview', preview: out, held: true, lapsed: null };
        } else if (out.status === 'refused') {
          readHomeEntitiesAgain(qc);
          next = { status: 'refused', why: out.why, at: 'preview' };
        } else {
          next = { status: 'failed', error: new Error(`unexpected ${out.status}`), at: 'preview' };
        }
      } catch (error) {
        if (boxRef.current !== from) return { status: 'idle' };
        next = { status: 'failed', error, at: 'preview' };
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, qc],
  );

  const send = useCallback(
    async (p: Pending): Promise<HomeEntityBaselineFlow> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const input = entityBaselineConfirmInput(p, p.box, Date.now(), p.request);
      if (!input) {
        // The token ran out while its answer was lost: what happened is read, never sent again.
        hold(null);
        readHomeEntitiesAgain(qc);
        const next: HomeEntityBaselineFlow = { status: 'unknown' };
        setState(next);
        return next;
      }
      inFlight.current = true;
      setState({ status: 'confirming', preview: p.preview });
      let next: HomeEntityBaselineFlow;
      try {
        const out = await api.call(CALL, input);
        if (boxRef.current !== p.box) return { status: 'idle' };
        hold(null);
        if (out.status === 'saved') {
          qc.setQueryData(SUMMARY_KEY, {
            status: 'summary',
            summary: out.summary,
          } satisfies MigrationEntitiesOutput);
          readHomeEntitiesAgain(qc, true);
          next = { status: 'saved', saved: out };
        } else if (out.status === 'refused') {
          readHomeEntitiesAgain(qc);
          next = { status: 'refused', why: out.why, at: 'confirm' };
        } else {
          next = { status: 'failed', error: new Error(`unexpected ${out.status}`), at: 'confirm' };
        }
      } catch (error) {
        if (boxRef.current !== p.box) return { status: 'idle' };
        if (answerLost(error)) {
          next = { status: 'lost', preview: p.preview };
        } else {
          hold(null);
          readHomeEntitiesAgain(qc);
          next = { status: 'failed', error, at: 'confirm' };
        }
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, qc, hold],
  );

  const confirm = useCallback(async (): Promise<HomeEntityBaselineFlow> => {
    const h = held.current;
    if (!h || state.status !== 'preview' || !state.held || state.lapsed) return state;
    if (!(Date.now() < Date.parse(h.expires))) {
      lapse('expired');
      return state;
    }
    // The token leaves the page's hands now: only Try again of this same request may send it again.
    held.current = null;
    const p: Pending = { ...h, preview: state.preview };
    hold(p);
    return send(p);
  }, [state, send, hold, lapse]);

  const retry = useCallback(async (): Promise<HomeEntityBaselineFlow> => {
    const p = pendingOf();
    return p ? send(p) : { status: 'idle' };
  }, [pendingOf, send]);

  /** Forgets a preview's token; a confirmation on its way or lost stays until it is answered. */
  const cancel = useCallback(() => {
    setState((s) => {
      if (s.status === 'confirming' || s.status === 'lost' || s.status === 'previewing') return s;
      held.current = null;
      return { status: 'idle' };
    });
  }, []);

  return {
    state,
    preview,
    confirm,
    retry,
    cancel,
    /** A preview or a confirmation is on its way. */
    sending: state.status === 'previewing' || state.status === 'confirming',
    /** Confirm may be pressed now. */
    mayConfirm: state.status === 'preview' && state.held && state.lapsed === null,
  };
}
