/**
 * Whombat Home's demo build with its real pages, offline: the app's own navigator (`HomeOnlyRoot`), each home's
 * `HomeBoxScope` and the Home page, a room and a device, drawn as the app draws them, over the demo's made-up home
 * (Linden Lane, `@whombat/client/home-box-app/fake`) on the demo's made-up phone. Nothing here gives the pages a Whombat
 * client: the Home app has none, so a page asking for one fails just as it does on the phone (“This page didn't
 * load”). Only the native navigator is a stand-in that draws the page on top, and what can't draw in a test (charts,
 * Dusty's pictures) draws nothing.
 */

import { homeBoxWords } from '@whombat/client/home-box';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { I18nProvider } from '@whombat/client/i18n/react';
import { Component, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoHomeDevice } from '../fixtures/homeBoxApp';
import { dropAllHeldHomeBoxes } from '../homeBoxApp/held';
import { memoryStore } from '../lib/kv';
import { ThemeProvider } from '../theme/theme';
import { HomeDemoRoot } from './HomeDemoRoot';

interface StandInRoute {
  name: string;
  params?: Record<string, unknown> | undefined;
}
interface StandInNavigation {
  navigate(name: string, params?: Record<string, unknown>): void;
  push(name: string, params?: Record<string, unknown>): void;
  replace(name: string, params?: Record<string, unknown>): void;
  setParams(params: Record<string, unknown>): void;
  goBack(): void;
  canGoBack(): boolean;
  addListener(): () => void;
}
/** The stand-in navigator's routes, as the open pages have them. */
const nav = vi.hoisted(() => ({ current: null as StandInNavigation | null, routes: [] as StandInRoute[] }));
// React Navigation's native stack needs the phone's own views: a stand-in draws the page on top, with its route.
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
    nav.routes = routes;
    const to = (name: string, params?: Record<string, unknown>) => setRoutes((r) => [...r, { name, params }]);
    const navigation: StandInNavigation = {
      navigate: to,
      push: to,
      replace: (name, params) => setRoutes((r) => [...r.slice(0, -1), { name, params }]),
      setParams: (params) =>
        setRoutes((r) => {
          const top = r.at(-1);
          return top ? [...r.slice(0, -1), { ...top, params: { ...top.params, ...params } }] : r;
        }),
      goBack: () => setRoutes((r) => r.slice(0, -1)),
      canGoBack: () => routes.length > 1,
      addListener: () => () => {},
    };
    nav.current = navigation;
    return createElement(Routes.Provider, { value: { routes, navigation } }, children);
  }
  return {
    __Routes: Routes,
    NavigationContainer,
    DarkTheme: { dark: true, colors: {} },
    DefaultTheme: { dark: false, colors: {} },
    createNavigationContainerRef: () => ({ isReady: () => true, canGoBack: () => false }),
    useNavigationState: (select: (state: { routes: { key: string }[] }) => unknown) =>
      select({ routes: nav.routes.map((route, index) => ({ key: `${route.name}-${index + 1}` })) }),
    useIsFocused: () => true,
    usePreventRemove: (active: boolean) => expect(active).toBe(false),
    useFocusEffect: () => {},
    useNavigation: () => nav.current,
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
    const route = { key: `${top.name}-${here.routes.length}`, name: top.name, params: top.params };
    return screen.props.component
      ? createElement(screen.props.component, { route, navigation: here.navigation })
      : (screen.props.children?.() ?? null);
  }
  return { createNativeStackNavigator: () => ({ Navigator, Screen: () => null }) };
});
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav.current }));

// What can't draw in a test draws nothing: the charts' SVG and Dusty's pictures in an empty state.
vi.mock('../screens/homeBox/HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('../ui/place', async () => {
  const { createElement } = await import('react');
  const { Text } = await import('react-native');
  return { PlaceState: ({ title }: { title: string }) => createElement(Text, null, title) };
});
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// Native modules that don't load in Node, each standing in as the phone has it with no keyboard up: the shade and the
// icon's count (the demo's pages reach neither), the keyboard, the toasts above it and the room under the page.
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-notifications', () => ({ setBadgeCountAsync: async () => true }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
  useKeyboardRoom: () => ({ available: null, keyboardOpen: false }),
  useKeyboardPadding: () => ({}),
}));
vi.mock('../ui/Toast', () => ({ ToastHost: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0, useBelowScreen: () => 'edge' }));
// The pool of a person's Whombats (it watches the phone's network): the Home app has none, as its empty contexts say.
vi.mock('../all/host', () => ({
  useAllSnapshots: () => [],
  useAllWhombats: () => null,
  useAllOn: () => false,
}));
// The Whombat's place switcher, which a Home box's page never draws (it watches the phone's network too).
vi.mock('../ui/places', () => ({ PlacesButton: () => null, useServerFacts: () => [] }));
// Android's back button, which the test's React Native hasn't got.
vi.mock('react-native', async (original) => ({
  ...(await original<typeof import('react-native')>()),
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));
// The pages' language is the phone's own choice, kept in its keystore: the app's here.
vi.mock('../homeBoxApp/homeLanguage', () => ({
  HomeLanguageProvider: ({ children }: { children?: ReactNode }) => children,
  useHomeLanguage: () => null,
}));
// Remote help's command-line files are saved and shared through the phone's own file pickers.
vi.mock('../managed/remoteHelpFiles', () => ({ transcriptFiles: {} }));
// The account page, which only the phone's own device has: the demo's pages leave it out.
vi.mock('../managed/AccountScreen', () => ({ AccountScreen: () => null }));

// What React Native's own test preset sets (as `test/render.tsx` does): act() is expected.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, IS_REACT_NATIVE_TEST_ENVIRONMENT: true });

/** A page that failed to draw: what it threw, as the app's error screen would have caught it. */
const failed: { error: Error | null } = { error: null };
class Caught extends Component<{ children?: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error) {
    failed.error = error;
  }
  override render() {
    return this.state.error ? null : this.props.children;
  }
}

function hosts(root: ReactTestInstance, type: string): ReactTestInstance[] {
  return root.findAll((node) => node.type === type);
}
function ownText(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : ownText(child))).join('');
}

/**
 * The Home demo build as `App.tsx` draws it: the phone's language and theme, then the demo's root. No Whombat client
 * and no query cache above it.
 */
async function drawHomeDemo() {
  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(
      <I18nProvider locale="en">
        <ThemeProvider store={memoryStore()}>
          <Caught>
            <HomeDemoRoot />
          </Caught>
        </ThemeProvider>
      </I18nProvider>,
    );
  });
  const root = () => (renderer as ReactTestRenderer | null)?.root ?? null;
  const texts = () => {
    const r = root();
    return r ? hosts(r, 'Text').map(ownText) : [];
  };
  /** What a person presses: buttons, the tabs of the Home page and switches. */
  const pressables = (role?: string) => {
    const r = root();
    const roles = role ? [role] : ['button', 'tab', 'switch'];
    return r ? hosts(r, 'Pressable').filter((node) => roles.includes(node.props.accessibilityRole)) : [];
  };
  const labelOf = (node: ReactTestInstance) => String(node.props.accessibilityLabel ?? '');
  const labels = (role?: string) => pressables(role).map(labelOf);
  /** Waits until `seen` holds (the made-up home answers over a real sealed session in memory), or a page fails. */
  const until = async (seen: () => boolean, ms = 6000) => {
    for (let waited = 0; waited < ms && !failed.error && !seen(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(failed.error?.message ?? null).toBeNull();
    expect(seen(), texts().join(' | ')).toBe(true);
  };
  const press = async (label: (l: string) => boolean, role?: string) => {
    const found = pressables(role).find((node) => label(labelOf(node)));
    if (!found) throw new Error(`nothing to press: ${labels(role).join(' | ')}`);
    await act(async () => {
      found.props.onPress?.({});
    });
  };
  const switchNamed = (name: string) => pressables('switch').find((node) => labelOf(node) === name);
  /** Opens a page as a page of the home would, in the stand-in navigator. */
  const go = async (name: string, params?: Record<string, unknown>) => {
    await act(async () => {
      nav.current?.push(name, params);
    });
  };
  const back = async () => {
    await act(async () => {
      nav.current?.goBack();
    });
  };
  /** A moment for the made-up home to answer what a page asked, so a part drawn from its answer draws too. */
  const settle = async () => {
    for (let i = 0; i < 8; i++)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(failed.error?.message ?? null).toBeNull();
  };
  /** Waits until every call in `sent()` was answered, one way or the other, and the pages drew what came of it. */
  const answered = async (sent: () => unknown[]) => {
    for (let seen = -1; seen !== sent().length; ) {
      seen = sent().length;
      await act(async () => {
        await Promise.allSettled(sent());
      });
    }
    await settle();
  };
  const unmount = async () => {
    await act(async () => {
      (renderer as ReactTestRenderer | null)?.unmount();
    });
  };
  return { texts, labels, until, press, switchNamed, go, back, settle, answered, unmount };
}

const top = () => nav.routes.at(-1);
const box = FAKE_HOME_BOX.key;

afterEach(() => {
  failed.error = null;
  dropAllHeldHomeBoxes();
  vi.restoreAllMocks();
});

describe('Whombat Home’s demo build, its real pages without a Whombat', () => {
  it('opens the made-up home, a room, switches a light there and opens a device, with no Whombat client', async () => {
    const drawn = await drawHomeDemo();
    try {
      // Linden Lane opens by itself on its Home page, read from the made-up home over its own session.
      expect(top()).toMatchObject({ name: 'HomeBox', params: { box } });
      await drawn.until(
        () => drawn.texts().includes(FAKE_HOME_BOX.name) && drawn.texts().includes('Kitchen'),
      );

      expect(drawn.labels('button').some((label) => label.startsWith('Back'))).toBe(false);
      await drawn.press((label) => label === 'Home box settings', 'button');
      expect(top()?.name).toBe('HomeBoxSettings');
      await drawn.press((label) => label === 'Switch home', 'button');
      await drawn.until(() => drawn.texts().includes('Manage your homes'));
      await drawn.back();
      expect(top()?.name).toBe('HomeBox');

      await drawn.go('HomeBox', { box, tab: 'rooms', back: 'Dashboard' });
      expect(drawn.labels('button').some((label) => label.includes('Dashboard'))).toBe(true);
      await drawn.back();

      // Rooms, then the kitchen's own page.
      await drawn.press((label) => label === 'Rooms', 'tab');
      await drawn.until(() => drawn.labels('button').some((l) => l.startsWith('Kitchen,')));
      await drawn.press((label) => label.startsWith('Kitchen,'), 'button');
      expect(top()).toMatchObject({ name: 'HomeRoom', params: { room: 'kitchen', homeBox: box } });
      await drawn.until(() => drawn.switchNamed('Dining table') !== undefined);

      // A light switched here goes to the home once and comes back from it over the home's own session. The home's
      // live value can show it on before the home has answered, so the row is read again once the answer is in.
      const session = demoHomeDevice().demo?.app.session;
      if (!session) throw new Error('the demo has no made-up home');
      const sent = vi.spyOn(session, 'call');
      const controls = () =>
        sent.mock.calls.flatMap(([call], i) => (call === 'control' ? [sent.mock.results[i]?.value] : []));
      expect(drawn.switchNamed('Dining table')?.props.accessibilityState).toMatchObject({ checked: false });
      expect(drawn.texts()).toContain('3 of 4 on');
      await drawn.press((label) => label === 'Dining table', 'switch');
      await drawn.until(() => drawn.switchNamed('Dining table')?.props.accessibilityState?.checked === true);
      await drawn.answered(controls);
      expect(controls()).toHaveLength(1);
      await expect(controls()[0]).resolves.toMatchObject({ outcome: 'confirmed' });
      expect(drawn.switchNamed('Dining table')?.props.accessibilityState).toMatchObject({
        checked: true,
        busy: false,
      });
      expect(drawn.texts()).toContain('4 of 4 on');
      expect(drawn.texts()).not.toContain(homeBoxWords('en').control.failed);

      // A device of the room, its own page.
      await drawn.press((label) => label === 'Dishwasher', 'button');
      expect(top()).toMatchObject({
        name: 'HomeDevice',
        params: { device: 'kitchen-dishwasher', homeBox: box },
      });
      // Only the device's page is on top: the room's other devices are gone.
      await drawn.until(
        () => drawn.texts().includes('Dishwasher') && !drawn.texts().includes('Dining table'),
      );
    } finally {
      await drawn.unmount();
    }
  });

  it('draws every place of the Home page and the home’s other pages, with no Whombat client', async () => {
    const drawn = await drawHomeDemo();
    try {
      const places = ['Home', 'Rooms', 'Routines', 'Energy', 'Activity'];
      await drawn.until(() => places.every((place) => drawn.labels('tab').includes(place)));
      for (const place of [...places.slice(1), 'Home']) {
        await drawn.press((label) => label === place, 'tab');
        await drawn.settle();
        // The page itself changes: nothing is opened over it.
        expect(nav.routes).toHaveLength(1);
        expect(top()?.params?.tab).toBe(place === 'Home' ? undefined : place.toLowerCase());
        // The bar stays (a place may have tabs of its own, as Energy's day and week).
        expect(drawn.labels('tab')).toEqual(expect.arrayContaining(places));
      }
      await drawn.press((label) => label === 'Rooms', 'tab');
      await drawn.press((label) => label === 'Devices', 'tab');
      await drawn.settle();
      expect(top()?.params?.tab).toBe('devices');

      const pages: [string, Record<string, unknown>][] = [
        ['HomeBoxSettings', { box }],
        ['HomeBoxSettings', { box, section: 'connectors' }],
        ['HomeBoxSettings', { box, section: 'connectors', addHomeDevice: true }],
        ['HomeBoxPeople', { box }],
        ['HomeRule', { rule: 'hr_everyoneleavesaa', homeBox: box }],
        ['HomeRuleEdit', { rule: 'hr_everyoneleavesaa', homeBox: box }],
        ['HomeSceneEdit', { room: 'kitchen', homeBox: box }],
        ['HomeMapping', { homeBox: box }],
        ['HomeBoxDashboards', { box }],
        ['HomeBoxWorkflows', { box }],
        ['HomeBoxMigrate', { box }],
        ['HomeBoxChannels', { box }],
        ['HomeBoxAssistance', { box }],
        ['HomeBoxHandover', { box }],
        ['HomeBoxAdd', {}],
      ];
      for (const [name, params] of pages) {
        await drawn.go(name, params);
        expect(top()?.name).toBe(name);
        await drawn.settle();
        expect(drawn.texts().length).toBeGreaterThan(0);
        if (params.section === 'connectors') {
          await drawn.until(() => drawn.texts().includes(params.addHomeDevice ? 'Philips Hue' : 'Shelly'));
          expect(drawn.texts()).toContain('KNX');
          expect((await import('expo-document-picker')).getDocumentAsync).not.toHaveBeenCalled();
        }
        await drawn.back();
      }
    } finally {
      await drawn.unmount();
    }
  });
});
