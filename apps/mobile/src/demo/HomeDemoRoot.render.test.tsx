/**
 * Whombat Home's demo build, drawn: it opens Linden Lane, the made-up home, as Home opens a phone's only home; the home
 * switcher lists Linden Lane and Birch Row (the home nobody has set up yet) and opens either. Back stops at the dashboard.
 * Manage your homes lists both and opens each. Add a Whombat Home finds only the made-up home and
 * shows its made-up letters. None of it reaches the phone's own key, homes, account or its page, Control, notification
 * shade, app icon count, home used last, website, home network, location or tasks. The pages are the app's own
 * navigator (`HomeOnlyRoot`), which still does all of that for the phone's own device.
 *
 * The navigator is a stand-in that draws the page on top, and a home's pages are stand-ins naming the page and the
 * home (Settings says whether it may hand off to the website): their own tests draw them. The switcher, the first
 * screen's list and Add are the app's own.
 */

import { homeBoxAppWords, memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { homeText } from '@whombat/client/managed';
import { createElement, type ReactNode } from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_FRESH_HOME_NAME } from '../fixtures/homeBoxApp';
import type { HomeDevice } from '../homeBoxApp/device';
import { HomeOnlyRoot } from '../homeBoxApp/HomeOnlyRoot';
import { HomesSheet } from '../homeBoxApp/HomesSheet';
import { memoryHomeIdentityStore } from '../homeBoxApp/stores';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { HomeDemoRoot } from './HomeDemoRoot';

// The demo build with the home nobody has set up yet (`EXPO_PUBLIC_WHOMBAT_HOME=new`), from the demo phone's start.
const env = vi.hoisted(() => {
  const before = process.env.EXPO_PUBLIC_WHOMBAT_HOME;
  process.env.EXPO_PUBLIC_WHOMBAT_HOME = 'new';
  return { before };
});
afterAll(() => {
  if (env.before === undefined) delete process.env.EXPO_PUBLIC_WHOMBAT_HOME;
  else process.env.EXPO_PUBLIC_WHOMBAT_HOME = env.before;
});

/** What reaches the phone's own Home, account, notifications, network, location or tasks: none of it may run. */
const real = vi.hoisted(() => ({
  nativeHomeDevice: vi.fn(),
  prewarmHomeDevice: vi.fn(),
  startHomeProductApp: vi.fn(),
  createMobileEnvironment: vi.fn(),
  shade: vi.fn(),
  count: vi.fn(() => ({ total: 2 })),
  badge: vi.fn(async (_count: number) => {}),
  lastBox: vi.fn(),
  account: vi.fn(),
  geofence: vi.fn(),
  tasks: vi.fn(),
  upkeep: vi.fn(),
  browse: vi.fn(),
  widgetTaps: vi.fn(),
}));
vi.mock('../homeBoxApp/native', () => ({
  nativeHomeDevice: real.nativeHomeDevice,
  prewarmHomeDevice: real.prewarmHomeDevice,
}));
vi.mock('../homeBoxApp/HomeProductApp', () => ({
  HomeProductApp: () => null,
  startHomeProductApp: real.startHomeProductApp,
}));
vi.mock('../managed/env', () => ({ createMobileEnvironment: real.createMobileEnvironment }));
vi.mock('../push/useElsewhere', () => ({
  ElsewhereBridge: () => {
    real.shade();
    return null;
  },
  useElsewhere: real.count,
}));
vi.mock('../managed/lastBox', async (original) => ({
  ...(await original<typeof import('../managed/lastBox')>()),
  notePhoneLastBox: real.lastBox,
}));
vi.mock('../managed/AccountScreen', async () => {
  const { Text } = await import('../theme/Text');
  return {
    AccountScreen: () => {
      real.account();
      return createElement(Text, null, 'Account page');
    },
  };
});
vi.mock('expo-notifications', () => ({ setBadgeCountAsync: real.badge }));
vi.mock('../homePresence/runtime', () => ({
  homeGeofence: real.geofence,
  startHomePresenceUpkeep: real.upkeep,
}));
vi.mock('../homePresence/tasks', () => ({ defineHomePresenceTasks: real.tasks }));
vi.mock('../../modules/whombat-lan', () => ({ browseHomeBoxes: real.browse }));
vi.mock('../live/HomeWidgetTaps', () => ({
  HomeWidgetTaps: () => {
    real.widgetTaps();
    return null;
  },
}));
// The pages' language is the phone's own choice, read from its store when the pages open: the app's here.
vi.mock('../homeBoxApp/homeLanguage', () => ({
  HomeLanguageProvider: ({ children }: { children?: ReactNode }) => children,
  useHomeLanguage: () => null,
}));

const back = vi.hoisted(() => ({ listeners: [] as (() => boolean)[] }));
vi.mock('react-native', async (original) => ({
  ...(await original<typeof import('react-native')>()),
  BackHandler: {
    addEventListener: (_: string, listener: () => boolean) => {
      back.listeners.push(listener);
      return { remove: () => back.listeners.splice(back.listeners.indexOf(listener), 1) };
    },
  },
}));

interface StandInRoute {
  name: string;
  params?: Record<string, unknown> | undefined;
}
interface StandInNavigation {
  navigate(name: string, params?: Record<string, unknown>): void;
  push(name: string, params?: Record<string, unknown>): void;
  replace(name: string, params?: Record<string, unknown>): void;
  reset(state: { routes: StandInRoute[] }): void;
  goBack(): void;
  canGoBack(): boolean;
}
/** The stand-in navigator's routes and its navigation, as the open pages have them. */
const nav = vi.hoisted(() => ({
  current: null as StandInNavigation | null,
  top: undefined as StandInRoute | undefined,
}));
vi.mock('@react-navigation/native', async () => {
  const { createContext, createElement, useState } = await import('react');
  const Routes = createContext<{ routes: StandInRoute[]; navigation: StandInNavigation } | null>(null);
  function NavigationContainer({
    initialState,
    children,
  }: {
    initialState: { routes: StandInRoute[] };
    children?: ReactNode;
  }) {
    const [routes, setRoutes] = useState(initialState.routes);
    const to = (name: string, params?: Record<string, unknown>) => setRoutes((r) => [...r, { name, params }]);
    const navigation: StandInNavigation = {
      navigate: to,
      push: to,
      replace: (name, params) => setRoutes((r) => [...r.slice(0, -1), { name, params }]),
      reset: (state) => setRoutes(state.routes),
      goBack: () => setRoutes((r) => r.slice(0, -1)),
      canGoBack: () => routes.length > 1,
    };
    nav.current = navigation;
    nav.top = routes.at(-1);
    return createElement(Routes.Provider, { value: { routes, navigation } }, children);
  }
  return {
    __Routes: Routes,
    NavigationContainer,
    DarkTheme: { dark: true, colors: {} },
    DefaultTheme: { dark: false, colors: {} },
    createNavigationContainerRef: () => ({
      isReady: () => true,
      canGoBack: () => nav.current?.canGoBack(),
      getCurrentRoute: () => nav.top,
    }),
    useIsFocused: () => true,
  };
});
vi.mock('@react-navigation/native-stack', async () => {
  const { Children, createElement, isValidElement, useContext } = await import('react');
  const { __Routes } = (await import('@react-navigation/native')) as unknown as {
    __Routes: import('react').Context<{ routes: StandInRoute[]; navigation: StandInNavigation } | null>;
  };
  type ScreenProps = {
    name: string;
    component?: import('react').ComponentType<{ route: object; navigation: StandInNavigation }>;
    children?: () => ReactNode;
  };
  function Navigator({ children }: { children?: ReactNode }) {
    const here = useContext(__Routes);
    const top = here?.routes.at(-1);
    const screen = Children.toArray(children).find(
      (c): c is import('react').ReactElement<ScreenProps> =>
        isValidElement<ScreenProps>(c) && c.props.name === top?.name,
    );
    if (!here || !top || !screen) return null;
    const route = { key: top.name, name: top.name, params: top.params };
    return screen.props.component
      ? createElement(screen.props.component, { route, navigation: here.navigation })
      : (screen.props.children?.() ?? null);
  }
  return { createNativeStackNavigator: () => ({ Navigator, Screen: () => null }) };
});
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav.current }));

// A home's pages: stand-ins naming the page and the home. Settings has the home switcher open,
// its Settings say whether a hand-off to the website (the move from Home Assistant's) would open one.
vi.mock('../homeBoxApp/screens', async () => {
  const { HomeBoxAddPage } = await import('../homeBoxApp/AddPage');
  const { useHomeWebHandoff } = await import('../homeBoxApp/questionHost');
  function Settings({ route }: { route: { params: { box: string } } }) {
    const web = useHomeWebHandoff({ box: route.params.box, home: 'Linden Lane', page: { kind: 'move' } });
    return createElement(
      'View',
      null,
      createElement(Text, null, `HomeBoxSettings ${route.params.box}`),
      createElement(HomesSheet, { visible: true, onClose: () => {}, home: route.params.box }),
      createElement(Text, null, web.handoff ? 'website: offered' : 'website: none'),
    );
  }
  const page =
    (name: string) =>
    ({ route }: { route: { params?: { box?: string } } }) =>
      createElement(Text, null, `${name} ${route.params?.box ?? ''}`.trim());
  return {
    HomeBoxScreen: ({
      route,
      navigation,
    }: {
      route: { params: { box: string } };
      navigation: StandInNavigation;
    }) =>
      createElement(
        'View',
        null,
        createElement(Text, null, `HomeBox ${route.params.box}`),
        createElement(Pressable, {
          accessibilityRole: 'button',
          accessibilityLabel: 'Settings',
          onPress: () => navigation.navigate('HomeBoxSettings', { box: route.params.box }),
        }),
      ),
    // The app's own Add page, as the real screen draws it.
    HomeBoxAddScreen: ({ navigation }: { navigation: StandInNavigation }) =>
      createElement(HomeBoxAddPage, { onOpen: (box: string) => navigation.replace('HomeBox', { box }) }),
    HomeBoxSettingsScreen: Settings,
    ...Object.fromEntries(
      [
        'HomeAlertScreen',
        'HomeBoxAssistanceScreen',
        'HomeBoxAssistantScreen',
        'HomeBoxChannelsScreen',
        'HomeBoxHandoverScreen',
        'HomeBoxMigrateScreen',
        'HomeBoxPeopleScreen',
        'HomeBoxWorkflowsScreen',
        'HomeBringInScreen',
        'HomeDeviceScreen',
        'HomeEnergySetupScreen',
        'HomeMappingScreen',
        'HomeRoomScreen',
        'HomeRuleEditScreen',
        'HomeRuleScreen',
        'HomeSceneEditScreen',
        'HomeSwitchOverScreen',
      ].map((name) => [name, page(name.replace(/Screen$/, ''))]),
    ),
  };
});
vi.mock('../homeBoxApp/dashboardScreens', () => ({
  HomeBoxDashboardsScreen: () => null,
  HomeBoxDashboardScreen: () => null,
  HomeBoxDashboardEditScreen: () => null,
}));

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/Toast', () => ({ ToastHost: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: ReactNode }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
vi.mock('../ui/nativeMenu', () => ({
  hasNativeMenu: false,
  NativeMenu: ({ children }: { children?: ReactNode }) => children,
  MenuSheet: () => null,
}));
vi.mock('../settings/SettingsPageFrame', async () => {
  const { View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, null, title), children),
  };
});

const S = homeBoxAppWords('en').standalone.phone;
const H = homeText('en');

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

/** Waits until the screen shows `text` (the made-up homes answer over real sealed sessions in memory). */
async function until(drawn: Drawn, seen: (texts: string[]) => boolean): Promise<void> {
  for (let i = 0; i < 200 && !seen(drawn.texts()); i++) await drawn.settle();
  expect(seen(drawn.texts()), drawn.texts().join(' | ')).toBe(true);
}

/** A button by its label's start (a switcher row is read as its name, then its line). */
function button(drawn: Drawn, label: string) {
  const found = drawn.buttons().find((b) => b.label === label || b.label.startsWith(`${label},`));
  if (!found)
    throw new Error(
      `no ${label}: ${drawn
        .buttons()
        .map((b) => b.label)
        .join(' | ')}`,
    );
  return found;
}

/** Every home's page the stand-ins drew: `HomeBox <key>`. */
const homePage = (texts: string[]) => texts.find((t) => t.startsWith('HomeBox ')) ?? null;

/** Goes to a page as a page of the home would, in the stand-in navigator. */
async function go(name: string, params?: Record<string, unknown>) {
  await act(async () => {
    nav.current?.navigate(name, params);
  });
}

beforeEach(() => {
  for (const spy of Object.values(real)) spy.mockClear();
});

describe('Whombat Home’s demo build', () => {
  it('opens the made-up home, switches between both demo homes and adds only the made-up one, offline', async () => {
    const drawn = await renderOnPhone(<HomeDemoRoot />);

    // Linden Lane opens by itself, as a phone's only home does.
    expect(homePage(drawn.texts())).toBe(`HomeBox ${FAKE_HOME_BOX.key}`);

    // The home switcher lists both demo homes once the phone has claimed Birch Row, and opens it.
    await button(drawn, 'Settings').press();
    await until(drawn, (t) => t.includes(DEMO_FRESH_HOME_NAME));
    expect(drawn.texts()).toEqual(expect.arrayContaining([FAKE_HOME_BOX.name, DEMO_FRESH_HOME_NAME]));
    await button(drawn, DEMO_FRESH_HOME_NAME).press();
    const birch = homePage(drawn.texts());
    expect(birch).toMatch(/^HomeBox 12D3KooW/);
    expect(birch).not.toBe(`HomeBox ${FAKE_HOME_BOX.key}`);

    // Switching discards the previous home and its settings. Android Back has no page left to pop.
    expect(nav.current?.canGoBack()).toBe(false);
    await act(async () => {
      expect(back.listeners.at(-1)?.()).toBe(false);
    });
    expect(homePage(drawn.texts())).toBe(birch);
    const manage = async () => {
      await button(drawn, 'Settings').press();
      await button(drawn, 'Manage your homes').press();
    };
    await manage();
    await until(drawn, (t) => homePage(t) === null);
    for (const name of [FAKE_HOME_BOX.name, DEMO_FRESH_HOME_NAME])
      expect(drawn.buttons().map((b) => b.label)).toContain(H.openName(name));
    await button(drawn, H.openName(DEMO_FRESH_HOME_NAME)).press();
    expect(homePage(drawn.texts())).toBe(birch);
    await manage();
    await button(drawn, H.openName(FAKE_HOME_BOX.name)).press();
    expect(homePage(drawn.texts())).toBe(`HomeBox ${FAKE_HOME_BOX.key}`);

    // Add a Whombat Home looks on the made-up home network only, and says the made-up letters.
    await manage();
    await button(drawn, S.addHome).press();
    await until(drawn, (t) => t.some((line) => line.includes(FAKE_HOME_LETTERS)));

    await act(async () => {
      expect(back.listeners.at(-1)?.()).toBe(true);
    });
    expect(drawn.buttons().map((b) => b.label)).toContain(H.openName(FAKE_HOME_BOX.name));
    await button(drawn, H.openName(FAKE_HOME_BOX.name)).press();

    // A home's Settings offer no hand-off to the website, and there is no account page to go to.
    await go('HomeBoxSettings', { box: FAKE_HOME_BOX.key });
    expect(drawn.texts()).toEqual(
      expect.arrayContaining([`HomeBoxSettings ${FAKE_HOME_BOX.key}`, 'website: none']),
    );
    await go('Account');
    expect(drawn.texts()).not.toContain('Account page');

    // Nothing of the phone's own ran: no shade, icon count, account or home used last, however often the pages closed.
    for (const [what, spy] of Object.entries(real)) expect(spy, what).not.toHaveBeenCalled();
    await drawn.unmount();
  });
});

describe('Whombat Home’s own navigator on the phone’s own device', () => {
  it('reads the shade, counts the icon, has the account page and the website, and notes leaving', async () => {
    const phone: HomeDevice = {
      own: memoryOwnHomeBoxStore(),
      identity: memoryHomeIdentityStore(),
      appVersion: 'test',
      phoneName: () => 'Phone',
      demo: null,
    };
    const onBack = vi.fn();
    const drawn = await renderOnPhone(
      <HomeOnlyRoot
        start={{ screen: 'box', box: FAKE_HOME_BOX.key, page: 'settings' }}
        device={phone}
        account={null}
        name=""
        onBack={onBack}
      />,
    );
    await drawn.settle();
    expect(drawn.texts()).toEqual(
      expect.arrayContaining([`HomeBoxSettings ${FAKE_HOME_BOX.key}`, 'website: offered']),
    );
    expect(real.shade).toHaveBeenCalled();
    expect(real.badge).toHaveBeenCalledWith(2);

    await go('Account');
    expect(drawn.texts()).toContain('Account page');

    await act(async () => {
      nav.current?.goBack();
      nav.current?.goBack();
    });
    expect(nav.current?.canGoBack()).toBe(false);
    await act(async () => {
      expect(back.listeners.at(-1)?.()).toBe(false);
    });
    expect(real.lastBox).not.toHaveBeenCalledWith(null);
    expect(onBack).not.toHaveBeenCalled();

    // Explicitly leaving the pages: the next start is Home's first screen.
    await go('Tabs');
    await drawn.settle();
    expect(real.lastBox).toHaveBeenCalledWith(null);
    expect(onBack).toHaveBeenCalledTimes(1);
    await drawn.unmount();
  });
});
