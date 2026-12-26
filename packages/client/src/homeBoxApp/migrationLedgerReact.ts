/**
 * The move's ledger in React (Home API 2.24, `migration.ledger`, `docs/contracts/home-move-in.md`): the versioned
 * summary and who may see or choose, each list a page at a time, one automation's details, and the owner's three
 * changes. Works in React DOM and React Native; `migrationLedger.ts` turns what it reads into words.
 *
 * A change is sent once per press and never again by itself. When its answer doesn't come, the same change goes again
 * only when the owner presses Try again, with the same request id at the same revision, so the Home box answers it as
 * the first time instead of making it twice. That lost change is kept in the box's own query cache, so leaving the page
 * and coming back still offers Try again rather than a second, new request.
 */
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  LedgerGroup,
  LedgerOriginal,
  LedgerRefusal,
  LedgerSummary,
  LedgerTask,
  MigrationLedgerOutput,
  RequestId,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeLedgerAccess,
  type HomeLedgerChange,
  type HomeLedgerFilter,
  homeLedgerAccess,
  homeLedgerChangeInput,
  homeLedgerChangeKey,
  homeLedgerFreshUntil,
  homeLedgerMayRead,
  homeLedgerOriginalsInput,
  homeLedgerSpoken,
} from './migrationLedger';
import { homeAppQueryKey } from './reactBase';

const CALL = 'migration.ledger' as const;
/** Every read of the ledger, whatever its input. */
export const HOME_LEDGER_READS = [QUERY_ROOT, 'homeBox', { call: CALL }] as const;
const SUMMARY_KEY = homeAppQueryKey(CALL, { action: 'summary' });
/** Where a change whose answer didn't come waits for Try again: outside the reads, so reading again keeps it. */
const PENDING_KEY = [QUERY_ROOT, 'homeBoxLedgerPending'] as const;
/** How long a lost change waits for Try again after its page is gone. */
const PENDING_KEPT_MS = 30 * 60_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The Home box refused a read or a change: nothing changed, and `revision` is the ledger's now. */
export class HomeLedgerRefused extends Error {
  readonly why: LedgerRefusal;
  readonly revision: number;
  constructor(why: LedgerRefusal, revision: number) {
    super(`Home box ledger: ${why}`);
    this.name = 'HomeLedgerRefused';
    this.why = why;
    this.revision = revision;
  }
}

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && !(error instanceof HomeLedgerRefused) && failureCount < 1;
}

function isLedgerRead(key: readonly unknown[], keepSummary: boolean): boolean {
  const call = key[2] as { call?: unknown } | undefined;
  if (key[0] !== QUERY_ROOT || key[1] !== 'homeBox' || call?.call !== CALL) return false;
  return !keepSummary || (key[3] as { action?: unknown } | undefined)?.action !== 'summary';
}

/** Reads the ledger again: every list and detail, and the summary too unless a change just answered with it. */
export function readHomeLedgerAgain(qc: QueryClient, keepSummary = false): void {
  void qc.invalidateQueries({ predicate: (q) => isLedgerRead(q.queryKey, keepSummary) });
}

function expect<S extends MigrationLedgerOutput['status']>(
  out: MigrationLedgerOutput,
  status: S,
): Extract<MigrationLedgerOutput, { status: S }> {
  if (out.status === 'refused') throw new HomeLedgerRefused(out.why, out.revision);
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<MigrationLedgerOutput, { status: S }>;
}

/* The summary, and who may see or choose ------------------------------------------------------------------------- */

/** The versioned summary (owners and admins, from 2.24). */
export function useHomeLedgerSummary(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: SUMMARY_KEY,
    queryFn: async (): Promise<MigrationLedgerOutput> => {
      if (!api) throw unreachable();
      return api.call(CALL, { action: 'summary' });
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export interface HomeLedgerOptions extends Partial<HomeLedgerAskerFields> {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  enabled?: boolean;
}
interface HomeLedgerAskerFields {
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
}

/**
 * What a page shows of the ledger now: `older` below 2.24 (the page keeps `migration.status`), nothing for a member,
 * else the summary with whether the owner may choose. A summary read more than two minutes ago stops offering choices
 * on time (the page re-renders then); nothing reads again by itself, the person presses Read again.
 */
export function useHomeLedger(api: HomeAppApi | null, o: HomeLedgerOptions) {
  const spoken = homeLedgerSpoken(o.version);
  const mayRead = homeLedgerMayRead(o.role);
  const summary = useHomeLedgerSummary(api, spoken && mayRead && o.enabled !== false);
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  // A new answer is judged against the clock as it is now.
  useEffect(() => {
    if (summary.dataUpdatedAt > 0) setNow(Date.now());
  }, [summary.dataUpdatedAt]);
  const connected = o.connected ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: who asks, or how, changed: judge the summary against the clock again
  useEffect(() => setNow(Date.now()), [connected, o.route, o.role]);
  const access: HomeLedgerAccess = useMemo(
    () =>
      homeLedgerAccess(o.version, summary.data ?? null, now, {
        role: o.role ?? null,
        route: o.route ?? null,
        connected,
      }),
    [o.version, summary.data, now, o.role, o.route, connected],
  );
  const freshUntil = access.view === 'ledger' && access.current ? homeLedgerFreshUntil(access.summary) : null;
  useEffect(() => {
    if (freshUntil === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, freshUntil - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [freshUntil]);
  const readAgain = useCallback(() => {
    setNow(Date.now());
    readHomeLedgerAgain(qc);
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

/* Lists, a page at a time ---------------------------------------------------------------------------------------- */

type Paged = 'originals' | 'groups' | 'tasks';
type PageOf<S extends Paged> = Extract<MigrationLedgerOutput, { status: S }>;
/** What every page has, whichever list it is. */
type AnyPage = { revision: number; next: string | null };
type ItemOf<S extends Paged> = S extends 'originals'
  ? LedgerOriginal
  : S extends 'groups'
    ? LedgerGroup
    : LedgerTask;

const itemsOf = <S extends Paged>(status: S, page: AnyPage): ItemOf<S>[] =>
  (status === 'originals'
    ? (page as PageOf<'originals'>).rows
    : status === 'groups'
      ? (page as PageOf<'groups'>).groups
      : (page as PageOf<'tasks'>).tasks) as ItemOf<S>[];

/** How many times in a row a list starts over after the ledger changed under it, before it says so and stops. */
const RESTARTS_MAX = 3;

/**
 * One list a page at a time, in the Home box's order: `more` reads on while a page's cursor says there's more, however
 * few rows that page had. When the ledger changed under a cursor (`stale`), or pages and summary name different
 * revisions, the list starts over from the first page and says so (`restarted`).
 */
function useLedgerPages<S extends Paged>(
  api: HomeAppApi | null,
  status: S,
  input: Record<string, unknown>,
  revision: number | null,
  enabled: boolean,
) {
  const qc = useQueryClient();
  const key = homeAppQueryKey(CALL, input);
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }): Promise<PageOf<S>> => {
      if (!api) throw unreachable();
      const out = await api.call(CALL, {
        ...(input as { action: S }),
        ...(pageParam ? { after: pageParam } : {}),
      } as never);
      return expect(out as MigrationLedgerOutput, status) as PageOf<S>;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last as AnyPage).next,
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
  const pages = (query.data?.pages ?? []) as unknown as AnyPage[];
  const first = pages[0]?.revision ?? null;
  const mixed = pages.some((p) => p.revision !== first);
  const staleCursor = query.error instanceof HomeLedgerRefused && query.error.why === 'stale';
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
    const out: ItemOf<S>[] = [];
    for (const page of pages)
      for (const item of itemsOf(status, page))
        if (!seen.has(item.ref)) {
          seen.add(item.ref);
          out.push(item);
        }
    return out;
  }, [pages, status]);
  return {
    items,
    firstPage: query.data?.pages[0],
    /** The revision the pages were read at; null before the first page. */
    revision: mixed ? null : first,
    loading: query.isPending && query.fetchStatus !== 'idle',
    /** A failure other than a list that started over, while nothing or only part is shown. */
    error: staleCursor && restarts.current < RESTARTS_MAX ? null : query.error,
    hasMore: query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    /** The list started over because the ledger changed while it was read. */
    restarted,
    dismissRestarted: () => setRestarted(false),
    refetch: () => void query.refetch(),
  };
}

/** The automations, one row each, essential first and then from the least advanced stage; filters only narrow. */
export function useHomeLedgerOriginals(
  api: HomeAppApi | null,
  filter: HomeLedgerFilter,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homeLedgerOriginalsInput(filter);
  return useLedgerPages(api, 'originals', input, revision, enabled);
}

/** The groups that move together. */
export function useHomeLedgerGroups(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useLedgerPages(api, 'groups', { action: 'groups' }, revision, enabled);
}

/** The household's tasks, essential or not, from Bring in and the owner. */
export function useHomeLedgerTasks(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useLedgerPages(api, 'tasks', { action: 'tasks' }, revision, enabled);
}

/** One automation with what it reaches, its proposed Home values, routines and essential tasks: read when opened. */
export function useHomeLedgerOriginal(api: HomeAppApi | null, original: string | null) {
  return useQuery({
    queryKey: homeAppQueryKey(CALL, { action: 'original', original }),
    queryFn: async () => {
      if (!api || !original) throw unreachable();
      return expect(await api.call(CALL, { action: 'original', original }), 'original');
    },
    enabled: api !== null && original !== null,
    retry: retryReadOnce,
  });
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

interface Pending {
  box: string;
  key: string;
  request: RequestId;
  change: HomeLedgerChange;
}

export type HomeLedgerChangeState =
  | { status: 'idle' }
  | { status: 'sending'; change: HomeLedgerChange }
  /** Saved, or (`again`) already saved by this same request; the summary is the ledger now. */
  | {
      status: 'saved';
      change: HomeLedgerChange;
      again: boolean;
      task: LedgerTask | null;
      summary: LedgerSummary;
    }
  /** Nothing changed; the ledger is read again before the owner chooses again. */
  | { status: 'refused'; change: HomeLedgerChange; why: LedgerRefusal }
  /** No answer came: unknown whether it was saved. Try again sends the same request, never a second one. */
  | { status: 'lost'; change: HomeLedgerChange }
  /** The Home box answered with an error: nothing was saved. */
  | { status: 'failed'; change: HomeLedgerChange; error: unknown };

/** Errors that leave it unknown whether the Home box got the change. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/**
 * The owner's changes to one Home box's ledger: choose essential tasks, accept changed sources, add an essential task.
 * One change at a time. `send` makes a new request for a new change and reuses the request of the same change that
 * waits (`lost`); `retry` sends that waiting change again exactly as it was. A refusal or an error lets it go. Both
 * resolve to the state the answer left, so a page clears its draft only once the change was saved.
 */
export function useHomeLedgerChange(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const held = useCallback((): Pending | null => {
    const p = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
    return p && p.box === box ? p : null;
  }, [qc, box]);
  const [state, setState] = useState<HomeLedgerChangeState>(() => {
    const p = held();
    return p ? { status: 'lost', change: p.change } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    qc.setQueryDefaults(PENDING_KEY, { gcTime: PENDING_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    const p = held();
    setState(p ? { status: 'lost', change: p.change } : { status: 'idle' });
  }, [box, held]);

  const hold = useCallback((p: Pending | null) => qc.setQueryData(PENDING_KEY, p), [qc]);

  const send = useCallback(
    async (change: HomeLedgerChange): Promise<HomeLedgerChangeState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = homeLedgerChangeKey(change);
      const waiting = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
      const p: Pending =
        waiting && waiting.box === box && waiting.key === key
          ? waiting
          : { box, key, request: newControlRequest(), change };
      hold(p);
      inFlight.current = true;
      setState({ status: 'sending', change: p.change });
      let next: HomeLedgerChangeState;
      try {
        const out = await api.call(CALL, homeLedgerChangeInput(p.change, p.request));
        if (boxRef.current !== p.box) return { status: 'idle' };
        hold(null);
        if (out.status === 'saved') {
          qc.setQueryData(SUMMARY_KEY, {
            status: 'summary',
            summary: out.summary,
          } satisfies MigrationLedgerOutput);
          readHomeLedgerAgain(qc, true);
          next = {
            status: 'saved',
            change: p.change,
            again: out.again,
            task: out.task ?? null,
            summary: out.summary,
          };
        } else if (out.status === 'refused') {
          readHomeLedgerAgain(qc);
          next = { status: 'refused', change: p.change, why: out.why };
        } else {
          next = { status: 'failed', change: p.change, error: new Error(`unexpected ${out.status}`) };
        }
      } catch (error) {
        if (boxRef.current !== p.box) return { status: 'idle' };
        if (answerLost(error)) {
          next = { status: 'lost', change: p.change };
        } else {
          hold(null);
          readHomeLedgerAgain(qc);
          next = { status: 'failed', change: p.change, error };
        }
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, qc, hold],
  );

  const retry = useCallback(async (): Promise<HomeLedgerChangeState> => {
    const p = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
    return p && p.box === box ? send(p.change) : { status: 'idle' };
  }, [qc, box, send]);

  /** Clears a shown answer; a lost change stays until it is answered. */
  const dismiss = useCallback(() => {
    setState((s) => (s.status === 'lost' || s.status === 'sending' ? s : { status: 'idle' }));
  }, []);

  return { state, send, retry, dismiss, sending: state.status === 'sending' };
}
