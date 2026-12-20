import {
  type ApplianceRegistry,
  type ControlSession,
  createRegistry,
  deleteAccountErrorKey,
  forgetAppliance,
  forgetEnrollments,
  type GoneReason,
  type KnownAppliance,
  linkCodeOf,
  linkPagePath,
  type ManagedWhombats,
  moveHeldBackupKey,
} from '@whombat/client/managed/boot';
import { unifiedWords } from '@whombat/client/unified/boot';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { saveReadingPosition } from '../app/routing/readingPosition';
import { webHomeAgentDirectory, webHomeAgentWhombats } from '../features/homeBoxApp/agentConnect';
import { HomeFrameAccountProvider } from '../features/homeBoxApp/frameAccount';
import {
  HOME_ENTRY_PATH,
  HOME_JOIN_PATH,
  HOME_LIST_PATH,
  HOME_MOBILE_PATH,
  homeBoxUrl,
  isHomeOnlyPath,
  openedFromHome,
} from '../features/homeBoxApp/homeOnlyPath';
import { isAllPath } from '../features/unified/allContext';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { listenForPushTaps, usePendingTap } from '../push/tap';
import { initialManagedLocation } from './billingReturn';
import { wipeAllBrowserCache } from './browserCacheWipe';
import type { DirectEnvironment, ManagedEnvironment } from './connect';
import { forgetOnThisBrowser } from './forgetHere';
import { HomeOnlyFramed, siteHomeAccount } from './HomeOnlyFramed';
import { forgetHeld } from './held';
import {
  applianceLinkRedirect,
  findEnrolledByBoxParam,
  findEnrolledForIntent,
  type HostedOpenIntent,
  knownLinkTarget,
  parseHostedOpenIntent,
} from './hostedOpenIntent';
import type { EndpointKey } from './keys';
import { webHomeAtOpen, whombatStartPath } from './lastBox';
import {
  AccountFlow,
  AccountFreeEntryScreen,
  AccountMobilePage,
  AccountPasskeySection,
  HomeFlow,
  HostedDirectEnroll,
  LinkCodeFlow,
  PasskeyMigrationPage,
  StartProductChoiceIfBoth,
  UnifiedApp,
} from './lazyManaged';
import { PERSONAL_LIST } from './personalPasskeyStore';
import { reconcileLinkBoxes } from './reconcileLinkBoxes';
import { DeleteAccountScreen } from './screens';
import { clearPushWhombatNames, localPushStore } from './webPush';

async function resetRegistryAndRekey(
  registry: ApplianceRegistry,
  rekey: () => Promise<void>,
  onChanged: () => void,
  navigate: (to: string) => void,
): Promise<void> {
  forgetEnrollments(registry);
  const push = localPushStore();
  for (const a of registry.list()) await forgetAppliance(push, a.device).catch(() => {});
  await rekey();
  onChanged();
  navigate('/');
}

const ACCOUNT_PATHS = new Set([
  '/account',
  '/account/delete',
  '/billing',
  '/add',
  '/link',
  '/login',
  '/migrate',
  '/mobile',
  '/signup',
  '/waitlist',
  '/whombats',
  '/auth/verify',
]);

/** `location.pathname + location.search` that follows pushState and popstate for ManagedRoot. */
export function useManagedLocation(): [string, (path: string) => void] {
  useEffect(listenForPushTaps, []);
  const [{ path }, setPath] = useState(() => ({ path: initialManagedLocation() }));
  useEffect(() => {
    // Two entries can have identical addresses and belong to different Whombats.
    const on = () => setPath({ path: window.location.pathname + window.location.search });
    window.addEventListener('popstate', on);
    window.addEventListener('whombat:navigate', on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener('whombat:navigate', on);
    };
  }, []);
  const navigate = useCallback((to: string) => {
    saveReadingPosition();
    window.history.pushState(null, '', to);
    window.dispatchEvent(new Event('whombat:navigate'));
  }, []);
  return [path, navigate];
}

/** An organization can open an enrolled Whombat without the unified shell. Its entries also
 * belong to the box named by the tap, an explicit link, or the page reached with Back. */
export function useManagedSelection(registry: ApplianceRegistry, search: string) {
  const enrolledAll = registry.list().filter((a) => a.enrolled);
  const tap = usePendingTap(enrolledAll);
  const entry = window.history.state?.whombatSelection;
  const back = entry?.kind === 'box' ? enrolledAll.find((a) => a.device === entry.device) : null;
  // On /all a legacy ?box= belongs to a thread. It mustn't change the default Whombat.
  const explicit = isAllPath(window.location.pathname)
    ? undefined
    : (findEnrolledByBoxParam(enrolledAll, search)?.device ?? back?.device);
  const selected = tap === null ? null : (tap?.device ?? explicit);
  useEffect(() => {
    if (selected) registry.setLastUsed(selected);
  }, [registry, selected]);
  return { enrolledAll, tap, selected };
}

export function isAccountOnlyPath(path: string): boolean {
  return ACCOUNT_PATHS.has(path);
}

/**
 * Carries over any Whombats enrolled in account-free (`direct`) mode when the user signs in to a Link or
 * hosted account, preserving existing pins and avoiding duplicates by PeerId. Returns true if any entry moved.
 */
export function mergeDirectIntoAccountRegistry(accountId: string): boolean {
  const direct = createRegistry('direct');
  const directBoxes = direct.list().filter((a) => a.enrolled);
  if (directBoxes.length === 0) return false;
  const account = createRegistry(accountId);
  let changed = false;
  for (const box of directBoxes) {
    if (account.list().some((a) => a.peerId === box.peerId)) {
      direct.remove(box.device);
      changed = true;
      continue;
    }
    const existingByDevice = account.get(box.device);
    if (existingByDevice && existingByDevice.peerId !== box.peerId) {
      continue;
    }
    try {
      account.put(box);
      direct.remove(box.device);
      changed = true;
    } catch {
      // Pin conflict: leave the direct record untouched.
    }
  }
  return changed;
}

/**
 * Account-free / invited-member entry when this browser has enrolled direct/Link Whombats or an active
 * `?open=` / invite / device-link handoff without a Link billing account.
 */
export function DirectUnifiedEntry({
  env,
  keyPair,
  path,
  search,
  hash,
  pendingIntent,
  onClearIntent,
  directRev,
  onRegistryChanged,
  navigate,
  rekey,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  path: string;
  search: string;
  hash: string;
  pendingIntent: HostedOpenIntent | null;
  onClearIntent: () => void;
  directRev: number;
  onRegistryChanged: () => void;
  navigate: (to: string) => void;
  rekey: () => Promise<void>;
}) {
  const { locale } = useWebI18n();
  const [rev, setRev] = useState(0);
  const [addingDirect, setAddingDirect] = useState(false);
  const [localIntent, setLocalIntent] = useState<HostedOpenIntent | null>(null);
  const notifyChanged = useCallback(() => {
    setRev((n) => n + 1);
    onRegistryChanged();
  }, [onRegistryChanged]);
  const registry = useMemo(() => createRegistry('direct'), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` and `directRev` re-read localStorage registry after mutations or cross-tab sign-out.
  const enrolled = useMemo(() => registry.list().filter((a) => a.enrolled), [registry, rev, directRev]);
  const urlIntent = useMemo(() => parseHostedOpenIntent(path, search, hash), [path, search, hash]);
  const intent = localIntent ?? pendingIntent ?? urlIntent;

  // Without a Link account, omit authenticated `control`, while exposing public VAPID lookup (for box-proxied
  // Web Push) and signed-list upload (for personal passkeys).
  const directEnv = useMemo<DirectEnvironment>(() => {
    const putPersonal = env.control.personalPasskeyPut;
    return {
      connector: env.connector,
      pushVapidKey: () => env.control.pushVapidKey(),
      ...(putPersonal && { personalPasskeyPut: (list) => putPersonal(list) }),
      ...(env.fake !== undefined && { fake: env.fake }),
      ...(env.fakePage && { fakePage: env.fakePage }),
      ...(env.billingRedirectOrigins && { billingRedirectOrigins: env.billingRedirectOrigins }),
    };
  }, [env]);

  if (addingDirect) {
    return (
      <AccountFreeEntryScreen
        onIntent={(next) => {
          setAddingDirect(false);
          setLocalIntent(next);
        }}
        onSignIn={() => {
          setAddingDirect(false);
          navigate('/login');
        }}
        onBack={() => setAddingDirect(false)}
      />
    );
  }

  if (intent) {
    const matched = findEnrolledForIntent(enrolled, intent);
    if (!matched) {
      return (
        <HostedDirectEnroll
          env={directEnv}
          keyPair={keyPair}
          registry={registry}
          intent={intent}
          onEnrolled={() => {
            setLocalIntent(null);
            onClearIntent();
            notifyChanged();
          }}
          onBack={() => {
            setLocalIntent(null);
            onClearIntent();
            window.history.replaceState(null, '', '/');
            navigate('/');
          }}
        />
      );
    }
  }

  if (isAccountOnlyPath(path) || enrolled.length === 0) return null;

  const matchedOpen = intent ? findEnrolledForIntent(enrolled, intent) : null;
  const knownTarget = knownLinkTarget(path, matchedOpen);
  if (knownTarget) return <ReplaceTo to={knownTarget} />;
  const deepRedirect = applianceLinkRedirect(path, search, hash, enrolled);
  if (deepRedirect)
    return <ReplaceTo to={deepRedirect.target} first={() => registry.setLastUsed(deepRedirect.device)} />;
  return (
    <HomeFrameAccountProvider
      value={siteHomeAccount(navigate, undefined, webHomeAgentWhombats({ env, keyPair, registry }))}
    >
      <UnifiedApp
        env={directEnv}
        registry={registry}
        appliances={enrolled}
        keyPair={keyPair}
        orgId=""
        orgName={null}
        accountScope="direct"
        {...(matchedOpen && { initialSelection: { kind: 'box' as const, device: matchedOpen.device } })}
        onAddWhombat={() => setAddingDirect(true)}
        onAccount={() => navigate('/login')}
        onMigrate={() => navigate('/migrate')}
        onSignOut={() => {
          if (!window.confirm(unifiedWords(locale).signIn.signOutConfirm)) return;
          registry.clear();
          void wipeAllBrowserCache();
          PERSONAL_LIST.clear();
          // Messages from Whombat Home boxes stop reaching this browser too.
          void import('../features/homeBoxApp/homeNotify')
            .then((m) => m.forgetHomeWebPushes())
            .catch(() => {});
          setLocalIntent(null);
          onClearIntent();
          void rekey().finally(() => {
            // Other tabs reload on this signal. Replace the old key before they read it.
            clearPushWhombatNames();
            notifyChanged();
            navigate('/');
          });
        }}
        onSwitchToList={() => navigate('/whombats')}
        onNotEnrolled={(device) => {
          const cur = registry.get(device);
          if (cur) registry.put({ ...cur, enrolled: false });
          notifyChanged();
        }}
        onForget={(device) => {
          forgetOnThisBrowser(registry, device, keyPair.peerId);
          notifyChanged();
          navigate('/');
        }}
        onGone={(device) => {
          forgetOnThisBrowser(registry, device, keyPair.peerId);
          notifyChanged();
          navigate('/');
        }}
        onSetUpAgain={async () => {
          await resetRegistryAndRekey(registry, rekey, notifyChanged, navigate);
        }}
      />
    </HomeFrameAccountProvider>
  );
}

/** Unified workspace for a Whombat Link account with enrolled direct Whombats. */
export function LinkUnifiedEntry({
  env,
  accountId,
  keyPair,
  path,
  search,
  hash,
  onRegistryChanged,
  navigate,
  signOut,
  rekey,
}: {
  env: ManagedEnvironment;
  accountId: string;
  keyPair: EndpointKey;
  path: string;
  search: string;
  hash: string;
  onRegistryChanged: () => void;
  navigate: (to: string) => void;
  signOut: () => void;
  rekey: () => Promise<void>;
}) {
  const [rev, setRev] = useState(0);
  const notifyChanged = useCallback(() => {
    setRev((n) => n + 1);
    onRegistryChanged();
  }, [onRegistryChanged]);
  const registry = useMemo(() => createRegistry(accountId), [accountId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` re-reads localStorage registry after mutations.
  const enrolled = useMemo(() => registry.list().filter((a) => a.enrolled), [registry, rev]);
  const intent = useMemo(() => parseHostedOpenIntent(path, search, hash), [path, search, hash]);

  // Reconcile local direct-enrolled device keys (where device === peerId) to Control's real device ID
  // and refresh saved own addresses when a box was renamed while this browser was away.
  const enrolledSyncKey = enrolled.map((a) => `${a.device}:${a.ownAddress ?? ''}`).join('|');
  const lastReconciledKey = useRef<string | null>(null);
  useEffect(() => {
    const loadLink = env.control.linkAccount;
    if (!loadLink || enrolled.length === 0) return;
    if (lastReconciledKey.current === enrolledSyncKey) return;
    let live = true;
    void loadLink()
      .then((account) => {
        if (!live) return;
        // A cancelled load never checked the pins. Strict Mode or another render can start a fresh one.
        lastReconciledKey.current = enrolledSyncKey;
        if (reconcileLinkBoxes(registry, enrolled, account.boxes, moveHeldBackupKey)) {
          notifyChanged();
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [env.control, enrolled, enrolledSyncKey, registry, notifyChanged]);

  if (intent) {
    const matched = findEnrolledForIntent(enrolled, intent);
    if (!matched) {
      return (
        <HostedDirectEnroll
          env={env}
          keyPair={keyPair}
          registry={registry}
          intent={intent}
          onEnrolled={() => {
            notifyChanged();
          }}
          onBack={() => {
            window.history.replaceState(null, '', '/');
            navigate('/');
          }}
        />
      );
    }
  }

  if (isAccountOnlyPath(path) || enrolled.length === 0) return null;

  const matchedOpen = intent ? findEnrolledForIntent(enrolled, intent) : null;
  const knownTarget = knownLinkTarget(path, matchedOpen);
  if (knownTarget) return <ReplaceTo to={knownTarget} />;
  const deepRedirect = applianceLinkRedirect(path, search, hash, enrolled);
  if (deepRedirect)
    return <ReplaceTo to={deepRedirect.target} first={() => registry.setLastUsed(deepRedirect.device)} />;
  return (
    <HomeFrameAccountProvider
      value={siteHomeAccount(
        navigate,
        signOut,
        // A personal account keeps its Whombats in its Whombat Link list.
        webHomeAgentWhombats({
          env,
          keyPair,
          registry,
          directory: webHomeAgentDirectory(env.control),
          add: () => navigate('/add'),
        }),
      )}
    >
      <UnifiedApp
        env={env}
        registry={registry}
        appliances={enrolled}
        keyPair={keyPair}
        orgId=""
        orgName={null}
        accountScope={accountId}
        {...(matchedOpen && { initialSelection: { kind: 'box' as const, device: matchedOpen.device } })}
        onAddWhombat={() => navigate('/add')}
        onAccount={() => navigate('/account')}
        onMigrate={() => navigate('/migrate')}
        onSignOut={signOut}
        onSwitchToList={() => navigate('/whombats')}
        onNotEnrolled={(device) => {
          const cur = registry.get(device);
          if (cur) registry.put({ ...cur, enrolled: false });
          notifyChanged();
          navigate('/');
        }}
        onForget={(device) => {
          forgetOnThisBrowser(registry, device, keyPair.peerId);
          notifyChanged();
          navigate('/');
        }}
        onGone={(device) => {
          forgetOnThisBrowser(registry, device, keyPair.peerId);
          notifyChanged();
          navigate('/');
        }}
        onSetUpAgain={async () => {
          await resetRegistryAndRekey(registry, rekey, notifyChanged, navigate);
        }}
      />
    </HomeFrameAccountProvider>
  );
}

/** Unified multi-Whombat wrapper for hosted-org accounts with multiple enrolled Whombats or on `/all`. */
export function OrgUnifiedEntry({
  env,
  registry,
  appliances,
  activeDevice,
  keyPair,
  orgId,
  orgName,
  accountScope,
  path,
  navigate,
  signOut,
  bump,
  onKit,
  onBringBack,
  onMigrate,
  onForget,
  onGone,
  whombats,
  onSetUpAgain,
}: {
  env: ManagedEnvironment;
  registry: ApplianceRegistry;
  appliances: readonly KnownAppliance[];
  activeDevice: string;
  keyPair: EndpointKey;
  orgId: string;
  orgName: string | null;
  accountScope: string;
  path: string;
  navigate: (to: string) => void;
  signOut: () => void;
  bump: () => void;
  onKit: (device: string) => void;
  onBringBack: (device: string, later: boolean) => void;
  onMigrate?: () => void;
  onForget: (device: string) => void;
  onGone: (device: string, reason: GoneReason, name: string | null) => void;
  whombats: ManagedWhombats;
  onSetUpAgain: (device: string, then: 'pair' | 'recover') => Promise<void>;
}) {
  return (
    <HomeFrameAccountProvider
      value={siteHomeAccount(
        navigate,
        signOut,
        webHomeAgentWhombats({
          env,
          keyPair,
          registry,
          directory: webHomeAgentDirectory(env.control, orgId),
          add: () => navigate('/add'),
        }),
      )}
    >
      <UnifiedApp
        env={env}
        registry={registry}
        appliances={appliances}
        keyPair={keyPair}
        orgId={orgId}
        orgName={orgName}
        accountScope={accountScope}
        initialSelection={isAllPath(path) ? { kind: 'all' } : { kind: 'box', device: activeDevice }}
        onAddWhombat={() => navigate('/add')}
        onAccount={() => navigate('/account')}
        onSignOut={signOut}
        onSwitchToList={() => navigate('/whombats')}
        onNotEnrolled={(device) => {
          const cur = registry.get(device);
          if (cur) registry.put({ ...cur, enrolled: false });
          bump();
        }}
        onKit={onKit}
        onBringBack={onBringBack}
        {...(onMigrate && { onMigrate })}
        onForget={onForget}
        onGone={onGone}
        whombats={whombats}
        onSetUpAgain={onSetUpAgain}
      />
    </HomeFrameAccountProvider>
  );
}

/**
 * Goes to `to` in place of this address: an old address that moved, never a place to come back to. `first` runs just
 * before, once.
 */
export function ReplaceTo({ to, first }: { to: string; first?: () => void }) {
  const before = useRef(first);
  useEffect(() => {
    before.current?.();
    window.history.replaceState(null, '', to);
    window.dispatchEvent(new Event('whombat:navigate'));
  }, [to]);
  return null;
}

function RedirectTo({ navigate, to }: { navigate: (to: string) => void; to: string }) {
  useEffect(() => {
    navigate(to);
  }, [navigate, to]);
  return null;
}

/** The account (`/account`, `/billing`), guided passkey migration (`/migrate`), and adding a Whombat (`/add`, `/link`); null elsewhere. */
export function accountRoute({
  env,
  cloud,
  keyPair,
  registry,
  path,
  search,
  navigate,
  signOut,
  onWhombats,
  onOpenBox,
  onEnrolledChanged,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  keyPair?: EndpointKey;
  registry?: ApplianceRegistry;
  path: string;
  search: string;
  navigate: (to: string) => void;
  signOut: () => void;
  onWhombats?: () => void;
  onOpenBox?: (device: string) => void;
  onEnrolledChanged?: () => void;
}): React.ReactElement | null {
  if (path === '/migrate' && keyPair) {
    const activeRegistry = registry ?? createRegistry(cloud.account.accountId);
    return (
      <PasskeyMigrationPage
        env={env}
        cloud={cloud}
        keyPair={keyPair}
        registry={activeRegistry}
        onNavigate={navigate}
        {...(onEnrolledChanged && { onEnrolledChanged })}
      />
    );
  }
  // Opened from Whombat Home (`?app=home`): its ways back and its phone page are Home's.
  const fromHome = openedFromHome(search);
  if (path === '/account' || path === '/billing') {
    const whombats = (registry ?? createRegistry(cloud.account.accountId)).list().filter((a) => a.enrolled);
    return (
      <AccountFlow
        control={env.control}
        session={cloud}
        {...(env.billingRedirectOrigins && { billingRedirectOrigins: env.billingRedirectOrigins })}
        onHome={() => navigate(fromHome ? HOME_ENTRY_PATH : '/')}
        onPhone={() => navigate(fromHome ? HOME_MOBILE_PATH : '/mobile')}
        onSignOut={signOut}
        {...(fromHome && { brand: 'home' as const })}
        start={<StartProductChoiceIfBoth whombats={whombats.length} />}
        onDeleteAccount={() => navigate('/account/delete')}
        {...(onWhombats && { onWhombats })}
        {...(keyPair && {
          passkey: (
            <AccountPasskeySection
              env={env}
              keyPair={keyPair}
              registry={registry ?? createRegistry(cloud.account.accountId)}
              navigate={navigate}
            />
          ),
        })}
      />
    );
  }
  if (path === '/add' || path === '/link') {
    const claimDevice = new URLSearchParams(search).get('claim')?.trim() || null;
    return (
      <LinkCodeFlow
        key={search}
        control={env.control}
        env={env}
        {...(keyPair && { keyPair })}
        {...(registry && { registry })}
        session={cloud}
        initialCode={linkCodeOf(search)}
        initialClaimDevice={claimDevice}
        {...(env.billingRedirectOrigins && { billingRedirectOrigins: env.billingRedirectOrigins })}
        onAccount={() => navigate(fromHome ? HOME_ENTRY_PATH : '/')}
        {...(onOpenBox && { onOpenBox })}
        onOpenHome={(box, rest) => navigate(homeBoxUrl(box, rest))}
        onInvite={() => navigate(HOME_JOIN_PATH)}
        onPhone={() => navigate(fromHome ? HOME_MOBILE_PATH : '/mobile')}
      />
    );
  }
  return null;
}

/**
 * Signed in without an organization this site opens Whombats of (Whombat Link): handles hosted direct-door
 * enrollment (`?open=`, invite/device links), unified workspace when enrolled Whombats exist on this browser,
 * else HomeFlow, account management, adding a Whombat, mobile QR, and account deletion.
 */
export function SignedInDirectEnroll({
  env,
  keyPair,
  registry,
  intent,
  onDone,
  navigate,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  intent: HostedOpenIntent;
  onDone: (device: string) => void;
  navigate: (to: string) => void;
}) {
  return (
    <HostedDirectEnroll
      env={env}
      keyPair={keyPair}
      registry={registry}
      intent={intent}
      onEnrolled={(device) => {
        registry.setLastUsed(device);
        onDone(device);
        navigate('/');
      }}
      onBack={() => {
        window.history.replaceState(null, '', '/');
        navigate('/');
      }}
    />
  );
}

/**
 * Signed-out direct-door entry gate for `ManagedRoot`: returns the direct unified workspace or
 * account-free paste screen when active, or `null` to fall through to `SignInScreen`.
 */
export function signedOutDirectGate({
  env,
  keyPair,
  path,
  search,
  hash,
  directEntry,
  setDirectEntry,
  pendingIntent,
  setPendingIntent,
  directRev,
  bumpDirectRev,
  navigate,
  rekey,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  path: string;
  search: string;
  hash: string;
  directEntry: boolean;
  setDirectEntry: (open: boolean) => void;
  pendingIntent: HostedOpenIntent | null;
  setPendingIntent: (intent: HostedOpenIntent | null) => void;
  directRev: number;
  bumpDirectRev: () => void;
  navigate: (to: string) => void;
  rekey: () => Promise<void>;
}) {
  // Opened at `/` by someone who used a home last in this browser: that home, which needs no account.
  const startHome =
    path === '/' && !search && !hash && !pendingIntent ? webHomeAtOpen(createRegistry('direct'), true) : null;
  if (startHome) return <ReplaceTo to={startHome} />;
  const hasDirectWork =
    !isAccountOnlyPath(path) &&
    (pendingIntent !== null ||
      parseHostedOpenIntent(path, search, hash) !== null ||
      (directRev >= 0 &&
        createRegistry('direct')
          .list()
          .some((a) => a.enrolled)));
  if (hasDirectWork) {
    return (
      <DirectUnifiedEntry
        env={env}
        keyPair={keyPair}
        path={path}
        search={search}
        hash={hash}
        pendingIntent={pendingIntent}
        onClearIntent={() => setPendingIntent(null)}
        directRev={directRev}
        onRegistryChanged={bumpDirectRev}
        navigate={navigate}
        rekey={rekey}
      />
    );
  }
  if (directEntry) {
    return (
      <AccountFreeEntryScreen
        onIntent={(intent) => {
          setDirectEntry(false);
          setPendingIntent(intent);
          if (isAccountOnlyPath(path)) navigate('/');
        }}
        onBack={() => setDirectEntry(false)}
      />
    );
  }
  // Manage your Whombats without an account: the Whombats this browser is let in to, on their own.
  if (
    path === '/whombats' &&
    directRev >= 0 &&
    createRegistry('direct')
      .list()
      .some((a) => a.enrolled)
  )
    return (
      <DirectManage
        env={env}
        keyPair={keyPair}
        navigate={navigate}
        onChanged={bumpDirectRev}
        onAdd={() => setDirectEntry(true)}
      />
    );
  return null;
}

/** Manage your Whombats in a browser let in to Whombats without an account: no Link, no organization, no menu. */
function DirectManage({
  env,
  keyPair,
  navigate,
  onChanged,
  onAdd,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  navigate: (to: string) => void;
  onChanged: () => void;
  onAdd: () => void;
}) {
  const registry = useMemo(() => createRegistry('direct'), []);
  return (
    <HomeFlow
      session={null}
      env={env}
      keyPair={keyPair}
      registry={registry}
      onHome={() => navigate('/')}
      onOpenBox={(device, to) => {
        registry.setLastUsed(device);
        onChanged();
        navigate(to ?? `/?box=${encodeURIComponent(device)}`);
      }}
      onEnrolledChanged={onChanged}
      onForget={(device) => {
        forgetOnThisBrowser(registry, device, keyPair.peerId);
        onChanged();
      }}
      onAdd={onAdd}
      onAccount={() => navigate('/login')}
      onPhone={() => navigate('/mobile')}
      onSignOut={() => navigate('/')}
    />
  );
}

export function AccountOnly({
  env,
  cloud,
  keyPair,
  path,
  search,
  hash,
  navigate,
  signOut,
  rekey,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  keyPair: EndpointKey;
  path: string;
  search: string;
  hash: string;
  navigate: (to: string) => void;
  signOut: () => void;
  rekey: () => Promise<void>;
}) {
  const [registryRev, setRegistryRev] = useState(0);
  const registry = useMemo(() => createRegistry(cloud.account.accountId), [cloud.account.accountId]);
  useEffect(() => {
    if (mergeDirectIntoAccountRegistry(cloud.account.accountId)) {
      setRegistryRev((n) => n + 1);
    }
  }, [cloud.account.accountId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `registryRev` re-reads after forget/unenroll/enroll.
  const hasEnrolled = useMemo(() => registry.list().some((a) => a.enrolled), [registry, registryRev]);
  const openBoxFromHome = useCallback(
    (device: string, targetPath?: string) => {
      registry.setLastUsed(device);
      setRegistryRev((n) => n + 1);
      navigate(targetPath ?? `/?box=${encodeURIComponent(device)}`);
    },
    [registry, navigate],
  );
  const account = accountRoute({
    env,
    cloud,
    keyPair,
    registry,
    path,
    search,
    navigate,
    signOut,
    onOpenBox: (device) => openBoxFromHome(device),
    onEnrolledChanged: () => setRegistryRev((n) => n + 1),
    ...(hasEnrolled && { onWhombats: () => navigate('/whombats') }),
  });
  if (account) return account;
  const forget = (device: string) => {
    forgetOnThisBrowser(registry, device, keyPair.peerId);
    setRegistryRev((n) => n + 1);
  };
  // The organization's old list (an account without one never had it): Manage your Whombats.
  if (path === '/appliances') return <ReplaceTo to="/whombats" />;
  if (path === '/whombats')
    return (
      <HomeFlow
        control={env.control}
        session={cloud}
        env={env}
        keyPair={keyPair}
        registry={registry}
        onHome={() => navigate('/')}
        onOpenAll={() => navigate('/all')}
        onOpenBox={openBoxFromHome}
        onMigrate={() => navigate('/migrate')}
        onEnrolledChanged={() => setRegistryRev((n) => n + 1)}
        onForget={forget}
        onAdd={(code) => navigate(linkPagePath(code ?? null))}
        onAccount={() => navigate('/account')}
        onPhone={() => navigate('/mobile')}
        onSignOut={signOut}
        products={{
          current: null,
          onWhombat: () => navigate(whombatStartPath(registry)),
          onHome: () => navigate(HOME_ENTRY_PATH),
        }}
      />
    );
  if (path === '/mobile') return <AccountMobilePage control={env.control} onBack={() => navigate('/')} />;
  if (path === '/account/delete')
    return (
      <DeleteAccountScreen
        email={cloud.account.email}
        onBack={() => navigate('/account')}
        onDelete={async (typed) => {
          try {
            await env.control.deleteAccount(typed);
          } catch (e) {
            return COPY.account.errors[deleteAccountErrorKey(e)];
          }
          const push = localPushStore();
          for (const a of registry.list()) await forgetAppliance(push, a.device).catch(() => {});
          registry.clear();
          forgetHeld();
          signOut();
          return null;
        }}
      />
    );
  const hasIntent = parseHostedOpenIntent(path, search, hash) !== null;
  // A Whombat Home box's pages open on their own: here, with its invites, when this browser has no Whombat; else in the
  // app below, which holds the person's Whombats as the Home box's last way in.
  if (!hasEnrolled && !hasIntent && isHomeOnlyPath(path))
    return (
      <HomeOnlyFramed
        navigate={navigate}
        signOut={signOut}
        onLeave={() => navigate(HOME_LIST_PATH)}
        pushVapidKey={() => env.control.pushVapidKey()}
        whombats={webHomeAgentWhombats({
          env,
          keyPair,
          registry,
          directory: webHomeAgentDirectory(env.control),
          add: () => navigate('/add'),
        })}
      />
    );
  // Opened at `/` with fewer than two Whombats, by someone who used a home last (or has only homes): that home.
  const startHome = path === '/' && !search && !hasIntent ? webHomeAtOpen(registry) : null;
  if (startHome) return <ReplaceTo to={startHome} />;
  if (hasEnrolled || hasIntent) {
    return (
      <LinkUnifiedEntry
        env={env}
        accountId={cloud.account.accountId}
        keyPair={keyPair}
        path={path}
        search={search}
        hash={hash}
        onRegistryChanged={() => setRegistryRev((n) => n + 1)}
        navigate={navigate}
        signOut={signOut}
        rekey={rekey}
      />
    );
  }
  if (path === '/')
    return (
      <HomeFlow
        control={env.control}
        session={cloud}
        env={env}
        keyPair={keyPair}
        registry={registry}
        onOpenAll={() => navigate('/all')}
        onOpenBox={openBoxFromHome}
        onMigrate={() => navigate('/migrate')}
        onEnrolledChanged={() => setRegistryRev((n) => n + 1)}
        onForget={forget}
        onAdd={(code) => navigate(linkPagePath(code ?? null))}
        onAccount={() => navigate('/account')}
        onPhone={() => navigate('/mobile')}
        onSignOut={signOut}
        products={{
          current: null,
          onWhombat: () => navigate(whombatStartPath(registry)),
          onHome: () => navigate(HOME_ENTRY_PATH),
        }}
      />
    );
  return <RedirectTo navigate={navigate} to="/" />;
}
