/**
 * The bar of a home's five places under its Home page (Home API 2.13), as the app's navigator draws that page over the
 * made-up Home box: there with and without a start dashboard, a tap changes the page itself and opens nothing over it,
 * Android's Back goes to Home before it leaves, a link that names a part of a place opens it, and an older Home box
 * keeps its row of tabs.
 */
import { homeBoxWords, homeRulesWords } from '@whombat/client/home-box';
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homeHouseholdWords,
  homeModesWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { homeLinkOf, homeOnlyStartOf } from '../navigation/homeLinks';
import { renderOnPhone } from '../test/render';
import type { HomeBoxHere } from './here';
import { homeOnlyRoutes } from './homeOnly';
import { homePushRoute } from './notify';
import { HomeBoxScreen } from './screens';

/** What the phone does around the page: its Back button, its keyboard, and the system's area at the bottom. */
const phone = vi.hoisted(() => ({
  back: [] as (() => boolean)[],
  keyboard: new Map<string, Set<() => void>>(),
  here: null as unknown,
  /** The page is the bottom one of the navigator. */
  root: true,
  focused: true,
  inset: 24,
}));
vi.mock('react-native', async (original) => ({
  ...(await original<typeof import('react-native')>()),
  BackHandler: {
    addEventListener: (_event: string, listener: () => boolean) => {
      phone.back.push(listener);
      return { remove: () => phone.back.splice(phone.back.indexOf(listener), 1) };
    },
  },
  Keyboard: {
    isVisible: () => false,
    dismiss: () => {},
    addListener: (event: string, listener: () => void) => {
      const set = phone.keyboard.get(event) ?? new Set();
      phone.keyboard.set(event, set.add(listener));
      return { remove: () => set.delete(listener) };
    },
  },
}));
vi.mock('react-native-safe-area-context', async (original) => ({
  ...((await original()) as object),
  useSafeAreaInsets: () => ({ top: 0, bottom: phone.inset, left: 0, right: 0 }),
}));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => phone.inset }));
vi.mock('@react-navigation/native', () => ({
  useNavigationState: (select: (state: unknown) => unknown) =>
    select({ routes: [{ key: phone.root ? 'home' : 'under' }] }),
  useIsFocused: () => true,
}));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
// The page's session is the made-up Home box's, without a phone's own list of homes.
vi.mock('./scope', async () => {
  const { createElement } = await import('react');
  const { HomeBoxHereProvider } = await import('./here');
  return {
    HomeBoxScope: ({ children }: { children: ReactNode }) =>
      createElement(HomeBoxHereProvider, { value: phone.here as HomeBoxHere }, children),
  };
});
// The home's other pages are screens of their own, which these tests never open.
vi.mock('./AddPage', () => ({ HomeBoxAddPage: () => null }));
vi.mock('./AlertPage', () => ({ HomeAlertPage: () => null }));
vi.mock('./AssistantPage', () => ({ HomeBoxAssistantPage: () => null }));
vi.mock('./ChannelSetupPage', () => ({ ChannelSetupPage: () => null }));
vi.mock('./MovePage', () => ({ HomeBoxMovePage: () => null }));
vi.mock('./PeoplePage', () => ({ HomeBoxPeoplePage: () => null }));
vi.mock('./SettingsPage', () => ({ HomeBoxSettingsPage: () => null }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// Native modules that don't load in Node.
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('expo-notifications', () => ({ setBadgeCountAsync: async () => true }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
  useKeyboardRoom: () => ({ available: null, keyboardOpen: false }),
  useKeyboardPadding: () => ({}),
}));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    BackBar: ({ label, right }: { label: string; right?: ReactNode }) =>
      createElement(View, null, createElement(Text, null, `‹ ${label}`), right ?? null),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../screens/homeBox/HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('../screens/homeBox/TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const N = homeHouseholdWords('en').nav;
const W = homeBoxWords('en');
const D = homeDashboardWords('en');
const R = homeRulesWords('en');
const PLACES = [N.home, N.rooms, N.routines, N.energy, N.activity];

beforeEach(() => {
  phone.back = [];
  phone.keyboard.clear();
  phone.root = true;
  phone.focused = true;
});

function hereFor(options: { dashboards?: 'none' | 'family'; minor?: number } = {}): HomeBoxHere {
  const fake = createFakeHomeApp({
    as: 'owner',
    household: 'ready',
    dashboards: options.dashboards ?? 'none',
  });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    options.minor !== undefined && opened.phase === 'open'
      ? { ...opened, api: { ...opened.api, minor: options.minor } }
      : opened;
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.connection.session());
  return {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: 'owner',
    powers: homePowers('owner'),
    forget: () => {},
  };
}

type Params = { tab?: string; page?: string; back?: string };

/** The Home page as the navigator keeps it: `setParams` draws the same page with its new address. */
async function open(here: HomeBoxHere, params: Params = {}, locale = 'en') {
  phone.here = here;
  const at: { params: Params } = { params: {} };
  const push = vi.fn();
  const scrolled = vi.fn();
  function Routed() {
    const [now, setNow] = useState<Params>(params);
    at.params = now;
    const navigation = {
      canGoBack: () => !phone.root,
      goBack: vi.fn(),
      navigate: vi.fn(),
      push,
      isFocused: () => phone.focused,
      setParams: (next: Params) => setNow((was) => ({ ...was, ...next })),
    };
    const props = { navigation, route: { key: 'home', name: 'HomeBox', params: { box: here.box, ...now } } };
    return <HomeBoxScreen {...(props as unknown as ComponentProps<typeof HomeBoxScreen>)} />;
  }
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <Routed />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      locale,
      nodeMock: (element) =>
        element.type === 'ScrollView' || element.type === 'FlatList'
          ? { scrollTo: scrolled, scrollToOffset: scrolled }
          : null,
    },
  );
  const until = async (check: () => boolean, ms = 5000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check(), screen.texts().join(' | ')).toBe(true);
  };
  const view = (id: string) => screen.all('View').find((n) => n.props.testID === id);
  /** The bar's tabs, or the tabs above it on the page. */
  const tabs = (where: 'bar' | 'page') =>
    screen
      .all('Pressable')
      .filter(
        (n) =>
          n.props.accessibilityRole === 'tab' &&
          String(n.props.testID ?? '').startsWith('home-place-') === (where === 'bar'),
      );
  const label = (n: ReactTestInstance) => String(n.props.accessibilityLabel);
  const labels = (where: 'bar' | 'page') => tabs(where).map(label);
  const chosen = (where: 'bar' | 'page') =>
    tabs(where)
      .filter((n) => n.props.accessibilityState?.selected)
      .map(label);
  const tap = async (where: 'bar' | 'page', name: string) => {
    const tab = tabs(where).find((n) => label(n) === name);
    expect(tab, `${name} in ${labels(where).join(', ')}`).toBeDefined();
    await act(async () => tab?.props.onPress?.({}));
    await screen.settle();
  };
  /** Android's Back: whether the page kept it. Without anyone keeping it the app closes. */
  const back = async () => {
    let kept = false;
    await act(async () => {
      kept = [...phone.back].reverse().some((listener) => listener());
    });
    await screen.settle();
    return kept;
  };
  const texts = () => screen.texts();
  return { screen, until, view, tabs, labels, chosen, tap, back, texts, push, scrolled, at };
}

type Drawn = Awaited<ReturnType<typeof open>>;
/** The start dashboard is drawn: its name is the page's title. */
const onDashboard = (home: Drawn) => home.texts().includes('Family');
const keyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') =>
  act(async () => {
    for (const listener of phone.keyboard.get(event) ?? []) listener();
  });

describe('the bar of a home’s places', () => {
  it('is under the start dashboard, whose menu then has no other way to the rooms', async () => {
    const home = await open(hereFor({ dashboards: 'family' }));
    await home.until(() => onDashboard(home));
    expect(home.labels('bar')).toEqual(PLACES);
    expect(home.chosen('bar')).toEqual([N.home]);
    await home.screen
      .buttons()
      .find((b) => b.label === D.top.menuLabel)
      ?.press();
    expect(home.texts()).toContain(D.top.manage);
    expect(home.texts()).not.toContain(D.top.roomsDevices);
    await home.screen.unmount();
  });

  it('is under Home’s own page for someone without a start, instead of the row of tabs', async () => {
    const home = await open(hereFor());
    await home.until(() => home.texts().includes(homeHouseholdWords('en').home.upNext));
    expect(home.labels('bar')).toEqual(PLACES);
    expect(home.chosen('bar')).toEqual([N.home]);
    expect(home.labels('page')).toEqual([]);
    await home.screen.unmount();
  });

  it('changes the page itself, from the start dashboard to each place and back', async () => {
    const home = await open(hereFor({ dashboards: 'family' }));
    await home.until(() => onDashboard(home));
    await home.tap('bar', N.rooms);
    expect(home.chosen('bar')).toEqual([N.rooms]);
    expect(onDashboard(home)).toBe(false);
    for (const place of [N.routines, N.energy, N.activity]) {
      await home.tap('bar', place);
      expect(home.chosen('bar')).toEqual([place]);
      expect(home.labels('bar')).toEqual(PLACES);
    }
    await home.tap('bar', N.home);
    await home.until(() => onDashboard(home));
    expect(home.chosen('bar')).toEqual([N.home]);
    expect(home.push).not.toHaveBeenCalled();
    await home.screen.unmount();
  });

  it('starts Rooms with Rooms · Devices, and has the rooms before the mode and Who’s home', async () => {
    const home = await open(hereFor(), { tab: 'rooms' });
    await home.until(() => home.screen.buttons().some((b) => b.label.startsWith('Kitchen,')));
    expect(home.labels('page')).toEqual([W.tabs.rooms, W.tabs.devices]);
    const presence = homeModesWords('en').presence.title;
    await home.until(() => home.texts().includes(presence));
    expect(home.texts().indexOf(presence)).toBeGreaterThan(home.texts().lastIndexOf('Garden'));
    await home.tap('page', W.tabs.devices);
    expect(home.chosen('page')).toEqual([W.tabs.devices]);
    expect(home.chosen('bar')).toEqual([N.rooms]);
    // Rooms in the bar goes back to the place's first part.
    await home.tap('bar', N.rooms);
    expect(home.chosen('page')).toEqual([W.tabs.rooms]);
    await home.screen.unmount();
  });

  it('goes to the top of the place that is open, and to the first page from a dashboard’s other page', async () => {
    const home = await open(hereFor({ dashboards: 'family' }), { page: 'lights' });
    await home.until(() => home.chosen('page').some((l) => l.startsWith('Lights')));
    expect(home.chosen('bar')).toEqual([N.home]);
    await home.tap('bar', N.home);
    expect(home.at.params.page).toBeUndefined();
    expect(home.chosen('page')).toEqual(['Home']);
    await home.tap('bar', N.energy);
    home.scrolled.mockClear();
    await home.tap('bar', N.energy);
    expect(home.scrolled).toHaveBeenCalledWith({ y: 0, animated: true });
    await home.screen.unmount();
  });
});

describe('Android’s Back on the Home page', () => {
  it('goes to Home first, however many places were visited, and leaves only from there', async () => {
    const home = await open(hereFor({ dashboards: 'family' }));
    await home.until(() => onDashboard(home));
    for (const place of [N.rooms, N.routines, N.energy]) await home.tap('bar', place);
    expect(await home.back()).toBe(true);
    await home.until(() => onDashboard(home));
    expect(home.chosen('bar')).toEqual([N.home]);
    expect(await home.back()).toBe(false);
    await home.screen.unmount();
  });

  it('goes from the start dashboard’s other page to its first', async () => {
    const home = await open(hereFor({ dashboards: 'family' }), { page: 'lights' });
    await home.until(() => home.chosen('page').some((l) => l.startsWith('Lights')));
    expect(await home.back()).toBe(true);
    expect(home.chosen('page')).toEqual(['Home']);
    expect(await home.back()).toBe(false);
    await home.screen.unmount();
  });

  it('is left to the navigator under another page, and on a Home page opened over one', async () => {
    const home = await open(hereFor(), { tab: 'energy' });
    await home.until(() => home.chosen('bar').includes(N.energy));
    phone.focused = false;
    expect(await home.back()).toBe(false);
    await home.screen.unmount();

    phone.root = false;
    phone.focused = true;
    const over = await open(hereFor(), { tab: 'energy', back: 'Settings' });
    await over.until(() => over.texts().includes('‹ Settings'));
    expect(await over.back()).toBe(false);
    await over.screen.unmount();
  });
});

describe('links to a place', () => {
  const UI = ['https://app.whombat.com'];
  /** Where a link of the hosted app opens in the Home app. */
  const linked = (box: string, path: string): Params => {
    const link = homeLinkOf(`${UI[0]}/homebox/${box}${path}`, UI)?.home;
    if (link?.to !== 'box') throw new Error(`no home at ${path}`);
    return homeOnlyRoutes(homeOnlyStartOf(link))[0]?.params as Params;
  };

  it('opens each place, Devices in Rooms and the automations in Routines', async () => {
    const at: [string, string][] = [
      ['', N.home],
      ['/rooms', N.rooms],
      ['/devices', N.rooms],
      ['/routines', N.routines],
      ['/automations', N.routines],
      ['/energy', N.energy],
      ['/activity', N.activity],
    ];
    for (const [path, place] of at) {
      const here = hereFor({ dashboards: 'family' });
      const home = await open(here, linked(here.box, path));
      await home.until(() => home.chosen('bar').length > 0);
      expect(home.chosen('bar'), path).toEqual([place]);
      if (path === '/devices') await home.until(() => home.chosen('page').length > 0);
      if (path === '/devices') expect(home.chosen('page')).toEqual([W.tabs.devices]);
      await home.screen.unmount();
    }
  });

  it('opens a notification’s automations and devices the same way, and Home by its name on the start dashboard', async () => {
    const here = hereFor({ dashboards: 'family' });
    const automations = homePushRoute(here.box, { to: 'automations' });
    const routines = await open(here, automations?.params as Params);
    // The automations come first, then what the person prefers.
    const preferences = homeHouseholdWords('en').routines.preferences;
    await routines.until(
      () => routines.texts().includes('Afternoon sun') && routines.texts().includes(preferences),
    );
    expect(routines.texts().indexOf('Afternoon sun')).toBeLessThan(routines.texts().indexOf(preferences));
    expect(routines.chosen('bar')).toEqual([N.routines]);
    await routines.screen.unmount();

    const devices = await open(here, homePushRoute(here.box, { to: 'devices' })?.params as Params);
    await devices.until(() => devices.chosen('page').includes(W.tabs.devices));
    await devices.screen.unmount();

    const home = await open(here, { tab: 'home' });
    await home.until(() => onDashboard(home));
    expect(await home.back()).toBe(false);
    await home.screen.unmount();
  });
});

describe('the bar’s room', () => {
  const end = (home: Drawn, list: 'ScrollView' | 'FlatList') =>
    Math.max(
      ...home.screen
        .all(list)
        .map((n) => Number([n.props.contentContainerStyle].flat()[0]?.paddingBottom ?? 0)),
    );

  it('keeps the system’s area at the bottom itself, and gives it back while the keyboard is up', async () => {
    for (const [dashboards, list] of [
      ['family', 'FlatList'],
      ['none', 'ScrollView'],
    ] as const) {
      const home = await open(hereFor({ dashboards }));
      await home.until(() => home.chosen('bar').length > 0 && home.screen.all(list).length > 0);
      if (dashboards === 'family') await home.until(() => onDashboard(home));
      const bar = home.view('home-places')?.props.style as { paddingBottom: number };
      expect(bar.paddingBottom).toBeGreaterThanOrEqual(phone.inset);
      const over = end(home, list);
      await keyboard('keyboardDidShow');
      expect(home.labels('bar')).toEqual([]);
      expect(end(home, list)).toBe(over + phone.inset);
      await keyboard('keyboardDidHide');
      expect(home.labels('bar')).toEqual(PLACES);
      expect(end(home, list)).toBe(over);
      await home.screen.unmount();
    }
  });

  it('fits its words at the largest text size and says them whole, in both languages, on a target of 48', async () => {
    for (const locale of ['en', 'nl']) {
      const nav = homeHouseholdWords(locale).nav;
      const home = await open(hereFor(), {}, locale);
      await home.until(() => home.chosen('bar').length > 0);
      expect(home.labels('bar')).toEqual([nav.home, nav.rooms, nav.routines, nav.energy, nav.activity]);
      for (const tab of home.tabs('bar')) {
        const [word] = tab.findAll((n) => String(n.type) === 'Text');
        // Larger text is drawn smaller again where the word would not fit, instead of being cut.
        expect(word?.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
        const box = [tab.props.style].flat()[0] as { minHeight: number; minWidth: number };
        expect(Math.min(box.minHeight, box.minWidth)).toBeGreaterThanOrEqual(48);
      }
      await home.screen.unmount();
    }
  });
});

describe('a Home box below 2.13', () => {
  it('has no bar, keeps its row of tabs and leaves Back alone', async () => {
    const home = await open(hereFor({ minor: 12 }), { tab: 'devices' });
    await home.until(() => home.labels('page').length > 0);
    expect(home.labels('bar')).toEqual([]);
    expect(home.labels('page').slice(0, 4)).toEqual([
      W.tabs.rooms,
      W.tabs.devices,
      W.tabs.energy,
      R.tab.label,
    ]);
    expect(home.chosen('page')).toEqual([W.tabs.devices]);
    expect(await home.back()).toBe(false);
    await home.screen.unmount();
  });
});
