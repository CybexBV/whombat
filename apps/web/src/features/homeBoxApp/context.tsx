/**
 * One shared Home box open in the web app (docs/decisions/home.md): its entry, this browser's sealed session with it,
 * the calls the Home screens make over that session, the person's role there and where its pages are. The Home screens
 * read the open Home box through `useHomeApi`, and the Whombat's own Home where none is open, so one set of screens
 * serves both. The Home box's reads live in a query cache of its own, dropped when the person leaves it.
 */
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMatch, useNavigate } from '@tanstack/react-router';
import type { HomeBoxApi } from '@whombat/client/home-box';
import { HOME_BOX_STATUS_KEY } from '@whombat/client/home-box/react';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  type HomeAppApi,
  type HomeConnection,
  type HomeConnectionState,
  type HomeRole,
  homeAppApi,
  homeBoxPath,
  homeBoxStatus,
  homeBoxVia,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState, useHomeLive } from '@whombat/client/home-box-app/react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useAppServices, useAppServicesOrNull } from '../../app/providers';
import type { HomeBoxHub } from './hub';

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
   * The Home API the Home box spoke in the last session that opened, kept while the session is down so a page that
   * needs 2.1 (Automations, scenes) doesn't vanish on a short drop; null until a session has opened.
   */
  version: HomeApiVersion | null;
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

/** The Home screens' calls: the open Home box's, else the Whombat's own Home. */
export function useHomeApi(): HomeBoxApi {
  const here = useHomeBoxHere();
  const { homeBox } = useAppServices();
  return here?.api ?? homeBox;
}

/** Where Home's pages start: `/homebox/<key>` in a shared Home box, `/home` on a Whombat's own Home. */
export function useHomeBase(): string {
  return useHomeBoxHere()?.base ?? '/home';
}

/** The open Whombat's burrow, where there is one: the Home box's pages aren't inside a Whombat's. */
export function useHomeBurrow(): string {
  const match = useMatch({ from: '/_burrow', shouldThrow: false }) as
    | { context?: { burrow?: string } }
    | undefined;
  const { burrowMemory } = useAppServices();
  return match?.context?.burrow ?? burrowMemory.get() ?? '';
}

/** The app's Home boxes service, or null where there is none. */
export function useHomeHub(): HomeBoxHub | null {
  return useAppServicesOrNull()?.homeBoxes ?? null;
}

/**
 * Opens a Home box's pages (`rest`: a page under it, `/people`): in this Whombat's pages when this Whombat reaches it,
 * else in those of the person's Whombat that does (on app.whombat.com, which holds several).
 */
export function useOpenHomeBox(): (box: string, rest?: string) => void {
  const navigate = useNavigate();
  const services = useAppServices();
  return useCallback(
    (box: string, rest = '') => {
      const hub = services.homeBoxes;
      const here = services.managed?.applianceId ?? null;
      const entry = hub?.entries().find((e) => e.box === box);
      const via = entry ? homeBoxVia(entry, here) : null;
      if (hub && services.managed?.unified && via && via !== here) hub.open(box, rest);
      else void navigate({ to: homeBoxPath(box, rest) } as never);
    },
    [navigate, services],
  );
}

const NO_ENTRIES: readonly HomeBoxEntry[] = [];
const nothing = () => () => {};

/** The person's Home boxes, kept current. */
export function useHomeBoxEntries(hub: HomeBoxHub | null): readonly HomeBoxEntry[] {
  return useSyncExternalStore(
    hub ? hub.subscribe : nothing,
    () => hub?.entries() ?? NO_ENTRIES,
    () => hub?.entries() ?? NO_ENTRIES,
  );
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
  children,
}: {
  hub: HomeBoxHub;
  entry: HomeBoxEntry;
  connection: HomeConnection;
  client: QueryClient;
  children: ReactNode;
}) {
  const box = entry.box;
  const state = useHomeConnectionState(connection);
  useHomeLive(connection, qc);
  const openedAt = useRef<string | null>(null);
  if (state.phase === 'open' && openedAt.current === null) openedAt.current = new Date().toISOString();
  const spoke = useRef<HomeApiVersion | null>(null);
  if (state.phase === 'open') spoke.current = state.api;
  const version = spoke.current;
  const entryRef = useRef(entry);
  entryRef.current = entry;

  const app = useHomeAppApi(connection);
  const api = useMemo(
    () =>
      homeSessionApi({
        app,
        status: () => homeBoxStatus(entryRef.current, connection.state(), { openedAt: openedAt.current }),
        backups: () => {
          // The Whombat of the person's that keeps this Home box's sealed backups.
          const keeper = entryRef.current.via.find((v) => v.jobs.includes('backups'));
          const api = keeper ? hub.whombatApi(keeper.device) : null;
          return api ? { api, box } : null;
        },
      }),
    [app, connection, hub, box],
  );

  // The Home screens show “Live” while the session is up and the last values “as of” when it dropped.
  useEffect(() => {
    qc.setQueryData(HOME_BOX_STATUS_KEY, homeBoxStatus(entry, state, { openedAt: openedAt.current }));
  }, [qc, entry, state]);

  const role = state.phase === 'open' ? state.you.role : (entry.you?.role ?? null);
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
      version,
      base: homeBoxPath(box),
    }),
    [box, entry, hub, connection, state, app, api, role, version],
  );
  return (
    <HomeBoxContext.Provider value={value}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </HomeBoxContext.Provider>
  );
}

/** Home API 2's calls in this connection's session. */
export function useHomeAppApi(connection: HomeConnection): HomeAppApi {
  return useMemo(() => homeAppApi(() => connection.session()), [connection]);
}
