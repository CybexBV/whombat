/**
 * Lightweight Home-hub and Home-menu React context hooks, kept free of `@whombat/client/home-box-app`
 * and `app/providers.tsx` so Work's shell (`WhombatSwitcher`), `routes.tsx`, and `HomeOnlyApp` can
 * read the active Home hub, box list, opener, and notification counts without pulling cross-product bundles.
 */
import { useMatch, useNavigate } from '@tanstack/react-router';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import type { HomeSeen, HomeSwitchRow } from '@whombat/client/home-box-app';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAppServicesOrNull, useManaged } from '../../app/appServicesContext';
import type { ManagedContext } from '../../app/services';
import type { UnifiedSwitch } from '../unified/unifiedSwitch';
import { WhombatMark } from '../unified/WhombatMark';
import { homeBoxUrl } from './homeOnlyPath';
import { homeNotificationCounts } from './homePushPeek';
import type { HomeBoxHub } from './hub';

const HomeHubContext = createContext<HomeBoxHub | null>(null);

/** Direct Home-hub provider used by `HomeOnlyApp` so Home-only pages do not need Work's `AppServices`. */
export const HomeHubProvider = HomeHubContext.Provider;

/** The app's Home boxes service, or null where there is none. */
export function useHomeHub(): HomeBoxHub | null {
  const direct = useContext(HomeHubContext);
  const services = useAppServicesOrNull();
  return direct ?? services?.homeBoxes ?? null;
}

const HomeFrameSwitchContext = createContext<UnifiedSwitch | null>(null);

/**
 * Around a Home box's own pages on app.whombat.com: the person's Whombats as the app holds them, so the name's menu
 * there lists them (and its way back goes to them). Absent where the app holds none.
 */
export const HomeFrameSwitchProvider = HomeFrameSwitchContext.Provider;

/** The person's Whombats around a Home box's own pages, or null where the app holds none. */
export function useHomeFrameSwitch(): UnifiedSwitch | null {
  return useContext(HomeFrameSwitchContext);
}

/** The open Whombat's burrow, where there is one: the Home box's pages aren't inside a Whombat's. */
export function useHomeBurrow(): string {
  const match = useMatch({ from: '/_burrow', shouldThrow: false }) as
    | { context?: { burrow?: string } }
    | undefined;
  const services = useAppServicesOrNull();
  return match?.context?.burrow ?? services?.burrowMemory.get() ?? '';
}

/**
 * Where a Home box's pages open from the page the person is on (`docs/decisions/home.md`): a Home box works on its own,
 * so it always opens on its own pages at `/homebox/<key>`, never inside a Whombat's. `app` the app opens them (the
 * hosted app holding the person's Whombats, which leaves the Whombat's pages for them); `here` this page's own router
 * has them (the Home box's own pages already, or a page that holds one Whombat at its own address).
 */
export function homeBoxOpener(managed: Pick<ManagedContext, 'unified' | 'page'> | null): 'app' | 'here' {
  if (!managed) return 'here';
  return managed.unified || managed.page?.kind !== 'box' ? 'app' : 'here';
}

/** Opens a Home box's own pages (`rest`: a page under it, `/people`), as `homeBoxOpener` says. */
export function useOpenHomeBox(): (box: string, rest?: string) => void {
  const navigate = useNavigate();
  const hub = useHomeHub();
  const managed = useManaged();
  return useCallback(
    (box: string, rest = '') => {
      if (homeBoxOpener(managed) === 'here') {
        void navigate({ to: homeBoxUrl(box, rest) } as never);
        return;
      }
      if (hub && managed?.unified) {
        hub.open(box, rest);
        return;
      }
      // The hosted app holding one Whombat: its pages are this Whombat's, so the app itself goes to the Home box's.
      window.history.pushState(null, '', homeBoxUrl(box, rest));
      window.dispatchEvent(new Event('whombat:navigate'));
    },
    [navigate, hub, managed],
  );
}

const NO_ENTRIES: readonly HomeBoxEntry[] = [];
const nothing = () => () => {};

/** The person's Home boxes as the hub sees them now; empty when there is no hub. */
export function useHomeBoxEntries(hub: HomeBoxHub | null): readonly HomeBoxEntry[] {
  return useSyncExternalStore(
    hub ? hub.subscribe : nothing,
    () => (hub ? hub.entries() : NO_ENTRIES),
    () => NO_ENTRIES,
  );
}

/** A home's mark: the house on Home's wood tone, with the state dot while it isn't waiting. */
export function HomeRowMark({
  row,
  small = false,
  large = false,
}: {
  row: Pick<HomeSwitchRow, 'name' | 'dot'>;
  small?: boolean;
  /** As a row on Manage your Whombats. */
  large?: boolean;
}) {
  return (
    <WhombatMark
      name={row.name}
      home
      small={small}
      large={large}
      {...(row.dot !== null && { online: row.dot === 'on' })}
    />
  );
}

/**
 * What the browser just saw of each home: the hub's sessions, read without opening one. A made-up hub (the fixture
 * world) has no `seen`; its one made-up session says it.
 */
export function useHomeSeen(hub: HomeBoxHub | null): (box: string) => HomeSeen | null {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  const entries = useSyncExternalStore(
    hub ? hub.subscribe : nothing,
    () => hub?.entries() ?? null,
    () => null,
  );
  useEffect(() => {
    if (!hub) return;
    if (hub.subscribeSeen) return hub.subscribeSeen(bump);
    const offs = (entries ?? []).map((e) => hub.connection(e.box)?.subscribe(bump));
    return () => {
      for (const off of offs) off?.();
    };
  }, [hub, entries, bump]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the hub's word that what it saw changed.
  return useMemo(() => {
    if (!hub) return () => null;
    if (hub.seen) return (box: string) => hub.seen?.(box) ?? null;
    return (box: string) => {
      const st = hub.connection(box)?.state();
      if (!st) return null;
      return { phase: st.phase, route: st.phase === 'open' ? (st.reach?.route ?? null) : null };
    };
  }, [hub, tick]);
}

const NONE: Readonly<Record<string, number>> = {};

/**
 * What waits on each home in this browser (docs/decisions/multi-box.md): the notifications it sent that still show,
 * counted on the home's row and in the name button as the phone counts its shade. Read again when the menu opens
 * (`look`), when the page comes back to the front and when the service worker shows something new; never on a timer.
 */
export function useHomeWaiting(hub: HomeBoxHub | null): {
  waiting: (box: string) => number;
  look: () => void;
} {
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>(NONE);
  const look = useCallback(() => {
    void homeNotificationCounts().then(
      (next) =>
        setCounts((now) => {
          const keys = Object.keys(next);
          const same = keys.length === Object.keys(now).length && keys.every((k) => now[k] === next[k]);
          return same ? now : next;
        }),
      () => {},
    );
  }, []);
  useEffect(() => {
    if (!hub || typeof window === 'undefined') return;
    look();
    const onVisible = () => {
      if (document.visibilityState === 'visible') look();
    };
    const onShown = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === 'shown') look();
    };
    const worker = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', onVisible);
    worker?.addEventListener('message', onShown);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', onVisible);
      worker?.removeEventListener('message', onShown);
    };
  }, [hub, look]);
  return useMemo(() => ({ waiting: (box: string) => counts[box] ?? 0, look }), [counts, look]);
}
