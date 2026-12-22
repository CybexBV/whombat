/**
 * Start-screen snapshot seeding and extraction for a Home box's own `QueryClient`.
 *
 * Used in two places:
 * 1. Live fast-start (`app_welcome.start` from Home API 2.18+): seeds the Home box's cache with `dataUpdatedAt = now`,
 *    so the start dashboard / Home screen renders immediately with zero follow-up RPC round trips.
 * 2. Encrypted at-rest start snapshot cache (phone `SecureBox`, browser AES-GCM IndexedDB): hydrates the cache with
 *    `dataUpdatedAt = 1` (stale) so the home appears immediately while the live session opens and refreshes it, keeping
 *    controls read-only until the session is open.
 *
 * Allowlist is strictly limited to safe start-screen reads (`dashboards`, start `dashboard` page 1, `overview`, `pause`,
 * `mode`, `presence`, `favourites`, `targets`, `plans`) — never people, invites, settings, backups, recovery codes, or
 * credentials.
 */
import type { QueryClient } from '@tanstack/react-query';
import {
  type AppWelcomeStart,
  AppWelcomeStart as AppWelcomeStartSchema,
  type DashboardsList,
  type DashboardView,
  type FavouritesOutput,
  type HomeApiVersion,
  HomeApiVersion as HomeApiVersionSchema,
  type HomeOverview,
  type PauseState,
  type PlaceModeState,
  type PlansPage,
  PlansPage as PlansPageSchema,
  type PresenceOutput,
  TargetsPage as TargetsPageSchema,
} from '@whombat/home-api/v2';
import { z } from 'zod';
import { QUERY_ROOT } from '../query/keys';
import type { HouseTargets } from './household';

/** Maximum age of an encrypted start-page snapshot on disk before it is ignored and deleted. */
export const HOME_START_CACHE_MAX_AGE_MS = 7 * 24 * 3600_000;

/** Maximum serialized size of a single Home start snapshot written to encrypted local storage. */
export const HOME_START_CACHE_MAX_CHARS = 512_000;

export const HomeStartSnapshotSchema = z.object({
  v: z.literal(1),
  savedAt: z.number().int().min(0),
  box: z.string().min(1),
  api: HomeApiVersionSchema.optional(),
  start: AppWelcomeStartSchema,
  targets: z.array(TargetsPageSchema).optional(),
  plans: PlansPageSchema.optional(),
});
export type HomeStartSnapshot = z.infer<typeof HomeStartSnapshotSchema>;

const keyOf = (call: string, input: Record<string, unknown> = {}) =>
  [QUERY_ROOT, 'homeBox', { call }, input] as const;

/**
 * Seeds a Home box's `QueryClient` with start-screen reads. Pass `stale: true` (`dataUpdatedAt: 1`) when hydrating from
 * encrypted storage so queries render instantly yet still refresh once the live session opens; pass `stale: false`
 * (default) for live `app_welcome.start` data so TanStack Query treats them as fresh. `keepLive` leaves alone what the
 * cache already read from the home.
 */
export function seedHomeStartCache(
  qc: QueryClient,
  start: AppWelcomeStart,
  options: { stale?: boolean; nowMs?: number; keepLive?: boolean } = {},
): boolean {
  const updatedAt = options.stale ? 1 : (options.nowMs ?? Date.now());
  let seeded = false;

  const set = <T>(call: string, data: T | undefined, input: Record<string, unknown> = {}) => {
    if (data === undefined) return;
    // Never let a stale disk hydration, or the start of a session opened long ago, overwrite live data in the cache.
    if (options.stale || options.keepLive) {
      const existing = qc.getQueryState(keyOf(call, input));
      if (existing && existing.data !== undefined && existing.dataUpdatedAt > 1) return;
    }
    qc.setQueryData(keyOf(call, input), data, { updatedAt });
    seeded = true;
  };

  set('dashboards', start.dashboards);
  if (start.dashboard) {
    const id = start.dashboard.dashboard.id;
    const firstKey = start.dashboard.dashboard.pages[0]?.key;
    const pageKey = start.dashboard.page && start.dashboard.page !== firstKey ? start.dashboard.page : '';
    set('dashboard', start.dashboard, { id, page: pageKey });
    if (pageKey === '') {
      // Also seed the non-paged (< 2.15) key when this view is page 1 so older/unpaged hooks hit cache too.
      set('dashboard', start.dashboard, { id });
    }
  }
  set('overview', start.overview);
  set('pause', start.pause);
  set('mode', start.mode);
  set('presence', start.presence);
  set('favourites', start.favourites);

  return seeded;
}

/**
 * Seeds a full decrypted start snapshot into `qc`, including cached household `targets` and `plans` when present.
 * Never overwrites fresher live data when `options.stale` is true.
 */
export function seedHomeStartSnapshot(
  qc: QueryClient,
  snapshot: HomeStartSnapshot,
  options: { stale?: boolean; nowMs?: number } = {},
): boolean {
  const updatedAt = options.stale ? 1 : (options.nowMs ?? Date.now());
  let seeded = seedHomeStartCache(qc, snapshot.start, options);

  const set = <T>(call: string, data: T | undefined, input: Record<string, unknown> = {}) => {
    if (data === undefined) return;
    if (options.stale) {
      const existing = qc.getQueryState(keyOf(call, input));
      if (existing && existing.data !== undefined && existing.dataUpdatedAt > 1) return;
    }
    qc.setQueryData(keyOf(call, input), data, { updatedAt });
    seeded = true;
  };

  if (snapshot.targets && snapshot.targets.length > 0) {
    const house: HouseTargets = {
      pages: snapshot.targets.map((page) => ({ page, receivedAt: snapshot.savedAt })),
    };
    set('targets', house, { house: true });
  }
  set('plans', snapshot.plans);

  return seeded;
}

/**
 * Extracts a minimal, allowlisted start-screen snapshot from `qc` for encrypted at-rest persistence.
 * Only reads that have fresh live data (`dataUpdatedAt > 1`) are persisted; returns null if nothing is available.
 */
export function extractHomeStartSnapshot(
  qc: QueryClient,
  box: string,
  options: { api?: HomeApiVersion; nowMs?: number } = {},
): HomeStartSnapshot | null {
  const liveData = <T>(call: string, input: Record<string, unknown> = {}): T | undefined => {
    const state = qc.getQueryState<T>(keyOf(call, input));
    if (state?.status !== 'success' || state.data === undefined || state.dataUpdatedAt <= 1) {
      return undefined;
    }
    return state.data;
  };

  const dashboards = liveData<DashboardsList>('dashboards');
  let dashboard: DashboardView | undefined;
  if (dashboards?.start) {
    dashboard =
      liveData<DashboardView>('dashboard', { id: dashboards.start, page: '' }) ??
      liveData<DashboardView>('dashboard', { id: dashboards.start });
  }
  const overview = liveData<HomeOverview>('overview');
  const pause = liveData<PauseState>('pause');
  const mode = liveData<PlaceModeState>('mode');
  const presence = liveData<PresenceOutput>('presence');
  const favourites = liveData<FavouritesOutput>('favourites');
  const house = liveData<HouseTargets>('targets', { house: true });
  const targets = house && house.pages.length > 0 ? house.pages.map((p) => p.page) : undefined;
  const plans = liveData<PlansPage>('plans');

  const start: AppWelcomeStart = {
    ...(dashboards ? { dashboards } : {}),
    ...(dashboard ? { dashboard } : {}),
    ...(overview ? { overview } : {}),
    ...(pause ? { pause } : {}),
    ...(mode ? { mode } : {}),
    ...(presence ? { presence } : {}),
    ...(favourites ? { favourites } : {}),
  };

  if (Object.keys(start).length === 0 && !targets && !plans) return null;

  return {
    v: 1,
    savedAt: options.nowMs ?? Date.now(),
    box,
    ...(options.api ? { api: options.api } : {}),
    start,
    ...(targets ? { targets } : {}),
    ...(plans ? { plans } : {}),
  };
}

/**
 * Serializes a snapshot within `HOME_START_CACHE_MAX_CHARS`. For very large homes where `targets` would push the
 * payload over the cap, omits `targets` so the smaller start reads (`dashboards`, `overview`, `plans`, etc.) still save.
 */
export function serializeHomeStartSnapshot(snapshot: HomeStartSnapshot): string | null {
  const full = JSON.stringify(snapshot);
  if (full.length <= HOME_START_CACHE_MAX_CHARS) return full;
  if (!snapshot.targets) return null;
  const { targets: _omitted, ...slim } = snapshot;
  if (Object.keys(slim.start).length === 0 && !slim.plans) return null;
  const trimmed = JSON.stringify(slim);
  return trimmed.length <= HOME_START_CACHE_MAX_CHARS ? trimmed : null;
}

/** Validates and checks freshness + box binding of a decrypted start-screen snapshot. */
export function readHomeStartSnapshot(
  raw: unknown,
  box: string,
  nowMs = Date.now(),
): HomeStartSnapshot | null {
  const parsed = HomeStartSnapshotSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (parsed.data.box !== box) return null;
  if (parsed.data.savedAt > nowMs + 60_000) return null;
  if (nowMs - parsed.data.savedAt > HOME_START_CACHE_MAX_AGE_MS) return null;
  return parsed.data;
}
