/**
 * Non-boot hosted pages loaded on demand so the initial sign-in and app startup stay small.
 */

import type { ControlSession } from '@whombat/client/managed';
import { type ComponentType, lazy, Suspense, useEffect, useRef } from 'react';
import { watchBrowserCacheWipe, wipeAllBrowserCache } from './browserCacheWipe';

export { lazyWebHomePersonalSignIn } from './lazyHomePasskey';

const CLOUD_TOKEN_KEY = 'whombat:cloud-token';
const CLOUD_META_KEY = 'whombat:cloud-session-meta';
const CLOUD_META_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface CachedCloudMeta {
  account: ControlSession['account'];
  orgs: ControlSession['orgs'];
  savedAt: number;
}

/** Read non-secret cached cloud session metadata so returning tabs don't block on a Control RTT. */
export function readCachedCloudSession(): ControlSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!localStorage.getItem(CLOUD_TOKEN_KEY)) return null;
    const raw = localStorage.getItem(CLOUD_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCloudMeta>;
    const now = Date.now();
    if (
      !parsed?.account?.accountId ||
      !Array.isArray(parsed.orgs) ||
      typeof parsed.savedAt !== 'number' ||
      now - parsed.savedAt > CLOUD_META_MAX_AGE_MS ||
      parsed.savedAt > now + 60_000
    ) {
      return null;
    }
    return { account: parsed.account, orgs: parsed.orgs };
  } catch {
    return null;
  }
}

/** Monotonic epoch bumped on any local or cross-tab auth transition so stale boot fetches are ignored. */
let cloudAuthEpoch = 0;

function storedCloudAccountId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!localStorage.getItem(CLOUD_TOKEN_KEY)) return null;
    const raw = localStorage.getItem(CLOUD_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCloudMeta>;
    return typeof parsed?.account?.accountId === 'string' ? parsed.account.accountId : null;
  } catch {
    return null;
  }
}

/** Clear cached cloud metadata in this tab only without broadcasting a browser-wide wipe. */
export function clearCachedCloudSessionLocally(): void {
  cloudAuthEpoch += 1;
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(CLOUD_META_KEY);
  } catch {
    // ignore
  }
}

/**
 * Subscribe to cross-tab `wipe_all` broadcasts without clobbering `CLOUD_META_KEY` (the sender already
 * cleared or replaced it before broadcasting). Ignores same-account `rekey()` wipes.
 */
export function watchCrossTabCloudSignOut(
  getCurrentAccountId: () => string | null,
  onSignedOut: () => void,
  onDirectWipe?: () => void,
): () => void {
  return watchBrowserCacheWipe((msg) => {
    if (msg.type !== 'wipe_all') return;
    const currentId = getCurrentAccountId();
    const storedId = storedCloudAccountId();
    if (currentId && storedId === currentId) return;
    cloudAuthEpoch += 1;
    onSignedOut();
    if (!currentId && !storedId) onDirectWipe?.();
  });
}

/**
 * Revalidate the cloud session in the background on boot, ignoring stale settlements after unmount,
 * sign-out, account switch, or cross-tab sign-out, and keeping cached sessions on transient errors.
 */
export function loadCachedCloudSession(
  fetchSession: () => Promise<ControlSession | null>,
  setCloud: (updater: (prev: ControlSession | null | 'loading') => ControlSession | null | 'loading') => void,
): () => void {
  let live = true;
  const startedEpoch = cloudAuthEpoch;
  fetchSession().then(
    (s) => {
      if (!live || cloudAuthEpoch !== startedEpoch) return;
      writeCachedCloudSession(s);
      setCloud((prev) => (sameCloudSession(prev, s) ? prev : s));
    },
    () => {
      if (!live || cloudAuthEpoch !== startedEpoch) return;
      setCloud((prev) => (prev === 'loading' ? null : prev));
    },
  );
  return () => {
    live = false;
  };
}

/**
 * React hook for `ManagedRoot`: revalidates the cached cloud session on boot (ignoring stale settlements)
 * and subscribes to cross-tab sign-out / account-switch wipes without clobbering `CLOUD_META_KEY`.
 */
export function useManagedCloudSync(
  fetchSession: () => Promise<ControlSession | null>,
  cloud: ControlSession | null | 'loading',
  setCloud: (updater: (prev: ControlSession | null | 'loading') => ControlSession | null | 'loading') => void,
  onDirectWipe: () => void,
): void {
  const cloudRef = useRef(cloud);
  cloudRef.current = cloud;
  const directWipeRef = useRef(onDirectWipe);
  directWipeRef.current = onDirectWipe;
  useEffect(() => loadCachedCloudSession(fetchSession, setCloud), [fetchSession, setCloud]);
  useEffect(
    () =>
      watchCrossTabCloudSignOut(
        () =>
          cloudRef.current && typeof cloudRef.current === 'object'
            ? cloudRef.current.account.accountId
            : null,
        () => setCloud((p) => (p === null ? p : null)),
        () => directWipeRef.current(),
      ),
    [setCloud],
  );
}

export const cloudSessionCache = {
  read: readCachedCloudSession,
  write: writeCachedCloudSession,
  clearLocal: clearCachedCloudSessionLocally,
  same: sameCloudSession,
  load: loadCachedCloudSession,
  watchCrossTabSignOut: watchCrossTabCloudSignOut,
  useSync: useManagedCloudSync,
};

/**
 * Persist non-secret cloud session metadata (never the token) for a resolved Control response.
 * Wipes the encrypted browser cache ONLY when transitioning away from a known cloud account (401/sign-out
 * or account switch) — never for account-free / direct-door users who have no cloud account.
 */
export function writeCachedCloudSession(
  session: ControlSession | null,
  prevCloud?: ControlSession | null | 'loading',
): void {
  cloudAuthEpoch += 1;
  try {
    if (typeof localStorage === 'undefined') return;
    let prevAccountId: string | null =
      prevCloud && typeof prevCloud === 'object' ? prevCloud.account.accountId : null;
    if (!prevAccountId) {
      try {
        const prevRaw = localStorage.getItem(CLOUD_META_KEY);
        if (prevRaw) {
          const parsed = JSON.parse(prevRaw) as Partial<CachedCloudMeta>;
          if (typeof parsed?.account?.accountId === 'string') prevAccountId = parsed.account.accountId;
        }
      } catch {
        // ignore corrupted previous meta
      }
    }
    if (!session) {
      localStorage.removeItem(CLOUD_META_KEY);
      if (prevAccountId) void wipeAllBrowserCache();
      return;
    }
    const switchedAccount = Boolean(prevAccountId && prevAccountId !== session.account.accountId);
    const payload: CachedCloudMeta = {
      account: session.account,
      orgs: session.orgs,
      savedAt: Date.now(),
    };
    // Write the new account's metadata BEFORE broadcasting `wipe_all` so other tabs see the new accountId.
    localStorage.setItem(CLOUD_META_KEY, JSON.stringify(payload));
    if (switchedAccount) {
      void wipeAllBrowserCache();
    }
  } catch {
    // Storage unavailable: next boot falls back to waiting for Control.
  }
}

export function sameCloudSession(
  prev: ControlSession | null | 'loading',
  next: ControlSession | null,
): boolean {
  if (!prev || typeof prev !== 'object' || !next) return false;
  return (
    prev.account.accountId === next.account.accountId &&
    prev.account.email === next.account.email &&
    prev.account.name === next.account.name &&
    prev.orgs.length === next.orgs.length &&
    prev.orgs.every(
      (o, i) =>
        o.orgId === next.orgs[i]?.orgId && o.name === next.orgs[i]?.name && o.link === next.orgs[i]?.link,
    )
  );
}

function suspended<P extends object>(Inner: ComponentType<P>) {
  return function LazyPage(props: P) {
    return (
      <Suspense fallback={null}>
        <Inner {...props} />
      </Suspense>
    );
  };
}

export const DemoWorld = lazy(() => import('./DemoWorld').then((m) => ({ default: m.DemoWorld })));
export const BringBackFlow = lazy(() => import('./BringBack').then((m) => ({ default: m.BringBackFlow })));
export const ApplianceApp = suspended(
  lazy(() => import('./ApplianceApp').then((m) => ({ default: m.ApplianceApp }))),
);
export const UnifiedApp = suspended(
  lazy(() => import('../features/unified/UnifiedApp').then((m) => ({ default: m.UnifiedApp }))),
);
export const DeepLinkFlow = suspended(
  lazy(() => import('./ManagedFlows').then((m) => ({ default: m.DeepLinkFlow }))),
);
export const RecoverFlow = suspended(
  lazy(() => import('./ManagedFlows').then((m) => ({ default: m.RecoverFlow }))),
);
export const AccountFlow = suspended(lazy(() => import('./Home').then((m) => ({ default: m.AccountFlow }))));
export const HomeFlow = suspended(lazy(() => import('./Home').then((m) => ({ default: m.HomeFlow }))));
export const LinkCodeFlow = suspended(
  lazy(() => import('./LinkAccount').then((m) => ({ default: m.LinkCodeFlow }))),
);
export const PasskeyMigrationPage = suspended(
  lazy(() => import('./migration/PasskeyMigrationPage').then((m) => ({ default: m.PasskeyMigrationPage }))),
);
export const AccountPasskeySection = suspended(
  lazy(() => import('./AccountPasskey').then((m) => ({ default: m.AccountPasskeySection }))),
);
export const StartProductChoiceIfBoth = suspended(
  lazy(() => import('./ProductSwitch').then((m) => ({ default: m.StartProductChoiceIfBoth }))),
);
export const HostedDirectEnroll = suspended(
  lazy(() => import('./HostedDirectEnroll').then((m) => ({ default: m.HostedDirectEnroll }))),
);
export const AccountFreeEntryScreen = suspended(
  lazy(() => import('./HostedDirectEnroll').then((m) => ({ default: m.AccountFreeEntryScreen }))),
);
/** Whombat Home's own pages at `/homebox`: its front door, Your homes, Add a home and the welcome. */
export const HomeEntry = suspended(lazy(() => import('./HomeEntry').then((m) => ({ default: m.HomeEntry }))));
/** A Whombat Home box's own pages where this browser has no Whombat (docs/decisions/home.md). */
export const HomeOnlyApp = suspended(
  lazy(() => import('../features/homeBoxApp/HomeOnlyApp').then((m) => ({ default: m.HomeOnlyApp }))),
);
export const LinkSignedOutScreen = suspended(
  lazy(() => import('./LinkAccount').then((m) => ({ default: m.LinkSignedOutScreen }))),
);
export const LinkWhombatScreen = suspended(
  lazy(() => import('./LinkWhombat').then((m) => ({ default: m.LinkWhombatScreen }))),
);
export const AccountMobilePage = suspended(
  lazy(() => import('../features/mobile').then((m) => ({ default: m.AccountMobilePage }))),
);
export const PhoneLinkPage = suspended(
  lazy(() => import('../features/mobile').then((m) => ({ default: m.PhoneLinkPage }))),
);
export const PublicMobilePage = suspended(
  lazy(() => import('../features/mobile').then((m) => ({ default: m.PublicMobilePage }))),
);

export const LEGAL_PATHS: ReadonlySet<string> = new Set([
  '/legal/appliance-terms',
  '/legal/subscription-terms',
  '/legal/privacy',
  '/legal/terms',
]);

export const LazyLegalRoute = suspended(
  lazy(() =>
    import('../legal/LegalPage').then((m) => ({
      default: ({ pathname }: { pathname: string }) => {
        const text = m.LEGAL_PAGES[pathname];
        return text ? <m.LegalPage text={text} /> : null;
      },
    })),
  ),
);

/** What's new as a public page (`/settings/whats-new`, Home's with `?app=home`): each product's own notes. */
export const WhatsNewPage = suspended(
  lazy(() =>
    import('../features/whatsNew/WhatsNewPublicPage').then((m) => ({ default: m.WhatsNewPublicPage })),
  ),
);
