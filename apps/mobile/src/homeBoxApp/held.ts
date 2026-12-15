/**
 * One connection and one query cache per Home box while any of its pages is open, kept warm in memory for a short idle
 * window (`HOME_WARM_IDLE_MS`) after the last page closes so switching back is instant.
 *
 * - Live messages go into the Home box's own `QueryClient` once, however many pages show.
 * - On Home API 2.18+, `app_welcome.start` seeds the cache fresh before invalidating anything else, eliminating the
 *   serial startup RPC waterfall.
 * - Encrypted start-page snapshots (`startCache.ts`, stored in `SecureBox` under ChaCha20-Poly1305) hydrate the cache
 *   as stale (`dataUpdatedAt: 1`) so the start screen renders immediately while controls stay read-only until live.
 * - Refusal, removal, forget, or device sign-out/wipe immediately closes the session, clears the `QueryClient`, and
 *   deletes the encrypted snapshot.
 * - While the app is in the background the connection rests after a short grace (`pauseInBackground`), and returning to
 *   the foreground after a long pause or switching networks probes liveness immediately.
 */
import type { QueryClient } from '@tanstack/react-query';
import { HOME_BOX_STATUS_KEY } from '@whombat/client/home-box/react';
import {
  applyHomeLiveEvent,
  clearRememberedHomeRoutes,
  type HomeApiVersion,
  type HomeConnection,
  seedHomeStartCache,
  seedHomeStartSnapshot,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { QUERY_ROOT } from '@whombat/client/query';
import { AppState } from 'react-native';
import { WAKE_CHECK_AFTER_MS } from '../managed/background';
import { type AppStateSource, pauseInBackground } from '../managed/backgroundPause';
import { subscribeHomeNetwork } from './network';
import { type PausableHomeConnection, pausableHomeConnection } from './pausable';
import {
  clearHomeStartSnapshot,
  loadHomeStartSnapshot,
  onHomeStartCacheWipe,
  prefetchHomeStartSnapshot,
  saveHomeStartSnapshot,
} from './startCache';

/** Keep an idle Home box connection + query cache warm in memory for 10 minutes after its last screen unmounts. */
export const HOME_WARM_IDLE_MS = 10 * 60_000;

/** Debounce interval before writing updated live start-screen queries to the encrypted snapshot store. */
const SNAPSHOT_SAVE_DEBOUNCE_MS = 400;

const START_SNAPSHOT_CALLS = new Set([
  'dashboards',
  'dashboard',
  'overview',
  'pause',
  'mode',
  'presence',
  'favourites',
  'targets',
  'plans',
]);

export interface HeldHomeBox {
  readonly box: string;
  readonly connection: HomeConnection;
  readonly queryClient: QueryClient;
  /** When the session last opened; null until it has. */
  openedAt(): string | null;
  /** The session was open at least once, or hydrated from an encrypted start snapshot. */
  hadOpen(): boolean;
  /** Last known Home API version from an open session or hydrated snapshot. */
  lastApi(): HomeApiVersion | null;
  /** Subscribe to metadata changes (hydration or API version update) while connecting. */
  subscribeMeta(listener: () => void): () => void;
  /** This page no longer needs it; once all users release, it stays warm until `HOME_WARM_IDLE_MS`. */
  release(): void;
}

export interface HoldHomeBoxOptions {
  readonly now?: () => Date;
  readonly appState?: AppStateSource;
  /** Override idle warm retention (ms) for tests; 0 closes immediately on last release. */
  readonly idleMs?: number;
}

interface Kept {
  box: string;
  connection: PausableHomeConnection;
  queryClient: QueryClient;
  users: number;
  openedAt: string | null;
  hydrated: boolean;
  lastApi: HomeApiVersion | null;
  idleMs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
  metaListeners: Set<() => void>;
  stop: () => void;
}

const kept = new Map<string, Kept>();
let wipeHooked = false;

function ensureWipeHook(): void {
  if (wipeHooked) return;
  wipeHooked = true;
  onHomeStartCacheWipe(() => {
    dropAllHeldHomeBoxes();
  });
}

function disposeKept(k: Kept, wipeDisk: boolean): void {
  if (k.disposed) return;
  k.disposed = true;
  if (k.idleTimer) {
    clearTimeout(k.idleTimer);
    k.idleTimer = null;
  }
  if (k.saveTimer) {
    clearTimeout(k.saveTimer);
    k.saveTimer = null;
  }
  if (kept.get(k.box) === k) kept.delete(k.box);
  k.stop();
  k.connection.close();
  k.queryClient.clear();
  k.metaListeners.clear();
  if (wipeDisk) {
    clearRememberedHomeRoutes(k.box);
    void clearHomeStartSnapshot(k.box);
  }
}

function scheduleIdleEvict(k: Kept): void {
  if (k.disposed || k.users > 0) return;
  if (k.idleTimer) clearTimeout(k.idleTimer);
  if (k.idleMs <= 0) {
    disposeKept(k, false);
    return;
  }
  k.idleTimer = setTimeout(() => {
    k.idleTimer = null;
    if (k.users <= 0 && !k.disposed) {
      disposeKept(k, false);
    }
  }, k.idleMs);
}

function getOrCreateKept(box: string, make: () => HomeConnection, options: HoldHomeBoxOptions = {}): Kept {
  ensureWipeHook();
  const existing = kept.get(box);
  if (existing && !existing.disposed) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    return existing;
  }

  const now = options.now ?? (() => new Date());
  const appState = options.appState ?? AppState;
  const idleMs = options.idleMs ?? HOME_WARM_IDLE_MS;
  const connection = pausableHomeConnection(make);
  const queryClient = makeHomeBoxQueryClient();
  const initial = connection.state();
  let open = initial.phase === 'open';
  const made: Kept = {
    box,
    connection,
    queryClient,
    users: 0,
    openedAt: open ? now().toISOString() : null,
    hydrated: false,
    lastApi: initial.phase === 'open' ? initial.api : null,
    idleMs,
    idleTimer: null,
    saveTimer: null,
    disposed: false,
    metaListeners: new Set(),
    stop: () => {},
  };

  const notifyMeta = () => {
    for (const l of [...made.metaListeners]) l();
  };

  const scheduleSave = () => {
    if (made.disposed || connection.state().phase !== 'open') return;
    if (made.saveTimer) clearTimeout(made.saveTimer);
    made.saveTimer = setTimeout(() => {
      made.saveTimer = null;
      if (made.disposed || connection.state().phase !== 'open') return;
      void saveHomeStartSnapshot(box, queryClient, {
        ...(made.lastApi ? { api: made.lastApi } : {}),
        nowMs: now().getTime(),
      });
    }, SNAPSHOT_SAVE_DEBOUNCE_MS);
  };

  const handleOpenState = (st: Extract<ReturnType<HomeConnection['state']>, { phase: 'open' }>) => {
    const openNow = now().getTime();
    made.openedAt = new Date(openNow).toISOString();
    made.lastApi = st.api;
    if (st.start) {
      seedHomeStartCache(queryClient, st.start, { nowMs: openNow });
    }
    // Only invalidate queries that were NOT just freshly seeded by `app_welcome.start`.
    void queryClient.invalidateQueries({
      queryKey: [QUERY_ROOT, 'homeBox'],
      predicate: (query) => (query.state.dataUpdatedAt ?? 0) < openNow,
    });
    notifyMeta();
    scheduleSave();
  };

  if (initial.phase === 'open' && initial.start) {
    seedHomeStartCache(queryClient, initial.start, { nowMs: now().getTime() });
    scheduleSave();
  }

  // Hydrate encrypted start snapshot asynchronously for instant first paint before the handshake finishes.
  void loadHomeStartSnapshot(box, now().getTime()).then((snap) => {
    if (!snap || made.disposed) return;
    const st = connection.state();
    if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed')) return;
    const seeded = seedHomeStartSnapshot(queryClient, snap, { stale: true });
    if (snap.api && !made.lastApi) made.lastApi = snap.api;
    if (seeded) {
      made.hydrated = true;
      notifyMeta();
    }
  });

  const offLive = connection.onLive((event) => {
    applyHomeLiveEvent(queryClient, event);
    scheduleSave();
  });

  const offState = connection.subscribe(() => {
    const st = connection.state();
    const isOpen = st.phase === 'open';
    if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed')) {
      // Immediate security wipe on refusal or removal: clear memory and encrypted disk snapshot.
      if (made.saveTimer) {
        clearTimeout(made.saveTimer);
        made.saveTimer = null;
      }
      made.hydrated = false;
      made.openedAt = null;
      queryClient.clear();
      clearRememberedHomeRoutes(box);
      void clearHomeStartSnapshot(box);
      notifyMeta();
      if (made.users <= 0) disposeKept(made, true);
      open = false;
      return;
    }
    if (isOpen && !open) {
      handleOpenState(st);
    } else {
      void queryClient.invalidateQueries({ queryKey: HOME_BOX_STATUS_KEY });
    }
    open = isOpen;
  });

  const offQuery = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const key = event.query.queryKey;
    if (
      Array.isArray(key) &&
      key[0] === QUERY_ROOT &&
      key[1] === 'homeBox' &&
      typeof key[2] === 'object' &&
      key[2] !== null &&
      START_SNAPSHOT_CALLS.has(String((key[2] as { call?: unknown }).call ?? ''))
    ) {
      scheduleSave();
    }
  });

  const stopPause = pauseInBackground({
    pause: () => connection.pause(),
    resume: () => connection.resume(),
    appState,
  });

  // Probe live sockets after returning from a 30s+ background pause before the 2-minute suspend grace expired.
  let awayAt = 0;
  const wakeSub = appState.addEventListener('change', (next) => {
    if (next === 'background') {
      awayAt = now().getTime();
    } else if (next === 'active') {
      if (
        awayAt > 0 &&
        now().getTime() - awayAt >= WAKE_CHECK_AFTER_MS &&
        connection.state().phase === 'open'
      ) {
        void connection.probe?.();
      }
      awayAt = 0;
    }
  });

  const offNet = subscribeHomeNetwork(() => {
    connection.onNetworkChange?.();
  });

  made.stop = () => {
    stopPause();
    wakeSub.remove();
    offNet();
    offQuery();
    offLive();
    offState();
  };

  kept.set(box, made);
  return made;
}

/**
 * Starts warming a Home box's connection and prefetching its encrypted start snapshot ahead of navigation
 * (e.g. on switcher tap before the sheet finishes dismissing).
 */
export function warmHomeBox(box: string, make: () => HomeConnection, options: HoldHomeBoxOptions = {}): void {
  prefetchHomeStartSnapshot(box);
  const k = getOrCreateKept(box, make, options);
  if (k.users <= 0) scheduleIdleEvict(k);
}

/** Immediately closes a Home box's warm connection, clears its cache, and deletes its encrypted snapshot. */
export function dropHomeBox(box: string): void {
  const k = kept.get(box);
  if (k) {
    disposeKept(k, true);
  } else {
    clearRememberedHomeRoutes(box);
    void clearHomeStartSnapshot(box);
  }
}

/** Immediately closes every warm Home box connection and clears in-memory caches (called on sign-out / device wipe). */
export function dropAllHeldHomeBoxes(): void {
  for (const k of [...kept.values()]) {
    disposeKept(k, false);
  }
  clearRememberedHomeRoutes();
}

/** Holds the Home box's connection, made with `make` when no page or warm entry holds it yet. */
export function holdHomeBox(
  box: string,
  make: () => HomeConnection,
  nowOrOptions?: (() => Date) | HoldHomeBoxOptions,
  appState: AppStateSource = AppState,
): HeldHomeBox {
  const opts: HoldHomeBoxOptions =
    typeof nowOrOptions === 'function' ? { now: nowOrOptions, appState } : (nowOrOptions ?? { appState });
  const mine = getOrCreateKept(box, make, opts);
  mine.users += 1;
  let released = false;
  return {
    box,
    connection: mine.connection,
    queryClient: mine.queryClient,
    openedAt: () => mine.openedAt,
    hadOpen: () => mine.openedAt !== null || mine.hydrated,
    lastApi: () => mine.lastApi,
    subscribeMeta(listener) {
      mine.metaListeners.add(listener);
      return () => {
        mine.metaListeners.delete(listener);
      };
    },
    release() {
      if (released) return;
      released = true;
      mine.users = Math.max(0, mine.users - 1);
      if (mine.users > 0 || kept.get(box) !== mine) return;
      const st = mine.connection.state();
      if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed')) {
        disposeKept(mine, true);
        return;
      }
      scheduleIdleEvict(mine);
    },
  };
}
