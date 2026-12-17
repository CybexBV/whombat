/**
 * The maintenance review in React (Home API 2.35, `migration.maintenance`, `migration.maintenance.confirm`): the jobs a
 * page at a time with the review's totals, and the owner's confirmations one at a time. Works in React DOM and React
 * Native; `maintenanceReview.ts` turns what it reads into words.
 *
 * Pages that name different revisions mean the review changed while it was read: the list is read from its start
 * again, a few times at most, and says so. A confirmation names the revision the owner saw, so one made on an old view
 * is refused (`stale`) and nothing is recorded. It is sent once per press and never again by itself: when its answer
 * doesn't come the review is read again and shown as it is, and the owner decides again from there.
 */
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  MAINTENANCE_LISTED_MAX,
  MAINTENANCE_PAGE_MAX,
  type MaintenanceOutput,
  type MaintenanceRow,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeMaintenanceAccess,
  type HomeMaintenanceRefusal,
  homeMaintenanceConfirmInput,
  homeMaintenanceReviewAccess,
} from './maintenanceReview';
import { homeAppQueryKey } from './reactBase';

export const HOME_MAINTENANCE_REVIEW_KEY = homeAppQueryKey('migration.maintenance', {});
/** Every read of the review. */
const READS = [QUERY_ROOT, 'homeBox', { call: 'migration.maintenance' }] as const;
/** The most pages the review lists: the rest are counted in its totals. */
const PAGES_MAX = Math.ceil(MAINTENANCE_LISTED_MAX / MAINTENANCE_PAGE_MAX);
/** How many times in a row the list starts over after the review changed under it, before it stops and says so. */
const RESTARTS_MAX = 3;

type Page = MaintenanceOutput;
type Review = Extract<MaintenanceOutput, { status: 'review' }>;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

export interface HomeMaintenanceOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * The review as owners and admins read it, every page in the Home box's order. Asked from 2.35, for owners and admins,
 * while the session is open; a member or an older Home box is never asked.
 */
export function useHomeMaintenanceReview(api: HomeAppApi | null, o: HomeMaintenanceOptions) {
  const qc = useQueryClient();
  const access: HomeMaintenanceAccess = homeMaintenanceReviewAccess(o.version, o);
  const shown = access.view === 'shown';
  const read = api !== null && shown && o.connected && o.enabled !== false;
  const query = useInfiniteQuery({
    queryKey: HOME_MAINTENANCE_REVIEW_KEY,
    queryFn: async ({ pageParam }): Promise<Page> => {
      if (!api) throw unreachable();
      return api.call('migration.maintenance', pageParam ? { after: pageParam } : {});
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) =>
      last.status === 'review' && pages.length < PAGES_MAX ? last.next : null,
    enabled: read,
    retry: retryReadOnce,
  });
  // A member, or someone whose role went down, keeps nothing of it.
  const forget = access.view === 'hidden';
  useEffect(() => {
    if (forget) qc.removeQueries({ queryKey: READS });
  }, [forget, qc]);
  const pages = shown ? (query.data?.pages ?? null) : null;
  const reviews = useMemo(() => (pages ?? []).filter((p): p is Review => p.status === 'review'), [pages]);
  const none = !!pages && pages[0]?.status === 'none';
  const first = reviews[0] ?? null;
  // A page of another revision, or a review that became `none` after its first page: the review changed under it.
  const mixed =
    !!pages &&
    (reviews.some((p) => p.revision !== first?.revision) ||
      (reviews.length > 0 && reviews.length !== pages.length));
  const restarts = useRef(0);
  const [restarted, setRestarted] = useState(false);
  useEffect(() => {
    if (query.isFetching) return;
    if (!mixed) {
      if (!query.isError) restarts.current = 0;
      return;
    }
    if (restarts.current >= RESTARTS_MAX) return;
    restarts.current += 1;
    setRestarted(true);
    void qc.resetQueries({ queryKey: HOME_MAINTENANCE_REVIEW_KEY, exact: true });
  }, [mixed, query.isFetching, query.isError, qc]);
  const rows = useMemo((): readonly MaintenanceRow[] => {
    const seen = new Set<string>();
    const out: MaintenanceRow[] = [];
    for (const page of reviews)
      for (const row of page.rows)
        if (!seen.has(row.ref)) {
          seen.add(row.ref);
          out.push(row);
        }
    return out;
  }, [reviews]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (query.dataUpdatedAt > 0) setNow(Date.now());
  }, [query.dataUpdatedAt]);
  return {
    access,
    /** The first page: the review's revision, rules' version and totals; null before it, for `none`, or while mixed. */
    review: mixed ? null : first,
    /** The revision every page was read at; null before it, or while pages disagree. */
    revision: mixed ? null : (first?.revision ?? null),
    /** Nothing brought in to review yet. */
    none: none && !mixed,
    rows,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: pages === null ? query.error : null,
    reading: query.isFetching,
    hasMore: read && !mixed && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    /** Pages disagree on the revision and the list stopped starting over: Read again reads it whole. */
    changing: mixed && !query.isFetching,
    /** The list started over because the review changed while it was read. */
    restarted,
    dismissRestarted: () => setRestarted(false),
    readAgain: () => {
      setNow(Date.now());
      void query.refetch();
    },
    now,
  };
}

export type HomeMaintenanceConfirmState =
  | { status: 'idle' }
  | { status: 'sending'; ref: string; confirm: boolean }
  /** Recorded: the row as it is now. */
  | { status: 'done'; confirm: boolean; row: MaintenanceRow }
  /** Nothing recorded; the review is read again. */
  | { status: 'refused'; ref: string; confirm: boolean; why: HomeMaintenanceRefusal }
  /** No answer came: unknown whether it was recorded. The review is read again; nothing is sent again by itself. */
  | { status: 'lost'; ref: string; confirm: boolean }
  /** The Home box answered with an error: nothing recorded. */
  | { status: 'failed'; ref: string; confirm: boolean; error: unknown };

/**
 * The owner's confirmations for one Home box's review, one at a time, each at the revision the owner saw. Every outcome
 * reads the review again. Switching Home box forgets what was said.
 */
export function useHomeMaintenanceConfirm(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeMaintenanceConfirmState>({ status: 'idle' });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    setState({ status: 'idle' });
  }, [box]);

  const send = useCallback(
    async (ref: string, confirm: boolean, revision: number): Promise<HomeMaintenanceConfirmState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = box;
      inFlight.current = true;
      setState({ status: 'sending', ref, confirm });
      let next: HomeMaintenanceConfirmState;
      try {
        const out = await api.call(
          'migration.maintenance.confirm',
          homeMaintenanceConfirmInput(revision, ref, confirm),
        );
        next =
          out.status === 'done'
            ? { status: 'done', confirm, row: out.row }
            : { status: 'refused', ref, confirm, why: out.why };
      } catch (error) {
        next = answerLost(error)
          ? { status: 'lost', ref, confirm }
          : { status: 'failed', ref, confirm, error };
      } finally {
        inFlight.current = false;
      }
      if (boxRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: READS });
      setState(next);
      return next;
    },
    [api, box, qc],
  );

  return {
    state,
    send,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}
