/**
 * Cache freshness, placeholder selection and conservative idle room-page warmup for Home dashboards.
 *
 * Dashboard pages stay current through live value patches and structural/reconnect invalidations, so keeping
 * live-updated pages fresh longer and retaining them in the Home box's query cache avoids repeating full layout
 * transfers on prefetch-plus-tap and repeat room visits without weakening invalidation, reconnect, role changes,
 * visibility or timed widget refreshes.
 */
import { hashKey, type QueryClient } from '@tanstack/react-query';
import type { DashboardPage, DashboardView } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';
import { dashResolves } from './dashboards';
import { homeAppQueryKey } from './reactBase';

export const DASHBOARD_READS = [QUERY_ROOT, 'homeBox', { call: 'dashboard' }] as const;

/** Live-updated dashboard pages stay fresh in memory until invalidated or this safety window passes. */
export const DASHBOARD_LIVE_STALE_MS = 10 * 60_000;

/** Retain visited and warmed pages across room hops; `QueryClient.clear()` wipes all of them on box leave/reset. */
export const DASHBOARD_GC_MS = 30 * 60_000;

/** Conservative cap on linked room pages warmed in the background from a dashboard's start page. */
export const ROOM_WARMUP_MAX_PAGES = 2;

/** Idle pause after the start page is live and ready before background room warmup begins. */
export const ROOM_WARMUP_IDLE_MS = 600;

/** Delay between staggered background room prefetches so they do not burst on the sealed session. */
export const ROOM_WARMUP_STAGGER_MS = 250;

const MAX_TRACKED_DASHBOARDS = 32;
const MAX_TRACKED_PAGES_PER_DASHBOARD = 40;

/**
 * Which page to read, from Home API 2.15 (`homeDashboardPagesSpoken`): `page` is its key, null for the first page.
 * Without it (below 2.15) the Home box answers every page at once.
 */
export interface DashPageAsk {
  page: string | null;
}

export interface DashboardQueryLike {
  readonly state: {
    readonly data: DashboardView | undefined;
    readonly dataUpdatedAt: number;
    readonly isInvalidated: boolean;
    readonly status: string;
    readonly fetchStatus: 'fetching' | 'paused' | 'idle';
  };
}

interface RoomVisit {
  count: number;
  lastAt: number;
}

interface DashboardCacheTracker {
  /** Per-dashboard room page visit frequency and recency, scoped strictly to one Home box's `QueryClient`. */
  visits: Map<string, Map<string, RoomVisit>>;
  visitSeq: number;
}

const trackers = new WeakMap<QueryClient, DashboardCacheTracker>();

export function dashboardQueryKey(id: string | null | undefined, ask: DashPageAsk | null) {
  return homeAppQueryKey('dashboard', ask ? { id: id ?? '', page: ask.page ?? '' } : { id: id ?? '' });
}

/** Query hash for a dashboard page query, matching TanStack Query's cache index. */
export function dashboardStartQueryHash(id: string, page: string | null): string {
  return hashKey(dashboardQueryKey(id, { page }));
}

/** Keep visit counts only for the lifetime of this Home box's query cache. */
function ensureDashboardTracker(qc: QueryClient): DashboardCacheTracker {
  let tracker = trackers.get(qc);
  if (!tracker) {
    tracker = { visits: new Map(), visitSeq: 0 };
    trackers.set(qc, tracker);
    const unsubscribe = qc.getQueryCache().subscribe((event) => {
      if (event.type === 'removed' && !qc.getQueryCache().getAll().length) {
        trackers.delete(qc);
        unsubscribe();
      }
    });
  }
  return tracker;
}

/** Contact freshness can expire and a local forecast can change without a live value event. */
export function dashboardRefreshMs(view: DashboardView | undefined): number | false {
  const page = view?.dashboard.pages.find((p) => p.key === view.page);
  if (
    page?.sections.some(
      (s) =>
        s.kind === 'open_now' ||
        s.kind === 'alerts' ||
        s.kind === 'power_filter' ||
        s.kind === 'distribution' ||
        s.kind === 'tile',
    )
  )
    return 30_000;
  if (page?.sections.some((s) => s.kind === 'weather')) return 300_000;
  return false;
}

function latestDashboardRevision(qc: QueryClient, id: string): number {
  let max = 0;
  for (const query of qc.getQueryCache().findAll({ queryKey: DASHBOARD_READS })) {
    // A snapshot can have a higher revision than the live box after a backup restore.
    const state = query.state as DashboardStateLike;
    if (isConfirmedDashboardState(state) && state.data.dashboard.id === id)
      max = Math.max(max, state.data.dashboard.revision);
  }
  return max;
}

type DashboardStateLike = Pick<
  DashboardQueryLike['state'],
  'data' | 'dataUpdatedAt' | 'isInvalidated' | 'status'
>;

function isConfirmedDashboardState(
  state: DashboardStateLike | undefined,
): state is DashboardStateLike & { readonly data: DashboardView } {
  return Boolean(
    state?.data && !state.isInvalidated && state.status === 'success' && state.dataUpdatedAt > 1,
  );
}

/** Confirmed live layout revision of a cached dashboard page, or null while unconfirmed, invalidated or stale. */
export function dashboardStartRevision(state: DashboardStateLike | undefined): number | null {
  return isConfirmedDashboardState(state) ? state.data.dashboard.revision : null;
}

export function isCurrentLiveDashboardQuery(
  qc: QueryClient,
  id: string | null | undefined,
  query: DashboardQueryLike,
): boolean {
  if (!isConfirmedDashboardState(query.state)) return false;
  if (id && latestDashboardRevision(qc, id) > query.state.data.dashboard.revision) return false;
  return true;
}

/** Live patches preserve the last real fetch time, errors and invalidations via putQueryData. */
export function dashboardStaleTime(
  qc: QueryClient,
  id: string | null | undefined,
  query: DashboardQueryLike,
): number {
  if (!isCurrentLiveDashboardQuery(qc, id, query) || !query.state.data) return 0;
  return dashboardRefreshMs(query.state.data) || DASHBOARD_LIVE_STALE_MS;
}

/**
 * Whether a dashboard page is already cached for background warmup or currently being fetched.
 *
 * Timed widget age is ignored here so idle warmup does not repeatedly re-read background pages as they age;
 * explicit intent (`useHomeDashboardPrefetch`) and opening a page (`useHomeDashboard`) still use
 * `dashboardStaleTime` to refresh timed widgets on demand.
 */
export function isDashboardPageWarm(qc: QueryClient, id: string, page: string | null): boolean {
  const ask = normalizePrefetchAsk(qc, id, page);
  const query = qc.getQueryCache().find<DashboardView, Error, DashboardView>({
    queryKey: dashboardQueryKey(id, ask),
    exact: true,
  });
  if (!query) return false;
  if (query.state.fetchStatus === 'fetching') return true;
  return isCurrentLiveDashboardQuery(qc, id, query);
}

/** Avoids duplicating the start page under `{ id, page: firstKey }` when `{ id, page: '' }` is already cached. */
export function normalizePrefetchAsk(qc: QueryClient, id: string, page: string | null): DashPageAsk {
  if (page === null) return { page: null };
  const start = qc.getQueryData<DashboardView>(dashboardQueryKey(id, { page: null }));
  if (start?.dashboard.id === id && start.dashboard.pages[0]?.key === page) {
    const explicit = qc.getQueryCache().find({ queryKey: dashboardQueryKey(id, { page }), exact: true });
    if (!explicit) return { page: null };
  }
  return { page };
}

function isStartDashboardView(view: DashboardView): boolean {
  return view.page === undefined || view.page === view.dashboard.pages[0]?.key;
}

/**
 * Chooses the best same-dashboard placeholder for a cold page:
 * 1. Confirmed pages before snapshots, then highest layout revision.
 * 2. An entry that already resolves the requested page, when available at that revision.
 * 3. The start page (carries room summaries and latest start-screen context) over an unrelated previous page.
 * 4. The previous page, then most recently updated.
 */
export function pickDashboardPlaceholder(
  qc: QueryClient,
  id: string | null | undefined,
  ask: DashPageAsk | null,
  before: DashboardView | undefined,
): DashboardView | undefined {
  if (!ask || !id) return undefined;
  interface Candidate {
    view: DashboardView;
    revision: number;
    resolves: boolean;
    isStart: boolean;
    live: boolean;
    isBefore: boolean;
    updatedAt: number;
  }
  const candidates: Candidate[] = [];
  let sawBefore = false;
  for (const query of qc.getQueryCache().findAll({ queryKey: DASHBOARD_READS })) {
    const view = query.state.data as DashboardView | undefined;
    if (!view || view.dashboard.id !== id) continue;
    const isBefore = view === before;
    if (isBefore) sawBefore = true;
    candidates.push({
      view,
      revision: view.dashboard.revision,
      resolves: dashResolves(view, ask.page),
      isStart: isStartDashboardView(view),
      live: isConfirmedDashboardState(query.state as DashboardStateLike),
      isBefore,
      updatedAt: query.state.dataUpdatedAt,
    });
  }
  if (before && before.dashboard.id === id && !sawBefore) {
    candidates.push({
      view: before,
      revision: before.dashboard.revision,
      resolves: dashResolves(before, ask.page),
      isStart: isStartDashboardView(before),
      live: false,
      isBefore: true,
      updatedAt: 0,
    });
  }
  if (candidates.length === 0) return undefined;
  candidates.sort(
    (a, b) =>
      Number(b.live) - Number(a.live) ||
      b.revision - a.revision ||
      Number(b.resolves) - Number(a.resolves) ||
      Number(b.isStart) - Number(a.isStart) ||
      Number(b.isBefore) - Number(a.isBefore) ||
      b.updatedAt - a.updatedAt,
  );
  return candidates[0]?.view;
}

/**
 * Non-bar room pages linked from the dashboard's start page, in start-page order (each once).
 * Bar pages are prefetched separately by the tabs bar, so warmup focuses on room links reached from the start screen.
 */
export function startLinkedRoomPages(pages: readonly DashboardPage[]): string[] {
  const start = pages[0];
  if (!start) return [];
  const byKey = new Map(pages.map((p) => [p.key, p]));
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (key: string | undefined, fromRoomsSection: boolean) => {
    if (!key || key === start.key || seen.has(key)) return;
    const target = byKey.get(key);
    if (!target || target.bar) return;
    if (!fromRoomsSection && target.room === null) return;
    seen.add(key);
    out.push(key);
  };
  for (const section of start.sections) {
    if (section.kind === 'rooms') {
      for (const tile of section.rooms) add(tile.page, true);
    } else if (section.kind === 'pages') {
      for (const row of section.pages) add(row.page, false);
    } else if (section.kind === 'chips') {
      for (const chip of section.chips) {
        if (chip.kind !== 'lights_off') add(chip.page, false);
      }
    }
  }
  return out;
}

/** Records one visit to a linked room page in memory for this Home box's `QueryClient`. */
export function recordRoomPageVisit(qc: QueryClient, dashboardId: string, pageKey: string): void {
  const tracker = ensureDashboardTracker(qc);
  let byPage = tracker.visits.get(dashboardId);
  if (!byPage) {
    if (tracker.visits.size >= MAX_TRACKED_DASHBOARDS) {
      const oldest = tracker.visits.keys().next().value;
      if (oldest !== undefined) tracker.visits.delete(oldest);
    }
    byPage = new Map();
    tracker.visits.set(dashboardId, byPage);
  }
  const prev = byPage.get(pageKey);
  if (!prev && byPage.size >= MAX_TRACKED_PAGES_PER_DASHBOARD) {
    let evictKey: string | null = null;
    let evictAt = Number.POSITIVE_INFINITY;
    for (const [k, v] of byPage) {
      if (v.lastAt < evictAt) {
        evictAt = v.lastAt;
        evictKey = k;
      }
    }
    if (evictKey !== null) byPage.delete(evictKey);
  }
  byPage.set(pageKey, { count: (prev?.count ?? 0) + 1, lastAt: ++tracker.visitSeq });
}

export function forgetDashboardVisits(qc: QueryClient, dashboardId: string): void {
  ensureDashboardTracker(qc).visits.delete(dashboardId);
}

/**
 * Picks up to `limit` hot linked room pages to warm from the start screen.
 * Prioritizes rooms actually visited in this `QueryClient` (by frequency, then recency); before any room has been
 * visited in this session, conservatively falls back to the leading `limit` linked room pages on the start screen.
 */
export function pickHotRoomPages(
  qc: QueryClient,
  dashboardId: string,
  linkedRoomPages: readonly string[],
  limit = ROOM_WARMUP_MAX_PAGES,
): string[] {
  if (linkedRoomPages.length === 0 || limit <= 0) return [];
  const byPage = ensureDashboardTracker(qc).visits.get(dashboardId);
  if (!byPage || byPage.size === 0) return linkedRoomPages.slice(0, limit);
  const indexOf = new Map(linkedRoomPages.map((key, i) => [key, i]));
  const visited: { key: string; count: number; lastAt: number; index: number }[] = [];
  for (const [key, visit] of byPage) {
    const index = indexOf.get(key);
    if (index !== undefined) visited.push({ key, count: visit.count, lastAt: visit.lastAt, index });
  }
  if (visited.length === 0) return linkedRoomPages.slice(0, limit);
  visited.sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.index - b.index);
  return visited.slice(0, limit).map((v) => v.key);
}
