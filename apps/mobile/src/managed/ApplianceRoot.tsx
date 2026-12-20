/**
 * The burrow app over an end-to-end session with one appliance (AP-10…AP-17, AP-27): the secure session (app
 * channel, pinned to the appliance identity), the typed client and realtime on it — so every existing screen
 * (inbox, DMs, channels, approvals, runs) works unchanged, with no legacy HTTP — the cache scope guard (clears
 * queries and decrypted files on account/permission change, revocation, sign-out, switch), push for this
 * appliance, a quiet connection strip, and the full-page states a session can end in.
 */

import NetInfo from '@react-native-community/netinfo';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createClient,
  itemsNeedNewerApp,
  leftOut,
  type Realtime,
  tailscaleText,
  type WhombatClient,
} from '@whombat/client';
import {
  type ApplianceSummary,
  type ControlApi,
  clearPush,
  fingerprintOf,
  forgetAppliance,
  type GoneReason,
  goneOf,
  type KnownAppliance,
  linkBannerView,
  type ManagedWhombats,
  ownAddressToKeep,
  PasskeyCancelled,
  passkeyCopy,
  passkeyName,
  reachText,
  readOwnAddress,
  readReach,
} from '@whombat/client/managed';
import { useOnePasskeySetup } from '@whombat/client/managed/react';
import { applyLiveQueryDefaults, parseKey, refetchOwedReads } from '@whombat/client/query';
import { useMe, useSessionProtocol, useWhombat, WhombatClientProvider } from '@whombat/client/react';
import {
  type ApplianceSession,
  type ConnectionState,
  clearable,
  createScopeGuard,
  createSecureSession,
  createSessionRealtime,
  type OwnAddressSummary,
  type ScopeGuard,
  scopeFromInfo,
  scopeKey,
  sessionOps,
} from '@whombat/client/session';
import type { AgentLook, BurrowAccent, BurrowPurpose } from '@whombat/core';
import { agentLookOf, api, DEFAULT_AGENT_NAME, ONBOARDING_STEP_COUNT } from '@whombat/core';
import {
  type DirectAddresses,
  protocolAtLeast,
  type ReachGetOutput,
  UNIFIED_APP_MINOR,
} from '@whombat/protocol/session';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState, Linking, View } from 'react-native';
import type { Sha256 } from '../../modules/whombat-crypto';
import { WhombatLive } from '../../modules/whombat-live';
import { BurrowProvider, useBurrow, useBurrowBase } from '../data/BurrowProvider';
import { pickBurrow } from '../data/config';
import { MemberBurrow } from '../data/MemberBurrow';
import { roleOfMe } from '../data/memberApp';
import { OutboxProvider, useOutboxWaiting } from '../data/OutboxProvider';
import { createQueryPersister, QUERY_CACHE_NAME, type QueryPersister } from '../data/queryPersist';
import { RoleContext, type RoleView } from '../data/role';
import { deviceBox } from '../data/secureBoxNative';
import { SYNC_LOG_NAME, type SyncEntry, syncLog, watchReads } from '../data/syncLog';
import { createNoteSender, noteLine } from '../errors/errorNotes';
import { errorNotes, noteListenerError } from '../errors/nativeErrorNotes';
import { mobileTranslator, useI18n, useMobileT } from '../i18n';
import { readBoxLocale } from '../i18n/locale';
import { BoxI18nProvider, MobileI18nProvider } from '../i18n/provider';
import { sharedFiles } from '../lib/sharedCache';
import { secureStore } from '../lib/storage';
import { LiveActivityBridge } from '../live/LiveActivityBridge';
import { StatusWidgetBridge } from '../live/StatusWidgetBridge';
import { RootNavigator } from '../navigation/RootNavigator';
import { prefetchNavigation } from '../navigation/useNavigationPersistence';
import { NotificationStatus } from '../push/NotificationStatus';
import { type PushVisit, sameEnrolment, senderScope } from '../push/visit';
import { AccountThemeProvider } from '../settings/accountTheme';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen, ScreenStripContext } from '../ui/headers';
import { Button, ErrorState, Loading } from '../ui/primitives';
import { StartHold } from '../ui/StartHold';
import { ApplianceGate, StoreButton } from './ApplianceGate';
import type { AppUpdateSource } from './appUpdate';
import {
  createBackgroundRelease,
  createBoxReach,
  createFreshness,
  type Freshness,
  retryFailedReads,
} from './background';
import { useDeliverBackupKey } from './backupPasskey';
import { APP_BUILD } from './config';
import {
  BurrowSwitchContext,
  type LinkBus,
  ManagedContext,
  type ManagedContextValue,
  useManaged,
} from './context';
import { managedCopy } from './copy';
import { type EndpointKey, type ManagedEnvironment, phoneClient, phoneLabel } from './env';
import { expoFileApi } from './expoFiles';
import { clearResourceFiles } from './files';
import { phoneCache, storageScopeOf } from './leaving';
import { type RoleGate, withMemberGate } from './memberGate';
import { checkedNativeSha256 } from './nativeCrypto';
import { MobilePasskeyMigrationBanner, useMobilePasskeyMigrationBanner } from './PasskeyMigrationBanner';
import { MobilePurposePicker } from './PurposePicker';
import { PASSKEY_NUDGE, PASSKEYS, PERSONAL_LIST } from './passkeyEnv';
import { phoneParts } from './phoneParts';
import { clearBoxPush } from './push';
import { readBackCopy } from './readBackCopy';
import { ErrorLine, Field, Frame } from './ui';
import { useAppUpdate } from './useAppUpdate';
import { useBoxChannel } from './useBoxChannel';
import { pushStore, useManagedPush } from './usePush';
import { useTailscaleTurnOn } from './useReach';
import { useWhatsNewNotice, WhatsNewNoticeView } from './WhatsNewNotice';
import { stripNotices } from './whatsNew';
import { usePersonalNudge } from './YourPasskey';
import { personalPasskeyHere, type RefreshAddressResult } from './yourPasskey';

const REAL_CLOCK = () => new Date();

/** The burrows a Whombat's reads name: its live activities are the ones shown for these. */
function burrowsIn(qc: QueryClient): ReadonlySet<string> {
  const out = new Set<string>();
  for (const query of qc.getQueryCache().getAll()) {
    const burrow = parseKey(query.queryKey)?.params.burrow;
    if (typeof burrow === 'string') out.add(burrow);
  }
  return out;
}

/** A live activity on screen is fed only through the connection (a managed Whombat sends no live pushes, NT-13). */
const liveActivityShown = async () => (await WhombatLive.active()).length > 0;

interface Setup {
  initialLocale: Promise<string | null>;
  raw: ApplianceSession;
  session: ApplianceSession;
  client: WhombatClient;
  realtime: Realtime;
  queryClient: QueryClient;
  guard: ScopeGuard;
  /** The last-seen burrow, kept on the device between launches (AP-717). */
  persister: QueryPersister;
  /** Where this Whombat's data is kept on the device (`managed:<org>/<Whombat>`). */
  storageScope: string;
  freshness: Freshness;
  /** Messages wait in the outbox: the connection is kept in the background to send them (AP-925). */
  holds: { outbox: boolean; keepPlace: boolean };
  restoredScope?: string;
  /** A member's phone asks for nothing of the owner's (members-channels.md): set once `me.get` says who. */
  gate: RoleGate;
}

function nativeHash(): { sha256?: () => Sha256 } {
  const sha256 = checkedNativeSha256();
  return sha256 ? { sha256 } : {};
}

function createSetup(input: {
  env: ManagedEnvironment;
  orgId: string;
  appliance: KnownAppliance;
  keyPair: EndpointKey;
  /** The box's direct ways as last remembered (read on every connection, HE-50). */
  direct: () => DirectAddresses | null | undefined;
  /** The box's own address as last remembered (own-address.md): tried after local LAN/Tailscale on Wi-Fi, first on cellular. */
  own: () => string | null | undefined;
  /** A community box: its direct ways only, never the relay (AP-5472). */
  community: boolean;
}): Setup {
  // What the last Whombat sent doesn't count for this one (AP-266).
  leftOut.reset();
  const secure = createSecureSession({
    connector: input.env.connector({
      orgId: input.orgId,
      device: input.appliance.device,
      peerId: input.appliance.peerId,
      channel: 'app',
      key: input.keyPair,
      direct: input.direct,
      own: input.own,
      ...(input.community && { directOnly: true }),
    }),
    client: phoneClient(APP_BUILD),
    // A listener that throws is noted for the box's log; the session and the other listeners go on.
    onListenerError: noteListenerError,
    // Downloads and uploads hash every byte: the phone's own SHA-256 when it matches the pure-JS one.
    ...nativeHash(),
    // Matches the 2 MiB mobile Noise receive window so concurrent streams stay bounded on React Native.
    downloadWindowBytes: 1024 * 1024,
  });
  // An op a member's session doesn't resolve isn't sent for a member, and waits until `me.get` said who the viewer is.
  const { session: raw, gate } = withMemberGate(secure);
  const realtime = createSessionRealtime(raw, { onListenerError: noteListenerError });
  // Back in the foreground or online again, a read is refetched only when it may have missed a change: while the live
  // updates kept up or resumed where they left off, realtime kept it current. One that failed is asked again on coming
  // back, as before. Getting online in the background waits for the foreground.
  const freshness = createFreshness(raw, realtime);
  const queryClient = new QueryClient({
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
  applyLiveQueryDefaults(queryClient);
  const client = createClient({ session: raw });
  const storageScope = storageScopeOf(input.orgId, input.appliance.device);
  // Everything cached from this appliance (AP-17): queries, decrypted files, shared copies, live activities, and what is
  // kept on the device (the last-seen burrow, drafts and the outbox, AP-717). Switching Whombats drops only this one's;
  // sign-out, revocation and a permission change drop every Whombat's, their notifications and the key (`leaving.ts`).
  // The phone's part comes first: it reads this Whombat's burrows from its reads before they are cleared.
  const holds = { outbox: false, keepPlace: false };
  const guard = createScopeGuard([
    phoneCache(phoneParts, {
      scope: storageScope,
      burrows: () => burrowsIn(queryClient),
      keepPlace: () => holds.keepPlace,
    }),
    clearable(queryClient),
    { clear: () => clearResourceFiles(expoFileApi) },
    { clear: () => sharedFiles.clear() },
    { clear: () => WhombatLive.clearStatusWidget(input.appliance.device) },
    // This phone's sync log names conversations: it goes with the rest.
    { clear: () => syncLog.clear() },
  ]);
  const initialLocale = readBoxLocale(secureStore, storageScope);
  const persister = createQueryPersister({
    initialLocale,
    qc: queryClient,
    box: deviceBox(),
    scope: storageScope,
    account: () => {
      const scope = guard.scope();
      return scope ? scopeKey(scope) : null;
    },
    log: syncLog.note,
  });
  return {
    initialLocale,
    raw,
    session: raw,
    client,
    realtime,
    queryClient,
    guard,
    persister,
    storageScope,
    freshness,
    holds,
    gate,
  };
}

export interface ApplianceRootProps {
  env: ManagedEnvironment;
  orgId: string;
  /** The organization's name: a new burrow starts with it (AP-75). */
  orgName: string | null;
  appliance: KnownAppliance;
  keyPair: EndpointKey;
  email: string;
  onSignOut: () => void;
  onSwitch: () => void;
  /** This phone isn't (or no longer) enrolled there: ask to be let in. */
  onNotEnrolled: () => void;
  /** “Make a kit” (a Whombat from before the passkey); absent: hidden. */
  onKit?: () => void;
  /** Bringing a Whombat back (`ManagedContextValue.onBringBack`); absent: hidden. */
  onBringBack?: (later: boolean) => void;
  visit: PushVisit | null;
  links: LinkBus;
  /** Work sign-out does while this session still works (the appliance forgets the push handle). */
  addSignOutTask: (task: (session: ApplianceSession | null) => Promise<void>) => () => void;
  /** This phone was removed: a new key, then ask to be let in again (AP-39) or use the recovery kit (AP-41). */
  onSetUpAgain: (then: 'pair' | 'recover') => Promise<void>;
  /** Forget this Whombat on this phone (after the hard stop of an identity that doesn't match, AP-64). */
  onForget: () => void;
  /**
   * Control ended the session for good because this Whombat can't be opened any more (AP-696): retired, or not this
   * organization's. The list says why.
   */
  onGone: (reason: GoneReason) => void;
  /** The account this phone acts as there (remembered for recovery, AP-41). */
  onAccount: (accountId: string) => void;
  /** The box's direct ways changed (`welcome.direct`): remember them for the next connection (HE-50). */
  onDirect: (direct: DirectAddresses | null) => void;
  /**
   * The box's own address changed (a rename, or its move to `whombat.app`): remember `https://<host>/` for the next
   * connection (tried after LAN/Tailscale on Wi-Fi and ahead of LAN on cellular). The old one keeps working for 30 days,
   * so nothing breaks meanwhile.
   */
  onOwnAddress?: (url: string) => void;
  /** Refreshes the saved own address through the person's passkey when a direct-only Whombat stops answering. */
  onRefreshAddress?: () => Promise<RefreshAddressResult>;
  /** The box's own name, when it differs from the one this phone keeps. */
  onName?: (name: string) => void;
  /** Persists purpose and accent updates seen from bootstrap or Settings into this phone's registry. */
  onPurpose?: (update: { purpose: BurrowPurpose | null; accent: BurrowAccent | null }) => void;
  /** Persists the agent's name and look, as the bootstrap has them, into this phone's registry. */
  onAgent?: (update: { name: string | null; look: AgentLook | null }) => void;
  /** “Keep both”: remembers that the person keeps this agent name although another Whombat's agent has it too. */
  onKeepAgentName?: (name: string) => void;
  /** Every Whombat this phone remembers (its registry), with their agents as last seen. */
  knownWhombats?: () => readonly KnownAppliance[];
  /** Other Whombats this phone knows (they'll ask to let it in again too). */
  hasOthers: boolean;
  /** Switch Whombat's sheet (whombat-switcher.md AP-3084). */
  whombats: ManagedWhombats;
  /** Opens the guided 4-step passkey setup / migration wizard; absent on a community box. */
  onMigrate?: () => void;
  /**
   * A community box (HE-58; AP-5470, AP-5472): reached on its direct ways only, with no control behind it — no push
   * registration, licence strip, passkey nudge or app-update check through control.
   */
  community?: boolean;
}

export function ApplianceRoot(props: ApplianceRootProps) {
  const { env, orgId, appliance, keyPair } = props;
  const [cachedLocale, setCachedLocale] = useState<string | undefined>();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [state, setState] = useState<ConnectionState>({ status: 'idle' });
  const callbacks = useRef(props);
  callbacks.current = props;
  const current = useRef(appliance);
  current.current = appliance;
  const { device, peerId } = appliance;

  // A new session only for another appliance or key (device and peerId stand for the appliance).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    const s = createSetup({
      env,
      orgId,
      appliance: current.current,
      keyPair,
      direct: () => current.current.direct,
      own: () => current.current.ownAddress,
      community: callbacks.current.community === true,
    });
    let live = true;
    void s.initialLocale.then((tag) => {
      if (live) setCachedLocale(tag ?? undefined);
    });
    const offGuard = s.guard.watch(s.raw, orgId);
    const offState = s.raw.onState(setState);
    // Box reads run while the connection is open, or while the phone says it is online (the connection is then on its
    // way): a Wi-Fi without internet still reaches the box on its direct way. Another network dials now, or checks an
    // open connection, whose socket may be tied to the old one. Its listener comes before the one that asks the owed
    // reads as the connection opens, so they find the reads online and don't wait paused.
    const reach = createBoxReach({ session: s.raw, setOnline: (on) => onlineManager.setOnline(on) });
    // This phone's sync log (`data/syncLog.ts`): the reads worth knowing about, the connection and the app coming and
    // going; the notes of earlier runs come back from the device, and go there with the copy on the way out.
    const offReads = watchReads(s.queryClient.getQueryCache(), syncLog);
    // A read on screen that failed is asked again 30 s after it failed, while the app is in the foreground.
    const stopRetry = retryFailedReads(s.queryClient, { foreground: () => focusManager.isFocused() });
    let lastStatus: string | null = null;
    const offNotes = s.raw.onState((next) => {
      if (next.status === lastStatus) return;
      lastStatus = next.status;
      const why = 'reason' in next ? ` · ${next.reason}` : '';
      syncLog.note(`connection ${next.status}${why}`);
    });
    void deviceBox()
      .load<SyncEntry[]>(s.storageScope, SYNC_LOG_NAME)
      .then((saved) => saved && syncLog.prepend(saved))
      .catch(() => {});
    const saveNotes = () =>
      void deviceBox()
        .save(s.storageScope, SYNC_LOG_NAME, syncLog.entries())
        .catch(() => {});
    s.raw.connect();
    // The last-seen burrow first (AP-717): the app opens with it while the session comes up. Kept only for the account
    // (and permissions) it was saved under: a session that opens as another drops it.
    let restored: string | null = null;
    let stopPersist = () => {};
    const dropForeign = () => {
      const scope = s.guard.scope();
      if (!restored || !scope || scopeKey(scope) === restored) return;
      restored = null;
      s.queryClient.clear();
      void deviceBox()
        .remove(s.storageScope, QUERY_CACHE_NAME)
        .catch(() => {});
    };
    let open = false;
    // An error that stopped the app (or a page) since the last session goes to the box's log as one opens, a page's
    // at once while one is open (`errors/errorNotes.ts`).
    const sendNotes = createNoteSender(errorNotes, (notes) =>
      s.client.request(api.devices.reportErrors, { body: { notes } }),
    );
    // Each also goes into this phone's sync log, which the person can share from About: a note exists there even
    // when no session opens to send it.
    for (const note of errorNotes.pending()) syncLog.note(noteLine(note));
    const offErrorNotes = errorNotes.onAdd(() => {
      const newest = errorNotes.pending().at(-1);
      if (newest) syncLog.note(noteLine(newest));
      if (open) void sendNotes();
    });
    const offForeign = s.raw.onState((next) => {
      const opened = next.status === 'open' && !open;
      open = next.status === 'open';
      if (next.status !== 'open') return;
      dropForeign();
      // What is on screen and owed a read (the saved copy, a read that failed while the connection was down) is asked
      // as the connection opens, not on its next retry or the next return to the app.
      if (opened) void refetchOwedReads(s.queryClient);
      if (opened) void sendNotes();
    });
    // The saved place loads alongside it (AP-923), so the navigator finds it read.
    prefetchNavigation(s.storageScope);
    const stopReadBack = readBackCopy(
      s.persister.restore().catch(() => null),
      1500,
      {
        restored(account, late) {
          if (late) syncLog.note('copy read back after the first screen');
          restored = account;
          dropForeign();
        },
        ready() {
          dropForeign();
          if (restored) s.restoredScope = restored;
          stopPersist = s.persister.start();
          setSetup(s);
        },
      },
    );
    // Back in the foreground or back online: reconnect now (a fresh handshake), instead of waiting out the backoff, and
    // after a while away check a connection that says it is open. In the background the connection is let go after a
    // grace, unless work is under way, messages wait to be sent or a live activity is on screen (AP-925); what is kept on
    // the device is saved at once.
    const release = createBackgroundRelease({
      session: s.raw,
      keep: async () => s.holds.outbox || (await liveActivityShown()),
    });
    const appState = AppState.addEventListener('change', (next) => {
      syncLog.note(`app ${next}`);
      if (next === 'active') release.foreground();
      focusManager.setFocused(next === 'active');
      if (next === 'background') {
        release.background();
        void s.persister.flush();
        saveNotes();
      }
    });
    const offNet = NetInfo.addEventListener((n) => reach.net(n));
    // Sign-out runs its tasks before this tree goes: what it leaves behind is then everything, not just this Whombat.
    let signingOut = false;
    const offSignOut = callbacks.current.addSignOutTask(async () => {
      signingOut = true;
      // A phone that joined without a cloud account handed its token to the box: the box forgets it (LNK-36).
      if (callbacks.current.community) return clearBoxPush(s.raw.state().status === 'open' ? s.raw : null);
      await clearPush(env.control, pushStore, s.raw.state().status === 'open' ? s.raw : null);
    });
    return () => {
      live = false;
      stopReadBack();
      stopPersist();
      offReads();
      stopRetry();
      offNotes();
      offForeign();
      offErrorNotes();
      offGuard();
      offState();
      appState.remove();
      release.dispose();
      s.freshness.dispose();
      offNet();
      reach.dispose();
      offSignOut();
      s.raw.close();
      // A regular switch can keep this person's place and drafts. Forgetting the pin cannot.
      const here = callbacks.current;
      s.holds.keepPlace = sameEnrolment(here.appliance, here.whombats.known(device));
      void s.guard.clearAll(signingOut ? 'signed_out' : 'scope_changed');
      setSetup((c) => (c === s ? null : c));
    };
  }, [env, orgId, device, peerId, keyPair]);

  const accountId = state.status === 'open' ? state.info.account?.id : undefined;
  useEffect(() => {
    if (accountId) callbacks.current.onAccount(accountId);
  }, [accountId]);

  // The box's direct ways (`welcome.direct`, HE-50): remembered for the next connection when they change.
  const direct = state.status === 'open' ? state.info.direct : undefined;
  const directKey = direct === undefined ? null : JSON.stringify(direct);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `directKey` stands for `direct`.
  useEffect(() => {
    if (direct === undefined || directKey === JSON.stringify(current.current.direct ?? null)) return;
    current.current = { ...current.current, direct };
    callbacks.current.onDirect(direct);
  }, [directKey]);

  useEffect(() => {
    if (state.status !== 'closed') return;
    if (state.reason === 'not_enrolled') callbacks.current.onNotEnrolled();
    if (state.reason === 'revoked') void forgetAppliance(pushStore, device).catch(() => {});
    // Retired, or not this organization's any more (AP-696): back to the list, which says so.
    const gone = goneOf(state);
    if (gone) callbacks.current.onGone(gone);
  }, [state, device]);

  // The box's current own address, as it says each time the connection opens (and as This Whombat → About reads it):
  // kept when it differs from the one this phone has, so a rename or a move reaches the next connection.
  const keepOwnAddress = useCallback((own: Pick<OwnAddressSummary, 'host' | 'url'> | null) => {
    const url = ownAddressToKeep(current.current.ownAddress, own);
    if (!url) return;
    current.current = { ...current.current, ownAddress: url };
    callbacks.current.onOwnAddress?.(url);
  }, []);
  const refreshOwnAddress = useCallback(async () => {
    const refresh = callbacks.current.onRefreshAddress;
    if (!refresh) return null;
    const res = await refresh();
    if (res.address) current.current = { ...current.current, ownAddress: res.address };
    return res;
  }, []);
  const opened = state.status === 'open';
  useEffect(() => {
    if (!setup || !opened) return;
    let live = true;
    readOwnAddress(setup.raw).then(
      (own) => live && keepOwnAddress(own),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [setup, opened, keepOwnAddress]);

  if (!setup && state.status === 'closed')
    return (
      <MobileI18nProvider {...(cachedLocale && { locale: cachedLocale })}>
        <ApplianceGate state={state} {...props} />
      </MobileI18nProvider>
    );
  if (!setup)
    return (
      <StartHold>
        <Screen>
          <Loading />
        </Screen>
      </StartHold>
    );
  return (
    <QueryClientProvider client={setup.queryClient}>
      <WhombatClientProvider client={setup.client} realtime={setup.realtime}>
        <BoxI18nProvider
          key={setup.storageScope}
          scope={setup.storageScope}
          connected={opened}
          initialLocale={cachedLocale}
          persister={setup.persister}
        >
          {state.status === 'closed' ? (
            <ApplianceGate state={state} {...props} />
          ) : (
            <Shell
              setup={setup}
              state={state}
              keepOwnAddress={keepOwnAddress}
              refreshOwnAddress={refreshOwnAddress}
              {...props}
            />
          )}
        </BoxI18nProvider>
      </WhombatClientProvider>
    </QueryClientProvider>
  );
}

function Shell({
  setup,
  state,
  keepOwnAddress,
  refreshOwnAddress,
  ...props
}: ApplianceRootProps & {
  setup: Setup;
  state: ConnectionState;
  keepOwnAddress: (own: Pick<OwnAddressSummary, 'host' | 'url'> | null) => void;
  refreshOwnAddress: () => Promise<RefreshAddressResult | null>;
}) {
  const { rawLocale } = useI18n();
  // A box this phone joined without a cloud account (its record says so): no control behind it here. The edition in
  // the welcome no longer decides it: every box is the same image now (whombat-link.md LNK-01).
  const community = props.community === true;
  const push = useManagedPush({
    control: props.env.control,
    session: setup.raw,
    device: props.appliance.device,
    connection: state,
    via: community ? 'box' : 'control',
    onSender: (device, account, code) => {
      const scope = senderScope(props.appliance.peerId, account);
      void deviceBox()
        .save(scope, 'device', { endpoint: props.keyPair.peerId, device, code })
        .catch(() => {});
    },
  });
  const lastScope = useRef(setup.restoredScope ?? `${props.orgId}/${props.appliance.device}`);
  if (state.status === 'open') {
    const scope = scopeFromInfo(props.orgId, state.info);
    if (scope) lastScope.current = scopeKey(scope);
  }
  const cacheScope = lastScope.current;
  const person = JSON.stringify([props.keyPair.peerId, props.appliance.peerId, cacheScope]);
  // Older drafts and navigation had no owner field. Trust them only alongside the same account's sealed cache.
  const sameSavedAccount =
    setup.restoredScope === cacheScope &&
    !!props.appliance.accountId &&
    cacheScope.startsWith(
      [props.orgId, props.appliance.peerId, props.appliance.accountId].map(encodeURIComponent).join('/') +
        '/',
    );
  // The journeys out read the latest callbacks (they are new functions on every render of the root).
  const cb = useRef(props);
  cb.current = props;
  const hasKit = !!props.onKit;
  const hasBringBack = !!props.onBringBack;
  const actions = useMemo(
    () => ({
      ...(hasKit && { onKit: () => cb.current.onKit?.() }),
      ...(hasBringBack && { onBringBack: (later: boolean) => cb.current.onBringBack?.(later) }),
      switchAppliance: () => cb.current.onSwitch(),
      whombats: {
        list: () => cb.current.whombats.list(),
        known: (device: string) => cb.current.whombats.known(device),
        connect: (device: string) => cb.current.whombats.connect?.(device) ?? null,
        open: (a: ApplianceSummary) => cb.current.whombats.open(a),
        get claim() {
          return cb.current.whombats.claim;
        },
        get local() {
          return cb.current.whombats.local;
        },
      },
      signOut: () => cb.current.onSignOut(),
      ownAddressSeen: keepOwnAddress,
      nameSeen: (name: string) => {
        if (name !== cb.current.appliance.name) cb.current.onName?.(name);
      },
      purposeSeen: (u: { purpose: BurrowPurpose | null; accent: BurrowAccent | null }) => {
        cb.current.onPurpose?.(u);
      },
      agentSeen: (u: { name: string | null; look: AgentLook | null }) => {
        cb.current.onAgent?.(u);
      },
      keepAgentName: (name: string) => {
        cb.current.onKeepAgentName?.(name);
      },
      knownWhombats: () => cb.current.knownWhombats?.() ?? [],
    }),
    [hasKit, hasBringBack, keepOwnAddress],
  );
  const { appliance, keyPair, email, visit } = props;
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(t);
  }, [note]);
  const value = useMemo<ManagedContextValue>(
    () => ({
      session: setup.raw,
      connection: state,
      applianceId: appliance.device,
      applianceName: appliance.name,
      applianceFingerprint: fingerprintOf(appliance.peerId),
      appliancePeerId: appliance.peerId,
      deviceFingerprint: keyPair.fingerprint,
      devicePeerId: keyPair.peerId,
      email,
      cacheScope,
      push,
      visit,
      showNote: setNote,
      links: props.links,
      ...(!community && { control: props.env.control }),
      updates: props.env.control,
      personalPasskeys: props.env.control,
      orgId: props.orgId,
      community,
      ...actions,
    }),
    [
      setup,
      state,
      appliance,
      keyPair,
      email,
      cacheScope,
      push,
      visit,
      actions,
      props.links,
      props.env,
      props.orgId,
      community,
    ],
  );
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [refreshHint, setRefreshHint] = useState<string | null>(null);
  useEffect(() => {
    if (state.status === 'open') setRefreshHint(null);
  }, [state.status]);
  const onCheckAddress = useCallback(() => {
    if (refreshBusy) return;
    setRefreshBusy(true);
    setRefreshHint(null);
    void refreshOwnAddress()
      .then((res) => {
        if (!res) return;
        setup.raw.reconnectNow();
        if (!res.updated) setRefreshHint(managedCopy(rawLocale).connection.checkAddressUnchanged);
      })
      .catch((error: unknown) => {
        if (!(error instanceof PasskeyCancelled)) {
          setRefreshHint(managedCopy(rawLocale).connection.checkAddressFailed);
        }
      })
      .finally(() => setRefreshBusy(false));
  }, [refreshBusy, refreshOwnAddress, setup, rawLocale]);
  // The strip, the passkey nudge and the update notice are asked for here, once for the app; every screen shows the
  // same view of them (AP-931).
  const line = useStrip({
    state,
    session: setup.raw,
    updates: props.env.control,
    note,
    canRefreshAddress: Boolean(props.onRefreshAddress),
    refreshHint,
  });
  const me = state.status === 'open' ? (state.info.account?.id ?? null) : null;
  const [viewerRole, setViewerRole] = useState<'owner' | 'member' | null>(() => setup.gate.role());
  useEffect(() => {
    setViewerRole(setup.gate.role());
  }, [setup]);
  const protocolMinor = state.status === 'open' ? state.info.protocol.minor : null;
  const open = state.status === 'open';
  const migrationBanner = useMobilePasskeyMigrationBanner({
    session: setup.raw,
    control: community || !props.onMigrate ? null : props.env.control,
    appliancePeerId: appliance.peerId,
    protocolMinor,
    member: viewerRole === 'member',
    open: open && viewerRole === 'owner',
    onMigrate: () => cb.current.onMigrate?.(),
  });
  const waitingForRole = !community && Boolean(props.onMigrate) && Boolean(PASSKEYS) && viewerRole === null;
  const suppressOlderNudges = Boolean(migrationBanner?.suppressOlderNudges) || waitingForRole;
  const accountNudge = usePasskeyNudge({
    session: setup.raw,
    control: community ? null : props.env.control,
    appliance,
    whombats: actions.whombats,
    endpoint: keyPair.peerId,
    open,
    me,
  });
  // Your passkey first, for the person and members alike; legacy account passkey registration is retired in prod.
  const personalNudge = usePersonalNudge({
    session: setup.raw,
    appliance,
    endpoint: keyPair.peerId,
    open,
    me,
    // Until `me.get` says, the session's gate holds the backup key back from a member by itself.
    owner: () => setup.gate.role() !== 'member',
    ...(!community && props.env.control ? { control: props.env.control } : {}),
  });
  const nudge = suppressOlderNudges
    ? null
    : (personalNudge ?? (personalPasskeyHere(appliance.ownAddress) ? null : accountNudge));
  // “Whombat updated” once after each update of this Whombat (its device id keeps what this phone saw).
  const whatsNew = useWhatsNewNotice({ session: setup.raw, cacheScope, whombat: appliance.device, open });
  // Which channel this Whombat follows: the phone's own Android app follows Beta when one of its Whombats does.
  useBoxChannel({
    session: setup.raw,
    whombat: appliance.device,
    open,
    scope: community ? 'community' : 'account',
    known: () => (cb.current.knownWhombats?.() ?? []).map((k) => k.device),
  });
  // A passkey sign-in's backup key, handed to the Whombat now its session is open (backup-passkey.md).
  useDeliverBackupKey(setup.raw, appliance.device, open);
  const strip = useMemo(() => {
    const showMigration = open && Boolean(migrationBanner?.mode);
    // After an update, once: under the passkey nudge when that shows too, never waiting for it.
    const shows = stripNotices({
      open,
      nudge: Boolean(nudge) || showMigration,
      whatsNew: Boolean(whatsNew),
    });
    return (
      <>
        {line ? (
          <StripLine
            line={line}
            onRetry={() => setup.raw.reconnectNow()}
            onCheckAddress={onCheckAddress}
            refreshBusy={refreshBusy}
          />
        ) : null}
        {showMigration && migrationBanner ? (
          <MobilePasskeyMigrationBanner
            mode={migrationBanner.mode}
            busy={migrationBanner.busy}
            onAction={migrationBanner.onAction}
            onLater={migrationBanner.onLater}
          />
        ) : null}
        {!showMigration && shows.nudge && nudge ? <PasskeyNudgeView nudge={nudge} /> : null}
        {shows.whatsNew && whatsNew ? <WhatsNewNoticeView notice={whatsNew} /> : null}
      </>
    );
  }, [line, migrationBanner, nudge, whatsNew, open, setup, onCheckAddress, refreshBusy]);
  return (
    <ManagedContext.Provider value={value}>
      <ScreenStripContext.Provider value={strip}>
        <OutboxProvider
          key={setup.storageScope}
          scope={setup.storageScope}
          person={person}
          sameSavedAccount={sameSavedAccount}
          connected={state.status === 'open'}
        >
          <OutboxHold holds={setup.holds} />
          <ManagedBurrow orgName={props.orgName} gate={setup.gate} onRole={setViewerRole}>
            <AccountThemeProvider>
              <RootNavigator
                key={person}
                persistScope={setup.storageScope}
                person={person}
                sameSavedAccount={sameSavedAccount}
              />
            </AccountThemeProvider>
          </ManagedBurrow>
        </OutboxProvider>
      </ScreenStripContext.Provider>
      {visit && visit.phase !== 'opened' ? (
        <NotificationStatus
          key={`${visit.tap.ref}/${visit.attempt}`}
          visit={visit}
          name={appliance.name?.trim() || appliance.device}
          state={state}
          onRetry={() => {
            if (state.status !== 'open') setup.raw.reconnectNow();
            else void refetchOwedReads(setup.queryClient);
          }}
        />
      ) : null}
    </ManagedContext.Provider>
  );
}

/** Messages waiting in the outbox keep the connection in the background (AP-925). */
function OutboxHold({ holds }: { holds: Setup['holds'] }) {
  const waiting = useOutboxWaiting();
  useEffect(() => {
    holds.outbox = waiting;
  }, [holds, waiting]);
  return null;
}

/**
 * The burrow of this account on the appliance (its first membership, or the one a link opened, AP-366), then its
 * bootstrap. Another burrow is another app underneath (keyed), so its screens start afresh.
 */
function ManagedBurrow({
  orgName,
  gate,
  onRole,
  children,
}: {
  orgName: string | null;
  gate: RoleGate;
  onRole?: (role: 'owner' | 'member') => void;
  children: ReactNode;
}) {
  const { t: tMobile } = useMobileT();
  const me = useMe({});
  const [wanted, setWanted] = useState<string | null>(null);
  const memberships = me.data?.memberships;
  const membership = memberships ? pickBurrow(memberships, wanted) : null;
  // Who the viewer is there (members-channels.md): a member's app is Chat with the channels and their Settings.
  const role = me.data ? roleOfMe(me.data, membership?.burrowSlug) : null;
  useEffect(() => {
    if (role) onRole?.(role.role);
  }, [onRole, role]);
  useEffect(() => {
    if (me.error && !role) gate.fail(me.error);
  }, [me.error, role, gate]);
  const switchTo = useCallback(
    (slug: string) => {
      if (!memberships?.some((m) => m.burrowSlug === slug)) return false;
      setWanted(slug);
      return true;
    },
    [memberships],
  );
  if (!me.data || !role)
    return (
      <Screen>
        {me.error ? (
          <ErrorState
            text={tMobile('managed.your-whombat-didnt-load-try-again-in-a')}
            onRetry={() => void me.refetch()}
          />
        ) : (
          <StartHold>
            <Loading />
          </StartHold>
        )}
      </Screen>
    );
  gate.set(role.role, role.admin);
  if (!membership) return <FirstBurrow suggestedName={orgName} onCreated={() => void me.refetch()} />;
  const renderState = ({ error, retry }: { error: Error | null; retry: () => void }) => (
    <Screen>
      {error ? (
        <ErrorState text={tMobile('managed.your-whombat-didnt-load-try-again-in-a')} onRetry={retry} />
      ) : (
        <StartHold>
          <Loading />
        </StartHold>
      )}
    </Screen>
  );
  return (
    <BurrowSwitchContext.Provider value={switchTo}>
      <RoleProvider role={role.role} access={role.access} admin={role.admin}>
        {role.role === 'member' ? (
          <MemberBurrow
            key={membership.burrowSlug}
            me={me.data}
            membership={membership}
            clock={REAL_CLOCK}
            renderState={renderState}
          >
            <AgentSyncBridge />
            {children}
          </MemberBurrow>
        ) : (
          <BurrowProvider
            key={membership.burrowSlug}
            slug={membership.burrowSlug}
            mode="managed"
            clock={REAL_CLOCK}
            renderState={renderState}
          >
            <LiveActivityBridge />
            <StatusWidgetBridge />
            <PurposeSyncBridge />
            <AgentSyncBridge />
            {children}
          </BurrowProvider>
        )}
      </RoleProvider>
    </BurrowSwitchContext.Provider>
  );
}

/** The viewer's role for the screens, the same object while it stays. */
function RoleProvider({ role, access, admin, children }: RoleView & { children: ReactNode }) {
  const value = useMemo<RoleView>(() => ({ role, access, admin }), [role, access, admin]);
  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>;
}

/** Syncs `bootstrap.burrow.purpose` and `accent` into the phone's appliance registry so the switcher reflects them. */
function PurposeSyncBridge() {
  const managed = useManaged();
  const { bootstrap } = useBurrow();
  const purpose = bootstrap.burrow.purpose ?? null;
  const accent = bootstrap.burrow.accent ?? null;
  const seen = managed?.purposeSeen;
  useEffect(() => {
    seen?.({ purpose, accent });
  }, [seen, purpose, accent]);
  return null;
}

/**
 * Keeps the agent's name and look, as the bootstrap has them, in the phone's registry: the switcher shows each Whombat's
 * agent from it, and the app compares the agents' names across the person's Whombats with it, on a phone with one open
 * Whombat at a time too.
 */
function AgentSyncBridge() {
  const managed = useManaged();
  const agent = useBurrowBase().people.agent;
  const name = agent?.name ?? null;
  const look = agent ? agentLookOf(agent) : null;
  const seen = managed?.agentSeen;
  useEffect(() => {
    if (name) seen?.({ name, look });
  }, [seen, name, look]);
  return null;
}

/**
 * A freshly claimed Whombat has no burrow yet: you name one here (onboarding's step 1, the web's words; the other
 * steps — Set up your AI, Meet your agent — are the web's, Whombat one-agent.md OA-13; app AP-4963), starting with the
 * organization's name (AP-75). The tip is the agent's, Dusty until the Whombat exists.
 */
function FirstBurrow({ suggestedName, onCreated }: { suggestedName: string | null; onCreated: () => void }) {
  const { tClient } = useI18n();
  const { t: tMobile } = useMobileT();
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const purposeSupported = protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  const [name, setName] = useState(suggestedName?.trim() ?? '');
  const [purpose, setPurpose] = useState<BurrowPurpose | null>(null);
  const [accent, setAccent] = useState<BurrowAccent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.burrows.create({
        body: {
          name: name.trim(),
          ...(purposeSupported && purpose ? { purpose, ...(accent ? { accent } : {}) } : {}),
        },
      });
      onCreated();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(
        status === 409 ? tMobile('managed2.onboarding.nameTaken') : tMobile('managed2.onboarding.failed'),
      );
      setBusy(false);
    }
  };
  return (
    <Frame
      kicker={tMobile('managed2.onboarding.step', { n: 1, total: ONBOARDING_STEP_COUNT })}
      title={tMobile('managed.name-your-whombat')}
      sub={tMobile('managed2.onboarding.sub')}
      tip={tMobile('managed2.onboarding.tip', { name: DEFAULT_AGENT_NAME })}
    >
      <Field
        label={tMobile('managed.its-name')}
        value={name}
        onChangeText={setName}
        autoCapitalize="words"
        maxLength={60}
      />
      {purposeSupported ? (
        <MobilePurposePicker
          value={purpose}
          accent={accent}
          onChange={(next) => {
            setPurpose(next.purpose);
            setAccent(next.accent);
          }}
          disabled={busy}
        />
      ) : null}
      <ErrorLine text={error} />
      <Button
        label={tClient('connectAi.continue')}
        size="lg"
        busy={busy}
        disabled={!name.trim()}
        onPress={() => void create()}
      />
    </Frame>
  );
}

/** The first-use setup notice shares the ceremony's status, progress and result. */
interface PasskeyNudgeState {
  busy: boolean;
  label: string;
  disabled: boolean;
  said: string | null;
  /** The line's words when it isn't the account passkey's nudge (your passkey's “Use your passkey here too”). */
  text?: string;
  laterLabel?: string;
  add: () => void;
  later: () => void;
}

/**
 * Offer setup once per phone key and Whombat after this phone was let in another way. Completed setup or Not now
 * dismisses it. Null while it is hidden or this phone cannot use passkeys.
 */
function usePasskeyNudge({
  session,
  control,
  appliance,
  whombats,
  endpoint,
  open,
  me,
}: {
  session: ApplianceSession;
  /** Null on a community box: its passkeys don't go through control, so there's no nudge (AP-5470). */
  control: ControlApi | null;
  appliance: KnownAppliance;
  whombats: ManagedWhombats;
  endpoint: string;
  /** The session is open. */
  open: boolean;
  me: string | null;
}): PasskeyNudgeState | null {
  const { rawLocale } = useI18n();
  const due = !!PASSKEYS && !!control && open && PASSKEY_NUDGE.shows(appliance.device, endpoint);
  const [shown, setShown] = useState(false);
  const tap = useOnePasskeySetup(
    open && control && PASSKEYS
      ? {
          session,
          control,
          platform: PASSKEYS,
          appliance: appliance.peerId,
          me,
          name: passkeyName(phoneLabel(rawLocale)),
          endpoint,
          listStore: PERSONAL_LIST,
          whombats,
        }
      : null,
    rawLocale,
  );
  useEffect(() => {
    if (!due) return;
    let live = true;
    sessionOps.passkeysList(session).then(
      (list) => {
        if (!live) return;
        if (list.passkeys.some((p) => p.accountId === me)) PASSKEY_NUDGE.done(appliance.device, endpoint);
        else setShown(true);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [due, session, me, appliance.device, endpoint]);
  const phase = tap?.view?.phase;
  const checking = tap?.busy ?? false;
  useEffect(() => {
    if (phase !== 'ready' || checking) return;
    PASSKEY_NUDGE.done(appliance.device, endpoint);
    setShown(false);
  }, [phase, checking, appliance.device, endpoint]);
  if (!shown || !tap || !control) return null;
  return {
    busy: tap.busy,
    said: tap.note,
    label: tap.label,
    disabled: !tap.view && !tap.loadError,
    add: () => {
      void tap().then((result) => {
        if (result.complete) {
          PASSKEY_NUDGE.done(appliance.device, endpoint);
          setShown(false);
        }
      });
    },
    later: () => {
      PASSKEY_NUDGE.done(appliance.device, endpoint);
      setShown(false);
    },
  };
}

function PasskeyNudgeView({ nudge }: { nudge: PasskeyNudgeState }) {
  const { rawLocale } = useI18n();
  const passkeyCopyHere = passkeyCopy(rawLocale);
  const theme = useTheme();
  const { busy, said } = nudge;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 4,
        marginHorizontal: 12,
        paddingLeft: 14,
        paddingRight: 4,
        paddingVertical: 4,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={13.5} lh={1.35} color={theme.colors.ink2} style={{ paddingVertical: 8 }}>
        {said ?? nudge.text ?? passkeyCopyHere.nudge}
      </Text>
      <View style={{ flexDirection: 'row', gap: 4, justifyContent: 'flex-end' }}>
        <Button
          label={nudge.label}
          variant="secondary"
          busy={busy}
          disabled={nudge.disabled}
          onPress={nudge.add}
        />
        <Button
          label={nudge.laterLabel ?? passkeyCopyHere.nudgeLater}
          variant="quiet"
          disabled={busy}
          onPress={nudge.later}
        />
      </View>
    </View>
  );
}

/**
 * The quiet strip under the status bar of every screen (`ScreenStripContext`): connection trouble (hidden for blips under 1.5 s and for rekeys),
 * a passing note (a tapped notification's item is gone), the subscription and the app's update. No kit reminder any
 * more: without a kit the box's screen lets a device back in (BX-01, AP-3526). Worked out once for the app (AP-931: the
 * subscription and the update check are asked here, not by every screen); `StripLine` only shows it.
 */
interface Strip {
  text: string;
  /** The border: the subscription's tone, or a warning when an app update is out. */
  tone: 'bad' | 'warn' | null;
  /**
   * “Try again” (connection trouble), “Update the app”, or, while Whombat Link ends or ended, “Turn on Tailscale” and
   * then Tailscale's sign-in (LNK-06a).
   */
  action: 'retry' | 'refreshAddress' | 'store' | 'tailscale' | 'tailscaleSignIn' | null;
  tailscale: { turnOn: () => void; signInUrl: string | null; busy: boolean };
}

function useStrip({
  state,
  session,
  updates,
  note,
  canRefreshAddress,
  refreshHint,
}: {
  state: ConnectionState;
  session: ApplianceSession;
  /** Where a newer build of this app is announced: asked on every box, one reached directly too. */
  updates: AppUpdateSource;
  note: string | null;
  canRefreshAddress: boolean;
  refreshHint: string | null;
}): Strip | null {
  const { rawLocale } = useI18n();
  const partNeedsNewerAppTextHere = mobileTranslator(rawLocale).t('managed2.partNeedsNewerApp');
  const managedCopyHere = managedCopy(rawLocale);

  const [shown, setShown] = useState(false);
  const trouble = state.status === 'reconnecting' && state.reason !== 'rekey';
  useEffect(() => {
    if (!trouble) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(true), 1500);
    return () => clearTimeout(t);
  }, [trouble]);
  const open = state.status === 'open';
  // Whombat Link ending or ended (LNK-06, LNK-06a): asked on session open and every ten minutes; what still works, and
  // Turn on Tailscale while it isn't on. The licence says nothing any more (LNK-04).
  const [reach, setReach] = useState<ReachGetOutput | null>(null);
  useEffect(() => {
    if (!open) return;
    const REACH_POLL_MS = 10 * 60_000;
    let live = true;
    let lastAskedAt = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    const ask = () => {
      lastAskedAt = Date.now();
      void readReach(session).then(
        (r) => live && setReach(r),
        () => {},
      );
    };
    const startTimer = () => {
      timer ??= setInterval(ask, REACH_POLL_MS);
    };
    const stopTimer = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    };
    if (AppState.currentState === 'active') {
      ask();
      startTimer();
    }
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (Date.now() - lastAskedAt >= REACH_POLL_MS) ask();
        startTimer();
      } else {
        stopTimer();
      }
    });
    return () => {
      live = false;
      stopTimer();
      sub.remove();
    };
  }, [open, session]);
  const tailscale = useTailscaleTurnOn(session);
  const linkBanner = open
    ? linkBannerView(reach && (tailscale.state ? { ...reach, tailscale: tailscale.state } : reach), rawLocale)
    : null;
  const banner = linkBanner ? { text: tailscale.note ?? linkBanner.text, tone: linkBanner.tone } : null;
  // Whether a newer build of this app is out (AP-701): asked as a session opens and back in front (AP-2971).
  const newer = useAppUpdate(updates, open) !== null;
  // Nothing left out silently (AP-266): items only a newer app can show, or a security view it can't read.
  const left = useSyncExternalStore(leftOut.subscribe, leftOut.get, leftOut.get);
  const leftOutText =
    state.status !== 'open'
      ? null
      : left.needsNewer
        ? partNeedsNewerAppTextHere
        : left.items > 0
          ? itemsNeedNewerApp(left.items, rawLocale)
          : null;
  const leftText = leftOutText && !newer ? `${leftOutText} ${managedCopyHere.update.soon}` : leftOutText;
  const canCheckAddress =
    trouble && shown && state.status === 'reconnecting' && canRefreshAddress && state.attempt >= 2;
  const text = canCheckAddress
    ? (refreshHint ?? managedCopyHere.connection.checkAddressPrompt)
    : trouble && shown && state.status === 'reconnecting'
      ? state.reason === 'offline'
        ? managedCopyHere.connection.offline
        : state.reason === 'appliance_offline'
          ? managedCopyHere.connection.applianceOffline
          : state.reason === 'appliance_unlisted'
            ? managedCopyHere.connection.unlisted
            : state.reason === 'busy'
              ? managedCopyHere.connection.busy
              : managedCopyHere.connection.reconnecting
      : note
        ? note
        : leftText
          ? leftText
          : banner
            ? banner.text
            : null;
  const leftShown = leftText !== null && text === leftText;
  // Without a newer app to get, the notice is calm: no warning border, nothing to tap (AP-701).
  const tone = banner && text === banner.text ? banner.tone : leftShown && newer ? 'warn' : null;
  const connection = !tone && text !== note && !leftShown;
  const bannerShown = banner !== null && text === banner.text;
  const action = canCheckAddress
    ? 'refreshAddress'
    : connection
      ? 'retry'
      : newer && leftShown
        ? 'store'
        : bannerShown && tailscale.signInUrl
          ? 'tailscaleSignIn'
          : bannerShown && linkBanner?.tailscale && !tailscale.state
            ? 'tailscale'
            : null;
  const { turnOn, signInUrl, busy } = tailscale;
  return useMemo(
    () => (text ? { text, tone, action, tailscale: { turnOn, signInUrl, busy } } : null),
    [text, tone, action, turnOn, signInUrl, busy],
  );
}

function StripLine({
  line,
  onRetry,
  onCheckAddress,
  refreshBusy,
}: {
  line: Strip;
  onRetry: () => void;
  onCheckAddress: () => void;
  refreshBusy: boolean;
}) {
  const { rawLocale } = useI18n();
  const tailscaleTextHere = tailscaleText(rawLocale);
  const reachTextHere = reachText(rawLocale);
  const managedCopyHere = managedCopy(rawLocale);

  const theme = useTheme();
  // Longer action rows sit cleanly under the strip sentence on narrow phone screens.
  const below = line.action === 'tailscale' || line.action === 'refreshAddress';
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 4,
        marginHorizontal: 12,
        flexDirection: below ? 'column' : 'row',
        alignItems: below ? 'flex-start' : 'center',
        gap: below ? 2 : 10,
        paddingLeft: 14,
        paddingRight: 4,
        paddingBottom: below ? 8 : 0,
        minHeight: 48,
        borderRadius: 14,
        borderWidth: 1,
        borderColor:
          line.tone === 'bad'
            ? theme.colors.bad
            : line.tone === 'warn'
              ? theme.colors.warn
              : theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text
        size={13.5}
        lh={1.35}
        color={theme.colors.ink2}
        style={below ? { paddingTop: 10, paddingRight: 10 } : { flex: 1, paddingVertical: 8 }}
      >
        {line.text}
      </Text>
      {line.action === 'refreshAddress' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button
            label={managedCopyHere.connection.checkAddress}
            variant="secondary"
            busy={refreshBusy}
            onPress={onCheckAddress}
          />
          <Button label={managedCopyHere.connection.retry} variant="quiet" onPress={onRetry} />
        </View>
      ) : line.action === 'retry' ? (
        <Button label={managedCopyHere.connection.retry} variant="quiet" onPress={onRetry} />
      ) : line.action === 'store' ? (
        <StoreButton variant="quiet" />
      ) : line.action === 'tailscale' ? (
        // Link's actions are the one way in from away once it ends: a normal button, not the quiet one that looks off.
        <Button
          label={reachTextHere.tailscale.turnOn}
          variant="secondary"
          busy={line.tailscale.busy}
          onPress={line.tailscale.turnOn}
        />
      ) : line.action === 'tailscaleSignIn' ? (
        <Button
          label={tailscaleTextHere.openSignIn}
          variant="secondary"
          onPress={() => void Linking.openURL(line.tailscale.signInUrl ?? '')}
        />
      ) : null}
    </View>
  );
}
