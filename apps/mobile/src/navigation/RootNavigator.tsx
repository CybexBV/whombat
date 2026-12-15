/**
 * Navigation: a native stack over the tabs; the approval, DM, conversation and agent screens push full-screen
 * without the tab bar, as in the mock. On a wide window (the iPhone Duo open) the same stack shows as two pages, the
 * tabs on the left and what they opened on the right, and the tabs go down the side where the system keeps its own
 * bar (`SplitStack`, docs/app/decisions/iphone-duo.md). Along the bottom of an iPhone the bar is iOS's own (`GlassTabs`,
 * native-feel.md). The bar is Chat, Inbox, Automations and Settings on every Whombat (one-layout-android.md), with
 * Projects after Chat while software development is on (`barTabs.ts`), and the app opens on Chat at every cold start.
 *
 * Only Chat, where the app opens, is imported up front (AP-2644); every other screen's module is required the first
 * time it shows (`getComponent`, AP-932), so the navigator's first render doesn't load ~40 screens. `typeof import(…)`
 * keeps each component typed against its route.
 */

import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  DarkTheme,
  DefaultTheme,
  getStateFromPath as getStateFromPathDefault,
  type LinkingOptions,
  NavigationContainer,
  useLinkTo,
} from '@react-navigation/native';
import { leftOut } from '@whombat/client';
import { useHostsLive } from '@whombat/client/hosts/react';
import { type PushOpen, pushKindOf, pushTarget, resolvePushRef } from '@whombat/client/managed';
import { useMarkNotificationsRead, useWhombat } from '@whombat/client/react';
import type { LinkRef } from '@whombat/core';
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { Linking, Platform, View } from 'react-native';
import { ChatTab } from '../all/AllChat';
import { AllDataProvider } from '../all/data';
import { AllHops, useAllOn } from '../all/host';
import { tabIn } from '../all/model';
import { useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { leaveChecked } from '../data/leaveUnsent';
import { tabFor } from '../data/memberApp';
import { useIsOwner, useRole } from '../data/role';
import { isShareUrl } from '../data/shareInbox';
import { INBOX_TAB, knownTab, type Tab as TabName, tabWords } from '../data/shell';
import { noteRoute } from '../errors/nativeErrorNotes';
import { demoHomeDevice } from '../fixtures/homeBoxApp';
import { type HomeDevice, HomeDeviceContext } from '../homeBoxApp/device';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { HomePagesOver, homePagesOver } from '../homeBoxApp/over';
import { useI18n } from '../i18n';
import { UI_ORIGINS } from '../managed/config';
import { useBurrowSwitch, useManaged } from '../managed/context';
import { managedCopy } from '../managed/copy';
import { expoNativePush } from '../managed/usePush';
import { knownPushRefs } from '../push/knownRefs';
import { PushAskSheet } from '../push/PushAskSheet';
import { goneRefKey, NotificationShadeBridge, targetsForAppliance } from '../push/ShadeBridge';
import { initialNotificationUrl, onNotificationTap } from '../push/taps';
import { codeFor, ElsewhereBridge, pushAddress } from '../push/useElsewhere';
import { FinanceLinkBridge } from '../screens/finance/FinanceLinkBridge';
import { HostTasksBridge } from '../screens/HostTasksBridge';
import { useTheme } from '../theme/theme';
import { TabRootContext } from '../ui/headers';
import { StartHold } from '../ui/StartHold';
import { useScreenShape } from '../ui/screenShape';
import { ToastHost } from '../ui/Toast';
import { useBarTabs } from './barTabs';
import { ConnectReturnBridge } from './ConnectReturnBridge';
import { createGlassTabNavigator } from './GlassTabs';
import { homeJoinAppUrl, homeLinkOf, homeOnlyStartOf } from './homeLinks';
import { APP_ORIGINS, navigationRef, openAppUrl } from './hooks';
import { PageBoundary } from './PageBoundary';
import { useLastTab } from './panes';
import { PROJECT_SCREEN_IDS } from './projectLinks';
import {
  appScreenOfLink,
  appUrlForPath,
  burrowOfPath,
  LINKING_PREFIXES,
  LINKING_SCREENS,
  type OpenedNotification,
  type PushTap,
  parseNotificationUrl,
  parsePushTapUrl,
  pushTapFallback,
  type RootStackParamList,
  routeForLink,
  SCREEN_IDS,
  stripLinkedActionParams,
  type TabParamList,
} from './routes';
import { ScreenFocusLayout } from './ScreenFocus';
import { ShareIntentBridge } from './ShareIntentBridge';
import { createSplitStackNavigator } from './SplitStack';
import { tabBarKind } from './systemTabs';
import { TabBar } from './TabBar';
import { useNavigationPersistence } from './useNavigationPersistence';
import { ViewingProvider } from './ViewingReport';

const Stack = createSplitStackNavigator<RootStackParamList>();
/** The Projects place's pages, loaded the first time one opens as the other screens are. */
const projectPages = () =>
  require('../screens/projects/screens') as typeof import('../screens/projects/screens');
const Tab = createBottomTabNavigator<TabParamList>();
const GlassTab = createGlassTabNavigator<TabParamList>();

type LayoutNavigation = ComponentProps<typeof ScreenFocusLayout>['navigation'];

/**
 * A tab that fails to draw says so; the tab bar stays. Out of view its reads wait (`ScreenFocusLayout`).
 */
const tabLayout = ({
  children,
  navigation,
  route,
}: {
  children: ReactNode;
  navigation: LayoutNavigation;
  route: { key: string; name: string };
}) => (
  <ScreenFocusLayout kind="tab" navigation={navigation} routeKey={route.key}>
    {/* Each tab's top row has Places and Search beside its title (`TabTop`). */}
    <TabRootContext.Provider value={route.name as TabName}>
      <PageBoundary>{children}</PageBoundary>
    </TabRootContext.Provider>
  </ScreenFocusLayout>
);

/** A page that fails to draw says so, with Go back to the page under it. Under another page its reads wait. */
const pageLayout = ({
  children,
  navigation,
  route,
}: {
  children: ReactNode;
  navigation: LayoutNavigation & { canGoBack(): boolean; goBack(): void };
  route: { key: string };
}) => (
  <ScreenFocusLayout kind="page" navigation={navigation} routeKey={route.key}>
    <PageBoundary onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}>
      {children}
    </PageBoundary>
  </ScreenFocusLayout>
);

/** Every tab's screen, by name; a member's Settings are their own few pages (members-channels.md). */
function tabScreens(member: boolean): Record<TabName, ReactElement> {
  return {
    // Chat and the Inbox show every Whombat's with All Whombats on, the open Whombat's own otherwise.
    ChatRoom: <Tab.Screen key="ChatRoom" name="ChatRoom" component={ChatTab} />,
    Projects: (
      <Tab.Screen
        key="Projects"
        name="Projects"
        getComponent={() =>
          (
            require('../screens/projects/ProjectsScreen') as typeof import('../screens/projects/ProjectsScreen')
          ).ProjectsScreen
        }
      />
    ),
    NeedsYou: (
      <Tab.Screen
        key="NeedsYou"
        name="NeedsYou"
        getComponent={() => (require('../all/AllInbox') as typeof import('../all/AllInbox')).InboxTab}
      />
    ),
    Automations: (
      <Tab.Screen
        key="Automations"
        name="Automations"
        getComponent={() =>
          (require('../all/AllAutomations') as typeof import('../all/AllAutomations')).AutomationsTab
        }
      />
    ),
    Settings: member ? (
      <Tab.Screen
        key="Settings"
        name="Settings"
        getComponent={() =>
          (require('../settings/MemberSettingsScreen') as typeof import('../settings/MemberSettingsScreen'))
            .MemberSettingsScreen
        }
      />
    ) : (
      <Tab.Screen
        key="Settings"
        name="Settings"
        getComponent={() =>
          (require('../settings/SettingsScreen') as typeof import('../settings/SettingsScreen'))
            .SettingsScreen
        }
      />
    ),
  };
}

/**
 * Holds the burrow's `hosts` topic while the tabs show (Whombat ONE-DW30): an alert, a server asking to be added or the
 * service starting over read Needs you, Servers and Connections again. Those frames, `home.changed`, `widget.updated` and a task
 * chat's messages reach the cache through the shared appliers.
 */
function AssistantLive() {
  const { currentBootstrap } = useBurrowBase();
  useHostsLive(currentBootstrap().burrow.id);
  return null;
}

function Tabs() {
  const theme = useTheme();
  // A member has Chat and Settings only (members-channels.md).
  const { role } = useRole();
  const screens = tabScreens(role === 'member');
  // All Whombats keeps Chat and the Inbox, the two lists every Whombat has; the others are one Whombat's. Projects
  // shows while the Whombat has software development on.
  const all = useAllOn();
  const tabs = useBarTabs();
  const lastTab = useLastTab();
  // Drawn anew when the window goes from one page to two or back, or to the other bar: on the tab it showed.
  const initialRouteName = tabIn(all, tabs, tabFor(role, knownTab(lastTab)));
  // On an iPhone the tabs are iOS's own tab bar (native-feel.md); down the side and on Android, ours.
  const system = tabBarKind(useScreenShape().tabs, Platform.OS) === 'system';
  return (
    <>
      {role === 'owner' ? <AssistantLive /> : null}
      {system ? (
        <GlassTab.Navigator
          key={all ? 'system-all' : 'system'}
          initialRouteName={initialRouteName}
          screenLayout={tabLayout}
        >
          {tabs.map((name) => screens[name])}
        </GlassTab.Navigator>
      ) : (
        <Tab.Navigator
          key={all ? 'ours-all' : 'ours'}
          initialRouteName={initialRouteName}
          tabBar={(props) => <TabBar {...props} />}
          screenLayout={tabLayout}
          // A tab out of view doesn't re-render: it catches up when it shows again.
          screenOptions={{
            headerShown: false,
            sceneStyle: { backgroundColor: theme.colors.bg },
            freezeOnBlur: true,
          }}
        >
          {tabs.map((name) => screens[name])}
        </Tab.Navigator>
      )}
    </>
  );
}

/**
 * Deep links, plus tapped notifications: `whombat://open?path=…&notification=…` (Android's native
 * notifications, iOS taps via expo-notifications) opens the screen for the push's path and reports the
 * inbox row so it is marked read. A managed Whombat's content-free push (`whombat://push?kind=…&ref=…`, AP-29)
 * opens nothing here; the managed root resolves it through the session (`usePushTaps`). A screen a link opens has
 * the tabs beneath it (`initialRouteName`, MN-01): back goes to the inbox, not out of the app.
 */
function useLinking(
  onOpened: (opened: OpenedNotification) => void,
  /** A Whombat Home's links open by the managed root, never in this Whombat's pages (a Home box opens on its own). */
  homeOutside: boolean,
): LinkingOptions<RootStackParamList> {
  const opened = useRef(onOpened);
  opened.current = onOpened;
  const outside = useRef(homeOutside);
  outside.current = homeOutside;
  return useMemo(() => {
    const resolve = (url: string | null): string | null => {
      // The iPhone's share extension opening the app: the share screen opens on its own (ShareIntentBridge).
      if (isShareUrl(url)) return null;
      // The managed root reads the same links (`appUrl`, the hosted app's own origins), so none opens twice.
      if (url && outside.current && homeLinkOf(url, UI_ORIGINS)) return null;
      // A managed push opens nothing here: `usePushTaps` asks the Whombat what it is about and opens that, so the
      // person goes straight to the chat or item instead of seeing the inbox first.
      if (parsePushTapUrl(url)) return null;
      const notification = parseNotificationUrl(url);
      // An owner's invite keeps its part after `#` as `?invite=`: the navigator reads no fragment.
      if (!notification) return url ? homeJoinAppUrl(url) : url;
      opened.current(notification);
      return notification.url;
    };
    return {
      prefixes: LINKING_PREFIXES,
      config: {
        initialRouteName: 'Tabs',
        screens: LINKING_SCREENS as unknown as NonNullable<
          LinkingOptions<RootStackParamList>['config']
        >['screens'],
      },
      // A URL may only ever open a screen, never act on it: strip params like `decide` that would make
      // a screen do something (approve, decline, …) the instant it opens, without a tap.
      getStateFromPath: (path, options) => stripLinkedActionParams(getStateFromPathDefault(path, options)),
      async getInitialURL() {
        return resolve((await Linking.getInitialURL()) ?? (await initialNotificationUrl()));
      },
      subscribe(listener) {
        const forward = (url: string) => {
          const next = resolve(url);
          if (!next) return;
          // What the link opens shows: a Home box's pages over this Whombat close.
          homePagesOver.close();
          listener(next);
        };
        const sub = Linking.addEventListener('url', ({ url }) => forward(url));
        const offTaps = onNotificationTap(forward);
        return () => {
          sub.remove();
          offTaps();
        };
      },
    };
  }, []);
}

/** The tab under the stack, named for the “‹ …” of a screen a push opens over it (Chat before the tabs are drawn). */
function shownTabWord(locale: string | null | undefined): string {
  const tabs = navigationRef.isReady() ? navigationRef.getRootState()?.routes[0] : undefined;
  const state = tabs?.state as { index?: number; routes: { name: string }[] } | undefined;
  return tabWords(locale ?? undefined)[knownTab(state?.routes[state.index ?? 0]?.name)];
}

/**
 * A managed push names only a kind and an opaque ref: once the app is open, the appliance resolves the ref
 * (`push.resolve`, CT-49) and its link opens; `not_found` (gone, or no longer visible) opens the inbox with a quiet
 * note. Only an appliance without `push.resolve` falls back to the kind: the newest unread inbox row of that kind
 * (an approval push opens the approval waiting for the person), This Whombat for news about the appliance itself.
 */
function usePushTaps(navRef: typeof navigationRef) {
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  // The sidebar as it is when a tap comes: reading it doesn't draw the navigator again for every message.
  const { slug, currentBootstrap } = useBurrowBase();
  const { client } = useWhombat();
  const managed = useManaged();
  // A member has no Inbox: what a push of theirs can't open, Chat shows (members-channels.md).
  const owner = useIsOwner();
  const homeTab: TabName = owner ? INBOX_TAB : 'ChatRoom';
  const byKind = useCallback(
    async (tap: PushTap, alive: () => boolean) => {
      if (!owner) {
        navRef.navigate('Tabs', { screen: homeTab });
        return;
      }
      const inbox = await client.notifications.inbox({ params: { burrow: slug }, query: { filter: 'all' } });
      if (!alive()) return;
      const items = inbox.sections.flatMap((section) => section.items);
      const target = pushTarget(pushKindOf(tap.kind), slug, items);
      for (let i = 0; i < 50 && alive() && !navRef.isReady(); i++)
        await new Promise((ok) => setTimeout(ok, 100));
      if (!alive() || !navRef.isReady()) return;
      if (target.to === 'appliance') {
        navRef.navigate('Whombat');
        return;
      }
      if (target.to === 'inbox') {
        navRef.navigate('Tabs', { screen: INBOX_TAB });
        return;
      }
      const route = routeForLink(
        target.item.link as LinkRef,
        currentBootstrap().sidebar,
        shownTabWord(rawLocale),
        {
          deployments: true,
        },
      );
      if (route) (navRef.navigate as (name: string, params?: object) => void)(route.name, route.params);
      void client.notifications
        .markRead({ params: { burrow: slug }, body: { ids: [target.item.id] } })
        .catch(() => {});
    },
    [client, slug, currentBootstrap, navRef, rawLocale, owner, homeTab],
  );
  const session = managed?.session;
  const showNote = managed?.showNote;
  const boxId = managed?.applianceId ?? null;
  const resolve = useCallback(
    async (tap: PushTap, alive: () => boolean) => {
      if (!session) return byKind(tap, alive);
      // Already looked up (the shade check does it for what is on screen): open it without asking the Whombat again.
      // A push that was gone on one Whombat says nothing about another's with the same ref.
      const known = targetsForAppliance(knownPushRefs, boxId).get(tap.ref);
      const open: PushOpen =
        known === 'gone'
          ? { to: 'inbox', missing: true }
          : known
            ? { to: 'link', ...known }
            : await resolvePushRef(session, tap.ref);
      if (!alive()) return;
      if (open.to === 'by_kind') return byKind(tap, alive);
      if (open.to === 'link') knownPushRefs.set(tap.ref, { burrow: open.burrow, link: open.link });
      else if (open.missing && boxId) knownPushRefs.set(goneRefKey(boxId, tap.ref), 'gone');
      for (let i = 0; i < 50 && alive() && !navRef.isReady(); i++)
        await new Promise((ok) => setTimeout(ok, 100));
      if (!alive() || !navRef.isReady()) return;
      // This app shows one burrow; a link of another opens the inbox (Connections).
      const route =
        open.to === 'link' && open.burrow === slug
          ? routeForLink(open.link, currentBootstrap().sidebar, shownTabWord(rawLocale), {
              deployments: true,
            })
          : null;
      if (route) {
        (navRef.navigate as (name: string, params?: object) => void)(route.name, route.params);
        return;
      }
      // A page of the app as an external link (`/reports/…` by its path, `/needs-you?item=…`, `/things/…`, `/chats/…` on
      // the web app, AP-1376): its screen here, the item itself where it names one (NYL-09).
      if (open.to === 'link' && open.burrow === slug) {
        const screen = appScreenOfLink(open.link, APP_ORIGINS);
        if (screen && openAppUrl(screen)) return;
      }
      // No screen of its own: a push about the Whombat itself This Whombat (the desk screen asking to unlock,
      // desk-display-android.md AP-3055), the rest the inbox, Needs you.
      const fallback = pushTapFallback(tap.kind);
      if (fallback === 'whombat' && owner) {
        navRef.navigate('Whombat');
        return;
      }
      navRef.navigate('Tabs', { screen: homeTab });
      // Control's own alerts (Whombat Link's offline warning) are generic and have no item on the Whombat to miss.
      if (open.to === 'inbox' && open.missing && tap.kind !== 'generic')
        showNote?.(managedCopyHere.push.notFound);
    },
    [
      session,
      showNote,
      boxId,
      byKind,
      slug,
      currentBootstrap,
      navRef,
      managedCopyHere.push.notFound,
      rawLocale,
      owner,
      homeTab,
    ],
  );
  // A push another of the person's Whombats sent opens that Whombat, and the tap waits for it there. One whose
  // Whombat isn't in the list (or a push without a code) opens here, as before.
  const whombats = managed?.whombats;
  const current = managed?.applianceId;
  const taps = managed?.taps;
  const elsewhere = useCallback(
    async (tap: PushTap, alive: () => boolean): Promise<boolean> => {
      if (!tap.from || !whombats || !current || !taps) return false;
      // A tap that started the app can come before notifications registered: the address is the phone's token.
      const address = pushAddress.get() ?? (await expoNativePush.token().catch(() => null));
      const here = codeFor(address, current);
      if (!here || tap.from === here) return false;
      const list = await whombats.list().catch(() => []);
      // This navigator went meanwhile (another Whombat opened): the tap is the next one's, not to be opened here.
      if (!alive()) return true;
      const other = list.find((a) => a.device !== current && codeFor(address, a.device) === tap.from);
      if (!other) return false;
      // Messages this Whombat hasn't sent yet are asked about first; staying here drops the tap.
      leaveChecked(() => {
        taps.hold(tap);
        whombats.open(other);
      });
      return true;
    },
    [whombats, current, taps],
  );
  // Taps from the managed root: one that opened the app (before this appliance's session was up), then each new one.
  // A tap still being looked up when this navigator goes (another Whombat, another burrow) opens nothing here.
  useEffect(() => {
    if (!taps) return;
    let alive = true;
    const still = () => alive;
    const open = async (tap: PushTap) => {
      if (!(await elsewhere(tap, still)) && alive) await resolve(tap, still);
    };
    const pending = taps.take();
    if (pending) void open(pending).catch(() => {});
    const off = taps.subscribe((tap) => {
      // What the tap opens shows: a Home box's pages over this Whombat close.
      homePagesOver.close();
      void open(tap).catch(() => {});
    });
    return () => {
      alive = false;
      off();
    };
  }, [taps, resolve, elsewhere]);
}

/**
 * Paths from links into the app (taken out by the managed root): links that named this appliance (MR-45:
 * `/appliances/<device>/<path>`) and burrow pages of the hosted UI, in either form (AP-366). Opened the way a
 * notification's path is (`appUrlForPath` → the linking config). A path that names another burrow of this person
 * (the old `/<burrow>/…`, or `?burrow=`) opens that burrow first; one of a burrow they aren't in opens the inbox.
 */
function AppLinks() {
  const managed = useManaged();
  const { slug } = useBurrowBase();
  const switchBurrow = useBurrowSwitch();
  const linkTo = useLinkTo();
  const links = managed?.links;
  useEffect(() => {
    if (!links) return;
    const open = (path: string) => {
      // A Whombat Home's page or invite opens on its own, over this Whombat; anything else shows in it.
      const home = homeLinkOf(`whombat://${path.replace(/^\/+/, '')}`, []);
      if (home && homePagesOver.open(homeOnlyStartOf(home.home))) return;
      homePagesOver.close();
      const other = burrowOfPath(path);
      if (other && other !== slug) {
        // The next navigator (the other burrow's) takes the path; this one goes with the switch.
        if (switchBurrow?.(other)) return links.hold(path);
        return linkTo('/inbox');
      }
      const url = appUrlForPath(path);
      linkTo(url.replace(/^whombat:\/\//, '/'));
    };
    const pending = links.take();
    if (pending) open(pending);
    return links.subscribe(open);
  }, [links, linkTo, slug, switchBurrow]);
  return null;
}

/**
 * `persistScope`: the storage scope (`server:<url>`, `managed:<org>/<Whombat>`) the navigation state is kept under across
 * a killed process (MN-01); null keeps nothing (the demo world).
 */
/**
 * The phone's part of Whombat Home: its own key and list in the secure store on a real phone; in the demo world the
 * made-up Home box the demo's Whombat links.
 */
function useHomeDeviceHere(): HomeDevice | null {
  const managed = useManaged();
  const { mode, clock } = useBurrowBase();
  const name = useBurrowName();
  if (managed)
    return (require('../homeBoxApp/native') as typeof import('../homeBoxApp/native')).nativeHomeDevice();
  return mode === 'fixtures' ? demoHomeDevice(name ?? undefined, clock) : null;
}

export function RootNavigator({ persistScope = null }: { persistScope?: string | null }) {
  const theme = useTheme();
  // Not the bootstrap: every new message changes it, and this draws the whole navigator.
  const { slug } = useBurrowBase();
  const { client } = useWhombat();
  const managed = useManaged();
  const owner = useIsOwner();
  const homeDevice = useHomeDeviceHere();
  const markRead = useMarkNotificationsRead(slug);
  const navRef = navigationRef;
  usePushTaps(navRef);
  const linking = useLinking(({ burrow, notificationId }) => {
    if (!notificationId || !owner) return;
    if (!burrow || burrow === slug) markRead.mutate({ ids: [notificationId] });
    else
      void client.notifications
        .markRead({ params: { burrow }, body: { ids: [notificationId] } })
        .catch(() => {});
  }, managed !== null);
  const navTheme = useMemo(() => {
    const base = theme.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: theme.dark,
      colors: {
        ...base.colors,
        primary: theme.colors.brand,
        background: theme.colors.bg,
        card: theme.colors.bg,
        text: theme.colors.ink,
        border: theme.colors.line,
        notification: theme.colors.btn,
      },
    };
  }, [theme]);
  const persistence = useNavigationPersistence(persistScope, !!managed);
  const saveState = persistence.onStateChange;
  // A security view the app couldn't read is its screen's (AP-701): leaving that screen clears the notice.
  const focused = useRef<string | undefined>(undefined);
  const onStateChange = useCallback(() => {
    saveState();
    const route = navigationRef.getCurrentRoute();
    noteRoute(route?.name);
    const key = route?.key;
    if (key === focused.current) return;
    focused.current = key;
    leftOut.clearStrict();
  }, [saveState]);
  const restored = persistence.onReady;
  const onReady = useCallback(() => {
    restored();
    noteRoute(navigationRef.getCurrentRoute()?.name);
  }, [restored]);
  // The saved place loads first (at most a second), so the first screen is the right one; then the container asks
  // whether a link opened the app. Both wait with the launch screen up (AP-2643).
  const waiting = (
    <StartHold>
      <View style={{ flex: 1, backgroundColor: theme.colors.bg }} />
    </StartHold>
  );
  if (!persistence.ready) return waiting;
  const container = (
    <NavigationContainer
      ref={navRef}
      theme={navTheme}
      linking={linking}
      fallback={waiting}
      initialState={persistence.initialState}
      onReady={onReady}
      onStateChange={onStateChange}
    >
      <AppLinks />
      {/* A tap on another Whombat's row in All Whombats, going where it was meant to once that Whombat opened. */}
      <AllHops />
      {/* The one question about notifications, where the phone must ask before Whombat notifies. */}
      <PushAskSheet />
      {/* Everyone's: the notifications in the shade clear as they are read, and the other Whombats' counts stay true. */}
      <NotificationShadeBridge />
      <ElsewhereBridge />
      {/* The owner's: a member has no connections, shares into Chat, Inbox, servers or Chat of their own. */}
      {owner ? (
        <>
          {/* A sign-in started on this phone, back from the provider (phone-connect.md PC-05). */}
          <ConnectReturnBridge />
          <ShareIntentBridge />
          <HostTasksBridge />
          <FinanceLinkBridge />
        </>
      ) : null}
      <AllDataProvider>
        <Stack.Navigator
          screenLayout={pageLayout}
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: theme.colors.bg },
            animation: 'slide_from_right',
            // Screens under the top one don't re-render for every message, typing or presence event (AP-904); their
            // effects stay, and they catch up when they show again (nothing here needs to render while covered).
            freezeOnBlur: true,
          }}
        >
          <Stack.Screen name="Tabs" component={Tabs} />
          <Stack.Screen
            name="Approval"
            getId={SCREEN_IDS.Approval}
            getComponent={() =>
              (require('../screens/ApprovalScreen') as typeof import('../screens/ApprovalScreen'))
                .ApprovalScreen
            }
          />
          <Stack.Screen
            name="Conversation"
            getId={SCREEN_IDS.Conversation}
            getComponent={() =>
              (require('../screens/ConversationScreen') as typeof import('../screens/ConversationScreen'))
                .ConversationScreen
            }
          />
          <Stack.Screen
            name="Run"
            getComponent={() =>
              (require('../screens/RunScreen') as typeof import('../screens/RunScreen')).RunScreen
            }
          />
          <Stack.Screen
            name="Memory"
            getComponent={() =>
              (require('../screens/MemoryScreen') as typeof import('../screens/MemoryScreen')).MemoryScreen
            }
          />
          <Stack.Screen
            name="Automation"
            getComponent={() =>
              (require('../screens/AutomationScreen') as typeof import('../screens/AutomationScreen'))
                .AutomationScreen
            }
          />
          <Stack.Screen
            name="AutomationRun"
            getComponent={() =>
              (require('../screens/AutomationRunScreen') as typeof import('../screens/AutomationRunScreen'))
                .AutomationRunScreen
            }
          />
          <Stack.Screen
            name="Skills"
            getComponent={() =>
              (require('../screens/SkillsScreen') as typeof import('../screens/SkillsScreen')).SkillsScreen
            }
          />
          <Stack.Screen
            name="Skill"
            getComponent={() =>
              (require('../screens/SkillScreen') as typeof import('../screens/SkillScreen')).SkillScreen
            }
          />
          <Stack.Screen
            name="Vault"
            getComponent={() =>
              (require('../screens/VaultScreen') as typeof import('../screens/VaultScreen')).VaultScreen
            }
          />
          <Stack.Screen
            name="VaultEntry"
            getComponent={() =>
              (require('../screens/VaultEntryScreen') as typeof import('../screens/VaultEntryScreen'))
                .VaultEntryScreen
            }
          />
          <Stack.Screen
            name="Connections"
            getComponent={() =>
              (require('../screens/ConnectionsScreen') as typeof import('../screens/ConnectionsScreen'))
                .ConnectionsScreen
            }
          />
          <Stack.Screen
            name="AddConnection"
            getComponent={() =>
              (require('../screens/AddConnectionScreen') as typeof import('../screens/AddConnectionScreen'))
                .AddConnectionScreen
            }
          />
          <Stack.Screen
            name="Connection"
            getComponent={() =>
              (require('../screens/ConnectionScreen') as typeof import('../screens/ConnectionScreen'))
                .ConnectionScreen
            }
          />
          {/* Connecting from the phone (phone-connect.md PC-01…PC-11, AP-2900…): Connect {Name} and a builtin's screen. */}
          <Stack.Screen
            name="Connect"
            getComponent={() =>
              (require('../screens/ConnectScreen') as typeof import('../screens/ConnectScreen')).ConnectScreen
            }
          />
          <Stack.Screen
            name="ConnectAccount"
            getComponent={() =>
              (require('../screens/ConnectAccountScreen') as typeof import('../screens/ConnectAccountScreen'))
                .ConnectAccountScreen
            }
          />
          {/* Files (files-space.md FS-07, AP-772…): the conversations with files, and one conversation's Files. */}
          <Stack.Screen
            name="Files"
            getComponent={() =>
              (require('../screens/FilesScreen') as typeof import('../screens/FilesScreen')).FilesScreen
            }
          />
          <Stack.Screen
            name="ConversationFiles"
            getComponent={() =>
              (
                require('../screens/ConversationFilesScreen') as typeof import('../screens/ConversationFilesScreen')
              ).ConversationFilesScreen
            }
          />
          {/* Files → Finance: the owner's Finance archive by business, year and folder, a level per screen. */}
          <Stack.Screen
            name="FinanceFiles"
            getComponent={() =>
              (require('../screens/FinanceFilesScreen') as typeof import('../screens/FinanceFilesScreen'))
                .FinanceFilesScreen
            }
          />
          {/* Whombat Home's section (home.md): its place, a room and a device of the Home box, a Home box's automation and switch-over, and owners' Bring in and Set up Compare. */}
          <Stack.Screen
            name="Home"
            getComponent={() =>
              (require('../screens/homeBox/HomeScreen') as typeof import('../screens/homeBox/HomeScreen'))
                .HomeScreen
            }
          />
          <Stack.Screen
            name="HomeRoom"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeRoomScreen
            }
          />
          <Stack.Screen
            name="HomeDevice"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeDeviceScreen
            }
          />
          <Stack.Screen
            name="HomeRule"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeRuleScreen
            }
          />
          <Stack.Screen
            name="HomeRuleEdit"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeRuleEditScreen
            }
          />
          <Stack.Screen
            name="HomeSceneEdit"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeSceneEditScreen
            }
          />
          <Stack.Screen
            name="HomeSwitchOver"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens'))
                .HomeSwitchOverScreen
            }
          />
          <Stack.Screen
            name="HomeBringIn"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeBringInScreen
            }
          />
          <Stack.Screen
            name="HomeMapping"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeMappingScreen
            }
          />
          {/* A Whombat Home box of the person's (home.md): its Home pages, settings and People, and adding one. */}
          <Stack.Screen
            name="HomeBox"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeBoxScreen
            }
          />
          <Stack.Screen
            name="HomeBoxSettings"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens'))
                .HomeBoxSettingsScreen
            }
          />
          <Stack.Screen
            name="HomeBoxPeople"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeBoxPeopleScreen
            }
          />
          <Stack.Screen
            name="HomeBoxHandover"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens'))
                .HomeBoxHandoverScreen
            }
          />
          <Stack.Screen
            name="HomeBoxAssistance"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens'))
                .HomeBoxAssistanceScreen
            }
          />
          <Stack.Screen
            name="HomeBoxMigrate"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens'))
                .HomeBoxMigrateScreen
            }
          />
          {/* A Home box's dashboards (Home API 2.14): Manage, one dashboard, its editor and Bring in. */}
          <Stack.Screen
            name="HomeBoxDashboards"
            getComponent={() =>
              (require('../homeBoxApp/dashboardScreens') as typeof import('../homeBoxApp/dashboardScreens'))
                .HomeBoxDashboardsScreen
            }
          />
          <Stack.Screen
            name="HomeBoxDashboard"
            getComponent={() =>
              (require('../homeBoxApp/dashboardScreens') as typeof import('../homeBoxApp/dashboardScreens'))
                .HomeBoxDashboardScreen
            }
          />
          <Stack.Screen
            name="HomeBoxDashboardEdit"
            getComponent={() =>
              (require('../homeBoxApp/dashboardScreens') as typeof import('../homeBoxApp/dashboardScreens'))
                .HomeBoxDashboardEditScreen
            }
          />
          <Stack.Screen
            name="HomeBoxDashboardBringIn"
            getComponent={() =>
              (require('../homeBoxApp/dashboardScreens') as typeof import('../homeBoxApp/dashboardScreens'))
                .HomeBoxDashboardBringInScreen
            }
          />
          <Stack.Screen
            name="HomeBoxAdd"
            getComponent={() =>
              (require('../homeBoxApp/screens') as typeof import('../homeBoxApp/screens')).HomeBoxAddScreen
            }
          />
          {/* Finance on the phone: the owner's money, *Snap receipt* and To do's questions, one at a time. */}
          <Stack.Screen
            name="Finance"
            getComponent={() =>
              (
                require('../screens/finance/FinanceScreen') as typeof import('../screens/finance/FinanceScreen')
              ).FinanceScreen
            }
          />
          <Stack.Screen
            name="FinanceQuestions"
            getComponent={() =>
              (
                require('../screens/finance/FinanceQuestionsScreen') as typeof import('../screens/finance/FinanceQuestionsScreen')
              ).FinanceQuestionsScreen
            }
          />
          {/* Servers and Connections as places (servers-connections-places.md): one list screen for both. */}
          <Stack.Screen
            name="ServersPlace"
            getComponent={() =>
              (require('../screens/PlaceScreen') as typeof import('../screens/PlaceScreen')).PlaceScreen
            }
          />
          <Stack.Screen
            name="ConnectionsPlace"
            getComponent={() =>
              (require('../screens/PlaceScreen') as typeof import('../screens/PlaceScreen')).PlaceScreen
            }
          />
          <Stack.Screen
            name="Internet"
            getComponent={() =>
              (require('../screens/ExposureScreen') as typeof import('../screens/ExposureScreen'))
                .ExposureScreen
            }
          />
          {/* Search: chats, things, settings and places (phone-shell-final.md). */}
          <Stack.Screen
            name="Search"
            getComponent={() =>
              (require('../screens/SearchScreen') as typeof import('../screens/SearchScreen')).SearchScreen
            }
          />
          <Stack.Screen
            name="Plan"
            getComponent={() =>
              (require('../screens/PlanScreen') as typeof import('../screens/PlanScreen')).PlanScreen
            }
          />
          <Stack.Screen
            name="Plans"
            getComponent={() =>
              (require('../screens/PlansScreen') as typeof import('../screens/PlansScreen')).PlansScreen
            }
          />
          {/* What is live where and every recorded deploy (MQ-07; work-removal-android.md AP-858). */}
          <Stack.Screen
            name="Deploys"
            getComponent={() =>
              (require('../screens/DeploysScreen') as typeof import('../screens/DeploysScreen')).DeploysScreen
            }
          />
          <Stack.Screen
            name="Thread"
            getId={SCREEN_IDS.Thread}
            getComponent={() =>
              (require('../screens/ThreadScreen') as typeof import('../screens/ThreadScreen')).ThreadScreen
            }
          />
          <Stack.Screen
            name="Pins"
            getComponent={() =>
              (require('../screens/PinsScreen') as typeof import('../screens/PinsScreen')).PinsScreen
            }
          />
          <Stack.Screen
            name="Share"
            getComponent={() =>
              (require('../screens/ShareScreen') as typeof import('../screens/ShareScreen')).ShareScreen
            }
          />
          {/* The Overview's old address: How it's doing. */}
          {managed ? (
            <Stack.Screen
              name="Whombat"
              getComponent={() =>
                (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                  .SettingsStatusScreen
              }
            />
          ) : null}
          {/* Backups: a Whombat's, or the demo box's in the demo world (backup-options-android.md AP-6864). */}
          <Stack.Screen
            name="WhombatBackups"
            getComponent={() =>
              (require('../managed/WhombatBackupsScreen') as typeof import('../managed/WhombatBackupsScreen'))
                .WhombatBackupsScreen
            }
          />
          <Stack.Screen
            name="BackupOptions"
            getComponent={() =>
              (require('../managed/BackupOptionsScreen') as typeof import('../managed/BackupOptionsScreen'))
                .BackupOptionsScreen
            }
          />
          <Stack.Screen
            name="BackupDetail"
            getComponent={() =>
              (require('../managed/BackupDetailScreen') as typeof import('../managed/BackupDetailScreen'))
                .BackupDetailScreen
            }
          />
          <Stack.Screen
            name="BackupBringBack"
            getComponent={() =>
              (
                require('../managed/BackupBringBackScreen') as typeof import('../managed/BackupBringBackScreen')
              ).BackupBringBackScreen
            }
          />
          {managed ? (
            <Stack.Screen
              name="Devices"
              getComponent={() =>
                (require('../managed/DevicesScreen') as typeof import('../managed/DevicesScreen'))
                  .DevicesScreen
              }
            />
          ) : null}
          {managed ? (
            <Stack.Screen
              name="ShareLink"
              getComponent={() =>
                (require('../screens/ShareLinkScreen') as typeof import('../screens/ShareLinkScreen'))
                  .ShareLinkScreen
              }
            />
          ) : null}
          {managed ? (
            <Stack.Screen
              name="SharedLinks"
              getComponent={() =>
                (require('../settings/SharedLinksScreen') as typeof import('../settings/SharedLinksScreen'))
                  .SharedLinksScreen
              }
            />
          ) : null}
          {/* Reports to the Whombat Team (team-reports.md): the list, a new one and one report, where its push leads. */}
          <Stack.Screen
            name="TeamReports"
            getComponent={() =>
              (require('../screens/TeamReportsScreen') as typeof import('../screens/TeamReportsScreen'))
                .TeamReportsScreen
            }
          />
          <Stack.Screen
            name="TeamReportNew"
            getComponent={() =>
              (require('../screens/TeamReportNewScreen') as typeof import('../screens/TeamReportNewScreen'))
                .TeamReportNewScreen
            }
          />
          <Stack.Screen
            name="TeamReport"
            getId={SCREEN_IDS.TeamReport}
            getComponent={() =>
              (require('../screens/TeamReportScreen') as typeof import('../screens/TeamReportScreen'))
                .TeamReportScreen
            }
          />
          {managed ? (
            <Stack.Screen
              name="WhombatAbout"
              getComponent={() =>
                (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                  .WhombatAboutAlias
              }
            />
          ) : null}
          {managed ? (
            <Stack.Screen
              name="WhombatHardware"
              getComponent={() =>
                (
                  require('../managed/WhombatHardwareScreen') as typeof import('../managed/WhombatHardwareScreen')
                ).WhombatHardwareScreen
              }
            />
          ) : null}
          {managed ? (
            <Stack.Screen
              name="WhombatRemoteHelp"
              getComponent={() =>
                (
                  require('../managed/WhombatRemoteHelpScreen') as typeof import('../managed/WhombatRemoteHelpScreen')
                ).WhombatRemoteHelpScreen
              }
            />
          ) : null}
          {managed ? (
            <Stack.Screen
              name="BackupFile"
              getComponent={() =>
                (require('../managed/BackupFileScreen') as typeof import('../managed/BackupFileScreen'))
                  .BackupFileScreen
              }
            />
          ) : null}
          {/* Stream C (android-work): the agent's settings, a pull request and its files (AP-712, AP-713). */}
          <Stack.Screen
            name="SettingsAgent"
            getComponent={() =>
              (require('../screens/AgentSettingsScreen') as typeof import('../screens/AgentSettingsScreen'))
                .AgentSettingsScreen
            }
          />
          <Stack.Screen
            name="PullRequest"
            getComponent={() =>
              (require('../screens/PullRequestScreen') as typeof import('../screens/PullRequestScreen'))
                .PullRequestScreen
            }
          />
          <Stack.Screen
            name="PullRequestFile"
            getComponent={() =>
              (
                require('../screens/PullRequestFileScreen') as typeof import('../screens/PullRequestFileScreen')
              ).PullRequestFileScreen
            }
          />
          {/* Parity screens (mobile-parity.md MQ-01…MQ-06), and a canvas read-only (MQ-05). */}
          <Stack.Screen
            name="Spend"
            getComponent={() =>
              (require('../screens/SpendScreen') as typeof import('../screens/SpendScreen')).SpendScreen
            }
          />
          <Stack.Screen
            name="AuditLog"
            getComponent={() =>
              (require('../screens/AuditLogScreen') as typeof import('../screens/AuditLogScreen'))
                .AuditLogScreen
            }
          />
          {/* The Settings tab's pages (settings-tab-android.md AP-2625). */}
          <Stack.Screen
            name="SettingsProfile"
            getComponent={() =>
              (require('../settings/SettingsPages') as typeof import('../settings/SettingsPages'))
                .SettingsProfileScreen
            }
          />
          {/* Settings → You → Prompts and a prompt being kept or changed (prompts-phone.md). */}
          <Stack.Screen
            name="SettingsPrompts"
            getComponent={() =>
              (require('../settings/PromptsScreen') as typeof import('../settings/PromptsScreen'))
                .PromptsScreen
            }
          />
          <Stack.Screen
            name="PromptEdit"
            getComponent={() =>
              (require('../settings/PromptEditScreen') as typeof import('../settings/PromptEditScreen'))
                .PromptEditScreen
            }
          />
          <Stack.Screen
            name="SettingsNotifications"
            getComponent={() =>
              (require('../settings/SettingsPages') as typeof import('../settings/SettingsPages'))
                .SettingsNotificationsScreen
            }
          />
          <Stack.Screen
            name="SettingsLook"
            getComponent={() =>
              (require('../settings/SettingsPages') as typeof import('../settings/SettingsPages'))
                .SettingsLookScreen
            }
          />
          {/* Settings → People, the owner's and admins': invitations and members (members-channels.md). */}
          <Stack.Screen
            name="SettingsPeople"
            getComponent={() =>
              (require('../settings/PeopleScreen') as typeof import('../settings/PeopleScreen')).PeopleScreen
            }
          />
          <Stack.Screen
            name="Account"
            getComponent={() =>
              (require('../managed/AccountScreen') as typeof import('../managed/AccountScreen')).AccountScreen
            }
          />
          <Stack.Screen
            name="SettingsSecurity"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsSecurityScreen
            }
          />
          <Stack.Screen
            name="SettingsAi"
            getComponent={() =>
              (require('../settings/AssistantPages') as typeof import('../settings/AssistantPages'))
                .SettingsAiScreen
            }
          />
          <Stack.Screen
            name="SettingsFinance"
            getComponent={() =>
              (require('../settings/OwnerPages') as typeof import('../settings/OwnerPages'))
                .SettingsFinanceScreen
            }
          />
          <Stack.Screen
            name="SettingsSoftware"
            getComponent={() =>
              (require('../settings/OwnerPages') as typeof import('../settings/OwnerPages'))
                .SettingsSoftwareScreen
            }
          />
          <Stack.Screen
            name="SettingsMay"
            getComponent={() =>
              (require('../settings/AssistantPages') as typeof import('../settings/AssistantPages'))
                .SettingsMayScreen
            }
          />
          <Stack.Screen
            name="SettingsSkills"
            getComponent={() =>
              (require('../settings/SettingsPages') as typeof import('../settings/SettingsPages'))
                .SettingsSkillsScreen
            }
          />
          {/* This Whombat's pages; its older address opens How it's doing. */}
          <Stack.Screen
            name="SettingsStatus"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsStatusScreen
            }
          />
          <Stack.Screen
            name="SettingsWhombat"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsStatusScreen
            }
          />
          <Stack.Screen
            name="SettingsNetwork"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsNetworkScreen
            }
          />
          <Stack.Screen
            name="SettingsUpdates"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsUpdatesScreen
            }
          />
          <Stack.Screen
            name="SettingsHardware"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsHardwareScreen
            }
          />
          <Stack.Screen
            name="SettingsHelp"
            getComponent={() =>
              (require('../settings/WhombatPages') as typeof import('../settings/WhombatPages'))
                .SettingsHelpScreen
            }
          />
          {/* Advanced's old address opens the Settings list; its detail pages keep their addresses. */}
          <Stack.Screen
            name="SettingsAdvanced"
            getComponent={() =>
              (require('../settings/SettingsPages') as typeof import('../settings/SettingsPages'))
                .SettingsAdvancedScreen
            }
          />
          <Stack.Screen
            name="SettingsAdvancedPart"
            getComponent={() =>
              (require('../settings/AssistantPages') as typeof import('../settings/AssistantPages'))
                .SettingsAdvancedPartScreen
            }
          />
          {/* Settings → Screen (desk-display-android.md AP-5860). */}
          <Stack.Screen
            name="SettingsDesk"
            getComponent={() =>
              (require('../settings/DeskScreenPage') as typeof import('../settings/DeskScreenPage'))
                .SettingsDeskScreen
            }
          />
          {/* Settings → News and weather: the place and the news sources. */}
          <Stack.Screen
            name="SettingsNews"
            getComponent={() =>
              (require('../settings/NewsScreen') as typeof import('../settings/NewsScreen'))
                .SettingsNewsScreen
            }
          />
          {/* Settings → Screens: a screen's page and its layout (desk-display-android.md AP-6004, AP-6010). */}
          <Stack.Screen
            name="SettingsScreen"
            getComponent={() =>
              (require('../settings/screens/ScreenPage') as typeof import('../settings/screens/ScreenPage'))
                .SettingsScreenPage
            }
          />
          <Stack.Screen
            name="SettingsScreenLayout"
            getComponent={() =>
              (
                require('../settings/screens/LayoutEditor') as typeof import('../settings/screens/LayoutEditor')
              ).SettingsScreenLayout
            }
          />
          <Stack.Screen
            name="Canvas"
            getComponent={() =>
              (require('../screens/CanvasScreen') as typeof import('../screens/CanvasScreen')).CanvasScreen
            }
          />
          {/* One Whombat (one-whombat-mobile.md AP-1357, AP-1363): a task chat, and a thing (a server's page). */}
          <Stack.Screen
            name="Chat"
            getComponent={() =>
              (require('../screens/ChatScreen') as typeof import('../screens/ChatScreen')).ChatScreen
            }
          />
          {/* Chat's Feedback room and a room's threads (chat-channel.md AP-2453, AP-2454). */}
          <Stack.Screen
            name="Feedback"
            getComponent={() =>
              (require('../screens/ChatRoomScreen') as typeof import('../screens/ChatRoomScreen'))
                .FeedbackScreen
            }
          />
          <Stack.Screen
            name="NewChat"
            getComponent={() =>
              (require('../screens/ChatRoomScreen') as typeof import('../screens/ChatRoomScreen'))
                .NewChatScreen
            }
          />
          <Stack.Screen
            name="Settled"
            getComponent={() =>
              (require('../screens/SettledScreen') as typeof import('../screens/SettledScreen')).SettledScreen
            }
          />
          {/* A Needs you item beside the list with two pages (iphone-duo.md), and where a push about it lands. */}
          <Stack.Screen
            name="NeedsYouItem"
            getId={SCREEN_IDS.NeedsYouItem}
            getComponent={() =>
              (require('../screens/NeedsYouSheet') as typeof import('../screens/NeedsYouSheet'))
                .NeedsYouItemScreen
            }
          />
          {/* The Projects place: a project, its chat with the assistant, its settings and the list behind a number. */}
          <Stack.Screen
            name="CodeProject"
            getId={PROJECT_SCREEN_IDS.CodeProject}
            getComponent={() => projectPages().CodeProjectScreen}
          />
          <Stack.Screen
            name="CodeProjectChat"
            getId={PROJECT_SCREEN_IDS.CodeProjectChat}
            getComponent={() => projectPages().CodeProjectChatScreen}
          />
          <Stack.Screen name="CodeProjectTile" getComponent={() => projectPages().CodeProjectTileScreen} />
          <Stack.Screen
            name="CodeProjectSettings"
            getComponent={() => projectPages().CodeProjectSettingsScreen}
          />
          {/* Everything I did (home-redesign-mobile.md AP-2261). */}
          <Stack.Screen
            name="Done"
            getComponent={() =>
              (require('../screens/DoneScreen') as typeof import('../screens/DoneScreen')).DoneScreen
            }
          />
          {/* What's protected and restore tests (backup-trust.md). */}
          <Stack.Screen
            name="Protected"
            getComponent={() =>
              (require('../screens/ProtectedScreen') as typeof import('../screens/ProtectedScreen'))
                .ProtectedScreen
            }
          />
          {/* One screen per thing: a page's “Runs on” or “Also connected” opens another thing on top (AP-1964). */}
          <Stack.Screen
            name="Thing"
            getId={({ params }) => params?.thingId}
            getComponent={() =>
              (require('../screens/ThingScreen') as typeof import('../screens/ThingScreen')).ThingScreen
            }
          />
          {/* Add a server (server-signin-mobile.md AP-1697). */}
          <Stack.Screen
            name="AddServer"
            getComponent={() =>
              (require('../screens/AddServerScreen') as typeof import('../screens/AddServerScreen'))
                .AddServerScreen
            }
          />
          {/* Point them here (backup-file.md AP-4421). */}
          <Stack.Screen
            name="RepointServers"
            getComponent={() =>
              (require('../screens/RepointServersScreen') as typeof import('../screens/RepointServersScreen'))
                .RepointServersScreen
            }
          />
          {/* A guest on a server (proxmox-mobile.md AP-1485). */}
          <Stack.Screen
            name="Guest"
            getComponent={() =>
              (require('../screens/GuestScreen') as typeof import('../screens/GuestScreen')).GuestScreen
            }
          />
          {/* A server's updates (server-updates-app.md AP-2880). */}
          <Stack.Screen
            name="ServerUpdates"
            getComponent={() =>
              (require('../screens/ServerUpdatesScreen') as typeof import('../screens/ServerUpdatesScreen'))
                .ServerUpdatesScreen
            }
          />
        </Stack.Navigator>
      </AllDataProvider>
      {/* The toast with Undo, over every screen (quiet-notices-mobile.md AP-4864). */}
      <ToastHost />
    </NavigationContainer>
  );
  // What is on screen, told to this Whombat so it keeps back the push for what the person is reading. The phone's own
  // part of Whombat Home (its key for Home and the Home boxes it joined) is there for every page and the switcher.
  // A Home box opens on its own pages, over this Whombat (which stays open under them, its sessions the last way in).
  return (
    <HomeDeviceContext.Provider value={homeDevice}>
      <ViewingProvider>
        {managed ? (
          <HomePagesOver app pages={(start, back) => <WhombatHomePages start={start} onBack={back} />}>
            {container}
          </HomePagesOver>
        ) : (
          container
        )}
      </ViewingProvider>
    </HomeDeviceContext.Provider>
  );
}

/**
 * A Home box's own pages opened from this Whombat: the person's account and name, and the Whombats the app holds now
 * (this one, and All Whombats' pool while it is on) with their sessions, for the last way in.
 */
function WhombatHomePages({ start, onBack }: { start: HomeOnlyStart; onBack: () => void }) {
  const managed = useManaged();
  const { me } = useBurrowBase();
  // Loaded when a Home box first opens, as the Home pages are.
  const { HomeOnlyPages } = require('../managed/HomeOnlyPages') as typeof import('../managed/HomeOnlyPages');
  return <HomeOnlyPages start={start} control={managed?.control ?? null} name={me.name} onBack={onBack} />;
}
