/**
 * Focused checks for the web product-splitting boundaries: lightweight Home/Work bridges,
 * offline cryptographic cache wipe parity, contract allowlist parity, and Vite chunking rules.
 */
import { THEME_CHOICES as CLIENT_THEME_CHOICES, themeWords as clientThemeWords } from '@whombat/client';
import { HOME_TABS, MAKERS } from '@whombat/client/home-box/api';
import { homeBoxPath, writeOwnHomeBoxes } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { seriesPaths as hostsSeriesPaths } from '@whombat/client/hosts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeSplitting, splitChunkName } from '../../code-splitting';
import { seriesPaths } from '../components/charts/TimeChart';
import { HOME_MAKER_NAMES, HOME_TAB_NAMES, isHomeTab, validateHomeSearch } from '../features/homeBox/search';
import { homeBoxUrl } from '../features/homeBoxApp/homeOnlyPath';
import {
  createLazyHomeBoxHub,
  ensureHomeBoxHubReady,
  getReadyHomeBoxHub,
  haWhombatConnecting,
  homeBoxDisplayName,
} from '../features/homeBoxApp/lazyHub';
import { OWN_HOME_BOXES_KEY, peekWebOwnHomeBoxes } from '../features/homeBoxApp/ownHomesPeek';
import { onWebHomeCacheWipe } from '../features/homeBoxApp/startCacheWipe';
import { THEME_CHOICES, themeWords } from '../i18n/localeWords';
import { wipeAllBrowserCache } from '../managed/browserCacheWipe';
import { lazyWebHomePersonalSignIn } from '../managed/lazyHomePasskey';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const SAMPLE_OWN_HOME = {
  box: FAKE_HOME_BOX.key,
  fingerprint: FAKE_HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: 'abcdefgh',
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  device: 'wb-home-1',
  joined: '2026-12-01T10:00:00Z',
} as const;

afterEach(() => {
  window.localStorage.removeItem(OWN_HOME_BOXES_KEY);
});

describe('lightweight Home/Work bridge parity', () => {
  it('matches @whombat/client/home-box/api HOME_TABS and MAKERS exactly', () => {
    expect(HOME_TAB_NAMES).toEqual(HOME_TABS);
    expect(HOME_MAKER_NAMES).toEqual(MAKERS);
    for (const tab of HOME_TABS) expect(isHomeTab(tab)).toBe(true);
    expect(isHomeTab('unknown-tab')).toBe(false);
    expect(
      validateHomeSearch({ maker: 'knx', differs: 'true', find: ' kitchen ', day: '2026-12-10' }),
    ).toEqual({
      maker: 'knx',
      differs: true,
      find: 'kitchen',
      day: '2026-12-10',
    });
    expect(validateHomeSearch({ maker: 'not-a-maker', day: 'bad' })).toEqual({});
  });

  it('matches @whombat/client THEME_CHOICES and themeWords in EN and NL', () => {
    expect(THEME_CHOICES).toEqual(CLIENT_THEME_CHOICES);
    expect(themeWords('en')).toEqual(clientThemeWords('en'));
    expect(themeWords('nl')).toEqual(clientThemeWords('nl'));
  });

  it('matches @whombat/client/hosts seriesPaths for multi-segment, single-point, and empty series', () => {
    expect(seriesPaths([10, 20, null, 15, 30], 0, 40, 200, 100)).toEqual(
      hostsSeriesPaths([10, 20, null, 15, 30], 0, 40, 200, 100),
    );
    expect(seriesPaths([25], 0, 50, 100, 80)).toEqual(hostsSeriesPaths([25], 0, 50, 100, 80));
    expect(seriesPaths([], 0, 10, 100, 80)).toEqual(hostsSeriesPaths([], 0, 10, 100, 80));
    expect(seriesPaths([5, 5], 5, 5, 100, 80)).toEqual(hostsSeriesPaths([5, 5], 5, 5, 100, 80));
  });

  it('matches homeBoxPath for base and nested routes', () => {
    expect(homeBoxUrl(FAKE_HOME_BOX.key)).toBe(homeBoxPath(FAKE_HOME_BOX.key));
    expect(homeBoxUrl(FAKE_HOME_BOX.key, '/people')).toBe(homeBoxPath(FAKE_HOME_BOX.key, '/people'));
    expect(homeBoxUrl('a/b?c=1', '/settings')).toBe(homeBoxPath('a/b?c=1', '/settings'));
  });

  it('peeks valid stored Home boxes and rejects corrupt or duplicate payloads', () => {
    const serialized = JSON.stringify(writeOwnHomeBoxes([SAMPLE_OWN_HOME]));
    expect(peekWebOwnHomeBoxes(memoryStorage({ [OWN_HOME_BOXES_KEY]: serialized }))).toEqual([
      {
        box: SAMPLE_OWN_HOME.box,
        fingerprint: SAMPLE_OWN_HOME.fingerprint,
        name: SAMPLE_OWN_HOME.name,
        ownLink: true,
        host: SAMPLE_OWN_HOME.host,
        device: SAMPLE_OWN_HOME.device,
      },
    ]);
    expect(peekWebOwnHomeBoxes(memoryStorage({ [OWN_HOME_BOXES_KEY]: '{bad' }))).toEqual([]);
    expect(
      peekWebOwnHomeBoxes(memoryStorage({ [OWN_HOME_BOXES_KEY]: JSON.stringify({ v: 2, boxes: [] }) })),
    ).toEqual([]);
    const dup = JSON.stringify({ v: 1, boxes: [SAMPLE_OWN_HOME, SAMPLE_OWN_HOME] });
    expect(peekWebOwnHomeBoxes(memoryStorage({ [OWN_HOME_BOXES_KEY]: dup }))).toEqual([]);
  });

  it('formats Home box display names and connecting state consistently', () => {
    expect(homeBoxDisplayName({ name: 'Linden', fingerprint: 'AAAAA-BBBBB-CCCCC-DDDDD' })).toBe('Linden');
    expect(homeBoxDisplayName({ name: null, fingerprint: 'AAAAA-BBBBB-CCCCC-DDDDD' })).toBe(
      'AAAAA BBBBB CCCCC',
    );
    expect(haWhombatConnecting({ status: 'connecting', viewerRole: 'owner' }, null)).toBe(true);
    expect(haWhombatConnecting({ status: 'connecting', viewerRole: 'member' }, null)).toBe(false);
  });
});

describe('lazy passkey, lazy hub, and offline cache wipe boundaries', () => {
  it('reads known Home boxes synchronously for WebAuthn passkey sign-in', () => {
    const bridge = lazyWebHomePersonalSignIn({
      peerId: '12D3KooWTestPeer',
      privateKey: {} as never,
    });
    expect(bridge.known).toEqual([]);
    window.localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify(writeOwnHomeBoxes([SAMPLE_OWN_HOME])));
    expect(bridge.known).toEqual([SAMPLE_OWN_HOME.box]);
  });

  it('keeps lazy HomeBoxHub synchronous for Work-only navigation and exposes preview entries when homes exist', async () => {
    const open = vi.fn();
    const openWhombat = vi.fn();
    const refresh = vi.fn();
    const holdWhombats = vi.fn();
    const hub = createLazyHomeBoxHub({ open, openWhombat, refresh, holdWhombats });
    expect(hub.getReady()).toBeNull();
    expect(hub.entries()).toEqual([]);

    hub.open('box-1', '/people');
    hub.openWhombat('dev-1', '/chat');
    hub.refresh();
    hub.holdWhombats();
    expect(open).toHaveBeenCalledWith('box-1', '/people');
    expect(openWhombat).toHaveBeenCalledWith('dev-1', '/chat');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(holdWhombats).toHaveBeenCalledTimes(1);

    window.localStorage.setItem(OWN_HOME_BOXES_KEY, JSON.stringify(writeOwnHomeBoxes([SAMPLE_OWN_HOME])));
    const hubWithHome = createLazyHomeBoxHub({ open, openWhombat });
    expect(getReadyHomeBoxHub(hubWithHome)).toBeNull();
    expect(hubWithHome.entries()).toEqual([
      {
        kind: 'homebox',
        box: SAMPLE_OWN_HOME.box,
        fingerprint: SAMPLE_OWN_HOME.fingerprint,
        name: SAMPLE_OWN_HOME.name,
        state: 'ready',
        until: null,
        reach: [{ route: 'own_link', host: SAMPLE_OWN_HOME.host, device: SAMPLE_OWN_HOME.device }],
        via: [],
      },
    ]);

    const plainHub = { ...hubWithHome };
    delete (plainHub as Partial<typeof hubWithHome>).getReady;
    delete (plainHub as Partial<typeof hubWithHome>).ensureReady;
    expect(getReadyHomeBoxHub(plainHub)).toBe(plainHub);
    await expect(ensureHomeBoxHubReady(plainHub)).resolves.toBe(plainHub);

    // An ownLink entry with neither host nor device stays unreachable, matching homeBoxEntries.
    window.localStorage.setItem(
      OWN_HOME_BOXES_KEY,
      JSON.stringify(writeOwnHomeBoxes([{ ...SAMPLE_OWN_HOME, host: null, device: null }])),
    );
    const hubWithoutHost = createLazyHomeBoxHub({ open, openWhombat });
    expect(hubWithoutHost.entries()[0]?.reach).toEqual([]);
  });

  it('triggers Home start-snapshot wipe synchronously from browserCacheWipe without loading Home chunks', async () => {
    const listener = vi.fn();
    const off = onWebHomeCacheWipe(listener);
    try {
      await wipeAllBrowserCache();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });
});

describe('Vite entries-aware codeSplitting and chunk naming', () => {
  it('shortens entriesAware tilde chunk names for tar/ustar path limits while preserving plain names', () => {
    expect(splitChunkName('shared~HomeSection~HomeWall')).toBe('shared');
    expect(splitChunkName('app~ManagedRoot~UnifiedApp')).toBe('app');
    expect(splitChunkName('contracts~ApplianceApp~AllWhombats')).toBe('contracts');
    expect(splitChunkName('home~HomeOnlyApp~HomeSection')).toBe('home');
    expect(splitChunkName('icons~ManagedRoot~HomeOnlyApp')).toBe('icons');
    expect(splitChunkName('HomeSection')).toBeNull();
    expect(splitChunkName(undefined)).toBeNull();
  });

  it('partitions Home-only code into disjoint home-screens and home-pkg groups while excluding shared bridges', () => {
    const config = codeSplitting(() => true);
    const homeScreens = config.groups.find((g) => g.name === 'home-screens');
    const homePkg = config.groups.find((g) => g.name === 'home-pkg');
    const manageHomeReach = config.groups.find((g) => g.name === 'manage-home-reach');
    const workScreens = config.groups.find((g) => g.name === 'work-screens');
    const workPkg = config.groups.find((g) => g.name === 'work-pkg');
    const bootPkg = config.groups.find((g) => g.name === 'boot-pkg');
    const appGroup = config.groups.find((g) => g.name === 'app');
    const contractsGroup = config.groups.find((g) => g.name === 'contracts');
    const iconsGroup = config.groups.find((g) => g.name === 'icons');
    expect(homeScreens?.entriesAware).toBe(true);
    expect(homeScreens?.entriesAwareMergeThreshold).toBe(0);
    expect(homeScreens?.includeDependenciesRecursively).toBe(false);
    expect(homePkg?.entriesAware).toBe(true);
    expect(homePkg?.entriesAwareMergeThreshold).toBe(0);
    expect(homePkg?.includeDependenciesRecursively).toBe(false);
    expect(manageHomeReach?.includeDependenciesRecursively).toBe(false);
    const manageHomeReachTest = manageHomeReach?.test as RegExp | undefined;
    expect(manageHomeReachTest?.test('/repo/packages/client/src/managed/manage-home-reach.ts')).toBe(true);
    expect(manageHomeReachTest?.test('/repo/apps/web/src/managed/Home.tsx')).toBe(false);
    expect(workScreens?.entriesAware).toBe(true);
    expect(workScreens?.includeDependenciesRecursively).toBe(false);
    expect(workPkg?.entriesAware).toBe(true);
    expect(workPkg?.includeDependenciesRecursively).toBe(false);
    expect(bootPkg?.entriesAware).toBeUndefined();
    expect(bootPkg?.includeDependenciesRecursively).toBe(false);
    expect(contractsGroup?.entriesAware).toBeUndefined();
    expect(contractsGroup?.includeDependenciesRecursively).toBe(false);
    expect(appGroup?.entriesAware).toBeUndefined();
    expect((appGroup?.priority ?? 0) > (homeScreens?.priority ?? 0)).toBe(true);
    expect(iconsGroup?.entriesAware).toBe(true);
    expect(iconsGroup?.includeDependenciesRecursively).toBe(false);
    const iconsTest = iconsGroup?.test as RegExp | undefined;
    expect(iconsTest?.test('/repo/node_modules/lucide-react/dist/esm/icons/arrow-right.js')).toBe(true);
    expect(iconsTest?.test('/repo/apps/web/src/App.tsx')).toBe(false);

    const testHomeScreen = homeScreens?.test as (id: string) => boolean;
    const testHomePkg = homePkg?.test as (id: string) => boolean;
    const testWorkScreen = workScreens?.test as (id: string) => boolean;
    const testBootPkg = bootPkg?.test as (id: string) => boolean;
    const testApp = appGroup?.test as (id: string) => boolean;
    const nonBootConfig = codeSplitting(() => false);
    const testDemo = nonBootConfig.groups.find((g) => g.name === 'demo')?.test as (id: string) => boolean;
    const testNonBootWorkScreen = nonBootConfig.groups.find((g) => g.name === 'work-screens')?.test as (
      id: string,
    ) => boolean;
    expect(testDemo('/repo/apps/web/src/app/fixtureWorld.ts')).toBe(true);
    expect(testDemo('/repo/packages/fixtures/src/index.ts')).toBe(true);
    expect(testDemo('/repo/packages/client/src/homeBox/fakeHome.ts')).toBe(true);
    expect(testDemo('/repo/apps/web/src/managed/ApplianceApp.tsx')).toBe(false);
    expect(testNonBootWorkScreen('/repo/apps/web/src/app/fixtureWorld.ts')).toBe(false);
    expect(testNonBootWorkScreen('/repo/apps/web/src/features/screens/wakeLock.ts')).toBe(false);
    expect(testNonBootWorkScreen('/repo/apps/web/src/features/screens/ScreensPage.tsx')).toBe(true);
    expect(testNonBootWorkScreen('/repo/apps/web/src/app/shell/AssistantSidebar.module.css')).toBe(false);
    expect(testNonBootWorkScreen('/repo/apps/web/src/app/shell/ShellLayout.module.css')).toBe(false);
    expect(testNonBootWorkScreen('/repo/apps/web/src/app/shell/AssistantSidebar.tsx')).toBe(true);
    expect(testNonBootWorkScreen('/repo/apps/web/src/app/shell/ShellLayout.tsx')).toBe(true);
    expect(testBootPkg('/repo/packages/client/src/managed/manage-home-reach.ts')).toBe(false);
    expect(testBootPkg('/repo/packages/client/src/managed/react.ts')).toBe(false);
    expect(testBootPkg('/repo/packages/client/src/managed/session-hooks.ts')).toBe(true);
    expect(testWorkScreen('/repo/apps/web/src/features/screens/ScreensPage.tsx')).toBe(false);

    expect(testHomeScreen('/repo/apps/web/src/features/homeBox/HomeSection.tsx')).toBe(true);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx')).toBe(true);
    expect(testHomeScreen('/repo/apps/web/src/features/homeDashboards/HomeDashboard.tsx')).toBe(true);
    expect(testApp('/repo/apps/web/src/features/homeBox/HomeSection.tsx')).toBe(false);

    expect(testHomePkg('/repo/packages/home-api/src/v2/index.ts')).toBe(true);
    expect(testHomePkg('/repo/packages/home-api/src/v2/calls.ts')).toBe(true);
    expect(testHomePkg('/repo/packages/client/src/homeBoxApp/own.ts')).toBe(true);
    expect(testApp('/repo/packages/home-api/src/v2/calls.ts')).toBe(false);

    // Shared passkey/switcher Home-package helpers stay out of home-pkg so threshold merges cannot pull Home into boot/Work.
    expect(testHomePkg('/repo/packages/client/src/homeBox/v2/passkey.ts')).toBe(false);
    expect(testHomePkg('/repo/packages/home-api/src/v2/app-session.ts')).toBe(false);
    expect(testHomePkg('/repo/packages/client/src/homeBoxApp/menu.ts')).toBe(false);
    expect(testHomePkg('/repo/packages/client/src/homeBoxApp/words.ts')).toBe(false);
    expect(testHomePkg('/repo/packages/client/src/homeBoxApp/api.ts')).toBe(false);
    expect(testHomePkg('/repo/packages/client/src/homeBox/health.ts')).toBe(false);

    // Workspace package barrels stay out of the non-entriesAware `app` boot chunk.
    expect(testApp('/repo/packages/client/src/managed/manageHomes.ts')).toBe(false);
    expect(testApp('/repo/apps/web/src/managed/ManagedRoot.tsx')).toBe(true);

    // Shared boot/Work bridges stay out of home-screens so they never pull Home chunks.
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/homeOnlyPath.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/ownHomesPeek.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/startCacheWipe.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/homePushPeek.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/homeHubContext.tsx')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/lazyHub.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/frameAccount.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/routes.tsx')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBoxApp/HomeMigrateSearch.ts')).toBe(false);
    expect(testHomeScreen('/repo/apps/web/src/features/homeBox/search.ts')).toBe(false);
  });
});
