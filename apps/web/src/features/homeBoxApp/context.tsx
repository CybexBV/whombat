/**
 * One shared Home box open in the web app (docs/decisions/home.md): its entry, this browser's sealed session with it,
 * the calls the Home screens make over that session, the person's role there and where its pages are. The Home screens
 * read the open Home box through `useHomeApi`, and the Whombat's own Home where none is open, so one set of screens
 * serves both. The Home box's reads live in a query cache of its own, dropped when the person leaves it.
 */
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HomeBoxApi } from '@whombat/client/home-box';
import { HOME_BOX_STATUS_KEY } from '@whombat/client/home-box/react';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  EVERYDAY_AWAY_START,
  type EverydayAway,
  everydayAway,
  type HomeAppApi,
  type HomeAssistanceSource,
  type HomeConnection,
  type HomeConnectionState,
  type HomeHandoverRehearsal,
  type HomeRole,
  homeBoxPath,
  homeBoxStatus,
  homeConnectionApi,
  homeSessionApi,
  seedHomeStartCache,
  seedHomeStartSnapshot,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState, useHomeLive } from '@whombat/client/home-box-app/react';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAppServicesOrNull } from '../../app/appServicesContext';
import {
  HomeFrameSwitchProvider,
  HomeHubProvider,
  homeBoxOpener,
  useHomeBoxEntries,
  useHomeBurrow,
  useHomeFrameSwitch,
  useHomeHub,
  useOpenHomeBox,
} from './homeHubContext';
import type { HomeBoxHub } from './hub';
import { clearWebHomeStartSnapshot, loadWebHomeStartSnapshot, saveWebHomeStartSnapshot } from './startCache';

export {
  HomeFrameSwitchProvider,
  HomeHubProvider,
  homeBoxOpener,
  useHomeBoxEntries,
  useHomeBurrow,
  useHomeFrameSwitch,
  useHomeHub,
  useOpenHomeBox,
};

export interface HomeBoxHere {
  box: string;
  entry: HomeBoxEntry;
  hub: HomeBoxHub;
  connection: HomeConnection;
  state: HomeConnectionState;
  /** Home API 2's calls in the session (People, the person's own ways in). */
  app: HomeAppApi;
  /** The Home screens' calls, as they made them to a Whombat's one Home box. */
  api: HomeBoxApi;
  /** The person's role on the Home box, from the session (or as a linking Whombat last heard). */
  role: HomeRole | null;
  /**
   * What the app keeps between sessions (`everydayAway`): the role the last open session said, whether a try failed
   * since, and when that session ended. What a saved copy still shows (everyday Home's history and checks, the manual
   * path) follows it while `role` is null.
   */
  away: EverydayAway;
  /**
   * The Home API the Home box spoke in the last session that opened, kept while the session is down so a page that
   * needs 2.1 (Automations, scenes) doesn't vanish on a short drop; null until a session has opened.
   */
  version: HomeApiVersion | null;
  /** Whether the box's start cache already holds hydrated data so pages can paint while connecting. */
  hydrated: boolean;
  /** When the saved start the pages painted from was saved (ms); null without one. */
  savedStart: number | null;
  /** Where its pages are (`/homebox/<key>`). */
  base: string;
}

/** The Home API a Home box speaks, as its session says it. */
type HomeApiVersion = Extract<HomeConnectionState, { phase: 'open' }>['api'];

const HomeBoxContext = createContext<HomeBoxHere | null>(null);

/** The shared Home box open now, or null on a Whombat's own pages. */
export function useHomeBoxHere(): HomeBoxHere | null {
  return useContext(HomeBoxContext);
}

/**
 * The handover rehearsal of the open Home box, where the app was handed one (fixture mode only: Home API 2.13 has no
 * call for it); null on every live Home box and on a Whombat's own Home.
 */
export function useHomeHandover(): HomeHandoverRehearsal | null {
  const here = useHomeBoxHere();
  const hub = here?.hub ?? null;
  const box = here?.box ?? null;
  return useMemo(() => (hub && box ? (hub.handover?.(box) ?? null) : null), [hub, box]);
}

/**
 * Optional help for the open Home box, where the app was handed it (fixture mode only: Home API 2.13 has no call for
 * it); null on every live Home box and on a Whombat's own Home.
 */
export function useHomeAssistance(): HomeAssistanceSource | null {
  const here = useHomeBoxHere();
  const hub = here?.hub ?? null;
  const box = here?.box ?? null;
  return useMemo(() => (hub && box ? (hub.assistance?.(box) ?? null) : null), [hub, box]);
}

/** The Home screens' calls: the open Home box's, else the Whombat's own Home. */
export function useHomeApi(): HomeBoxApi {
  const here = useHomeBoxHere();
  const services = useAppServicesOrNull();
  if (here) return here.api;
  if (!services) throw new Error('useHomeApi must be used inside HomeBoxProvider or <Providers>');
  return services.homeBox;
}

/** Where Home's pages start: `/homebox/<key>` in a shared Home box, `/home` on a Whombat's own Home. */
export function useHomeBase(): string {
  return useHomeBoxHere()?.base ?? '/home';
}

/**
 * Opens a Home box for the pages inside: its session, its own query cache (`client`, from `useHomeBoxQueryClient`;
 * the frame holds it so its foot reads the same answers as the pages) with the session's messages in it, and what the
 * Home screens read as `box.status` kept with the session.
 */
export function HomeBoxProvider({
  hub,
  entry,
  connection,
  client: qc,
  onHydrated,
  children,
}: {
  hub: HomeBoxHub;
  entry: HomeBoxEntry;
  connection: HomeConnection;
  client: QueryClient;
  onHydrated?: (api: HomeApiVersion | null) => void;
  children: ReactNode;
}) {
  const box = entry.box;
  const state = useHomeConnectionState(connection);
  useHomeLive(connection, qc);
  const [hydrated, setHydrated] = useState(() =>
    qc
      .getQueryCache()
      .findAll({ queryKey: [HOME_BOX_STATUS_KEY[0], 'homeBox'] })
      .some((q) => q.state.data !== undefined),
  );
  const [hydratedApi, setHydratedApi] = useState<HomeApiVersion | null>(null);
  const [savedStart, setSavedStart] = useState<number | null>(null);
  const openedAt = useRef<string | null>(null);
  if (state.phase === 'open' && openedAt.current === null) openedAt.current = new Date().toISOString();
  const spoke = useRef<HomeApiVersion | null>(null);
  if (state.phase === 'open') spoke.current = state.api;
  const awayRef = useRef<EverydayAway>(EVERYDAY_AWAY_START);
  awayRef.current = everydayAway(awayRef.current, state);
  const away = awayRef.current;
  const version = spoke.current ?? hydratedApi;
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const onHydratedRef = useRef(onHydrated);
  onHydratedRef.current = onHydrated;

  if (qc.getQueryData(HOME_BOX_STATUS_KEY) === undefined) {
    qc.setQueryData(HOME_BOX_STATUS_KEY, homeBoxStatus(entry, state, { openedAt: openedAt.current }));
  }

  // Seed fresh fast-start data (`app_welcome.start`) synchronously when the session opens. A session that was open before
  // this page came says there what the home was like when it opened: only for what the cache doesn't have yet, and dated
  // before now, so it is read again below.
  const seededStartRef = useRef<unknown>(null);
  const openNowRef = useRef<number | null>(null);
  const wasOpenRenderRef = useRef(state.phase === 'open');
  if (state.phase === 'open') {
    const openedHere = !wasOpenRenderRef.current;
    if (openedHere || openNowRef.current === null) {
      openNowRef.current = Date.now();
    }
    if (state.start && seededStartRef.current !== state.start) {
      seededStartRef.current = state.start;
      const nowMs = openNowRef.current;
      seedHomeStartCache(qc, state.start, openedHere ? { nowMs } : { nowMs: nowMs - 1, keepLive: true });
    }
  }
  wasOpenRenderRef.current = state.phase === 'open';

  // Refresh hydrated or stale cached queries when the session transitions to open (including the very first open,
  // because `read_again` only fires on reconnects), and when this page comes back to a session that stayed open: what
  // changed at home while the person was elsewhere in Whombat wasn't heard. Queries freshly seeded by
  // `app_welcome.start` keep `openNow`.
  const prevPhaseRef = useRef<HomeConnectionState['phase'] | null>(null);
  useEffect(() => {
    const wasOpen = prevPhaseRef.current === 'open';
    prevPhaseRef.current = state.phase;
    if (state.phase === 'open' && !wasOpen) {
      const openNow = openNowRef.current ?? Date.now();
      // A read still under way waited for this session and is answered by it: reading it again would ask twice.
      void qc.invalidateQueries({
        queryKey: [HOME_BOX_STATUS_KEY[0], 'homeBox'],
        predicate: (query) =>
          (query.state.dataUpdatedAt ?? 0) < openNow && query.state.fetchStatus !== 'fetching',
      });
    }
  }, [qc, state.phase]);

  // Hydrate encrypted start snapshot while connecting; wipe immediately on refusal or removal.
  useEffect(() => {
    let alive = true;
    void loadWebHomeStartSnapshot(box).then((snap) => {
      if (!alive || !snap) return;
      const st = connection.state();
      if (st.phase === 'refused' || (st.phase === 'closed' && st.why === 'removed')) return;
      const seeded = seedHomeStartSnapshot(qc, snap, { stale: true });
      if (seeded) {
        setHydrated(true);
        setSavedStart(snap.savedAt);
      }
      if (snap.api) {
        setHydratedApi((prev) => prev ?? snap.api ?? null);
        onHydratedRef.current?.(snap.api);
      }
    });
    return () => {
      alive = false;
    };
  }, [box, connection, qc]);

  useEffect(() => {
    if (state.phase === 'refused' || (state.phase === 'closed' && state.why === 'removed')) {
      qc.clear();
      setHydrated(false);
      setSavedStart(null);
      setHydratedApi(null);
      onHydratedRef.current?.(null);
      void clearWebHomeStartSnapshot(box);
    }
  }, [box, qc, state]);

  // Debounce-save allowlisted live start-screen reads into encrypted IndexedDB while the session is open.
  useEffect(() => {
    if (state.phase !== 'open') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSave = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (connection.state().phase !== 'open') return;
        void saveWebHomeStartSnapshot(box, qc, { api: state.api });
      }, 400);
    };
    scheduleSave();
    const START_CALLS = new Set([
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
    const off = qc.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      const key = event.query.queryKey;
      if (
        Array.isArray(key) &&
        key[0] === HOME_BOX_STATUS_KEY[0] &&
        key[1] === 'homeBox' &&
        typeof key[2] === 'object' &&
        key[2] !== null &&
        START_CALLS.has(String((key[2] as { call?: unknown }).call ?? ''))
      ) {
        scheduleSave();
      }
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [box, connection, qc, state]);

  const app = useHomeAppApi(connection);
  const api = useMemo(
    () =>
      homeSessionApi({
        app,
        status: () => homeBoxStatus(entryRef.current, connection.state(), { openedAt: openedAt.current }),
      }),
    [app, connection],
  );

  // The Home screens show “Live” while the session is up and the last values “as of” when it dropped.
  useEffect(() => {
    qc.setQueryData(HOME_BOX_STATUS_KEY, homeBoxStatus(entry, state, { openedAt: openedAt.current }));
  }, [qc, entry, state]);

  const role = state.phase === 'open' ? state.you.role : null;
  const value = useMemo(
    (): HomeBoxHere => ({
      box,
      entry,
      hub,
      connection,
      state,
      app,
      api,
      role,
      away,
      version,
      hydrated,
      savedStart,
      base: homeBoxPath(box),
    }),
    [box, entry, hub, connection, state, app, api, role, away, version, hydrated, savedStart],
  );
  return (
    <HomeBoxContext.Provider value={value}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </HomeBoxContext.Provider>
  );
}

/** Home API 2's calls in this connection's session; a read made while it is being set up waits for it. */
export function useHomeAppApi(connection: HomeConnection): HomeAppApi {
  return useMemo(() => homeConnectionApi(connection), [connection]);
}
