/**
 * The burrow app over an end-to-end session with one appliance (AP-10…AP-17): the secure session (app channel,
 * pinned to the appliance identity), the app's services on it (client, realtime over subscriptions, decrypted
 * resources, command states), the cache scope guard (clears on account/permission change, revocation, sign-out),
 * the quiet connection strip and the full-page states a session can end in.
 */

import {
  appPath,
  itemsNeedNewerApp,
  leftOut,
  PART_NEEDS_NEWER_APP,
  theAgentOf,
  type WhombatClient,
  withBurrow,
} from '@whombat/client';
import {
  fingerprintOf,
  finishGoogleConnection,
  type GoneReason,
  type GoogleReturn,
  goneOf,
  googleFinishStep,
  heldGoogleConnect,
  holdGoogleConnect,
  isOtherPage,
  type KnownAppliance,
  type ManagedWhombats,
  pushKindOf,
  pushTarget,
  resolvePushRef,
  withConnectError,
} from '@whombat/client/managed';
import {
  type ApplianceSession,
  type CacheScope,
  type ConnectionState,
  clearable,
  countVisibleNeedsYou,
  createScopeGuard,
  type DisconnectReason,
  poolStatusFromConnection,
  type ScopeGuard,
  scopeFromInfo,
} from '@whombat/client/session';
import { healthToneFromThings, type WhombatPoolSnapshot } from '@whombat/client/unified';
import { bindBrowserLifecycle } from '@whombat/client/web';
import {
  type AgentLook,
  agentLookOf,
  burrowAccentOf,
  burrowIsolationRisk,
  type ConversationSummary,
  type HomeChat,
  type LinkRef,
  type NeedsYouItem,
} from '@whombat/core';
import type { DirectAddresses, Edition } from '@whombat/protocol/session';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { App } from '../app/App';
import { type AppServices, createAppServices, type ManagedContext } from '../app/services';
import { Button } from '../components/Button';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import { lazySingleWhombatHomeBoxHub } from '../features/homeBoxApp/lazyHub';
import { clearSvgCache } from '../features/messaging/attachmentSource';
import { clearDrafts } from '../features/messaging/drafts';
import { resetUploads } from '../features/messaging/useUploads';
import type { UnifiedSwitch } from '../features/unified/unifiedSwitch';
import { COPY, connectingTitle, finishingText } from '../i18n/managed';
import { currentLocale, useWebI18n } from '../i18n/provider';
import {
  browserCacheAvailable,
  browserStorageScope,
  createBrowserBlobStore,
  hydrateBrowserSnapshot,
  persistedSnapshotCache,
  startBrowserSnapshotPersistence,
  watchBrowserCacheWipe,
  wipeAllBrowserCache,
  withHydrationTimeout,
} from './browserCache';
import type { DirectEnvironment } from './connect';
import type { EndpointKey } from './keys';
import type { ManagedAgents } from './knownAgents';
import styles from './managed.module.css';
import { PASSKEYS, webAuthnExists } from './passkeyEnv';
import { startPendingSendPersistence } from './pendingSendStorage';
import { createOpening, type Opening } from './prepareOpening';
import { ConnectionGate, IdentityStopScreen } from './screens';
import {
  createBoxLinkWebPush,
  createBoxWebPush,
  createManagedWebPush,
  hasSavedBoxPush,
  type ManagedWebPush,
  readPushTap,
  readSavedPushSync,
  resolvePushFromDevice,
} from './webPush';

/** Pool-owned session and warm per-box services passed by `UnifiedApp` for instant Whombat switching. */
export interface PooledApplianceSetup {
  id: number;
  session: ApplianceSession;
  services: AppServices;
  guard: ScopeGuard;
  hydrated: Promise<void>;
}

export interface ApplianceAppProps {
  /** Claim the connection prepared for this pinned appliance, if it is still available. */
  takePrepared?: (appliance: KnownAppliance) => Opening | undefined;
  /** Pool-owned session + warm per-box services (hosted multi-Whombat app). */
  pooled?: PooledApplianceSetup;
  /** Where its connections come from; the box's own page has no control (no push through it, no other Whombats). */
  env: Pick<DirectEnvironment, 'connector' | 'control' | 'pushVapidKey' | 'personalPasskeyPut'>;
  orgId: string;
  /** The organization's name: a new burrow starts with it (AP-75). */
  orgName: string | null;
  appliance: KnownAppliance;
  keyPair: EndpointKey;
  onSignOut: () => void;
  onSwitch: () => void;
  onNotEnrolled: () => void;
  /** “Make a kit” (a Whombat from before the passkey); absent: hidden. */
  onKit?: () => void;
  /** Bringing a Whombat back (`ManagedContext.onBringBack`); absent: hidden. */
  onBringBack?: (later: boolean) => void;
  /** Open the guided passkey migration wizard (`/migrate`); absent on a box's own page. */
  onMigrate?: () => void;
  /** This device was removed: a new key, then ask to be let in again (AP-39) or use the recovery kit (AP-41). */
  onSetUpAgain: (then: 'pair' | 'recover') => Promise<void>;
  /** Forget this Whombat on this device (after the hard stop of an identity that doesn't match, AP-64). */
  onForget: () => void;
  /**
   * Control ended the session for good because this Whombat can't be opened any more (AP-694): retired, or not this
   * organization's. The list says why.
   */
  onGone: (reason: GoneReason) => void;
  /** The account this device acts as there (remembered for recovery, AP-41). */
  onAccount: (accountId: string) => void;
  /** The box's direct ways changed (`welcome.direct`): remember them for the next connection (HE-50). */
  onDirect?: (direct: DirectAddresses | null) => void;
  /** Other Whombats this device knows (they'll ask to let it in again too). */
  hasOthers: boolean;
  /** The burrow name's menu (whombat-switcher.md AP-3080); none on the box's own page. */
  whombats?: ManagedWhombats;
  /** The box's own page (AP-5325): what it can't do is said plainly. */
  page?: ManagedContext['page'];
  /**
   * The box's edition as its page learnt it before connecting (`DirectIdentity.edition`, CT-1300); each session's
   * `welcome.edition` says it too (AP-5400, AP-5429).
   */
  edition?: Edition;
  /**
   * A sign-in that came back to the box's own page (`/connect/google`, `/connect/microsoft` or `/connect/<service>`):
   * finished over this session before the app shows, then `onConnectReturned` with the address set to where the box
   * answered.
   */
  connectReturn?: GoogleReturn | null;
  onConnectReturned?: () => void;
  /** The app holds several Whombats (app.whombat.com): the name's menu switches between them. */
  unified?: UnifiedSwitch;
  /** The person's shared Home boxes over all their Whombats (app.whombat.com); absent: over this one Whombat. */
  homeBoxes?: HomeBoxHub;
  /** Optional callback when the owner updates this Whombat's purpose/accent colour. */
  onPurposeChanged?: (update: { purpose: string | null; accent: string | null }) => void;
  /** Optional callback syncing live focused-session status & summary counts back to the outer UnifiedApp pool. */
  onPoolSync?: (patch: Partial<WhombatPoolSnapshot>) => void;
  /** Optional callback receiving the live session handle (used by BoxRoot for one-click app.whombat.com handoff). */
  onSession?: (session: ApplianceSession | null) => void;
  /**
   * The person's Whombats' agents as this browser remembers them: this Whombat's agent is remembered there when its
   * bootstrap is read, and its screens compare with the others (agent-looks.md). Absent on the box's own page.
   */
  agents?: ManagedAgents;
}

export function ApplianceApp({
  takePrepared,
  pooled,
  env,
  orgId,
  orgName,
  appliance,
  keyPair,
  onSignOut,
  onSwitch,
  onNotEnrolled,
  onKit,
  onBringBack,
  onMigrate,
  onSetUpAgain,
  onForget,
  onGone,
  onAccount,
  onDirect,
  hasOthers,
  whombats,
  page,
  edition,
  connectReturn,
  onConnectReturned,
  unified,
  homeBoxes,
  onPurposeChanged,
  onPoolSync,
  onSession,
  agents,
}: ApplianceAppProps) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [state, setState] = useState<ConnectionState>({ status: 'idle' });
  // Callbacks may change identity between renders; the session lives as long as this component (keyed by
  // appliance and key), so it reads the latest ones.
  const callbacks = useRef({
    onSignOut,
    onSwitch,
    onKit,
    onBringBack,
    onMigrate,
    whombats,
    onPurposeChanged,
  });
  callbacks.current = {
    onSignOut,
    onSwitch,
    onKit,
    onBringBack,
    onMigrate,
    whombats,
    onPurposeChanged,
  };
  const current = useRef(appliance);
  current.current = appliance;
  const currentOrgName = useRef(orgName);
  currentOrgName.current = orgName;
  // Another Whombat can be added while this one stays open: its notification choices read the count when used.
  const currentHasOthers = useRef(hasOthers);
  currentHasOthers.current = hasOthers;
  const { device, peerId } = appliance;

  // A new session only for another appliance, identity, key, or pool-owned session instance.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    let disposed = false;
    // What the last Whombat sent doesn't count for this one.
    leftOut.reset();
    if (pooled) {
      const s: Setup = {
        id: pooled.id,
        raw: pooled.session,
        services: pooled.services,
        guard: pooled.guard,
      };
      const offState = s.raw.onState(setState);
      setState(s.raw.state());
      const offGuardClear = s.guard.onClear(() => {
        resetUploads();
        clearDrafts();
        clearSvgCache();
      });
      void withHydrationTimeout(pooled.hydrated, 750).finally(() => {
        if (disposed) return;
        if (s.raw.state().status !== 'closed') {
          s.raw.connect();
          s.raw.warmBulk?.();
        }
        setSetup(s);
      });
      return () => {
        disposed = true;
        offGuardClear();
        offState();
        // Global view-local singletons never cross between Whombats; pooled session and isolated per-box
        // QueryClient stay warm under UnifiedApp's pool + ScopeGuard until revocation, Forget, sign-out or close.
        resetUploads();
        clearDrafts();
        clearSvgCache();
        setSetup((current) => (current === s ? null : current));
      };
    }

    const storageScope = browserStorageScope(orgId, peerId, keyPair.peerId);
    const hydratedScopeRef: { current: CacheScope | null } = { current: null };
    let wiped = false;
    let stopPersist: () => void = () => {};
    let setupRef: Setup | null = null;
    const s = createSetup({
      opening: takePrepared?.(current.current),
      storageScope,
      getHydratedScope: () => hydratedScopeRef.current,
      env,
      orgId,
      orgName: currentOrgName.current,
      appliance: current.current,
      keyPair,
      onSignOut: () => {
        wiped = true;
        stopPersist();
        hydratedScopeRef.current = null;
        setupRef?.raw.clearEtags?.();
        if (setupRef) void setupRef.guard.clearAll('signed_out');
        void wipeAllBrowserCache();
        callbacks.current.onSignOut();
      },
      onSwitch: () => callbacks.current.onSwitch(),
      ...(onKit && { onKit: () => callbacks.current.onKit?.() }),
      ...(onBringBack && { onBringBack: (later: boolean) => callbacks.current.onBringBack?.(later) }),
      ...(onMigrate && { onMigrate: () => callbacks.current.onMigrate?.() }),
      direct: () => current.current.direct,
      hasOthers: () => currentHasOthers.current,
      page,
      edition,
      unified,
      homeBoxes,
      ...(onPurposeChanged && { onPurposeChanged: (u) => callbacks.current.onPurposeChanged?.(u) }),
      agents,
      whombats: whombats && {
        list: () => callbacks.current.whombats?.list() ?? Promise.resolve([]),
        known: (d) => callbacks.current.whombats?.known(d),
        connect: (d) => callbacks.current.whombats?.connect?.(d) ?? null,
        open: (a) => {
          callbacks.current.whombats?.open(a);
        },
        claim: () => callbacks.current.whombats?.claim(),
      },
    });
    setupRef = s;
    const offGuard = s.guard.watch(s.raw, orgId);
    const offState = s.raw.onState(setState);
    // A prepared session may already have welcomed us before the app mounted.
    const initial = s.raw.state();
    if (initial.status === 'open') s.guard.enter(scopeFromInfo(orgId, initial.info));
    setState(initial);
    const offWipe = watchBrowserCacheWipe((msg) => {
      if (msg.type === 'wipe_all') {
        // Cross-tab sign-out: tear down locally without re-broadcasting or calling control.signOut / confirm.
        wiped = true;
        stopPersist();
        hydratedScopeRef.current = null;
        s.raw.clearEtags?.();
        s.raw.close();
        s.services.queryClient.clear();
        s.services.resources.dispose();
        s.services.commands.clear();
        resetUploads();
        clearDrafts();
        clearSvgCache();
        return;
      }
      if (msg.storageScope === storageScope) {
        hydratedScopeRef.current = null;
        s.raw.clearEtags?.();
        s.services.queryClient.clear();
        s.services.resources.dispose();
        s.services.commands.clear();
        resetUploads();
        clearDrafts();
        clearSvgCache();
      }
    });
    const stopSends = startPendingSendPersistence(s.raw, s.services.commands, orgId, storageScope);
    const stopSnapshots = startBrowserSnapshotPersistence({
      storageScope,
      queryClient: s.services.queryClient,
      session: s.raw,
      getScope: () => s.guard.scope(),
      getLocale: () => currentLocale(),
    });
    stopPersist = () => {
      stopSends();
      stopSnapshots();
    };
    const offLifecycle = bindBrowserLifecycle(s.raw);

    // Hydrate encrypted snapshot (~2–5 ms on desktop, capped at 750 ms for slow mobile CPUs) before dialing so
    // the initial handshake carries the cached account/authz generation and the first paint shows usable content
    // immediately while live revalidation runs in the background.
    const expectedAccountId =
      initial.status === 'open' ? initial.info.account?.id : current.current.accountId;
    const expectedAuthz = initial.status === 'open' ? initial.info.authzGeneration : undefined;
    const finishBoot = () => {
      if (disposed || wiped) return;
      s.raw.connect();
      s.raw.warmBulk?.();
      setSetup(s);
    };
    if (!browserCacheAvailable()) {
      finishBoot();
    } else {
      void withHydrationTimeout(
        hydrateBrowserSnapshot({
          storageScope,
          expectedOrgId: orgId,
          expectedAccountId,
          ...(expectedAuthz !== undefined && { expectedAuthzGeneration: expectedAuthz }),
          validateScope: (scope) => {
            if (disposed || wiped) return 'skip';
            const liveState = s.raw.state();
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
          queryClient: s.services.queryClient,
          session: s.raw,
        }),
        750,
      )
        .then((hydrated) => {
          if (disposed || wiped || !hydrated) return;
          if (!s.guard.scope() && s.raw.state().status !== 'open') {
            hydratedScopeRef.current = hydrated.scope;
            s.guard.enter(hydrated.scope);
          }
        })
        .catch(() => {})
        .finally(finishBoot);
    }

    return () => {
      disposed = true;
      offWipe();
      stopPersist();
      offGuard();
      offState();
      offLifecycle();
      s.raw.close();
      // Drop in-memory caches for this unmounted view without erasing encrypted persistence on normal
      // reloads or Whombat switches; real sign-out, Forget, revocation and permission changes wipe both.
      s.services.queryClient.clear();
      s.services.resources.dispose();
      s.services.commands.clear();
      resetUploads();
      clearDrafts();
      clearSvgCache();
      setSetup((current) => (current === s ? null : current));
    };
  }, [env, orgId, device, peerId, keyPair, pooled]);

  const poolSyncCb = useRef(onPoolSync);
  poolSyncCb.current = onPoolSync;
  const sessionCb = useRef(onSession);
  sessionCb.current = onSession;
  useEffect(() => {
    sessionCb.current?.(setup?.raw ?? null);
    return () => sessionCb.current?.(null);
  }, [setup]);
  useEffect(() => {
    const sync = poolSyncCb.current;
    if (!sync) return;
    const mapped = poolStatusFromConnection(state);
    if (mapped.status === 'revoked' || mapped.status === 'unenrolled') {
      sync({
        ...mapped,
        needsYou: [],
        conversations: [],
        homeChats: [],
        principalNames: {},
        agentPrincipalIds: [],
        waitingCount: 0,
        unreadChatCount: 0,
        updatedAt: null,
      });
    } else {
      sync(mapped);
    }
  }, [state]);

  // Forward live home.overview, conversations.bootstrap, and channel list cache updates from the focused box to the outer rail.
  useEffect(() => {
    if (!setup || !poolSyncCb.current) return;
    let dmBranchUnread: number | null = null;
    let channelUnread: number | null = null;
    const emitUnread = (sync: (patch: Partial<WhombatPoolSnapshot>) => void) => {
      if (dmBranchUnread !== null || channelUnread !== null) {
        sync({ unreadChatCount: (dmBranchUnread ?? 0) + (channelUnread ?? 0) });
      }
    };
    const syncQuery = (key: readonly unknown[], raw: unknown) => {
      const sync = poolSyncCb.current;
      if (!sync || !Array.isArray(key) || key[0] !== 'whombat') return;
      const data = raw as Record<string, unknown> | undefined;
      if (!data) return;
      if (key[1] === 'home.overview') {
        const needsYou = (data.needsYouList ?? data.needsYou) as readonly NeedsYouItem[] | undefined;
        const homeChats = data.chats as readonly HomeChat[] | undefined;
        const things = data.things as readonly { status?: string }[] | undefined;
        if (Array.isArray(needsYou)) {
          sync({
            needsYou,
            waitingCount: countVisibleNeedsYou(needsYou),
            ...(Array.isArray(homeChats) ? { homeChats } : {}),
            ...(Array.isArray(things) ? { healthTone: healthToneFromThings(things) } : {}),
          });
        }
      } else if (key[1] === 'conversations.bootstrap') {
        const burrow = data.burrow as
          | {
              name?: string;
              slug?: string;
              purpose?: WhombatPoolSnapshot['purpose'];
              accent?: WhombatPoolSnapshot['accent'];
            }
          | undefined;
        const sidebar = data.sidebar as
          | { dms?: readonly ConversationSummary[]; branchRooms?: readonly ConversationSummary[] }
          | undefined;
        const dms = sidebar?.dms ?? [];
        const rooms = sidebar?.branchRooms ?? [];
        const patch: Partial<WhombatPoolSnapshot> = {};
        if (burrow?.name) patch.name = burrow.name;
        if (burrow?.slug) patch.burrowSlug = burrow.slug;
        if (burrow && 'purpose' in burrow) {
          const purpose = burrow.purpose ?? null;
          patch.purpose = purpose;
          patch.accent = burrowAccentOf({ purpose, accent: burrow.accent ?? null });
          patch.isolationRisk = burrowIsolationRisk({ purpose });
        }
        dmBranchUnread = [...dms, ...rooms].reduce((sum, c) => sum + c.unread, 0);
        patch.unreadChatCount = dmBranchUnread + (channelUnread ?? 0);
        if (Object.keys(patch).length > 0) sync(patch);
      } else if (key[1] === 'channels.list') {
        const query = key[3] as { archived?: unknown } | undefined;
        if (query?.archived) return;
        const list = data.channels as readonly { archived?: boolean; unread: number }[] | undefined;
        if (Array.isArray(list)) {
          channelUnread = list.filter((ch) => !ch.archived).reduce((sum, ch) => sum + ch.unread, 0);
          emitUnread(sync);
        }
      }
    };
    const cache = setup.services.queryClient.getQueryCache();
    // Seed the outer pool immediately from any hydrated or warm queries already in this box's cache.
    for (const q of cache.getAll()) {
      if (q.state.data !== undefined) syncQuery(q.queryKey, q.state.data);
    }
    return cache.subscribe((ev) => {
      if (ev.type !== 'updated' || ev.action.type !== 'success') return;
      syncQuery(ev.query.queryKey, ev.query.state.data);
    });
  }, [setup]);

  // This Whombat's agent as its bootstrap says it: remembered with the Whombat, so the name menu, All Whombats and the
  // other Whombats' look pickers know it (agent-looks.md), and handed to the name's menu at once.
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  useEffect(() => {
    if (!setup) return;
    const cache = setup.services.queryClient.getQueryCache();
    const take = (data: unknown) => {
      const agent = agentOfBootstrap(data);
      if (!agent) return;
      agentsRef.current?.remember(device, agent);
      poolSyncCb.current?.(agent);
    };
    for (const query of cache.findAll({ queryKey: ['whombat', 'conversations.bootstrap'] }))
      take(query.state.data);
    return cache.subscribe((ev) => {
      if (ev.type !== 'updated' || ev.action.type !== 'success') return;
      const key = ev.query.queryKey;
      if (Array.isArray(key) && key[0] === 'whombat' && key[1] === 'conversations.bootstrap')
        take(ev.query.state.data);
    });
  }, [setup, device]);

  useEffect(() => {
    if (state.status === 'closed' && state.reason === 'not_enrolled') onNotEnrolled();
  }, [state, onNotEnrolled]);
  // Retired, or not this organization's any more (AP-694): back to the list, which says so.
  const gone = goneOf(state);
  const goneCb = useRef(onGone);
  goneCb.current = onGone;
  useEffect(() => {
    if (gone) goneCb.current(gone);
  }, [gone]);
  // The ways in, as each welcome says them: kept with the box for the next connection (AP-5302).
  const direct = state.status === 'open' ? state.info.direct : undefined;
  const directKey = direct === undefined ? null : JSON.stringify(direct);
  const directCb = useRef(onDirect);
  directCb.current = onDirect;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `directKey` stands for `direct`.
  useEffect(() => {
    if (direct !== undefined && directKey !== JSON.stringify(current.current.direct ?? null))
      directCb.current?.(direct);
  }, [directKey]);
  const accountId = state.status === 'open' ? state.info.account?.id : undefined;
  const accountCb = useRef(onAccount);
  accountCb.current = onAccount;
  useEffect(() => {
    if (accountId) accountCb.current(accountId);
  }, [accountId]);

  // A browser notification was clicked (`/?push=<kind>&ref=<ref>[&from=<from>]`): once connected, verify `from`
  // matches this Whombat (when present) before asking the appliance what its ref is about (`push.resolve`).
  const opened = state.status === 'open';
  const tapHandled = useRef(false);
  const [pushNote, setPushNote] = useState<string | null>(null);
  useEffect(() => {
    if (!opened || !setup || tapHandled.current) return;
    const tap = readPushTap(window.location.search);
    if (!tap) return;
    if (tap.from) {
      const saved = readSavedPushSync();
      if (saved?.address) {
        const matched = resolvePushFromDevice(saved.address, tap.from, [appliance.device]);
        if (matched !== appliance.device) return;
      } else if (unified && hasOthers) {
        return;
      }
    }
    tapHandled.current = true;
    let live = true;
    void resolvePushTap(setup, tap).then(({ path, note }) => {
      if (!live) return;
      window.history.replaceState(window.history.state, '', path);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      if (note) setPushNote(note);
    });
    return () => {
      live = false;
    };
  }, [opened, setup, appliance.device, unified, hasOthers]);
  useEffect(() => {
    if (!pushNote) return;
    const t = setTimeout(() => setPushNote(null), 8000);
    return () => clearTimeout(t);
  }, [pushNote]);

  // A sign-in that came back here: its code is single use, so it is sent once, whatever StrictMode or a reconnect does.
  const returnSent = useRef(false);
  const returnedCb = useRef(onConnectReturned);
  returnedCb.current = onConnectReturned;
  useEffect(() => {
    if (!connectReturn || !setup) return;
    const held = heldGoogleConnect(tabStorage);
    // A catalog connection's sign-in that came back to Google's route: the held connect says which it was.
    const back =
      held?.flow === 'connection' && !connectReturn.provider
        ? { ...connectReturn, provider: 'connection' as const }
        : connectReturn;
    const fallback = held?.returnTo ?? '/connected';
    const done = (to: string) => {
      holdGoogleConnect(tabStorage, null);
      // A sign-in started on the hosted app goes back there.
      if (isOtherPage(to)) return window.location.replace(to);
      window.history.replaceState(null, '', to);
      returnedCb.current?.();
    };
    if (!back.state) {
      if (!returnSent.current)
        done(back.code || back.error ? withConnectError(fallback, 'invalid_state') : fallback);
      returnSent.current = true;
      return;
    }
    const step = (s: ConnectionState) => {
      const next = googleFinishStep(s, returnSent.current);
      if (next === 'wait') return;
      returnSent.current = true;
      if (next === 'give_up') done(withConnectError(fallback, 'exchange_failed'));
      else
        finishGoogleConnection(setup.raw, back, window.location.origin).then(done, () =>
          done(withConnectError(fallback, 'exchange_failed')),
        );
    };
    step(setup.raw.state());
    return setup.raw.onState(step);
  }, [connectReturn, setup]);

  if (state.status === 'closed')
    return (
      <Gate
        reason={state.reason}
        onSwitch={onSwitch}
        onSignOut={onSignOut}
        onSetUpAgain={onSetUpAgain}
        onForget={onForget}
        hasOthers={hasOthers}
      />
    );
  if (!setup) return null;
  if (connectReturn)
    return (
      <ConnectionGate
        title={connectingTitle(connectReturn.provider)}
        text={finishingText(appliance.name ?? null)}
        actions={null}
      />
    );
  return (
    <>
      <div className={styles.strips}>
        <ConnectionStrip state={state} onRetry={() => setup.raw.reconnectNow()} />
        <LeftOutStrip />
        {pushNote && (
          <div className={styles.banner} role="status" aria-live="polite">
            <span>{pushNote}</span>
          </div>
        )}
      </div>
      {/* `App` keeps the services it first got (its router is built on them): a new setup is a new App. */}
      <App key={setup.id} services={setup.services} />
    </>
  );
}

/**
 * Nothing left out silently (AP-266): list items only a newer app can show (“1 item needs a newer version of the
 * app.”), or a security view's answer this app can't read (“Part of this page needs a newer version of the app.”),
 * with Reload. Counts the answers on screen now; gone when they read fine again.
 */
export function LeftOutStrip() {
  const { tag: uiLocale } = useWebI18n();
  const now = useSyncExternalStore(leftOut.subscribe, leftOut.get, leftOut.get);
  const text = now.needsNewer
    ? PART_NEEDS_NEWER_APP
    : now.items > 0
      ? itemsNeedNewerApp(now.items, uiLocale)
      : null;
  if (!text) return null;
  return (
    <div className={`${styles.banner} ${styles.bannerWarn}`} role="status" data-testid="left-out-strip">
      <span>{text}</span>
      <Button variant="ghost" size="xs" onClick={() => window.location.reload()}>
        {COPY.connection.reload}
      </Button>
    </div>
  );
}

/** The agent a `conversations.bootstrap` answer names: its name and look (Dusty's when the box sends none). */
export function agentOfBootstrap(data: unknown): { assistantName: string; assistantLook: AgentLook } | null {
  const principals = (data as { principals?: unknown } | null | undefined)?.principals;
  if (!Array.isArray(principals)) return null;
  const agent = theAgentOf(principals as readonly { kind: string; name?: unknown; look?: AgentLook }[]);
  const name = typeof agent?.name === 'string' ? agent.name.trim() : '';
  return agent && name ? { assistantName: name, assistantLook: agentLookOf(agent) } : null;
}

/**
 * Where a clicked browser notification leads: the link its ref resolves to; the inbox with a quiet note when the
 * appliance doesn't find it (gone, or no longer visible to this person); by its kind over the inbox only when the
 * appliance predates `push.resolve`. Burrow-less paths naming their burrow (`?burrow=`, AP-365): a push may be about
 * another burrow than the open one.
 */
async function resolvePushTap(
  setup: Setup,
  tap: { kind: string; ref: string },
): Promise<{ path: string; note?: string }> {
  const open = await resolvePushRef(setup.raw, tap.ref);
  if (open.to === 'link') return { path: withBurrow(appPath(open.link), open.burrow) };
  if (open.to === 'by_kind') return { path: await resolveByKind(setup.services, tap) };
  const burrow = await setup.services.client.me
    .get({})
    .then((me) => me.memberships[0]?.burrowSlug ?? null)
    .catch(() => null);
  // The web's inbox is Needs you (the burrow's asks).
  return {
    path: burrow ? withBurrow('/log?kind=asks', burrow) : '/',
    ...(open.missing && { note: COPY.push.notFound }),
  };
}

/** The fallback for an appliance without `push.resolve`: the newest unread inbox row of the push's kind. */
async function resolveByKind(services: AppServices, tap: { kind: string; ref: string }): Promise<string> {
  try {
    const me = await services.client.me.get({});
    const burrow = me.memberships[0]?.burrowSlug;
    if (!burrow) return '/';
    const inbox = await services.client.notifications.inbox({ params: { burrow }, query: { filter: 'all' } });
    const target = pushTarget(
      pushKindOf(tap.kind),
      burrow,
      inbox.sections.flatMap((s) => s.items),
    );
    if (target.to === 'item') {
      void services.client.notifications
        .markRead({ params: { burrow }, body: { ids: [target.item.id] } })
        .catch(() => {});
      return withBurrow(appPath(target.item.link as LinkRef), burrow);
    }
    return withBurrow(target.to === 'appliance' ? '/settings?tab=status' : '/', burrow);
  } catch {
    return '/';
  }
}

interface Setup {
  /** Tells setups apart (a new one mounts a new `App`). */
  id: number;
  raw: ApplianceSession;
  services: AppServices;
  guard: ScopeGuard;
}

let setups = 0;

/** This tab's storage, where a sign-in's start is held (reaching it may throw). */
const tabStorage = () => window.sessionStorage;

function createSetup(input: {
  opening?: Opening;
  storageScope: string;
  getHydratedScope: () => CacheScope | null;
  env: ApplianceAppProps['env'];
  orgId: string;
  orgName: string | null;
  appliance: KnownAppliance;
  keyPair: EndpointKey;
  onSignOut: () => void;
  onSwitch: () => void;
  onKit?: () => void;
  onBringBack?: (later: boolean) => void;
  onMigrate?: () => void;
  whombats: ManagedWhombats | undefined;
  /** The box's direct ways as last remembered (read on every connection). */
  direct: () => DirectAddresses | null | undefined;
  /** Whether this browser knows other Whombats, read each time it matters. */
  hasOthers: () => boolean;
  page: ManagedContext['page'];
  edition: Edition | undefined;
  unified?: UnifiedSwitch | undefined;
  homeBoxes?: HomeBoxHub | undefined;
  onPurposeChanged?: ((update: { purpose: string | null; accent: string | null }) => void) | undefined;
  agents?: ManagedAgents | undefined;
}): Setup {
  const { env, orgId, appliance, keyPair, storageScope, getHydratedScope } = input;
  let guardRef: ScopeGuard | null = null;
  const activeScope = () => guardRef?.scope() ?? getHydratedScope();
  const { session: raw, timing } =
    input.opening ??
    createOpening({
      ...input,
      cached: () => {
        const sc = activeScope();
        return sc ? { accountId: sc.accountId, authzGeneration: sc.authzGeneration } : undefined;
      },
    });
  timing.mark('selected');
  let servicesRef: AppServices | null = null;
  const boxClient = () => {
    if (!servicesRef) throw new Error('Appliance services are not initialized yet.');
    return servicesRef.client;
  };
  const services = createAppServices({
    session: raw,
    resourceStore: createBrowserBlobStore({ storageScope, getScope: activeScope }),
    homeBoxes: input.homeBoxes ?? lazySingleWhombatHomeBoxHub(),
    managed: {
      applianceId: appliance.device,
      applianceName: appliance.name,
      deviceFingerprint: keyPair.fingerprint,
      appliancePeerId: appliance.peerId,
      applianceFingerprint: fingerprintOf(appliance.peerId),
      // No kit step since BX-01: an old record's `true` asks for nothing (AP-3506).
      kitPending: false,
      ...(input.onKit && { onKit: input.onKit }),
      ...(input.onBringBack && { onBringBack: input.onBringBack }),
      ...(input.onMigrate && { onMigrate: input.onMigrate }),
      signOut: input.onSignOut,
      switchAppliance: input.onSwitch,
      ...(input.whombats && { whombats: input.whombats }),
      ...(input.unified && { unified: input.unified }),
      ...(input.onPurposeChanged && { onPurposeChanged: input.onPurposeChanged }),
      ...(input.agents && { agents: input.agents }),
      ...(env.control
        ? {
            push: createManagedWebPush({ control: env.control, session: raw, device: appliance.device }),
            control: env.control,
            personalPasskeys: env.control,
          }
        : !input.page && env.pushVapidKey && window.isSecureContext
          ? {
              push: createBoxLinkWebPush({
                pushVapidKey: env.pushVapidKey,
                session: raw,
                device: appliance.device,
                // With other Whombats and nothing saved, the disable-only box push offers nothing, as no fallback would.
                fallback: hostedBoxPush({
                  client: boxClient,
                  device: appliance.device,
                  hasOthers: input.hasOthers,
                }),
              }),
              ...(env.personalPasskeyPut && {
                personalPasskeys: { personalPasskeyPut: env.personalPasskeyPut },
              }),
            }
          : // Box-direct Web Push uses a per-box VAPID key; browsers allow only one VAPID key per service worker.
            // Keep the legacy unscoped storage key on a box's own page, scope per appliance on app.whombat.com,
            // and keep a disable-only handle if an earlier single-box subscription exists after adding more Whombats.
            (input.page
              ? input.page.secure
              : window.isSecureContext && (!input.hasOthers() || hasSavedBoxPush(appliance.device))) && {
              push: input.page
                ? createBoxWebPush({ client: boxClient })
                : hostedBoxPush({
                    client: boxClient,
                    device: appliance.device,
                    hasOthers: input.hasOthers,
                  }),
              ...(env.personalPasskeyPut && {
                personalPasskeys: { personalPasskeyPut: env.personalPasskeyPut },
              }),
            }),
      orgId,
      orgName: input.orgName,
      // Passkeys belong to the hosted app's name: never on the box's own page (DC-11).
      passkeys: !input.page && webAuthnExists() ? PASSKEYS : null,
      devicePeerId: keyPair.peerId,
      ...(input.page && { page: input.page }),
      ...(input.edition && { edition: input.edition }),
    },
  });
  servicesRef = services;
  services.openTiming = timing;
  // Everything cached from this appliance: queries, encrypted snapshots/blobs, decrypted files and SVGs, commands, drafts.
  const guard = createScopeGuard([
    clearable(services.queryClient),
    services.resources ?? { clear: () => {} },
    persistedSnapshotCache(storageScope),
    clearable(services.commands),
    { clear: () => resetUploads() },
    { clear: () => clearDrafts() },
    { clear: () => clearSvgCache() },
  ]);
  guardRef = guard;
  return { id: ++setups, raw, services, guard };
}

/**
 * A box's own browser notifications on app.whombat.com. A browser keeps one notification key per page and each box
 * has its own, so once other Whombats are here only an earlier subscription can still be seen and turned off. Which of
 * the two applies is asked each time it is used: a Whombat added while this one stays open must count.
 */
export function hostedBoxPush(input: {
  client: WhombatClient | (() => WhombatClient);
  device: string;
  hasOthers: () => boolean;
  store?: Parameters<typeof createBoxWebPush>[0]['store'];
}): ManagedWebPush {
  const base = {
    client: input.client,
    applianceId: input.device,
    ...(input.store && { store: input.store }),
  };
  const alone = createBoxWebPush(base);
  const withOthers = createBoxWebPush({ ...base, disableOnly: true });
  const now = () => (input.hasOthers() ? withOthers : alone);
  return {
    vapidKey: () => now().vapidKey(),
    registered: (endpoint) => now().registered(endpoint),
    enable: (subscription) => now().enable(subscription),
    disable: () => now().disable(),
  };
}

/** Quiet one-line strip while not connected; nothing when open (and nothing for invisible rekeys). */
export function ConnectionStrip({ state, onRetry }: { state: ConnectionState; onRetry: () => void }) {
  const [shown, setShown] = useState(false);
  const trouble = state.status === 'reconnecting' && state.reason !== 'rekey';
  useEffect(() => {
    if (!trouble) {
      setShown(false);
      return;
    }
    // Brief blips stay invisible.
    const t = setTimeout(() => setShown(true), 1500);
    return () => clearTimeout(t);
  }, [trouble]);
  if (!trouble || !shown || state.status !== 'reconnecting') return null;
  const text =
    state.reason === 'offline'
      ? COPY.connection.offline
      : state.reason === 'appliance_offline'
        ? COPY.connection.applianceOffline
        : state.reason === 'appliance_unlisted'
          ? COPY.connection.unlisted
          : state.reason === 'busy'
            ? COPY.connection.busy
            : COPY.connection.reconnecting;
  return (
    <div className={styles.banner} role="status" aria-live="polite">
      <span>{text}</span>
      <Button variant="ghost" size="xs" onClick={onRetry}>
        {COPY.connection.retry}
      </Button>
    </div>
  );
}

function Gate({
  reason,
  onSwitch,
  onSignOut,
  onSetUpAgain,
  onForget,
  hasOthers,
}: {
  reason: DisconnectReason;
  onSwitch: () => void;
  onSignOut: () => void;
  onSetUpAgain: (then: 'pair' | 'recover') => Promise<void>;
  onForget: () => void;
  hasOthers: boolean;
}) {
  const back = (
    <Button variant="secondary" size="lg" onClick={onSwitch}>
      {COPY.connection.back}
    </Button>
  );
  switch (reason) {
    case 'client_too_old':
      return (
        <ConnectionGate
          title={COPY.connection.clientTooOldTitle}
          text={COPY.connection.clientTooOld}
          actions={
            <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
              {COPY.connection.reload}
            </Button>
          }
        />
      );
    case 'client_below_floor':
      // Below the appliance's security floor (CT-53): only a newer build of this page helps.
      return (
        <ConnectionGate
          title={COPY.connection.belowFloorTitle}
          text={COPY.connection.belowFloor}
          actions={
            <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
              {COPY.connection.reload}
            </Button>
          }
        />
      );
    case 'appliance_too_old':
      return (
        <ConnectionGate
          title={COPY.connection.applianceTooOldTitle}
          text={COPY.connection.applianceTooOld}
          actions={back}
        />
      );
    case 'identity_mismatch':
      // What answered isn't the identity this browser pinned: the hard stop, never a new pin (AP-64).
      return <IdentityStopScreen stop="changed" onBack={onSwitch} onForget={onForget} />;
    case 'revoked':
      // A revoked key stays revoked (MA-04 §6): being let in again needs a new key (AP-39).
      return (
        <ConnectionGate
          title={COPY.connection.revokedTitle}
          text={
            hasOthers
              ? `${COPY.connection.revoked} ${COPY.connection.revokedOthers}`
              : COPY.connection.revoked
          }
          actions={
            <>
              <SetUpAgain onSetUpAgain={onSetUpAgain} />
              <Button variant="secondary" size="lg" onClick={() => void onSetUpAgain('recover')}>
                {COPY.recover.entry}
              </Button>
              {back}
            </>
          }
        />
      );
    case 'ticket_denied':
      return (
        <ConnectionGate
          title={COPY.connection.signedOutTitle}
          text={COPY.connection.signedOut}
          actions={
            <Button variant="primary" size="lg" onClick={onSignOut}>
              {COPY.connection.signIn}
            </Button>
          }
        />
      );
    default:
      // `not_enrolled` goes to pairing, a retired or departed Whombat to the list (AP-694); `closed` is our own doing.
      return null;
  }
}

function SetUpAgain({ onSetUpAgain }: { onSetUpAgain: (then: 'pair') => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="primary"
      size="lg"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        onSetUpAgain('pair').catch(() => setBusy(false));
      }}
    >
      {busy ? COPY.connection.settingUp : COPY.connection.setUpAgain}
    </Button>
  );
}
