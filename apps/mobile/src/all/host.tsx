/**
 * All Whombats on the phone (docs/app/decisions/whombat-switcher.md AP-10160…): a mode of the one app, not a screen of
 * its own. The host sits above the Whombat the phone has open (its `ApplianceRoot`) and outlives it: it remembers
 * whether All Whombats is on, runs the session pool while it is (a quiet interactive session to every Whombat this phone
 * is let in on, for their summaries and their rows), and keeps each other Whombat's reads in a cache of their own.
 *
 * A tap on another Whombat's thread or card makes that Whombat the open one, with the tap waiting for its navigator
 * (`hop`): its real screens then show it, with its own client, reads and outbox, so a reply or an answer can only go
 * there. The mode stays on through such a switch.
 */
import NetInfo from '@react-native-community/netinfo';
import { focusManager, QueryClient } from '@tanstack/react-query';
import type { Realtime, WhombatClient } from '@whombat/client';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { applyLiveQueryDefaults } from '@whombat/client/query';
import {
  type ApplianceSession,
  createSessionPool,
  createSessionRealtime,
  type SessionPool,
  scopeFromInfo,
  scopeKey,
} from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState } from 'react-native';
import { leaveChecked } from '../data/leaveUnsent';
import { deviceBox } from '../data/secureBoxNative';
import { withAgentSeen } from '../managed/agentRecord';
import { createFreshness, type Freshness, networkKey, WAKE_CHECK_AFTER_MS } from '../managed/background';
import { pauseInBackground } from '../managed/backgroundPause';
import { secureStore } from '../managed/secureStore';
import { navigationRef, openAppUrl } from '../navigation/hooks';
import { AllScrollPositions, scrollPositions } from '../navigation/scrollPlace';
import { createHops, type HopTarget, type PrivateChat } from './model';

/** Another Whombat's reads in All Whombats: its pooled session and client, its live updates and its own cache. */
export interface ScopeParts {
  device: string;
  appliance: KnownAppliance;
  cacheScope: string;
  session: ApplianceSession;
  client: WhombatClient;
  realtime: Realtime;
  queryClient: QueryClient;
}

export interface AllWhombatsMode {
  /** More than one Whombat this phone is let in on: there is something to gather. */
  available: boolean;
  /** All Whombats is open. */
  on: boolean;
  enter(): void;
  leave(): void;
  /** The Chat tab and the resting composer share this choice across folds. Use the live checks in privateChat.ts. */
  privateChat: PrivateChat | null;
  selectPrivateChat(choice: PrivateChat | null): void;
  forgetPrivateChat(choice: PrivateChat): void;
  /**
   * Goes to `target` on `device`: at once when it is the open Whombat, else that Whombat opens and its navigator goes
   * there. `draft` is what was typed in a new chat, for that Whombat's new chat.
   */
  hop(device: string, target: HopTarget | null, draft?: string | null): void;
  /** An explicit tap takes precedence over this Whombat's saved screen. */
  hasHop(device: string, cacheScope: string): boolean;
  /** Where the navigator of `device`, just opened, goes (once). */
  takeHop(device: string, cacheScope: string): HopTarget | null;
  /** A new chat's carried words for `device` (once). */
  takeDraft(device: string, cacheScope: string): string | null;
  /** Another Whombat's reads while All Whombats is on; null while it isn't, or when the phone isn't let in there. */
  scopeOf(device: string): ScopeParts | null;
}

const ModeContext = createContext<AllWhombatsMode | null>(null);
const SnapshotsContext = createContext<readonly WhombatPoolSnapshot[]>([]);

/** The mode, or null outside a host (the demo world, a Whombat reached by its address). */
export function useAllWhombats(): AllWhombatsMode | null {
  return useContext(ModeContext);
}

/** Whether All Whombats is open here. */
export function useAllOn(): boolean {
  return useContext(ModeContext)?.on === true;
}

/**
 * The pool's summaries of every Whombat, in the person's order; empty while All Whombats is off. The open Whombat's is
 * the pool's last word on it (the pool leaves it to its own session): its own reads say how it is now.
 */
export function useAllSnapshots(): readonly WhombatPoolSnapshot[] {
  return useContext(SnapshotsContext);
}

const EMPTY: readonly WhombatPoolSnapshot[] = [];

/** What was last read or chosen, by store key: a host that mounts again (another Whombat opened) starts in it. */
const remembered = new Map<string, boolean>();

/** The same identity the Whombat's own app uses for its cache, checked again when a tap goes through. */
function sessionScope(appliance: KnownAppliance | undefined, session: ApplianceSession | undefined) {
  const state = session?.state();
  if (!appliance?.enrolled || state?.status !== 'open' || state.info.appliance.id !== appliance.peerId)
    return null;
  const scope = scopeFromInfo(appliance.orgId, state.info);
  return scope ? scopeKey(scope) : null;
}

/** Goes to a hop's screens in the navigator showing now; false while it isn't ready. */
export function runHop(target: HopTarget): boolean {
  if (!navigationRef.isReady()) return false;
  if ('url' in target) return openAppUrl(target.url);
  if ('showPrivateChat' in target) {
    // Replace the tab's parameters (including any shared room) and close the previous detail on either layout.
    navigationRef.navigate('Tabs', { screen: 'ChatRoom', params: {} }, { pop: true });
    target.showPrivateChat(target.privateChat);
    return true;
  }
  const go = navigationRef.navigate as (name: string, params?: object) => void;
  for (const route of target.routes) go(route.name, route.params);
  return true;
}

export function AllWhombatsHost({
  registry,
  mounted,
  storeKey,
  connect,
  open,
  children,
}: {
  registry: ApplianceRegistry;
  /** The Whombat the phone has open (its `ApplianceRoot`). */
  mounted: string;
  /** Where the phone keeps whether All Whombats was on (one for account Whombats, one for joined ones). */
  storeKey: string;
  /** A new, unconnected app session to a Whombat this phone is let in on. */
  connect: (appliance: KnownAppliance) => ApplianceSession;
  /** Makes another Whombat the open one (its `ApplianceRoot` takes this one's place). */
  open: (device: string) => void;
  children: ReactNode;
}) {
  const enrolled = registry.list().filter((a) => a.enrolled);
  const available = enrolled.length > 1;
  const [saved, setSaved] = useState<boolean>(() => remembered.get(storeKey) ?? false);
  useEffect(() => {
    if (remembered.has(storeKey)) return;
    let live = true;
    secureStore.get(storeKey).then(
      (v) => {
        remembered.set(storeKey, v === '1');
        if (live) setSaved(v === '1');
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [storeKey]);
  const on = saved && available;
  const choose = useCallback(
    (next: boolean) => {
      remembered.set(storeKey, next);
      setSaved(next);
      void (next ? secureStore.set(storeKey, '1') : secureStore.remove(storeKey)).catch(() => {});
    },
    [storeKey],
  );

  // The latest of what the pool and the hops need, read when they run.
  const latest = useRef({ registry, connect, open, mounted, on });
  latest.current = { registry, connect, open, mounted, on };

  const [pool, setPool] = useState<SessionPool | null>(null);
  const [privateChat, setPrivateChat] = useState<PrivateChat | null>(null);
  const hops = useRef(createHops());
  const request = useRef(0);
  const clearHops = useCallback(() => {
    request.current++;
    hops.current.clear();
    setPrivateChat(null);
  }, []);
  // The host survives a hop between Whombats. A fresh store also leaves late scroll events with the old session.
  const [listPositions, setListPositions] = useState(scrollPositions);
  const scopes = useRef(new Map<string, ScopeParts>());
  const freshnesses = useRef(new Map<string, Freshness>());
  const dropScope = useCallback((device: string) => {
    freshnesses.current.get(device)?.dispose();
    freshnesses.current.delete(device);
    const stale = scopes.current.get(device);
    if (stale) {
      stale.queryClient.clear();
      scopes.current.delete(device);
    }
  }, []);
  useEffect(() => {
    if (!on) return;
    const instance = createSessionPool({
      connectBackground: true,
      // The open Whombat has its own session (its `ApplianceRoot`): the pool doesn't open a second one to it.
      yieldFocusedSession: true,
      createSession: ({ appliance }) => latest.current.connect(appliance),
      // A Whombat's purpose and colour, as its burrow says them, mark it in the switcher; its name stays the one the
      // phone's list gives it, unless it has none yet. Its agent's name and look are remembered with it, for the
      // switcher's badge and to compare the agents' names across Whombats.
      onMetadata: ({ device, name, purpose, accent, assistantName, assistantLook }) => {
        const reg = latest.current.registry;
        const cur = reg.get(device);
        if (!cur) return;
        let next = cur;
        if (cur.purpose !== purpose || cur.accent !== accent || (!cur.name && name)) {
          next = { ...cur, purpose, accent, ...(!cur.name && name ? { name } : {}) };
        }
        next = withAgentSeen(next, { name: assistantName ?? null, look: assistantLook ?? null }) ?? next;
        if (next !== cur) reg.put(next);
      },
    });
    instance.focus(latest.current.mounted);
    instance.sync(latest.current.registry.list().filter((a) => a.enrolled));
    setPool(instance);
    const resetLists = () => {
      clearHops();
      setListPositions(scrollPositions());
    };
    const stopWipe = deviceBox().onWipe(resetLists);
    // The other Whombats' sessions rest in the background after the open one's grace, and come back with the app.
    const stopPause = pauseInBackground({
      pause: () => instance.setConnectBackground(false),
      resume: () => instance.setConnectBackground(true),
      appState: AppState,
    });
    // Probe pooled sockets on foreground return and network changes so quiet mobile drops recover promptly.
    let awayAt = 0;
    const offApp = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        if (!awayAt) awayAt = Date.now();
      } else if (next === 'active' && awayAt) {
        const awayFor = Date.now() - awayAt;
        awayAt = 0;
        if (awayFor >= WAKE_CHECK_AFTER_MS) instance.probeAll?.();
        else instance.probeAll?.({ onlyIfChecking: true });
      }
    });
    let netOnline = true;
    let netKey: string | null | undefined;
    const offNet = NetInfo.addEventListener((n) => {
      const online = n.isConnected !== false && n.isInternetReachable !== false;
      const cameOnline = online && !netOnline;
      netOnline = online;
      const nextKey = networkKey(n);
      const moved = netKey !== undefined && nextKey !== netKey;
      netKey = nextKey;
      if ((moved && nextKey !== null) || cameOnline) instance.probeAll?.({ fast: true });
    });
    const kept = scopes.current;
    const keptFreshness = freshnesses.current;
    return () => {
      offApp.remove();
      offNet();
      stopPause();
      stopWipe();
      resetLists();
      instance.close();
      // Nothing another Whombat sent stays once the mode is off.
      for (const f of keptFreshness.values()) f.dispose();
      keptFreshness.clear();
      for (const s of kept.values()) s.queryClient.clear();
      kept.clear();
      setPool((cur) => (cur === instance ? null : cur));
    };
  }, [on, clearHops]);

  const enrolledKey = enrolled.map((a) => `${a.device}|${a.peerId}`).join(',');
  // `enrolledKey` stands for the list of enrolled Whombats: the effect runs again only when that list changes.
  useEffect(() => {
    if (!pool) return;
    pool.sync(latest.current.registry.list().filter((a) => a.enrolled));
    // A Whombat that left the pool takes its reads, choices and pending taps with it.
    const devices = new Set(enrolledKey.split(',').map((k) => k.split('|')[0] ?? ''));
    hops.current.retain(devices);
    setPrivateChat((choice) => (choice && devices.has(choice.device) ? choice : null));
    for (const device of [...scopes.current.keys()]) {
      if (!devices.has(device)) dropScope(device);
    }
  }, [pool, enrolledKey, dropScope]);

  // Another Whombat opened (a tap on its row): it has its own session now, and the one before it joins the pool.
  useEffect(() => {
    if (!pool) return;
    pool.focus(mounted);
    dropScope(mounted);
  }, [pool, mounted, dropScope]);

  const snapshots = useSyncExternalStore(
    useCallback((cb: () => void) => (pool ? pool.subscribe(cb) : () => {}), [pool]),
    () => (pool ? pool.snapshots() : EMPTY),
    () => EMPTY,
  );

  const hop = useCallback(
    (device: string, target: HopTarget | null, draft: string | null = null) => {
      if (!latest.current.on) return;
      const ticket = ++request.current;
      const from = latest.current.mounted;
      if (device === from) {
        hops.current.clear();
        if (target) runHop(target);
        return;
      }
      const choice = target && 'privateChat' in target ? target.privateChat : null;
      const source = () => {
        const session = pool?.handle(device)?.session;
        const scope = sessionScope(latest.current.registry.get(device), session);
        if (choice) {
          const box = pool?.snapshotOf(device);
          const state = session?.state();
          if (
            scope !== choice.cacheScope ||
            state?.status !== 'open' ||
            state.info.endpointId !== choice.endpointId ||
            box?.status !== 'open' ||
            box.viewerRole !== 'owner' ||
            box.burrowSlug !== choice.slug
          )
            return null;
        }
        return scope;
      };
      const cacheScope = source();
      if (!cacheScope) return;
      // The session, the selection or the current Whombat can change while the unsent-message alert is up.
      leaveChecked(() => {
        if (ticket !== request.current || latest.current.mounted !== from || source() !== cacheScope) return;
        setPrivateChat(null);
        hops.current.put({ device, cacheScope, target, draft });
        latest.current.open(device);
      });
    },
    [pool],
  );
  const mode = useMemo<AllWhombatsMode>(
    () => ({
      available,
      on,
      enter: () => choose(true),
      leave() {
        clearHops();
        choose(false);
      },
      privateChat: on && privateChat?.device === mounted ? privateChat : null,
      selectPrivateChat(choice) {
        hop(choice?.device ?? mounted, { privateChat: choice, showPrivateChat: setPrivateChat });
      },
      forgetPrivateChat(choice) {
        setPrivateChat((current) => (current === choice ? null : current));
      },
      hop,
      hasHop: (device, scope) => hops.current.has(device, scope),
      takeHop: (device, scope) => hops.current.take(device, scope),
      takeDraft: (device, scope) => hops.current.takeDraft(device, scope),
      scopeOf(device) {
        if (!pool) return null;
        const handle = pool.ensureHandle(device);
        if (!handle) return null;
        const cached = scopes.current.get(device);
        const cacheScope = sessionScope(latest.current.registry.get(device), handle.session);
        if (cached && cached.session === handle.session && cached.cacheScope === cacheScope) return cached;
        dropScope(device);
        if (!cacheScope) return null;
        const realtime = createSessionRealtime(handle.session);
        const freshness = createFreshness(handle.session, realtime);
        const pooledQueryClient = new QueryClient({
          defaultOptions: {
            queries: {
              staleTime: 15_000,
              retry: 1,
              refetchOnWindowFocus: (query) =>
                query.state.status === 'error' || freshness.missed(query.state.dataUpdatedAt),
              refetchOnReconnect: (query) =>
                focusManager.isFocused() && freshness.missed(query.state.dataUpdatedAt),
            },
          },
        });
        applyLiveQueryDefaults(pooledQueryClient);
        freshnesses.current.set(device, freshness);
        const parts: ScopeParts = {
          device,
          appliance: handle.appliance,
          cacheScope,
          session: handle.session,
          client: handle.client,
          realtime,
          queryClient: pooledQueryClient,
        };
        scopes.current.set(device, parts);
        return parts;
      },
    }),
    [available, on, choose, clearHops, privateChat, mounted, hop, pool, dropScope],
  );

  return (
    <ModeContext.Provider value={mode}>
      <AllScrollPositions.Provider value={on ? listPositions : null}>
        <SnapshotsContext.Provider value={on ? snapshots : EMPTY}>{children}</SnapshotsContext.Provider>
      </AllScrollPositions.Provider>
    </ModeContext.Provider>
  );
}
