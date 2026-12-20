/**
 * Several Whombats in one app at `https://app.whombat.com` (unified-app.md):
 *
 * - One Whombat at a time looks and works as on its own; its name at the top of the sidebar opens the menu of All
 *   Whombats and each Whombat (with what waits there), and a red count beside the name says what waits in the others.
 * - All Whombats is the same app with the Chat and Inbox of every Whombat (`AllWhombats`).
 * - Hosts one `SessionPool` (`yieldFocusedSession: false`, `skipFocusedRefresh: true`) + workspace-scoped
 *   `TabCoordinator` created inside `useEffect` (StrictMode-safe) so each enrolled Whombat keeps one warm interactive
 *   Noise session and isolated per-box `QueryClient`/`ScopeGuard` bundle shared cleanly between `ApplianceApp` and
 *   `AllWhombats` (zero duplicate sockets), bulk closes on demotion, and background boxes keep `viewing.set(null)`.
 * - Resolves desktop Web Push `from` tags synchronously on initial render so the originating Whombat mounts
 *   immediately without another box consuming or wiping the query string.
 */

import { createClient } from '@whombat/client';
import {
  type ApplianceRegistry,
  fingerprintOf,
  type GoneReason,
  type KnownAppliance,
  type ManagedWhombats,
  tellAppliance,
} from '@whombat/client/managed';
import {
  type ApplianceSession,
  type CacheScope,
  clearable,
  createScopeGuard,
  createSecureSession,
  createSessionPool,
  type ScopeGuard,
  type SessionPool,
  scopeFromInfo,
} from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { bindBrowserLifecycle, createTabCoordinator } from '@whombat/client/web';
import {
  type BurrowAccent,
  type BurrowPurpose,
  burrowAccentOf,
  burrowIsolationRisk,
  DEFAULT_AGENT_LOOK,
} from '@whombat/core';
import { BOX_WEBPUSH_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { type AppServices, createAppServices } from '../../app/services';
import { currentLocale } from '../../i18n/provider';
import { ApplianceApp, hostedBoxPush, type PooledApplianceSetup } from '../../managed/ApplianceApp';
import {
  browserCacheAvailable,
  browserStorageScope,
  clearBoxBrowserCache,
  createBrowserBlobStore,
  hydrateBrowserSnapshot,
  persistedSnapshotCache,
  readBrowserCachedScope,
  startBrowserSnapshotPersistence,
  watchBrowserCacheWipe,
  withHydrationTimeout,
} from '../../managed/browserCache';
import { type DirectEnvironment, WEB_CLIENT } from '../../managed/connect';
import {
  findEnrolledByBoxParam,
  findEnrolledForIntent,
  parseHostedOpenIntent,
  reconcileBoxUrl,
} from '../../managed/hostedOpenIntent';
import type { EndpointKey } from '../../managed/keys';
import { registryAgents } from '../../managed/knownAgents';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import { startPendingSendPersistence } from '../../managed/pendingSendStorage';
import {
  BOX_LINK_PUSH_HANDLE,
  createBoxLinkWebPush,
  createManagedWebPush,
  hasSavedBoxPush,
  localPushStore,
  type PushBoxName,
  readPushTap,
  readSavedPushSync,
  registerBoxLinkWebPush,
  resolvePushFromDevice,
  syncPushWhombatNames,
} from '../../managed/webPush';
import { homeBoxKeyOfPath, homeBoxUrl } from '../homeBoxApp/homeOnlyPath';
import { readHomePushes } from '../homeBoxApp/homePushPeek';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import {
  createLazyHomeBoxHub,
  haWhombatConnecting,
  homeBoxDisplayName,
  type LazyHomeBoxHub,
} from '../homeBoxApp/lazyHub';
import { clearSvgCache } from '../messaging/attachmentSource';
import { clearDrafts } from '../messaging/drafts';
import { resetUploads } from '../messaging/useUploads';
import { AllWhombats } from './AllWhombats';
import { type AllBox, isAllPath } from './allContext';
import styles from './unified.module.css';
import type { UnifiedSwitch } from './unifiedSwitch';

const LazyHomeOnlyApp = lazy(() =>
  import('../homeBoxApp/HomeOnlyApp').then((m) => ({ default: m.HomeOnlyApp })),
);

function LazyUnifiedHomeOnlyApp({
  hub,
  unified,
  onLeave,
  pushVapidKey,
}: {
  hub: LazyHomeBoxHub;
  unified: UnifiedSwitch;
  onLeave: () => void;
  pushVapidKey?: () => Promise<string | null>;
}) {
  const [readyHub, setReadyHub] = useState<HomeBoxHub | null>(() => hub.getReady());
  useEffect(() => {
    const existing = hub.getReady();
    if (existing) {
      setReadyHub(existing);
      return;
    }
    let live = true;
    void hub.ensureReady().then((resolved) => {
      if (live) setReadyHub(resolved);
    });
    return () => {
      live = false;
    };
  }, [hub]);
  if (!readyHub) return null;
  return (
    <Suspense fallback={null}>
      <LazyHomeOnlyApp
        hub={readyHub}
        unified={unified}
        onLeave={onLeave}
        {...(pushVapidKey && { pushVapidKey })}
      />
    </Suspense>
  );
}

/**
 * What the app has open: All Whombats, one Whombat, or a Whombat Home box's own pages (`home`, at `/homebox/<key>`: a
 * Home box works on its own, so no Whombat frames it). `tab` is what history entries of the app before the name's menu
 * kept; it is read and no longer written.
 */
export type RailSelection =
  | { kind: 'all'; tab?: 'inbox' | 'chat' }
  | { kind: 'box'; device: string }
  | { kind: 'home' };

export interface UnifiedAppProps {
  env: DirectEnvironment;
  registry: ApplianceRegistry;
  appliances: readonly KnownAppliance[];
  keyPair: EndpointKey;
  /** Empty string for account-free / member-only or Link-only direct boxes. */
  orgId: string;
  orgName: string | null;
  /** Account/workspace scope for cross-tab leader coordination (e.g. accountId or `'direct'`). */
  accountScope?: string;
  /** Initial selection when opened (e.g. a specific box via `?open=` or `?push=`, else "All Whombats"). */
  initialSelection?: RailSelection;
  onAddWhombat?: () => void;
  onAccount?: () => void;
  onSignOut: () => void;
  onSwitchToList: () => void;
  onNotEnrolled: (device: string) => void;
  onForget: (device: string) => void;
  onGone: (device: string, reason: GoneReason, name: string | null) => void;
  onSetUpAgain: (device: string, then: 'pair' | 'recover') => Promise<void>;
  onKit?: (device: string) => void;
  onBringBack?: (device: string, later: boolean) => void;
  onMigrate?: () => void;
  whombats?: ManagedWhombats;
}

const EMPTY_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];

/** How long a tab that led keeps its background sessions while it asks to lead the new set of Whombats. */
const LEAD_HANDOVER_MS = 2_000;

/** How often All Whombats asks again for the sessions a tab that isn't the leader holds only while asked (30 s). */
const ALL_HOLD_MS = 20_000;

function isValidSelection(
  candidate: unknown,
  appliances: readonly KnownAppliance[],
): candidate is RailSelection {
  if (!candidate || typeof candidate !== 'object') return false;
  const sel = candidate as Record<string, unknown>;
  if (sel.kind === 'all' || sel.kind === 'home') return true;
  if (sel.kind === 'box' && typeof sel.device === 'string') {
    return appliances.some((a) => a.device === sel.device);
  }
  return false;
}

function initialSelectionFromUrl(
  appliances: readonly KnownAppliance[],
  lastUsed: string | null,
  fallback?: RailSelection,
): RailSelection {
  if (typeof window !== 'undefined') {
    // 1. Desktop Web Push click (`/?push=<kind>&ref=<ref>&from=<from>`): match synchronously so no wrong box mounts.
    const tap = readPushTap(window.location.search);
    if (tap?.from) {
      const savedPush = readSavedPushSync();
      const matched = resolvePushFromDevice(
        savedPush?.address,
        tap.from,
        appliances.map((a) => a.device),
      );
      if (matched) return { kind: 'box', device: matched };
    }
    // 2. Explicit `?box=<device|peerId>` selection on any path (including deep links to threads, runs, settings).
    const boxMatch = findEnrolledByBoxParam(appliances, window.location.search);
    if (boxMatch) {
      return { kind: 'box', device: boxMatch.device };
    }
    // 3. Box-page handoff (`/?open=<host>#peer=<peerId>`): pin-checked via findEnrolledForIntent.
    const openIntent = parseHostedOpenIntent(
      window.location.pathname,
      window.location.search,
      window.location.hash,
    );
    if (openIntent) {
      const hit = findEnrolledForIntent(appliances, openIntent);
      if (hit) return { kind: 'box', device: hit.device };
    }
    // 4. All Whombats' pages, and a Home box's own pages.
    if (isAllPath(window.location.pathname)) return { kind: 'all' };
    if (homeBoxKeyOfPath(window.location.pathname)) return { kind: 'home' };
    // 5. History state written by rail switches (preserves selected box across reloads and Back).
    const state = window.history.state as { whombatSelection?: unknown } | null;
    if (isValidSelection(state?.whombatSelection, appliances)) {
      return state.whombatSelection;
    }
    // 6. Deep route inside a Whombat (e.g. `/chats/...`, `/settings` after inner navigation cleared `?box=`).
    if (window.location.pathname !== '/' && lastUsed && appliances.some((a) => a.device === lastUsed)) {
      return { kind: 'box', device: lastUsed };
    }
  }
  if (fallback) return fallback;
  if (appliances.length === 1 && appliances[0]) {
    return { kind: 'box', device: appliances[0].device };
  }
  return { kind: 'all' };
}

/** The homes whose pushes this browser takes, by the id control knows each by, with their names. */
function pushHomeNames(hub: HomeBoxHub | null): PushBoxName[] {
  if (!hub) return [];
  const saved = readHomePushes();
  return hub.entries().flatMap((e) => {
    const push = saved[e.box];
    return push?.device
      ? [{ device: push.device, name: homeBoxDisplayName(e), home: true, endpoint: push.endpoint }]
      : [];
  });
}

function pushSelectionUrl(next: RailSelection, targetPath?: string): void {
  if (typeof window === 'undefined') return;
  const state = { whombatSelection: next };
  if (targetPath) {
    // A page of a Whombat that All Whombats' router has put in the address already: that entry becomes the Whombat's.
    if (window.location.pathname + window.location.search === targetPath)
      window.history.replaceState(state, '', targetPath);
    else window.history.pushState(state, '', targetPath);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
    return;
  }
  if (next.kind === 'home') return;
  if (next.kind === 'all') {
    if (!isAllPath(window.location.pathname)) window.history.pushState(state, '', '/all');
  } else {
    const url = `/?box=${encodeURIComponent(next.device)}`;
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState(state, '', url);
    }
  }
}

export function UnifiedApp({
  env,
  registry,
  appliances,
  keyPair,
  orgId: _orgId,
  orgName,
  accountScope = 'default',
  initialSelection,
  onAddWhombat,
  onAccount,
  onSignOut,
  onSwitchToList,
  onNotEnrolled,
  onForget,
  onGone,
  onSetUpAgain,
  onKit,
  onBringBack,
  onMigrate,
  whombats,
}: UnifiedAppProps) {
  const appliancesKey = appliances
    .map(
      (a) =>
        `${a.device}|${a.peerId}|${a.enrolled ? 1 : 0}|${a.name ?? ''}|${a.purpose ?? ''}|${a.accent ?? ''}|${a.ownAddress ?? ''}`,
    )
    .join('\n');
  // Stabilize parent appliance lists by content so unrelated parent renders never churn `pool.sync`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `appliancesKey` captures every field the pool tracks.
  const stableAppliances = useMemo(() => appliances, [appliancesKey]);

  const [selection, setSelection] = useState<RailSelection>(() =>
    initialSelectionFromUrl(stableAppliances, registry.lastUsed(), initialSelection),
  );

  const registryRef = useRef(registry);
  registryRef.current = registry;
  // What outlives a render (the name's menu, All Whombats' services) reads these when used, never a first render's.
  const envRef = useRef(env);
  envRef.current = env;
  const keyPairRef = useRef(keyPair);
  keyPairRef.current = keyPair;
  const orgNameRef = useRef(orgName);
  orgNameRef.current = orgName;
  const appliancesRef = useRef(stableAppliances);
  appliancesRef.current = stableAppliances;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedPeerIdRef = useRef<string | null>(
    selection.kind === 'box'
      ? (stableAppliances.find((a) => a.device === selection.device)?.peerId ?? null)
      : null,
  );
  const pendingFocusPatchRef = useRef<{ device: string; patch: Partial<WhombatPoolSnapshot> } | null>(null);
  const pushSyncingRef = useRef<Set<string>>(new Set());
  const pushFailedRef = useRef<Set<string>>(new Set());
  const pushQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cachedScopeByDevice = useRef(new Map<string, CacheScope>());
  const nextBundleId = useRef(0);
  const bundlesBySession = useRef(
    new Map<
      ApplianceSession,
      {
        device: string;
        bundle: PooledApplianceSetup | null;
        services: AppServices;
        dispose: () => void;
      }
    >(),
  );
  const disposeAllBundles = useCallback(() => {
    for (const entry of bundlesBySession.current.values()) entry.dispose();
    bundlesBySession.current.clear();
  }, []);
  const disposeDeviceBundle = useCallback((device: string) => {
    for (const [sess, entry] of bundlesBySession.current) {
      if (entry.device === device) {
        entry.dispose();
        bundlesBySession.current.delete(sess);
      }
    }
    cachedScopeByDevice.current.delete(device);
  }, []);

  // Scope tab coordination to both the account and the enrolled device pins so tabs with different
  // accounts or enrollment sets never share a leader or exchange snapshots.
  const tabScope = useMemo(() => {
    const pins = stableAppliances
      .filter((a) => a.enrolled)
      .map((a) => `${a.device}:${a.peerId.slice(0, 12)}`)
      .sort()
      .join(',');
    return `${accountScope}:${pins}`;
  }, [accountScope, stableAppliances]);

  // StrictMode-safe pool lifecycle: each effect mount owns a fresh pool and closes it cleanly on unmount without ever
  // reusing a closed pool instance. Only another environment or key makes a new pool: a Whombat enrolled, removed or
  // pinned again reaches it through `pool.sync`, so the others keep their sessions.
  const [pool, setPool] = useState<SessionPool | null>(null);
  useEffect(() => {
    const instance = createSessionPool({
      connectBackground: false,
      // Keep one warm interactive session per enrolled Whombat in the pool: focus warms bulk, demotion calls
      // closeBulk() without tearing down the interactive Noise session so switching boxes or All Whombats is instant.
      yieldFocusedSession: false,
      skipFocusedRefresh: true,
      createSession: ({ appliance }) => {
        const storageScope = browserStorageScope(appliance.orgId, appliance.peerId, keyPair.peerId);
        const session = createSecureSession({
          connector: env.connector({
            orgId: appliance.orgId,
            device: appliance.device,
            peerId: appliance.peerId,
            channel: 'app',
            key: keyPair,
            direct: () => registryRef.current.get(appliance.device)?.direct ?? appliance.direct,
            ownAddress: () => registryRef.current.get(appliance.device)?.ownAddress ?? appliance.ownAddress,
          }),
          client: WEB_CLIENT,
          expect: 'app',
          cached: () => {
            const sc = cachedScopeByDevice.current.get(appliance.device);
            return sc ? { accountId: sc.accountId, authzGeneration: sc.authzGeneration } : undefined;
          },
        });
        // Keep `cachedScopeByDevice` and encrypted IndexedDB consistent for ALL pooled sessions —
        // including background boxes without mounted bundles and fast-LAN opens before commit.
        // Deduplicate only the paired notice+state emitted together by `secure.ts` on one event.
        let skipNextOpenClear = false;
        let skipNextNoticeClear = false;
        const wipeBox = () => {
          cachedScopeByDevice.current.delete(appliance.device);
          session.clearEtags?.();
          if (!bundlesBySession.current.has(session)) void clearBoxBrowserCache(storageScope);
        };
        session.onState((st) => {
          if (st.status === 'open') {
            const liveScope = scopeFromInfo(appliance.orgId, st.info);
            const prevScope = cachedScopeByDevice.current.get(appliance.device);
            const scopeMismatch =
              Boolean(st.info.clearCache) ||
              Boolean(
                prevScope &&
                  liveScope &&
                  (prevScope.accountId !== liveScope.accountId ||
                    prevScope.authzGeneration !== liveScope.authzGeneration),
              );
            const skip = skipNextOpenClear;
            skipNextOpenClear = false;
            if (scopeMismatch && !skip) {
              session.clearEtags?.();
              if (!bundlesBySession.current.has(session)) {
                skipNextNoticeClear = true;
                queueMicrotask(() => {
                  skipNextNoticeClear = false;
                });
                void clearBoxBrowserCache(storageScope);
              }
            }
            if (liveScope) cachedScopeByDevice.current.set(appliance.device, liveScope);
          } else if (st.status === 'closed') {
            skipNextOpenClear = false;
            skipNextNoticeClear = false;
            if (
              st.reason === 'revoked' ||
              st.reason === 'not_enrolled' ||
              st.reason === 'identity_mismatch'
            ) {
              wipeBox();
            }
          }
        });
        session.onNotice((n) => {
          if (n.kind === 'revoked') {
            wipeBox();
            return;
          }
          if (n.kind !== 'authz_changed') return;
          const prevScope = cachedScopeByDevice.current.get(appliance.device);
          const changed =
            Boolean(n.clearCache) ||
            (prevScope !== undefined && prevScope.authzGeneration !== n.authzGeneration);
          const skip = skipNextNoticeClear;
          skipNextNoticeClear = false;
          if (changed) {
            session.clearEtags?.();
            if (!bundlesBySession.current.has(session) && !skip) {
              skipNextOpenClear = true;
              queueMicrotask(() => {
                skipNextOpenClear = false;
              });
              void clearBoxBrowserCache(storageScope);
            }
            if (prevScope) {
              cachedScopeByDevice.current.set(appliance.device, {
                ...prevScope,
                authzGeneration: n.authzGeneration,
              });
            } else {
              cachedScopeByDevice.current.delete(appliance.device);
            }
          }
        });
        return session;
      },
      onMetadata: ({ device, name, purpose, accent, assistantName, assistantLook }) => {
        const existing = registryRef.current.get(device);
        if (!existing) return;
        if (existing.name !== name || existing.purpose !== purpose || existing.accent !== accent) {
          registryRef.current.put({ ...existing, name, purpose, accent });
        }
        // Its agent's name and look, so the name menu shows it at once next time and the others can compare.
        if (assistantName)
          registryAgents(registryRef.current).remember(device, {
            assistantName,
            assistantLook: assistantLook ?? DEFAULT_AGENT_LOOK,
          });
      },
    });
    let cancelled = false;
    const startPool = () => {
      if (cancelled) return;
      instance.sync(appliancesRef.current);
      const curSel = selectionRef.current;
      instance.focus(curSel.kind === 'box' ? curSel.device : null);
      const pending = pendingFocusPatchRef.current;
      if (pending) {
        instance.patchSnapshot(pending.device, pending.patch);
        pendingFocusPatchRef.current = null;
      }
      setPool(instance);
    };

    if (!browserCacheAvailable()) {
      startPool();
    } else {
      // Pre-read stored account/authz scopes (capped at 750 ms) so every pooled session's very first
      // `hello` carries `cachedAccountId` and `cachedAuthzGeneration` before dialing.
      const enrolled = appliancesRef.current.filter((a) => a.enrolled);
      void withHydrationTimeout(
        Promise.all(
          enrolled.map(async (a) => {
            const sc = await readBrowserCachedScope({
              storageScope: browserStorageScope(a.orgId, a.peerId, keyPair.peerId),
              expectedOrgId: a.orgId,
              expectedAccountId: a.accountId,
            });
            if (sc && !cancelled && !cachedScopeByDevice.current.has(a.device)) {
              cachedScopeByDevice.current.set(a.device, sc);
            }
          }),
        ),
        750,
      ).finally(startPool);
    }

    return () => {
      cancelled = true;
      if (demoteTimerRef.current) clearTimeout(demoteTimerRef.current);
      demoteTimerRef.current = null;
      disposeAllBundles();
      instance.close();
      setPool((cur) => (cur === instance ? null : cur));
    };
  }, [env, keyPair, disposeAllBundles]);

  // Probe all open pooled sessions immediately on tab/window resume, wake from freeze, or network switch.
  useEffect(() => (pool ? bindBrowserLifecycle(pool) : undefined), [pool]);

  // Which tab holds the background sessions, among the tabs with the same account and Whombats. The set of Whombats
  // changing makes a new coordinator but keeps the pool. A tab that led keeps its background sessions for a moment, so
  // winning the new lead (usually at once) doesn't close and reopen them; if another tab wins, this one lets them go.
  // Clear any pending handover timer when the component unmounts so a closed pool is never touched.
  const demoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (demoteTimerRef.current) clearTimeout(demoteTimerRef.current);
      demoteTimerRef.current = null;
    };
  }, []);
  useEffect(() => {
    if (!pool) return;
    const keepLead = () => {
      if (demoteTimerRef.current) clearTimeout(demoteTimerRef.current);
      demoteTimerRef.current = null;
    };
    const coord = createTabCoordinator({
      scope: tabScope,
      onLeaderChange: (isLeader) => {
        keepLead();
        pool.setConnectBackground(isLeader);
      },
      onSnapshots: (shared) => {
        pool.applySharedSnapshots(shared);
      },
      getSnapshots: () => pool.snapshots(),
    });
    const unsub = pool.subscribe(() => {
      coord.publish(pool.snapshots());
    });
    return () => {
      unsub();
      const led = coord.isLeader();
      coord.close();
      if (!led) return;
      keepLead();
      demoteTimerRef.current = setTimeout(() => {
        demoteTimerRef.current = null;
        pool.setConnectBackground(false);
      }, LEAD_HANDOVER_MS);
    };
  }, [pool, tabScope]);

  // Keep the pool synced with enrolled appliances.
  useEffect(() => {
    pool?.sync(stableAppliances);
  }, [pool, stableAppliances]);

  // Reconcile selection when appliances change: follow peerId seamlessly if a device key migrated to
  // Control's ID, or fall back cleanly when the active Whombat was forgotten/removed.
  useEffect(() => {
    if (selection.kind !== 'box') {
      selectedPeerIdRef.current = null;
      return;
    }
    const found = stableAppliances.find((a) => a.device === selection.device);
    if (found) {
      selectedPeerIdRef.current = found.peerId;
      return;
    }
    const byPeer = selectedPeerIdRef.current
      ? stableAppliances.find((a) => a.peerId === selectedPeerIdRef.current)
      : undefined;
    const next: RailSelection = byPeer
      ? { kind: 'box', device: byPeer.device }
      : stableAppliances.length === 1 && stableAppliances[0]
        ? { kind: 'box', device: stableAppliances[0].device }
        : { kind: 'all' };
    selectedPeerIdRef.current = byPeer
      ? byPeer.peerId
      : next.kind === 'box'
        ? (stableAppliances[0]?.peerId ?? null)
        : null;
    selectionRef.current = next;
    setSelection(next);
    if (typeof window !== 'undefined') {
      const url =
        next.kind === 'box'
          ? byPeer
            ? reconcileBoxUrl(
                window.location.pathname,
                window.location.search,
                window.location.hash,
                next.device,
              )
            : `/?box=${encodeURIComponent(next.device)}`
          : '/all';
      window.history.replaceState({ whombatSelection: next }, '', url);
    }
  }, [stableAppliances, selection]);

  // Tag every inner history navigation (such as TanStack Router redirects/pushes inside ApplianceApp) with the
  // active Whombat so browser Back/Forward and multi-tab reloads always restore the right Whombat.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const origPush = window.history.pushState.bind(window.history);
    const origReplace = window.history.replaceState.bind(window.history);
    const withSelection = (data: unknown): unknown => {
      if (data && typeof data === 'object' && 'whombatSelection' in (data as Record<string, unknown>)) {
        return data;
      }
      const base = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      return { ...base, whombatSelection: selectionRef.current };
    };
    window.history.pushState = (data, unused, url) => origPush(withSelection(data), unused, url);
    window.history.replaceState = (data, unused, url) => origReplace(withSelection(data), unused, url);
    return () => {
      window.history.pushState = origPush;
      window.history.replaceState = origReplace;
    };
  }, []);

  // Focus tracking: focused box warms bulk; demoted boxes drop bulk and keep `viewing.set(null)`.
  useEffect(() => {
    pool?.focus(selection.kind === 'box' ? selection.device : null);
    if (selection.kind === 'box') {
      registryRef.current.setLastUsed(selection.device);
    }
    // Tag the active history entry so reloading a deep box route restores the same Whombat.
    if (typeof window !== 'undefined') {
      const cur = (window.history.state as Record<string, unknown> | null) ?? {};
      const existing = cur.whombatSelection as RailSelection | undefined;
      const same =
        existing?.kind === selection.kind &&
        (selection.kind === 'box' ? existing?.kind === 'box' && existing.device === selection.device : true);
      if (!same) {
        window.history.replaceState({ ...cur, whombatSelection: selection }, '', window.location.href);
      }
    }
  }, [pool, selection]);

  // Follow browser Back / Forward for rail selection.
  useEffect(() => {
    const applyPopSelection = (next: RailSelection) => {
      selectionRef.current = next;
      selectedPeerIdRef.current =
        next.kind === 'box'
          ? (appliancesRef.current.find((a) => a.device === next.device)?.peerId ?? null)
          : null;
      setSelection(next);
    };
    const onPop = (ev: PopStateEvent) => {
      const state = (ev.state ?? window.history.state) as { whombatSelection?: unknown } | null;
      if (isValidSelection(state?.whombatSelection, appliancesRef.current)) {
        applyPopSelection(state.whombatSelection);
        return;
      }
      if (isAllPath(window.location.pathname)) {
        applyPopSelection({ kind: 'all' });
        return;
      }
      if (homeBoxKeyOfPath(window.location.pathname)) {
        applyPopSelection({ kind: 'home' });
        return;
      }
      const boxMatch = findEnrolledByBoxParam(appliancesRef.current, window.location.search);
      if (boxMatch) {
        applyPopSelection({ kind: 'box', device: boxMatch.device });
        return;
      }
      const last = registryRef.current.lastUsed();
      if (window.location.pathname !== '/' && last && appliancesRef.current.some((a) => a.device === last)) {
        applyPopSelection({ kind: 'box', device: last });
      }
    };
    const onNavigate = () => {
      const boxMatch = findEnrolledByBoxParam(appliancesRef.current, window.location.search);
      if (
        boxMatch &&
        (selectionRef.current.kind !== 'box' || selectionRef.current.device !== boxMatch.device)
      ) {
        applyPopSelection({ kind: 'box', device: boxMatch.device });
      }
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('whombat:navigate', onNavigate);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('whombat:navigate', onNavigate);
    };
  }, []);

  const snapshots = useSyncExternalStore(
    useCallback((cb) => (pool ? pool.subscribe(cb) : () => {}), [pool]),
    () => (pool ? pool.snapshots() : EMPTY_SNAPSHOTS),
    () => EMPTY_SNAPSHOTS,
  );

  // Distinguish matching names in Home and Chat, including boxes reached by PeerId without an address.
  const displaySnapshots = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of snapshots) {
      const key = s.name.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return snapshots.map((s) => {
      const dup = (counts.get(s.name.trim().toLowerCase()) ?? 0) > 1;
      if (!dup) return s;
      const peer = s.appliance?.peerId;
      const label = s.host || (peer ? fingerprintOf(peer) : s.device);
      return { ...s, name: `${s.name} (${label})` };
    });
  }, [snapshots]);

  // Share local `{ [fromCode]: name }` with the service worker and sequentially propagate Control's active push
  // handle to every connected background Whombat (avoiding localStorage races and retrying refused boxes forever).
  // Keyed on what the service worker is told and which Whombats are open, so unread counts and other ticks neither
  // add listeners again nor message the service worker.
  const pushKey = useMemo(
    () =>
      JSON.stringify(
        displaySnapshots.map((b) => [b.device, b.name, b.assistantLook ?? null, b.status === 'open']),
      ),
    [displaySnapshots],
  );
  const pushSnapshotsRef = useRef(displaySnapshots);
  pushSnapshotsRef.current = displaySnapshots;
  // The person's homes, so their pushes are named too (the hub is made further down, once).
  const homeBoxesRef = useRef<HomeBoxHub | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pushKey` stands for the snapshots' parts read here.
  useEffect(() => {
    if (pushSnapshotsRef.current.length === 0) return;
    const syncPush = () => {
      const saved = readSavedPushSync();
      if (!saved?.address) return;
      const boxes = pushSnapshotsRef.current;
      syncPushWhombatNames(saved.address, [
        ...boxes.map((b) => ({ device: b.device, name: b.name, look: b.assistantLook ?? null })),
        ...pushHomeNames(homeBoxesRef.current),
      ]);
      if (!pool || !saved.handle) return;
      const boxLink = !env.control && saved.handle === BOX_LINK_PUSH_HANDLE;
      if (!env.control && !boxLink) return;
      const store = localPushStore();
      for (const box of boxes) {
        const failKey = `${saved.handle}:${box.device}`;
        if (box.status !== 'open' || saved.appliances.includes(box.device)) continue;
        if (pushSyncingRef.current.has(failKey) || pushFailedRef.current.has(failKey)) continue;
        const handle = pool.handle(box.device);
        if (!handle) continue;
        if (boxLink) {
          const st = handle.session.state();
          if (st.status !== 'open' || !protocolAtLeast(st.info.protocol, BOX_WEBPUSH_MINOR)) continue;
        }
        pushSyncingRef.current.add(failKey);
        pushQueueRef.current = pushQueueRef.current.then(async () => {
          try {
            const latest = readSavedPushSync();
            if (!latest?.handle || latest.handle !== saved.handle || latest.appliances.includes(box.device)) {
              return;
            }
            if (boxLink) {
              const reg = await navigator.serviceWorker?.ready;
              const sub = (await reg?.pushManager?.getSubscription())?.toJSON();
              if (!sub?.endpoint || sub.endpoint !== latest.address) return;
              await registerBoxLinkWebPush(handle.session, store, box.device, sub);
            } else {
              await tellAppliance(handle.session, store, box.device, latest);
            }
          } catch {
            pushFailedRef.current.add(failKey);
          } finally {
            pushSyncingRef.current.delete(failKey);
          }
        });
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'whombat:push') syncPush();
    };
    syncPush();
    window.addEventListener('whombat:push-changed', syncPush);
    window.addEventListener('storage', onStorage);
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    sw?.addEventListener?.('controllerchange', syncPush);
    return () => {
      window.removeEventListener('whombat:push-changed', syncPush);
      window.removeEventListener('storage', onStorage);
      sw?.removeEventListener?.('controllerchange', syncPush);
    };
  }, [pushKey, env.control, pool]);

  const selectAndPush = useCallback((next: RailSelection, targetPath?: string) => {
    if (next.kind === 'box') {
      registryRef.current.setLastUsed(next.device);
      const hit = appliancesRef.current.find((a) => a.device === next.device);
      selectedPeerIdRef.current = hit?.peerId ?? null;
    } else {
      selectedPeerIdRef.current = null;
    }
    // Move pool focus before React renders so follower tabs already have their pooled handle on the next render.
    poolRef.current?.focus(next.kind === 'box' ? next.device : null);
    selectionRef.current = next;
    setSelection(next);
    pushSelectionUrl(next, targetPath);
  }, []);
  // The Home box's own pages have nothing at this address (its frame's way out): All Whombats. Back to a Whombat's
  // page has switched away already, so this does nothing then.
  const leaveHome = useCallback(() => {
    if (selectionRef.current.kind === 'home') selectAndPush({ kind: 'all' });
  }, [selectAndPush]);

  const selectedAppliance = useMemo(
    () =>
      selection.kind === 'box' ? (stableAppliances.find((a) => a.device === selection.device) ?? null) : null,
    [stableAppliances, selection],
  );

  // The name's menu reads the pool through one object for the app's life (a box's services keep it).
  const displayRef = useRef(displaySnapshots);
  // Whether `displayRef` holds the pool's summaries yet: until then the move can't tell which Whombats are the person's.
  const displayKnownRef = useRef(false);
  const switchListeners = useRef(new Set<() => void>());
  useEffect(() => {
    displayRef.current = displaySnapshots;
    displayKnownRef.current = poolRef.current !== null;
    for (const listener of switchListeners.current) listener();
  }, [displaySnapshots]);
  const actions = useRef({
    onAddWhombat,
    onAccount,
    onSwitchToList,
    onSignOut,
    onKit,
    onBringBack,
    onMigrate,
    onForget,
    whombats,
  });
  actions.current = {
    onAddWhombat,
    onAccount,
    onSwitchToList,
    onSignOut,
    onKit,
    onBringBack,
    onMigrate,
    onForget,
    whombats,
  };
  const handleSignOut = useCallback(() => {
    // Delegate first: direct-door mode asks for confirmation before wiping or tearing down sessions;
    // confirmed sign-out unmounts UnifiedApp and runs `disposeAllBundles()` cleanly.
    actions.current.onSignOut();
  }, []);
  const handleForget = useCallback(
    (device: string) => {
      const target = appliancesRef.current.find((a) => a.device === device);
      disposeDeviceBundle(device);
      if (target) {
        void clearBoxBrowserCache(
          browserStorageScope(target.orgId, target.peerId, keyPairRef.current.peerId),
        );
      }
      actions.current.onForget(device);
    },
    [disposeDeviceBundle],
  );
  const handleGone = useCallback(
    (device: string, reason: GoneReason, name: string | null) => {
      const target = appliancesRef.current.find((a) => a.device === device);
      disposeDeviceBundle(device);
      if (target) {
        void clearBoxBrowserCache(
          browserStorageScope(target.orgId, target.peerId, keyPairRef.current.peerId),
        );
      }
      onGone(device, reason, name);
    },
    [disposeDeviceBundle, onGone],
  );
  // Made once: whether there is a way to add a Whombat or to the account doesn't change while the app runs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once, see above
  const unified = useMemo(
    (): UnifiedSwitch => ({
      subscribe(listener) {
        switchListeners.current.add(listener);
        return () => switchListeners.current.delete(listener);
      },
      snapshots: () => displayRef.current,
      openAll: () => selectAndPush({ kind: 'all' }),
      open: (device, path) => selectAndPush({ kind: 'box', device }, path),
      ...(onAddWhombat && { add: () => actions.current.onAddWhombat?.() }),
      manage: () => actions.current.onSwitchToList(),
      ...(onAccount && { account: () => actions.current.onAccount?.() }),
      targets: () =>
        appliancesRef.current
          .filter((a) => a.enrolled)
          .map((a) => ({
            device: a.device,
            peerId: a.peerId,
            name: a.name,
            connect: () =>
              createSecureSession({
                connector: envRef.current.connector({
                  orgId: a.orgId,
                  device: a.device,
                  peerId: a.peerId,
                  channel: 'app',
                  key: keyPairRef.current,
                  direct: () => registryRef.current.get(a.device)?.direct ?? a.direct,
                  ownAddress: () => registryRef.current.get(a.device)?.ownAddress ?? a.ownAddress,
                }),
                client: WEB_CLIENT,
                expect: 'app',
              }),
          })),
    }),
    [selectAndPush],
  );

  // The person's shared Home boxes: each works independently through its own Whombat Link (docs/decisions/home.md).
  // The move from Home Assistant also asks the person's own Whombats over the pool's sessions which Home Assistants
  // they reach; the Whombats and the Home box never talk to each other.
  const poolRef = useRef(pool);
  poolRef.current = pool;
  // The move asked to hold the person's Whombats before the pool started: it holds them as it starts.
  const holdAskedRef = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once, like the name's menu
  const homeBoxes = useMemo((): LazyHomeBoxHub => {
    return createLazyHomeBoxHub({
      open: (box, path) => selectAndPush({ kind: 'home' }, homeBoxUrl(box, path)),
      openWhombat: (device, path) => selectAndPush({ kind: 'box', device }, path),
      refresh: () => void poolRef.current?.refresh(),
      whombats: () =>
        displayRef.current.map((s) => {
          const session = poolRef.current?.handle(s.device)?.session ?? null;
          return {
            device: s.device,
            name: s.name,
            // An unknown role is no owner: the Whombat is asked once the pool knows the person owns it.
            owner: s.viewerRole === 'owner',
            session,
            connecting: haWhombatConnecting(s, session),
            // Its pinned PeerId and whether this browser is let in there (away, or whose it is unknown, too), so the
            // assistant's discovery shows it as unreachable or a member's, never as one to connect again.
            peer: s.appliance?.peerId ?? null,
            member: s.viewerRole === 'member',
            enrolled: s.appliance?.enrolled === true && s.status !== 'unenrolled' && s.status !== 'revoked',
          };
        }),
      subscribeWhombats(listener) {
        switchListeners.current.add(listener);
        return () => switchListeners.current.delete(listener);
      },
      whombatsKnown: () => displayKnownRef.current,
      // A tab that isn't the leader opens a Whombat's session only while asked: the move asks for every Whombat the
      // person may own (a member's isn't asked at all).
      holdWhombats() {
        const p = poolRef.current;
        if (!p) {
          holdAskedRef.current = true;
          return;
        }
        for (const s of p.snapshots()) if (s.viewerRole !== 'member') p.ensureHandle(s.device);
      },
    });
  }, []);
  homeBoxesRef.current = homeBoxes;
  useEffect(() => {
    if (!pool || !holdAskedRef.current) return;
    holdAskedRef.current = false;
    homeBoxes.holdWhombats();
  }, [pool, homeBoxes]);
  // A home joined or forgotten changes which boxes the browser's notifications name (the hub also says when only a
  // Whombat's count changed: those are told above, once their names change).
  useEffect(() => {
    let told = JSON.stringify(pushHomeNames(homeBoxes));
    return homeBoxes.subscribe(() => {
      const homes = pushHomeNames(homeBoxes);
      const key = JSON.stringify(homes);
      if (key === told) return;
      told = key;
      const saved = readSavedPushSync();
      if (!saved?.address) return;
      syncPushWhombatNames(saved.address, [
        ...pushSnapshotsRef.current.map((b) => ({
          device: b.device,
          name: b.name,
          look: b.assistantLook ?? null,
        })),
        ...homes,
      ]);
    });
  }, [homeBoxes]);

  // All Whombats and focused Whombat views share one isolated per-session AppServices + ScopeGuard bundle so
  // switching between Whombats or All Whombats never re-handshakes or drops warm in-memory caches while keeping
  // strict per-Whombat AP-17 isolation (each box has its own QueryClient, blob cache, and ScopeGuard).
  const allMode = selection.kind === 'all';
  useEffect(() => {
    if (!allMode || !pool) return;
    // A tab that isn't the leader holds its sessions only while asked: All Whombats keeps asking while it is open.
    const hold = () => {
      for (const a of appliancesRef.current) if (a.enrolled) pool.ensureHandle(a.device);
    };
    hold();
    const timer = setInterval(hold, ALL_HOLD_MS);
    return () => clearInterval(timer);
  }, [allMode, pool]);

  const ensureSessionBundle = useCallback(
    (appliance: KnownAppliance, session: ApplianceSession) => {
      const existing = bundlesBySession.current.get(session);
      if (existing) return existing;
      const device = appliance.device;
      const orgId = appliance.orgId;
      const storageScope = browserStorageScope(orgId, appliance.peerId, keyPair.peerId);
      const hydratedScopeRef: { current: CacheScope | null } = { current: null };
      let guardRef: ScopeGuard | null = null;
      const activeScope = () => guardRef?.scope() ?? hydratedScopeRef.current;
      const hasOthers = () => appliancesRef.current.length > 1;
      const isLiveSession = typeof session.onState === 'function';
      const curEnv = envRef.current;
      const pushConfig = !isLiveSession
        ? {}
        : curEnv.control
          ? {
              push: createManagedWebPush({ control: curEnv.control, session, device }),
              control: curEnv.control,
              personalPasskeys: curEnv.control,
            }
          : curEnv.pushVapidKey && window.isSecureContext
            ? {
                push: createBoxLinkWebPush({
                  pushVapidKey: curEnv.pushVapidKey,
                  session,
                  device,
                  fallback: hostedBoxPush({
                    client: createClient({ session }),
                    device,
                    hasOthers,
                  }),
                }),
                ...(curEnv.personalPasskeyPut && {
                  personalPasskeys: { personalPasskeyPut: curEnv.personalPasskeyPut },
                }),
              }
            : window.isSecureContext && (!hasOthers() || hasSavedBoxPush(device))
              ? {
                  push: hostedBoxPush({
                    client: createClient({ session }),
                    device,
                    hasOthers,
                  }),
                  ...(curEnv.personalPasskeyPut && {
                    personalPasskeys: { personalPasskeyPut: curEnv.personalPasskeyPut },
                  }),
                }
              : {};

      const services = createAppServices({
        session,
        resourceStore: createBrowserBlobStore({ storageScope, getScope: activeScope }),
        homeBoxes,
        managed: {
          applianceId: device,
          // Read when shown: a Whombat renamed while open keeps its session and services.
          get applianceName() {
            return appliancesRef.current.find((a) => a.device === device)?.name ?? appliance.name;
          },
          deviceFingerprint: keyPair.fingerprint,
          appliancePeerId: appliance.peerId,
          applianceFingerprint: fingerprintOf(appliance.peerId),
          kitPending: false,
          ...(actions.current.onKit && { onKit: () => actions.current.onKit?.(device) }),
          ...(actions.current.onBringBack && {
            onBringBack: (later: boolean) => actions.current.onBringBack?.(device, later),
          }),
          ...(actions.current.onMigrate && { onMigrate: () => actions.current.onMigrate?.() }),
          signOut: handleSignOut,
          switchAppliance: () => actions.current.onSwitchToList(),
          unified,
          ...(actions.current.whombats && {
            whombats: {
              list: () => actions.current.whombats?.list() ?? Promise.resolve([]),
              known: (d: string) => actions.current.whombats?.known(d),
              connect: (d: string) => actions.current.whombats?.connect?.(d) ?? null,
              open: (a) => {
                actions.current.whombats?.open(a);
              },
              claim: () => actions.current.whombats?.claim() ?? Promise.resolve(null),
            },
          }),
          onPurposeChanged: ({ purpose, accent }: { purpose: string | null; accent: string | null }) => {
            const p = (purpose ?? null) as BurrowPurpose | null;
            const a = (accent ?? null) as BurrowAccent | null;
            const cur = registryRef.current.get(device) ?? appliance;
            registryRef.current.put({ ...cur, purpose: p, accent: a });
            poolRef.current?.patchSnapshot(device, {
              purpose: p,
              accent: burrowAccentOf({ purpose: p, accent: a }),
              isolationRisk: burrowIsolationRisk({ purpose: p }),
            });
          },
          agents: registryAgents(registryRef.current),
          ...pushConfig,
          orgId,
          get orgName() {
            return orgNameRef.current;
          },
          passkeys: webAuthnExists() ? PASSKEYS : null,
          devicePeerId: keyPair.peerId,
        },
      });

      const hasFullServices =
        isLiveSession &&
        Boolean(services.queryClient) &&
        typeof services.queryClient.getQueryCache === 'function';

      if (!hasFullServices) {
        const entry = { device, bundle: null, services, dispose: () => {} };
        bundlesBySession.current.set(session, entry);
        return entry;
      }

      const initial = session.state();
      if (initial.status === 'closed') {
        if (
          initial.reason === 'revoked' ||
          initial.reason === 'not_enrolled' ||
          initial.reason === 'identity_mismatch'
        ) {
          cachedScopeByDevice.current.delete(device);
          void clearBoxBrowserCache(storageScope);
        }
        // Keep a valid inert pooled bundle so ApplianceApp renders its terminal Gate/IdentityStopScreen
        // directly instead of falling back to an unpooled session that re-hydrates and re-dials.
        const guard = createScopeGuard([clearable(services.queryClient), clearable(services.commands)]);
        const bundle: PooledApplianceSetup = {
          id: ++nextBundleId.current,
          session,
          services,
          guard,
          hydrated: Promise.resolve(),
        };
        const entry = {
          device,
          bundle,
          services,
          dispose: () => {
            services.queryClient.clear();
            services.resources.dispose();
            services.commands.clear();
          },
        };
        bundlesBySession.current.set(session, entry);
        return entry;
      }

      const guard = createScopeGuard([
        clearable(services.queryClient),
        services.resources ?? { clear: () => {} },
        persistedSnapshotCache(storageScope),
        clearable(services.commands),
      ]);
      guardRef = guard;
      let disposed = false;
      let wiped = false;
      const offGuard = guard.watch(session, orgId);
      if (initial.status === 'open') {
        const liveScope = scopeFromInfo(orgId, initial.info);
        guard.enter(liveScope);
        if (liveScope) cachedScopeByDevice.current.set(device, liveScope);
      }
      const stopSends = startPendingSendPersistence(session, services.commands, orgId, storageScope);
      const stopSnapshots = startBrowserSnapshotPersistence({
        storageScope,
        queryClient: services.queryClient,
        session,
        getScope: () => guard.scope(),
        getLocale: () => currentLocale(),
      });
      const stopPersist = () => {
        stopSends();
        stopSnapshots();
      };
      const offWipe = watchBrowserCacheWipe((msg) => {
        if (msg.type === 'wipe_all') {
          // Cross-tab sign-out: tear down locally without re-broadcasting or running confirm / control.signOut.
          wiped = true;
          stopPersist();
          hydratedScopeRef.current = null;
          cachedScopeByDevice.current.delete(device);
          session.clearEtags?.();
          session.close();
          services.queryClient.clear();
          services.resources.dispose();
          services.commands.clear();
          resetUploads();
          clearDrafts();
          clearSvgCache();
          return;
        }
        if (msg.storageScope === storageScope) {
          hydratedScopeRef.current = null;
          cachedScopeByDevice.current.delete(device);
          session.clearEtags?.();
          services.queryClient.clear();
          services.resources.dispose();
          services.commands.clear();
          if (selectionRef.current.kind === 'box' && selectionRef.current.device === device) {
            resetUploads();
            clearDrafts();
            clearSvgCache();
          }
        }
      });
      const expectedAccountId = initial.status === 'open' ? initial.info.account?.id : appliance.accountId;
      const expectedAuthz = initial.status === 'open' ? initial.info.authzGeneration : undefined;
      const hydrated = browserCacheAvailable()
        ? withHydrationTimeout(
            hydrateBrowserSnapshot({
              storageScope,
              expectedOrgId: orgId,
              expectedAccountId,
              ...(expectedAuthz !== undefined && { expectedAuthzGeneration: expectedAuthz }),
              validateScope: (scope) => {
                if (disposed || wiped) return 'skip';
                const liveState = session.state();
                if (liveState.status === 'closed') return 'skip';
                if (liveState.status === 'open') {
                  if (
                    liveState.info.clearCache ||
                    (liveState.info.account?.id && liveState.info.account.id !== scope.accountId) ||
                    liveState.info.authzGeneration !== scope.authzGeneration
                  ) {
                    return 'stale';
                  }
                }
                return 'apply';
              },
              queryClient: services.queryClient,
              session,
            }),
            750,
          )
            .then((res) => {
              if (disposed || wiped || !res) return;
              if (!guard.scope() && session.state().status !== 'open') {
                hydratedScopeRef.current = res.scope;
                cachedScopeByDevice.current.set(device, res.scope);
                guard.enter(res.scope);
              }
            })
            .catch(() => {})
        : Promise.resolve();

      const dispose = () => {
        if (disposed) return;
        disposed = true;
        offSessionClose();
        offWipe();
        stopPersist();
        offGuard();
        services.queryClient.clear();
        services.resources.dispose();
        services.commands.clear();
      };
      const offSessionClose = session.onState((st) => {
        if (st.status === 'open') {
          const liveScope = scopeFromInfo(orgId, st.info);
          if (liveScope) cachedScopeByDevice.current.set(device, liveScope);
        } else if (st.status === 'closed') {
          if (st.reason === 'revoked' || st.reason === 'not_enrolled' || st.reason === 'identity_mismatch') {
            cachedScopeByDevice.current.delete(device);
            void clearBoxBrowserCache(storageScope);
          }
          // Intentional close (forget/unmount/pool replace) removes the bundle; terminal errors keep the
          // inert bundle attached so ApplianceApp stays mounted on its Gate/IdentityStopScreen without re-dialing.
          if (st.reason === 'closed') bundlesBySession.current.delete(session);
          dispose();
        }
      });

      const bundle: PooledApplianceSetup = {
        id: ++nextBundleId.current,
        session,
        services,
        guard,
        hydrated,
      };
      const entry = { device, bundle, services, dispose };
      bundlesBySession.current.set(session, entry);
      return entry;
    },
    [keyPair, homeBoxes, unified, handleSignOut],
  );

  // Create pooled per-Whombat bundles outside render so `useMemo` stays pure (no listeners/IDB during render).
  const [bundleVersion, setBundleVersion] = useState(0);
  useEffect(() => {
    if (!pool) return;
    let created = false;
    if (selection.kind === 'box' && selectedAppliance?.enrolled) {
      const handle = pool.handle(selectedAppliance.device);
      if (handle && !bundlesBySession.current.has(handle.session)) {
        ensureSessionBundle(selectedAppliance, handle.session);
        created = true;
      }
    }
    if (allMode) {
      for (const s of displaySnapshots) {
        const appliance = appliancesRef.current.find((a) => a.device === s.device);
        const handle =
          appliance?.enrolled && s.status !== 'revoked' && s.status !== 'unenrolled'
            ? pool.handle(s.device)
            : null;
        if (handle && appliance && !bundlesBySession.current.has(handle.session)) {
          ensureSessionBundle(appliance, handle.session);
          created = true;
        }
      }
    }
    if (created) setBundleVersion((v) => v + 1);
  }, [pool, selection, selectedAppliance, allMode, displaySnapshots, ensureSessionBundle]);

  const focusedBundle = useMemo((): PooledApplianceSetup | undefined => {
    void bundleVersion;
    void snapshots;
    if (selection.kind !== 'box' || !selectedAppliance || !pool || !selectedAppliance.enrolled)
      return undefined;
    const handle = pool.handle(selectedAppliance.device);
    if (!handle) return undefined;
    return bundlesBySession.current.get(handle.session)?.bundle ?? undefined;
  }, [selection, selectedAppliance, pool, snapshots, bundleVersion]);

  const waitingForPooledHandle = (() => {
    void bundleVersion;
    if (selection.kind !== 'box' || !selectedAppliance?.enrolled) return false;
    if (!pool || typeof pool.probeAll !== 'function') return false;
    const handle = pool.handle(selectedAppliance.device);
    return !handle || !bundlesBySession.current.has(handle.session);
  })();

  const allBoxes = useMemo((): AllBox[] => {
    void bundleVersion;
    if (!allMode || !pool) return [];
    return displaySnapshots.map((s) => {
      const appliance = appliancesRef.current.find((a) => a.device === s.device);
      const handle =
        appliance?.enrolled && s.status !== 'revoked' && s.status !== 'unenrolled'
          ? pool.handle(s.device)
          : null;
      const services =
        handle && appliance ? (bundlesBySession.current.get(handle.session)?.services ?? null) : null;
      return {
        device: s.device,
        name: s.name,
        accent: s.accent,
        status: s.status,
        burrow: s.burrowSlug,
        assistant: s.assistantName ?? '',
        look: s.assistantLook ?? null,
        services,
      };
    });
  }, [allMode, pool, displaySnapshots, bundleVersion]);

  const homePushVapidKey = useMemo(() => {
    if (env.pushVapidKey) return env.pushVapidKey;
    const control = 'control' in env ? env.control : undefined;
    return control ? () => control.pushVapidKey() : undefined;
  }, [env]);

  return (
    <div className={styles.shell}>
      <div className={styles.main}>
        {selection.kind === 'home' ? (
          <LazyUnifiedHomeOnlyApp
            hub={homeBoxes}
            unified={unified}
            onLeave={leaveHome}
            {...(homePushVapidKey && { pushVapidKey: homePushVapidKey })}
          />
        ) : selection.kind === 'box' && selectedAppliance ? (
          pool && !waitingForPooledHandle ? (
            <ApplianceApp
              key={`${selectedAppliance.device}|${keyPair.peerId}`}
              {...(focusedBundle && { pooled: focusedBundle })}
              env={env}
              orgId={selectedAppliance.orgId}
              orgName={orgName}
              appliance={selectedAppliance}
              keyPair={keyPair}
              unified={unified}
              homeBoxes={homeBoxes}
              onPoolSync={(patch) => {
                pool.patchSnapshot(selectedAppliance.device, patch);
              }}
              onPurposeChanged={({ purpose, accent }) => {
                const p = (purpose ?? null) as BurrowPurpose | null;
                const a = (accent ?? null) as BurrowAccent | null;
                const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
                registryRef.current.put({ ...cur, purpose: p, accent: a });
                pool.patchSnapshot(selectedAppliance.device, {
                  purpose: p,
                  accent: burrowAccentOf({ purpose: p, accent: a }),
                  isolationRisk: burrowIsolationRisk({ purpose: p }),
                });
              }}
              onSignOut={handleSignOut}
              onSwitch={onSwitchToList}
              onNotEnrolled={() => onNotEnrolled(selectedAppliance.device)}
              {...(onKit && { onKit: () => onKit(selectedAppliance.device) })}
              {...(onBringBack && { onBringBack: (later) => onBringBack(selectedAppliance.device, later) })}
              {...(onMigrate && { onMigrate })}
              onDirect={(direct) => {
                const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
                registryRef.current.put({ ...cur, direct });
              }}
              {...(env.fakePage?.() && { page: env.fakePage() })}
              onForget={() => handleForget(selectedAppliance.device)}
              onGone={(reason) => handleGone(selectedAppliance.device, reason, selectedAppliance.name)}
              hasOthers={stableAppliances.length > 1}
              {...(whombats && { whombats })}
              agents={registryAgents(registry)}
              onAccount={(accountId) => {
                const cur = registryRef.current.get(selectedAppliance.device) ?? selectedAppliance;
                if (cur.accountId !== accountId) registryRef.current.put({ ...cur, accountId });
              }}
              onSetUpAgain={(then) => onSetUpAgain(selectedAppliance.device, then)}
            />
          ) : null
        ) : (
          <AllWhombats boxes={allBoxes} unified={unified} lastUsed={registry.lastUsed()} />
        )}
      </div>
    </div>
  );
}
