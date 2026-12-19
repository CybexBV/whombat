/**
 * Whombat Home's automations and scenes on the phone, drawn over the made-up shared Home box (Home API 2.1): the
 * Automations tab shows only where the Home box runs them, a member reads them without switches, a switch waits for
 * the Home box's answer before it settles, Delete asks first, a scene press says how it went, and a room shows its
 * scenes and its automations. A Home box that doesn't know this phone says so, and offers the person's passkey.
 */
import { homeBoxWords, homeRuleEditorWords, homeRulesWords } from '@whombat/client/home-box';
import {
  type DiscoveredDevice,
  type HomeAppApi,
  type HomeTeaching,
  homeAppApi,
  homeBoxAppWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDiscoveryWords,
  homeFlowsWords,
  homeHandoffWords,
  homeHouseholdWords,
  homeMoveWords,
  homeOperationWords,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
  homeWorkshopWords,
  memoryOwnHomeBoxStore,
  type TeachingPanel,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import * as homeReact from '@whombat/client/home-box-app/react';
import {
  PasskeyCancelled,
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
} from '@whombat/client/managed';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { demoHomeBox } from '../../fixtures/homeBox';
import { type HomeDevice, HomeDeviceContext } from '../../homeBoxApp/device';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { HomeChatHost } from '../../homeBoxApp/questionHost';
import { memoryHomeIdentityStore } from '../../homeBoxApp/stores';
import { ManagedContext, type ManagedContextValue } from '../../managed/context';
import { openSignInPage } from '../../managed/openSignInPage';
import {
  type OperationReviewsOptions,
  operationsAnswer,
  reviewDigest,
} from '../../test/homeOperationReviews';
import { renderOnPhone } from '../../test/render';
import { HomeRoomScreen } from './HomeRoomScreen';
import { HomeRuleEditScreen, HomeSceneEditScreen } from './HomeRuleEditor';
import { HomeRuleScreen } from './HomeRuleScreen';
import { HomeScreen } from './HomeScreen';
import { HomeLearningSettings, HomeTeachingPanel } from './HomeTeaching';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
// The move's card and line open its page through the app's navigation, which a test doesn't load.
const appNavigation = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: appNavigation.navigate, goBack: () => {}, canGoBack: () => true }),
}));
// The page's frame (its back row, the Places button and the room at the bottom) is every page's; drawn plainly here.
vi.mock('../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    BackBar: ({ label }: { label: string }) => createElement(T, null, label),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The place states draw the agent's figure, which a test can't load; plain stand-ins with the same words.
vi.mock('../../ui/place', async () => {
  const { createElement, Fragment } = await import('react');
  const { Pressable: P, Text: T } = await import('react-native');
  return {
    PlaceState: ({
      title,
      line,
      action,
    }: {
      title: string;
      line?: string | null;
      action?: { label: string; onPress: () => void };
    }) =>
      createElement(
        Fragment,
        null,
        createElement(T, null, title),
        line ? createElement(T, null, line) : null,
        action
          ? createElement(P, {
              accessibilityRole: 'button',
              accessibilityLabel: action.label,
              onPress: action.onPress,
            })
          : null,
      ),
  };
});
// The test's React Native draws no SVG.
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('./TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
// The person's other Whombats: none here.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const R = homeRulesWords('en');
const OW = homeOperationWords('en');
const E = homeRuleEditorWords('en');
const W = homeBoxWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

/**
 * The made-up shared Home box as its pages see it. `minor` says another Home API 2.x; `hold` keeps the Home box's
 * answer to a switch back until the test lets it through; `reviews` shapes what it answers `rules.operations` with
 * (2.28). Every call asked is kept in `asked`.
 */
function hereFor(
  as: FakeHomePerson,
  options: {
    minor?: number;
    hold?: boolean;
    burst?: boolean;
    burstPeer?: string;
    reviews?: OperationReviewsOptions;
  } = {},
) {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    options.minor !== undefined && opened.phase === 'open'
      ? { ...opened, api: { ...opened.api, minor: options.minor } }
      : opened;
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.session);
  const held: (() => void)[] = [];
  const asked: { call: string; input: Record<string, unknown> }[] = [];
  const digests = new Map<string, string>();
  const reviewed = (of: Parameters<typeof reviewDigest>[0]) => {
    const digest = digests.get(reviewDigest(of));
    if (!digest) throw Error('missing demo review');
    return digest;
  };
  const app: HomeAppApi = {
    ...base,
    call: ((call, input) => {
      asked.push({ call, input: input as Record<string, unknown> });
      if (options.burstPeer && call === 'rules') {
        return base.call('rules', {}).then((out) => ({
          ...out,
          rules: out.rules.map((row) =>
            row.rule === options.burstPeer
              ? { ...row, burst: { part: 'do', commands: 24, max: 20, windowMs: 1000, perDevice: false } }
              : row,
          ),
        }));
      }
      if (options.burst && call === 'rule') {
        return base.call(call, input).then((row) => ({
          ...row,
          burst: { part: 'do', commands: 24, max: 20, windowMs: 1000, perDevice: false },
        }));
      }
      if (call === 'rules.operations') {
        const fixture = operationsAnswer(input as Record<string, unknown>, options.reviews);
        if (!fixture.review || options.reviews?.together || !fixture.review.accepts)
          return Promise.resolve(fixture);
        const of = fixture.review.of;
        return base.call('rules.operations', { view: 'review', of, limit: 1 }).then((actual) => {
          if (actual.status !== 'review') throw Error('missing demo review');
          digests.set(reviewDigest(of), actual.review.digest);
          return {
            ...fixture,
            review: {
              ...fixture.review,
              digest: actual.review.digest,
              next: fixture.review?.next ? { ...fixture.review.next, digest: actual.review.digest } : null,
            },
          };
        });
      }
      return options.hold && call === 'rules.switch'
        ? new Promise((resolve, reject) => held.push(() => void base.call(call, input).then(resolve, reject)))
        : base.call(call, input);
    }) as HomeAppApi['call'],
  };
  const here: HomeBoxHere = {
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
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
  const release = () => {
    for (const go of held.splice(0)) go();
  };
  const rule = (named: string) => {
    const row = fake.rules.rows().find((r) => r.name === named);
    if (!row) throw new Error(`no automation ${named}`);
    return row.rule;
  };
  const sent = (call: string) => asked.filter((a) => a.call === call).map((a) => a.input);
  return { here, fake, release, rule, sent, reviewed };
}

function navigationStub() {
  return {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    setParams: vi.fn(),
  };
}

/** The person's Whombat around a Home box's page, as in the app; `device` the phone's part of Whombat Home. */
function phonePage(here: HomeBoxHere | null, page: ReactNode) {
  const inWhombat = (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {page}
    </BurrowProvider>
  );
  return here ? <HomeBoxHereProvider value={here}>{inWhombat}</HomeBoxHereProvider> : inWhombat;
}

async function drawIn(
  here: HomeBoxHere | null,
  page: ReactNode,
  device: HomeDevice | null = null,
  nodeMock?: (element: { type: unknown; props: Record<string, unknown> }) => unknown,
) {
  const inBox = phonePage(here, page);
  const screen = await renderOnPhone(
    device ? <HomeDeviceContext.Provider value={device}>{inBox}</HomeDeviceContext.Provider> : inBox,
    { inner: createFixtureFetch(), ...(nodeMock ? { nodeMock } : {}) },
  );
  await screen.settle();
  await screen.settle();
  return screen;
}

async function drawHome(here: HomeBoxHere | null, tab?: string, device: HomeDevice | null = null) {
  const navigation = navigationStub();
  const screen = await drawIn(
    here,
    <HomeScreen
      navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
      route={{ key: 'home', name: 'Home', params: { tab, back: 'Chat' } }}
    />,
    device,
  );
  return { screen, navigation };
}

/** Home as the app's navigator keeps it: a tab chosen with `setParams` draws the same page with its new params. */
function RoutedHome({ navigation, tab }: { navigation: ReturnType<typeof navigationStub>; tab: string }) {
  const [params, setParams] = useState<Record<string, unknown>>({ tab, back: 'Chat' });
  navigation.setParams.mockImplementation((next: Record<string, unknown>) =>
    setParams((was) => ({ ...was, ...next })),
  );
  return (
    <HomeScreen
      navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
      route={{ key: 'home', name: 'Home', params: params as never }}
    />
  );
}

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
/** The made-up Home box's devices report back after a moment, as real ones do: waits for it, in real time. */
const until = async (check: () => boolean, ms = 6000) => {
  for (let waited = 0; waited < ms && !check(); waited += 50)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
};
const tabLabels = (screen: Drawn) =>
  screen
    .all('Pressable')
    .filter((n) => n.props.accessibilityRole === 'tab')
    .map((n) => String(n.props.accessibilityLabel));
const switches = (screen: Drawn) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'switch');
/** Switch on in the review a switch on opens (2.28), once every step was read. */
async function switchOnReviewed(screen: Drawn, label: string = OW.sheet.switchOn) {
  const go = () => screen.buttons().find((b) => b.label === label);
  await until(() => go()?.disabled === false);
  expect(go()?.disabled).toBe(false);
  await go()?.press();
  await screen.settle();
}

describe('Home’s automations on the phone', () => {
  it('offers an owner, not a member, to ask their Whombat on the website, and opens nothing before they say so', async () => {
    const w = homeQuestionWords('en');
    const hw = homeHandoffWords('en');
    const call = vi.fn();
    // A Whombat's session above Home's pages is never read: the host hides it.
    const managed = {
      applianceId: 'box',
      applianceName: 'Mine',
      connection: { status: 'open' },
      session: { state: () => ({ status: 'open', info: { channel: 'app' } }), call },
    } as unknown as ManagedContextValue;
    const page = (
      <ManagedContext.Provider value={managed}>
        <HomeChatHost>
          <HomeScreen
            navigation={navigationStub() as unknown as ComponentProps<typeof HomeScreen>['navigation']}
            route={{ key: 'home', name: 'Home', params: { tab: 'automations', back: 'Chat' } }}
          />
        </HomeChatHost>
      </ManagedContext.Provider>
    );
    const member = await drawIn(hereFor('member').here, page);
    expect(member.texts()).not.toContain(w.newRule);
    await member.unmount();
    const owner = await drawIn(hereFor('owner').here, page);
    const ask = owner.buttons().find((button) => button.label === w.newRule);
    expect(ask).toBeDefined();
    await ask?.press();
    await owner.settle();
    expect(owner.texts()).toContain(hw.private);
    expect(owner.buttons().some((button) => button.label === hw.open)).toBe(true);
    expect(call).not.toHaveBeenCalled();
    expect(openSignInPage).not.toHaveBeenCalled();
    await owner.unmount();
  });

  it('has the Automations tab only where the Home box runs automations', async () => {
    const shared = await drawHome(hereFor('owner').here);
    expect(tabLabels(shared.screen)).toContain(R.tab.label);
    // It comes after Energy.
    const labels = tabLabels(shared.screen);
    expect(labels.indexOf(R.tab.label)).toBeGreaterThan(labels.findIndex((l) => l.startsWith(W.tabs.energy)));
    await shared.screen.unmount();

    const older = await drawHome(hereFor('owner', { minor: 0 }).here);
    expect(tabLabels(older.screen).length).toBeGreaterThan(0);
    expect(tabLabels(older.screen)).not.toContain(R.tab.label);
    await older.screen.unmount();

    // A Whombat's own Home runs none.
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const own = await drawHome(null);
    expect(tabLabels(own.screen).length).toBeGreaterThan(0);
    expect(tabLabels(own.screen)).not.toContain(R.tab.label);
    await own.screen.unmount();
  });

  it('gives a member the automations to read, with On and Off words and no switches', async () => {
    const member = await drawHome(hereFor('member').here, 'automations');
    expect(member.screen.texts()).toContain('Afternoon sun');
    expect(switches(member.screen)).toHaveLength(0);
    expect(member.screen.texts()).toContain(R.tab.on);
    expect(member.screen.texts().some((t) => t.includes(R.tab.closingEditorMember))).toBe(true);
    await member.screen.unmount();

    const owner = await drawHome(hereFor('owner').here, 'automations');
    expect(switches(owner.screen).length).toBeGreaterThan(0);
    await owner.screen.unmount();
  });

  it('takes an owner from beside New automation straight to Templates and helpers, after every automation', async () => {
    const jump = homeWorkshopWords('en').templates.jump;
    const member = await drawHome(hereFor('member').here, 'automations');
    expect(member.screen.buttons().map((b) => b.label)).not.toContain(jump);
    await member.screen.unmount();

    const scrollTo = vi.fn();
    const navigation = navigationStub();
    const screen = await drawIn(
      hereFor('owner').here,
      <HomeScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
        route={{ key: 'home', name: 'Home', params: { tab: 'automations', back: 'Chat' } }}
      />,
      null,
      (element) => (element.type === 'ScrollView' ? { scrollTo } : null),
    );
    await screen.settle();
    const labels = screen.buttons().map((b) => b.label);
    // Right after New automation, before the first automation's own buttons.
    expect(labels.indexOf(jump)).toBe(labels.indexOf(E.open.newRule) + 1);
    const workshop = screen.all('View').find((n) => n.props.testID === 'home-workshop');
    expect(workshop).toBeDefined();
    await act(async () => {
      workshop?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 2400, width: 390, height: 900 } } });
    });
    await screen
      .buttons()
      .find((b) => b.label === jump)
      ?.press();
    expect(scrollTo).toHaveBeenCalledWith({ y: 2392, animated: true });
    // The closing line says owners change automations themselves, not that they need an assistant.
    expect(screen.texts().some((t) => t.includes(R.tab.closingEditor))).toBe(true);
    await screen.unmount();
  });

  it('takes an owner from beside Templates and helpers straight to Flows and Scripts, after Groups', async () => {
    const flowsJump = homeFlowsWords('en').card.jump;
    const workshopJump = homeWorkshopWords('en').templates.jump;
    const member = await drawHome(hereFor('member').here, 'automations');
    expect(member.screen.buttons().map((b) => b.label)).not.toContain(flowsJump);
    await member.screen.unmount();
    // Below 2.36 there are no flows to go to; Templates and helpers keep their way.
    const older = await drawHome(hereFor('owner', { minor: 35 }).here, 'automations');
    const olderLabels = older.screen.buttons().map((b) => b.label);
    expect(olderLabels).toContain(workshopJump);
    expect(olderLabels).not.toContain(flowsJump);
    expect(older.screen.all('View').some((n) => n.props.testID === 'home-flows-place')).toBe(false);
    await older.screen.unmount();

    const scrollTo = vi.fn();
    const screen = await drawIn(
      hereFor('owner').here,
      <HomeScreen
        navigation={navigationStub() as unknown as ComponentProps<typeof HomeScreen>['navigation']}
        route={{ key: 'home', name: 'Home', params: { tab: 'automations', back: 'Chat' } }}
      />,
      null,
      (element) => (element.type === 'ScrollView' ? { scrollTo } : null),
    );
    await screen.settle();
    const labels = screen.buttons().map((b) => b.label);
    expect(labels.indexOf(workshopJump)).toBe(labels.indexOf(E.open.newRule) + 1);
    expect(labels.indexOf(flowsJump)).toBe(labels.indexOf(workshopJump) + 1);
    const views = screen.all('View');
    const workshop = views.find((n) => n.props.testID === 'home-workshop');
    const place = views.find((n) => n.props.testID === 'home-flows-place');
    expect(place?.findAll((n) => n.props.testID === 'home-flows').length).toBeGreaterThan(0);
    // Pressed before the page laid Flows out, it stays put rather than guessing.
    await screen
      .buttons()
      .find((b) => b.label === flowsJump)
      ?.press();
    expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ animated: true }));
    // Templates, helpers and Groups take thousands of points before Flows start.
    await act(async () => {
      workshop?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 2400, width: 390, height: 2600 } } });
      place?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 5014, width: 390, height: 900 } } });
    });
    await screen
      .buttons()
      .find((b) => b.label === flowsJump)
      ?.press();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 5006, animated: true });
    await screen
      .buttons()
      .find((b) => b.label === workshopJump)
      ?.press();
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 2392, animated: true });
    await screen.unmount();
  });

  it('opens another tab at its top, and leaves the page where it was on a redraw or after an automation’s page', async () => {
    const scrollTo = vi.fn();
    const toTop = () =>
      scrollTo.mock.calls.filter(([to]) => to && to.y === 0 && to.animated === false).length;
    const { here } = hereFor('owner');
    const navigation = navigationStub();
    const page = <RoutedHome navigation={navigation} tab="routines" />;
    const screen = await drawIn(here, page, null, (element) =>
      element.type === 'ScrollView' ? { scrollTo } : null,
    );
    await screen.settle();
    const tabNamed = (label: string) =>
      screen
        .all('Pressable')
        .find(
          (n) => n.props.accessibilityRole === 'tab' && String(n.props.accessibilityLabel).startsWith(label),
        );
    const pick = async (label: string) => {
      await act(async () => {
        tabNamed(label)?.props.onPress?.({});
      });
      await screen.settle();
    };
    expect(tabNamed(homeHouseholdWords('en').nav.routines)?.props.accessibilityState).toMatchObject({
      selected: true,
    });
    scrollTo.mockClear();

    // Routines to Automations, as the person scrolled down Routines first: Automations opens at its top.
    await pick(R.tab.label);
    expect(navigation.setParams).toHaveBeenCalledWith({ tab: 'automations' });
    expect(tabNamed(R.tab.label)?.props.accessibilityState).toMatchObject({ selected: true });
    expect(toTop()).toBe(1);

    // Drawn again as it is, the tab chosen again, and back from an automation's page: the page stays put.
    await screen.rerender(phonePage(here, page));
    await screen.settle();
    await pick(R.tab.label);
    await act(async () => {
      screen
        .all('Pressable')
        .find((n) => n.props.accessibilityRole === 'link' && n.props.accessibilityLabel === 'Afternoon sun')
        ?.props.onPress?.({});
    });
    expect(navigation.push).toHaveBeenCalledWith(
      'HomeRule',
      expect.objectContaining({ rule: expect.any(String) }),
    );
    await screen.rerender(phonePage(here, page));
    await screen.settle();
    expect(toTop()).toBe(1);

    // A tab chosen from within another (a link in a tab, a notice) goes through the same params.
    await act(async () => {
      navigation.setParams({ tab: 'devices' });
    });
    await screen.settle();
    expect(toTop()).toBe(2);
    await screen.unmount();
  });

  it('keeps a switch busy until the Home box answers, then shows the answer', async () => {
    const { here, release } = hereFor('owner', { hold: true });
    const { screen } = await drawHome(here, 'automations');
    const sun = () =>
      switches(screen).find((n) => String(n.props.accessibilityLabel).includes('Afternoon sun'));
    expect(sun()?.props.accessibilityState).toMatchObject({ checked: true, busy: false });

    await act(async () => {
      sun()?.props.onPress?.({});
    });
    expect(sun()?.props.accessibilityState).toMatchObject({ checked: false, busy: true });
    expect(sun()?.props.disabled).toBe(true);
    // Switching it off hands Home Assistant its own version back, and the row says so while it waits.
    expect(screen.texts()).toContain(R.ha.switchingOn);

    release();
    await screen.settle();
    await screen.settle();
    expect(sun()?.props.accessibilityState).toMatchObject({ checked: false, busy: false });
    expect(screen.texts()).not.toContain(R.ha.switchingOn);
    await screen.unmount();
  });

  it('asks before it deletes an automation', async () => {
    const { here, fake, rule } = hereFor('owner');
    const id = rule('Afternoon sun');
    const navigation = navigationStub();
    const ask = vi.spyOn(Alert, 'alert');
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: id, back: R.tab.label } }}
      />,
    );
    expect(screen.texts()).toContain('Afternoon sun');
    expect(screen.texts()).toContain(R.page.lately);
    expect(screen.texts()).toContain(R.page.takesOver);
    const remove = screen.buttons().find((b) => b.label === R.page.delete);
    expect(remove).toBeDefined();
    await remove?.press();
    // Pressing Delete only asks: the automation is still there until the person says Delete.
    expect(ask).toHaveBeenCalledTimes(1);
    const [question, , choices] = ask.mock.calls[0] ?? [];
    expect(question).toContain('Afternoon sun');
    expect(fake.rules.rows().some((r) => r.rule === id)).toBe(true);
    const yes = (choices as { text: string; style?: string; onPress?: () => void }[]).find(
      (c) => c.style === 'destructive',
    );
    expect(yes?.text).toBe(R.page.deleteYes);
    await act(async () => {
      yes?.onPress?.();
    });
    await screen.settle();
    expect(fake.rules.rows().some((r) => r.rule === id)).toBe(false);
    expect(navigation.goBack).toHaveBeenCalled();
    ask.mockRestore();
    await screen.unmount();
  });

  it('gives the move’s line on the tab while Home Assistant still runs some, with Open for an owner only', async () => {
    const kick = homeMoveWords('en').kick;
    const open = `${homeMoveWords('en').open}: ${kick}`;
    const { here } = hereFor('owner');
    const owner = await drawHome(here, 'automations');
    expect(owner.screen.all('View').some((n) => n.props.testID === 'home-move-rules')).toBe(true);
    expect(owner.screen.texts()).toContain(kick);
    appNavigation.navigate.mockClear();
    await owner.screen
      .buttons()
      .find((b) => b.label === open)
      ?.press();
    expect(appNavigation.navigate).toHaveBeenCalledWith('HomeBoxMigrate', {
      box: here.box,
      back: R.tab.label,
    });
    await owner.screen.unmount();

    // A member reads where it stands; the move isn't theirs to open.
    const member = await drawHome(hereFor('member').here, 'automations');
    expect(member.screen.texts()).toContain(kick);
    expect(member.screen.buttons().map((b) => b.label)).not.toContain(open);
    await member.screen.unmount();
  });

  it('opens the move from an automation’s check line', async () => {
    const { here, fake, rule } = hereFor('owner');
    const night = rule('Good night');
    fake.rules.setCheck(night, {
      check: { state: 'waiting', matched: 1, differed: 0, since: '2026-12-07T00:00:00+01:00' },
    });
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: night, back: R.tab.label } }}
      />,
    );
    const check = screen.all('Pressable').find((n) => n.props.testID === 'home-rule-check');
    expect(check).toBeDefined();
    await act(async () => {
      check?.props.onPress?.({});
    });
    expect(navigation.navigate).toHaveBeenCalledWith('HomeBoxMigrate', { box: here.box, back: 'Good night' });
    expect(navigation.push).not.toHaveBeenCalledWith('HomeSwitchOver', expect.anything());
    await screen.unmount();
  });

  it('says a rule the app can’t show in full can’t be changed here, and offers no Edit', async () => {
    const { here, fake, rule } = hereFor('owner');
    const id = rule('Afternoon sun');
    fake.rules.setCheck(id, { editable: false });
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: id, back: R.tab.label } }}
      />,
    );
    expect(screen.texts()).toContain(R.lock.locked);
    expect(screen.texts()).toContain(R.lock.text);
    const edit = homeRuleEditorWords('en').open.edit;
    expect(screen.buttons().some((b) => b.label === edit || b.label.startsWith(`${edit} `))).toBe(false);
    await screen.unmount();
  });

  it('shows a room’s scenes and its automations, and says how a scene press went', async () => {
    const navigation = navigationStub();
    const screen = await drawIn(
      hereFor('owner').here,
      <HomeRoomScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRoomScreen>['navigation']}
        route={{ key: 'room', name: 'HomeRoom', params: { room: 'kitchen' } }}
      />,
    );
    const texts = () => screen.texts();
    // The room's scenes stand in its dusk header, as a group named for them, without a card title of their own.
    const banner = screen.all('View').find((n) => n.props.testID === 'room-banner');
    expect(
      banner?.findAll(
        (n) => n.props.accessibilityRole === 'list' && n.props.accessibilityLabel === R.scenes.label,
      ).length,
    ).toBeGreaterThan(0);
    expect(texts()).toContain(R.room.title);
    expect(texts()).toContain(R.room.all);
    // Automations here lists the kitchen's automations, which open on their own page.
    const automation = screen
      .all('Pressable')
      .find(
        (n) =>
          n.props.accessibilityRole === 'link' && n.props.accessibilityLabel === 'Dinner at half past six',
      );
    expect(automation).toBeDefined();
    await act(async () => {
      automation?.props.onPress?.({});
    });
    expect(navigation.push).toHaveBeenCalledWith(
      'HomeRule',
      expect.objectContaining({ rule: expect.any(String) }),
    );

    const dinner = screen.buttons().find((b) => b.label === 'Dinner');
    expect(dinner).toBeDefined();
    await dinner?.press();
    // The button spins while the Home box sets the scene; each light takes a moment to report back.
    expect(screen.buttons().find((b) => b.label === 'Dinner')?.disabled).toBe(true);
    const said = () =>
      screen
        .all('View')
        .filter((n) => n.props.accessibilityLiveRegion === 'polite' && n.props.accessible === true)
        .map((n) => String(n.props.accessibilityLabel ?? ''))
        .find((label) => label.startsWith('Dinner'));
    await until(() => said() !== undefined);
    // The line under the buttons says how it went, to a screen reader too.
    expect(said()).toBeDefined();
    expect(screen.texts()).toContain(said());
    await screen.unmount();
  });

  it('puts the whole home’s scenes under Rooms', async () => {
    const { screen } = await drawHome(hereFor('owner').here, 'rooms');
    expect(screen.texts()).toContain(R.scenes.title);
    expect(screen.texts()).toContain(R.scenes.wholeHome);
    await screen.unmount();
  });
});

describe('copying an automation to another room on the phone', () => {
  type Reuse = ReturnType<typeof homeReact.useHomeRuleReuse>;
  const useClosed = homeReact.useHomeRuleReuse;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('saves and undoes a disabled copy through the shared client and the demo Home box', async () => {
    const { here, fake, rule } = hereFor('owner');
    const page = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigationStub() as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: rule('Wake-up light'), homeBox: here.box } }}
      />,
    );
    const press = async (label: string) => {
      const button = page.buttons().find((b) => b.label === label);
      expect(button, label).toBeDefined();
      await button?.press();
      await page.settle();
    };
    await press('Copy to another room');
    await press('New room, Choose a room');
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    await press('Kitchen');
    const radio = page
      .all('Pressable')
      .find((n) => n.props.accessibilityRole === 'radio' && !n.props.disabled);
    expect(radio).toBeDefined();
    await act(async () => {
      radio?.props.onPress();
    });
    await press('Review copy');
    expect(page.texts().join(' ')).toContain('dining table light');
    await press('Save switched off');
    const copy = () => fake.rules.rows().find((r) => r.name === 'Wake-up light · Kitchen');
    expect(copy()).toMatchObject({ on: false, rooms: ['kitchen'] });
    await press('Undo');
    expect(copy()).toBeUndefined();
    await page.unmount();
  });

  async function drawCopy(as: FakeHomePerson = 'owner', minor = 20, name = 'Afternoon sun') {
    const { here, fake, rule } = hereFor(as, { minor });
    const id = rule(name);
    fake.rules.setCheck(id, { editable: false });
    const navigation = navigationStub();
    const page = (box: HomeBoxHere) =>
      phonePage(
        box,
        <HomeRuleScreen
          navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
          route={{ key: 'rule', name: 'HomeRule', params: { rule: id, homeBox: box.box } }}
        />,
      );
    // Use the hook's own localized words. No action reaches Home through this mock.
    const actions = {
      open: vi.fn(),
      close: vi.fn(),
      chooseRoom: vi.fn(),
      setName: vi.fn(),
      choose: vi.fn(),
      review: vi.fn(),
      back: vi.fn(),
      save: vi.fn(),
      undo: vi.fn(),
    };
    let state: Partial<Reuse> = {};
    const hook = vi.spyOn(homeReact, 'useHomeRuleReuse').mockImplementation((...params) => ({
      ...useClosed(...params),
      ...state,
      ...actions,
    }));
    const screen = await renderOnPhone(page(here), { inner: createFixtureFetch(), locale: 'nl' });
    await screen.settle();
    await screen.settle();
    const show = async (patch: Partial<Reuse>) => {
      state = { ...state, ...patch };
      await screen.rerender(page(here));
    };
    const button = (label: string) => screen.buttons().find((b) => b.label === label);
    const words = () => {
      const first = hook.mock.results[0];
      if (first?.type !== 'return') throw new Error('The copy button did not render');
      return first.value.words;
    };
    return { screen, show, button, actions, hook, id, here, navigation, page, words };
  }

  it.each([
    ['member', 20, 'Afternoon sun'],
    ['admin', 19, 'Afternoon sun'],
    ['owner', 20, 'Energy manager'],
  ] as const)('leaves copying out for %s on 2.%i with %s', async (as, minor, name) => {
    const { screen, hook } = await drawCopy(as, minor, name);
    expect(screen.texts()).toContain(name);
    expect(hook).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('allows an admin to copy a locked step rule while connected, with no automatic choices', async () => {
    const { screen, show, button, actions, hook, id, here, page, words } = await drawCopy('admin');
    expect(hook).toHaveBeenCalledWith(here.app, id, 'nl');
    const w = words();
    await button(w.copy)?.press();
    expect(actions.open).toHaveBeenCalledOnce();
    await show({ phase: 'select', source: 'Afternoon sun', origin: 'Study', rooms: [] });
    expect(screen.texts()).toContain(w.noRooms);
    await show({ rooms: [{ room: 'hall', name: 'Hall' }] });
    await button(`${w.room}, ${w.chooseRoom}`)?.press();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    await button('Hall')?.press();
    expect(actions.chooseRoom).toHaveBeenCalledWith('hall');
    await show({
      room: 'hall',
      name: 'Afternoon hall',
      canReview: false,
      slots: [
        {
          from: { value: 'desk', name: 'Desk' },
          read: false,
          write: true,
          role: 'Lamp',
          selected: '',
          candidates: [{ value: 'sconce', name: 'Sconce', conflict: false }],
        },
        {
          from: { value: 'floor', name: 'Floor' },
          read: false,
          write: true,
          role: 'Lamp',
          selected: '',
          candidates: [{ value: 'spot', name: 'Spot', conflict: true }],
        },
        {
          from: { value: 'sun', name: 'Sun' },
          read: true,
          write: false,
          role: 'Sensor',
          selected: '',
          candidates: [],
        },
      ],
    });
    const name = screen.all('TextInput').find((n) => n.props.accessibilityLabel === w.name);
    await act(async () => {
      name?.props.onChangeText('Hall light');
    });
    expect(actions.setName).toHaveBeenCalledWith('Hall light');
    expect(screen.texts()).toEqual(expect.arrayContaining([w.empty, w.conflict, 'Spot']));
    const radios = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');
    expect(radios).toHaveLength(2);
    expect(radios.every((n) => !n.props.accessibilityState.checked)).toBe(true);
    expect(radios[0]?.props.disabled).toBe(false);
    expect(radios[1]?.props.disabled).toBe(true);
    expect(actions.choose).not.toHaveBeenCalled();
    await act(async () => {
      radios[0]?.props.onPress();
    });
    expect(actions.choose).toHaveBeenCalledWith('desk', 'sconce');
    expect(button(w.review)?.disabled).toBe(true);
    await button(w.cancel)?.press();
    expect(actions.close).toHaveBeenCalledOnce();
    await screen.rerender(page({ ...here, state: { phase: 'connecting' } }));
    expect(button(w.cancel)).toBeUndefined();
    expect(button(w.copy)).toBeUndefined();
    await screen.unmount();
  });

  it('reviews each match and every indented step, then offers Undo or the copy in the same Home', async () => {
    const { screen, show, button, actions, words, here, navigation } = await drawCopy();
    const w = words();
    await show({ phase: 'unavailable' });
    await button(w.retry)?.press();
    expect(actions.open).toHaveBeenCalledOnce();
    await show({
      phase: 'select',
      source: 'Afternoon sun',
      origin: 'Study',
      evidence: '12 Dec',
      name: 'Hall light',
      rooms: [{ room: 'hall', name: 'Hall' }],
      room: 'hall',
      canReview: true,
      slots: [
        {
          from: { value: 'sun', name: 'Sun' },
          read: true,
          write: false,
          role: 'Sensor',
          selected: 'lux',
          candidates: [{ value: 'lux', name: 'Lux', conflict: false }],
        },
        {
          from: { value: 'desk', name: 'Desk' },
          read: false,
          write: true,
          role: 'Lamp',
          selected: 'sconce',
          candidates: [{ value: 'sconce', name: 'Sconce', conflict: false }],
        },
      ],
    });
    await button(w.review)?.press();
    expect(actions.review).toHaveBeenCalledOnce();
    const lines = ['At sunset', '  If dark', '    Switch on', '  If dark'];
    await show({ phase: 'review', lines, seconds: 24, timing: '90 s', canSave: true });
    expect(screen.texts()).toEqual(
      expect.arrayContaining([
        'Sun → Lux',
        'Desk → Sconce',
        '12 Dec',
        lines.join('\n'),
        '90 s',
        w.off,
        `${w.expires} 24s`,
      ]),
    );
    expect(screen.texts()).toContain(`${w.to} · Hall`);
    expect(screen.texts()).toContain('Hall light');
    expect(button(w.save)?.disabled).toBe(false);
    await button(w.save)?.press();
    expect(actions.save).toHaveBeenCalledOnce();
    await show({ busy: true });
    expect(button(w.save)?.disabled).toBe(true);
    expect(button(w.cancel)?.disabled).toBe(true);
    await show({ busy: false, seconds: 0, canSave: false, error: 'Expired' });
    expect(button(w.save)?.disabled).toBe(true);
    expect(screen.texts()).toContain('Expired');
    await button(w.back)?.press();
    expect(actions.back).toHaveBeenCalledOnce();
    await show({ phase: 'saved', created: 'copy', error: null });
    expect(screen.texts()).toContain(w.saved);
    await button(w.undo)?.press();
    expect(actions.undo).toHaveBeenCalledOnce();
    await show({ phase: 'undone', created: null });
    expect(screen.texts()).toContain(w.undone);
    expect(button(w.openCopy)).toBeUndefined();
    await show({ phase: 'saved', created: 'copy' });
    await button(w.openCopy)?.press();
    expect(actions.close).toHaveBeenCalledOnce();
    expect(navigation.push).toHaveBeenCalledWith('HomeRule', {
      rule: 'copy',
      back: 'Afternoon sun',
      homeBox: here.box,
    });
    await screen.unmount();
  });
});

describe('making and changing automations and scenes on the phone', () => {
  it('opens the editor from the tab, and saves a change the Home box has read', async () => {
    const { here, fake, rule, sent, reviewed } = hereFor('owner');
    const tab = await drawHome(here, 'automations');
    await tab.screen
      .buttons()
      .find((b) => b.label === E.open.newRule)
      ?.press();
    expect(tab.navigation.push).toHaveBeenCalledWith(
      'HomeRuleEdit',
      expect.objectContaining({ homeBox: here.box }),
    );
    // A program of the Home box's own has no Edit; a rule of steps has.
    expect(tab.screen.buttons().some((b) => b.label === `${E.open.edit} Good night`)).toBe(true);
    expect(tab.screen.buttons().some((b) => b.label === `${E.open.edit} Energy manager`)).toBe(false);
    await tab.screen.unmount();

    const id = rule('Good night');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleEditScreen>['navigation']}
        route={{ key: 'edit', name: 'HomeRuleEdit', params: { rule: id, homeBox: here.box } }}
      />,
    );
    const save = () => screen.buttons().find((b) => b.label === E.save.save);
    await until(() => save()?.disabled === false);
    const name = screen.all('TextInput').find((n) => n.props.accessibilityLabel === E.rule.name);
    await act(async () => {
      name?.props.onChangeText?.('Good night, all');
    });
    // The Home box reads the changed form again before Save is offered.
    expect(save()?.disabled).toBe(true);
    await until(() => save()?.disabled === false);
    await save()?.press();
    await screen.settle();
    expect(fake.rules.rows().find((r) => r.rule === id)?.name).toBe('Good night, all');
    // The save names the review of the draft it saved (2.28).
    const [saved] = sent('rules.save');
    expect(saved?.reviewed).toBe(reviewed({ of: 'draft', draft: saved?.draft as string }));
    expect(navigation.goBack).toHaveBeenCalled();
    await screen.unmount();
  });

  it('reviews a room request and saves it switched off from the phone', async () => {
    const { here, fake } = hereFor('owner');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleEditScreen>['navigation']}
        route={{ key: 'new', name: 'HomeRuleEdit', params: { homeBox: here.box } }}
      />,
    );
    const request = () => screen.all('TextInput').find((n) => n.props.testID === 'home-routine-request');
    const button = (label: string) => screen.buttons().find((b) => b.label === label);
    await until(() => !!request());
    await act(async () => request()?.props.onChangeText?.(E.request.example.replace('hall', 'kitchen')));
    await button(E.request.preview)?.press();
    await until(() => !!button(E.request.use));
    await button(E.request.use)?.press();
    await until(() => button(E.save.save)?.disabled === false);
    await button(E.save.save)?.press();
    await screen.settle();
    expect(fake.rules.rows().find((r) => r.name === 'Kitchen lights off')?.on).toBe(false);
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('makes a scene from how the room is now', async () => {
    const { here } = hereFor('owner');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeSceneEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeSceneEditScreen>['navigation']}
        route={{ key: 'scene', name: 'HomeSceneEdit', params: { room: 'kitchen', roomName: 'Kitchen' } }}
      />,
    );
    await until(() => screen.buttons().some((b) => b.label === E.scene.useNow));
    const name = screen.all('TextInput').find((n) => n.props.accessibilityLabel === E.scene.name);
    await act(async () => {
      name?.props.onChangeText?.('Late');
    });
    await screen
      .buttons()
      .find((b) => b.label === E.scene.useNow)
      ?.press();
    const save = () => screen.buttons().find((b) => b.label === E.save.save);
    await until(() => save()?.disabled === false);
    await save()?.press();
    await screen.settle();
    const scenes = (await here.app.call('scenes', { room: 'kitchen' })).scenes;
    expect(scenes.some((x) => x.name === 'Late')).toBe(true);
    expect(navigation.goBack).toHaveBeenCalled();
    await screen.unmount();
  });
});

describe('what an automation sends, on the phone (Home API 2.28)', () => {
  const buttonOf = (screen: Drawn, label: string) => screen.buttons().find((b) => b.label === label);

  it('opens the review on switch on, reads every page, and names it', async () => {
    const { here, fake, rule, sent, reviewed } = hereFor('owner', { reviews: { limit: 2 } });
    const night = rule('Good night');
    const { screen } = await drawHome(here, 'automations');
    const sw = () => switches(screen).find((n) => String(n.props.accessibilityLabel).includes('Good night'));
    await act(async () => {
      sw()?.props.onPress?.({});
    });
    // Nothing is sent before the person saw what it does.
    expect(sent('rules.switch')).toHaveLength(0);
    await until(() => buttonOf(screen, OW.sheet.switchOn)?.disabled === false);
    const pages = sent('rules.operations').map((a) => (a.page as { from: number } | undefined)?.from ?? 0);
    expect(pages).toEqual([0, 2]);
    expect(screen.all('View').some((n) => n.props.testID === 'home-operation-summary-ok')).toBe(true);
    await switchOnReviewed(screen);
    await until(() => fake.rules.rows().find((r) => r.rule === night)?.on === true);
    expect(sent('rules.switch')[0]).toMatchObject({
      rule: night,
      on: true,
      reviewed: reviewed({ of: 'rule', rule: night }),
    });
    await screen.unmount();
  });

  it('holds a group switch when only the other automation exceeds the limit', async () => {
    const probe = hereFor('owner');
    const night = probe.rule('Good night');
    const blinds = probe.rule('Blinds closed at night');
    const { here, sent } = hereFor('owner', {
      burstPeer: blinds,
      reviews: { together: { [night]: [blinds] } },
    });
    const { screen } = await drawHome(here, 'automations');
    await act(async () => {
      switches(screen)
        .find((n) => String(n.props.accessibilityLabel).includes('Good night'))
        ?.props.onPress?.({});
    });
    await until(() => sent('rules.operations').some((a) => (a.of as { rule: string }).rule === blinds));
    await screen.settle();
    expect(buttonOf(screen, OW.sheet.switchOnAll(2))?.disabled).toBe(true);
    expect(screen.all('View').some((n) => n.props.testID === 'home-operation-summary-bad')).toBe(true);
    expect(
      screen.all('Pressable').find((n) => n.props.testID === `home-operation-peer-${blinds}`)?.props
        .accessibilityState.expanded,
    ).toBe(true);
    expect(sent('rules.switch')).toHaveLength(0);
    await screen.unmount();
  });

  it('reviews every automation that switches on with it, and names each', async () => {
    const probe = hereFor('owner');
    const night = probe.rule('Good night');
    const blinds = probe.rule('Blinds closed at night');
    const { here, sent } = hereFor('owner', { reviews: { together: { [night]: [blinds] } } });
    const { screen } = await drawHome(here, 'automations');
    await act(async () => {
      switches(screen)
        .find((n) => String(n.props.accessibilityLabel).includes('Good night'))
        ?.props.onPress?.({});
    });
    const all = OW.sheet.switchOnAll(2);
    await until(() => buttonOf(screen, all)?.disabled === false);
    expect(screen.all('Pressable').some((n) => n.props.testID === `home-operation-peer-${blinds}`)).toBe(
      true,
    );
    await switchOnReviewed(screen, all);
    expect(sent('rules.switch')[0]).toMatchObject({
      rule: night,
      reviewed: reviewDigest({ of: 'rule', rule: night }),
      together: [{ rule: blinds, reviewed: reviewDigest({ of: 'rule', rule: blinds }) }],
    });
    await screen.unmount();
  });

  it('keeps Switch on shut when Home wouldn’t accept it, and Cancel sends nothing', async () => {
    const probe = hereFor('owner');
    const night = probe.rule('Good night');
    const { here, sent } = hereFor('owner', { reviews: { blocked: [night] } });
    const { screen } = await drawHome(here, 'automations');
    await act(async () => {
      switches(screen)
        .find((n) => String(n.props.accessibilityLabel).includes('Good night'))
        ?.props.onPress?.({});
    });
    await until(() => screen.all('View').some((n) => n.props.testID === 'home-operation-summary-bad'));
    expect(screen.all('View').some((n) => n.props.testID === 'home-operation-issue-blocks')).toBe(true);
    expect(buttonOf(screen, OW.sheet.switchOn)?.disabled).toBe(true);
    await buttonOf(screen, OW.sheet.cancel)?.press();
    await screen.settle();
    expect(buttonOf(screen, OW.sheet.switchOn)).toBeUndefined();
    expect(sent('rules.switch')).toHaveLength(0);
    await screen.unmount();
  });

  it('warns in a Take over anyway’s review that Home Assistant may still run it, with no all-clear', async () => {
    const { here, fake, rule, sent } = hereFor('owner');
    const night = rule('Good night');
    const counterpart = fake.rules.rows().find((r) => r.rule === night)?.takesOver[0];
    if (!counterpart) throw new Error('no Good night counterpart');
    // Home Assistant refused to switch its counterpart off, so Home left the automation off for the owner (2.46).
    const paused = { problem: { problem: 'counterpart', entity: counterpart.entity, why: 'refused' } };
    fake.rules.setCheck(night, paused as unknown as Parameters<typeof fake.rules.setCheck>[1]);
    const ask = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { screen } = await drawHome(here, 'automations');
    const views = (id: string) => screen.all('View').filter((n) => n.props.testID === id);
    await until(() => buttonOf(screen, R.ownership.anyway) !== undefined);

    // Switching it on only tries again: an ordinary review, with Home's all-clear and nothing of Home Assistant.
    await act(async () => {
      switches(screen)
        .find((n) => String(n.props.accessibilityLabel).includes('Good night'))
        ?.props.onPress?.({});
    });
    await until(() => buttonOf(screen, OW.sheet.switchOn)?.disabled === false);
    expect(views('home-operation-summary-ok')).toHaveLength(1);
    expect(views('home-operation-ownership')).toHaveLength(0);
    await buttonOf(screen, OW.sheet.cancel)?.press();
    await screen.settle();

    // Take over anyway asks first; yes opens a review that warns, as the rule's own note does, and says nothing is clear.
    await buttonOf(screen, R.ownership.anyway)?.press();
    await until(() => ask.mock.calls.length > 0);
    const [, , choices] = (ask.mock.calls[0] ?? []) as [
      string?,
      string?,
      { text: string; onPress?: () => void }[]?,
    ];
    await act(async () => {
      choices?.find((c) => c.text === R.ownership.anyway)?.onPress?.();
    });
    await until(() => buttonOf(screen, OW.sheet.switchOn)?.disabled === false);
    const [warning] = views('home-operation-ownership');
    expect(warning?.props.accessibilityLabel).toBe(R.ownership.review.replace('{name}', counterpart.name));
    const [ruleNote] = views('home-rule-ownership');
    expect(warning?.props.style.backgroundColor).toBeTruthy();
    expect(warning?.props.style.backgroundColor).toBe(ruleNote?.props.style.backgroundColor);
    expect(views('home-operation-summary-ok')).toHaveLength(0);
    expect(views('home-operation-summary-warn')).toHaveLength(1);
    expect(screen.texts().some((t) => t.includes(OW.summary.ok))).toBe(false);
    expect(sent('rules.switch')).toHaveLength(0);
    ask.mockRestore();
    await screen.unmount();
  });

  it('switches at once and asks nothing on a Home box below 2.28', async () => {
    const { here, fake, rule, sent } = hereFor('owner', { minor: 27 });
    const night = rule('Good night');
    const { screen } = await drawHome(here, 'automations');
    await act(async () => {
      switches(screen)
        .find((n) => String(n.props.accessibilityLabel).includes('Good night'))
        ?.props.onPress?.({});
    });
    await until(() => fake.rules.rows().find((r) => r.rule === night)?.on === true);
    expect(sent('rules.operations')).toHaveLength(0);
    expect(sent('rules.switch')[0]?.reviewed).toBeUndefined();
    await screen.unmount();
  });

  it('keeps Save shut while Home wouldn’t accept the draft', async () => {
    const { here, rule, sent } = hereFor('owner', { reviews: { blockDrafts: true } });
    const id = rule('Good night');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleEditScreen>['navigation']}
        route={{ key: 'edit', name: 'HomeRuleEdit', params: { rule: id, homeBox: here.box } }}
      />,
    );
    await until(() => screen.all('View').some((n) => n.props.testID === 'home-draft-operations-ready'));
    const save = buttonOf(screen, E.save.save);
    expect(save?.disabled).toBe(true);
    // Even pressed, it sends nothing.
    await save?.press();
    await screen.settle();
    expect(sent('rules.save')).toHaveLength(0);
    await screen.unmount();
  });

  it('keeps a blocked routine’s operation list without offering approval or promising it can run', async () => {
    const { here, rule } = hereFor('owner', { burst: true });
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigationStub() as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: rule('Afternoon sun') } }}
      />,
    );
    await until(() => !!buttonOf(screen, OW.card.show));
    await buttonOf(screen, OW.card.show)?.press();
    await until(() => screen.all('View').some((n) => n.props.testID === 'home-operation-rows'));
    expect(screen.texts()).not.toContain(OW.summary.ok);
    expect(buttonOf(screen, OW.card.approveAgain)).toBeFalsy();
    expect(screen.all('View').some((n) => n.props.testID === 'home-operation-summary-bad')).toBe(true);
    await screen.unmount();
  });

  it('shows an automation’s approval on its page and approves it again', async () => {
    const probe = hereFor('owner');
    const sun = probe.rule('Afternoon sun');
    const { here, fake, sent, reviewed } = hereFor('owner');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: sun } }}
      />,
    );
    await until(() => !!buttonOf(screen, OW.card.approveAgain));
    expect(sent('rules.operations')[0]).toMatchObject({ of: { of: 'rule', rule: sun }, limit: 1 });
    await buttonOf(screen, OW.card.show)?.press();
    await until(() => screen.all('View').some((n) => n.props.testID === 'home-operation-rows'));
    await buttonOf(screen, OW.card.approveAgain)?.press();
    await switchOnReviewed(screen, OW.sheet.approve);
    expect(sent('rules.switch')[0]).toMatchObject({
      rule: sun,
      on: true,
      reviewed: reviewed({ of: 'rule', rule: sun }),
    });
    expect(fake.rules.rows().find((r) => r.rule === sun)?.on).toBe(true);
    await screen.unmount();
  });

  it('pages through what Bring in left with Home Assistant on Automations', async () => {
    const at = '2026-12-17T08:00:00+01:00';
    const gap = (n: number) =>
      ({
        source: 'automation',
        original: null,
        part: null,
        at: `actions[${n}]`,
        family: 'device',
        domain: 'light',
        service: 'turn_on',
        code: 'not_exact_option',
        option: 'transition',
      }) as const;
    const tally = {
      codes: [{ code: 'not_exact_option', count: 3 }],
      families: [{ family: 'device', count: 3 }],
    };
    const gaps = [
      {
        catalogue: 1,
        at,
        total: 3,
        skipped: 0,
        ...tally,
        from: 0,
        gaps: [gap(0), gap(1)],
        next: { at, from: 2 },
      },
      { catalogue: 1, at, total: 3, skipped: 0, ...tally, from: 2, gaps: [gap(2)], next: null },
    ] as unknown as OperationReviewsOptions['gaps'];
    const { here, sent } = hereFor('owner', { reviews: { gaps } });
    const { screen } = await drawHome(here, 'automations');
    const review = () =>
      screen
        .all('Pressable')
        .find(
          (n) => n.props.accessibilityRole === 'togglebutton' && n.props.accessibilityLabel === OW.gaps.title,
        );
    await until(() => !!review());
    expect(review()?.props.accessibilityState.checked).toBe(false);
    expect(sent('rules.operations')).toHaveLength(0);
    await act(async () => {
      review()?.props.onPress({});
    });
    expect(review()?.props.accessibilityState.checked).toBe(true);
    const rows = () => screen.all('View').find((n) => n.props.testID === 'home-import-gap-rows');
    await until(() => !!buttonOf(screen, OW.gaps.more));
    await buttonOf(screen, OW.gaps.more)?.press();
    await until(() => !buttonOf(screen, OW.gaps.more));
    expect(rows()).toBeTruthy();
    const pages = sent('rules.operations').filter((a) => a.view === 'gaps');
    expect(pages.map((g) => (g.page as { from: number } | undefined)?.from ?? 0)).toEqual([0, 2]);
    await screen.unmount();
  });

  it('asks a member nothing about what automations send', async () => {
    const probe = hereFor('member');
    const sun = probe.rule('Afternoon sun');
    const { here, sent } = hereFor('member');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: sun } }}
      />,
    );
    await until(() => screen.texts().includes('Afternoon sun'));
    expect(buttonOf(screen, OW.card.show)).toBeUndefined();
    expect(sent('rules.operations')).toHaveLength(0);
    await screen.unmount();
  });
});

describe('alerts in an automation on the phone (Home API 2.30)', () => {
  it('spells out an automation’s alert on its page, and opens it in the editor with every part', async () => {
    const { here, fake } = hereFor('owner');
    // Invented: a greenhouse near frost, to admins and the owner, with an answer; resolved once it is warm again.
    const alert = (change: 'open' | 'resolved', title: string) => ({
      do: 'notify' as const,
      to: { everyone: true as const },
      title,
      says: 'It reads below 2 °C.',
      urgent: change === 'open',
      incident: {
        key: 'greenhouse_frost',
        change,
        quiet: change === 'open' ? ('break_through' as const) : ('respect' as const),
        roles: ['owner' as const, 'admin' as const],
        minRole: 'admin' as const,
        actions: change === 'open' ? [{ id: 'heater_on', label: 'Turn the heater on' }] : [],
        expiresInS: 3600,
      },
    });
    const value = 'greenhouse-probe.temperature';
    const id = fake.rules.workshop.create('Greenhouse frost', {
      kind: 'steps',
      when: [{ on: 'value', value, test: { is: 'below', than: 2 }, for: 600 }],
      onlyIf: [],
      do: [alert('open', 'Greenhouse near frost')],
      until: {
        when: { on: 'value', value, test: { is: 'above', than: 5 } },
        do: [alert('resolved', 'Greenhouse warm again')],
      },
    });
    const navigation = navigationStub();
    const page = await drawIn(
      here,
      <HomeRuleScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleScreen>['navigation']}
        route={{ key: 'rule', name: 'HomeRule', params: { rule: id, back: R.tab.label } }}
      />,
    );
    await until(() => page.texts().includes(R.page.alerts));
    expect(page.texts()).toContain('Greenhouse near frost');
    expect(page.texts()).toContain('Greenhouse warm again');
    // A screen reader hears each alert as one item, with its answers.
    const read = page
      .all('View')
      .map((n) => n.props.accessibilityLabel as string | undefined)
      .find((l) => l?.startsWith('Greenhouse near frost'));
    expect(read).toContain('Turn the heater on');
    await page.unmount();

    const editor = await drawIn(
      here,
      <HomeRuleEditScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRuleEditScreen>['navigation']}
        route={{ key: 'edit', name: 'HomeRuleEdit', params: { rule: id, homeBox: here.box } }}
      />,
    );
    const answer = () =>
      editor.all('TextInput').find((n) => n.props.accessibilityLabel === E.alert.answerLabel);
    await until(() => !!answer());
    expect(answer()?.props.value).toBe('Turn the heater on');
    const toggles = editor
      .all('Pressable')
      .filter((n) => n.props.accessibilityRole === 'togglebutton')
      .map((n) => [n.props.accessibilityLabel, n.props.accessibilityState?.checked]);
    expect(toggles).toContainEqual([E.alert.make, true]);
    await editor.unmount();
  });
});

describe('a Home box that doesn’t know this phone', () => {
  it('says so once, for this phone, with what to do and no tabs or Try again', async () => {
    const { here } = hereFor('owner');
    const state = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const view = homeConnectionView(state, { home: here.name, hadOpen: false, ways: 1, app: 'phone' }, 'en');
    const { screen, navigation } = await drawHome({ ...here, state, view });
    const words = homeBoxAppWords('en').session;
    expect(screen.texts()).toContain(view.line);
    expect(view.line).toContain('phone');
    expect(screen.texts().some((t) => t.startsWith('This browser'))).toBe(false);
    expect(tabLabels(screen)).toHaveLength(0);
    const labels = screen.buttons().map((b) => b.label);
    expect(labels).not.toContain(words.retry);
    const add = screen.buttons().find((b) => b.label === words.notYoursAdd);
    await add?.press();
    expect(navigation.push).toHaveBeenCalledWith('HomeBoxAdd', undefined);
    // Without passkeys on this phone, nothing about one.
    expect(labels).not.toContain(homeBoxAppWords('en').passkey.signIn);
    await screen.unmount();
  });

  it('offers to sign in with the person’s passkey, asked under the hosted app’s RP ID first', async () => {
    const { here } = hereFor('owner');
    const state = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const view = homeConnectionView(state, { home: here.name, hadOpen: false, ways: 1, app: 'phone' }, 'en');
    const get = vi.fn(async () => {
      throw new PasskeyCancelled();
    });
    const device: HomeDevice = {
      own: memoryOwnHomeBoxStore(),
      identity: memoryHomeIdentityStore(),
      appVersion: 'test',
      phoneName: () => 'Phone',
      passkeys: {
        platform: { get } as unknown as PasskeyPlatform,
        list: { get: () => null } as unknown as PersonalPasskeyListStore,
      },
      demo: null,
    };
    const { screen } = await drawHome({ ...here, state, view }, undefined, device);
    const words = homeBoxAppWords('en');
    // Beside the invite's way, not instead of it.
    expect(screen.buttons().some((b) => b.label === words.session.notYoursAdd)).toBe(true);
    await screen
      .buttons()
      .find((b) => b.label === words.passkey.signIn)
      ?.press();
    await screen.settle();
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ rpId: 'app.whombat.com' }));
    // A dismissed prompt says nothing.
    expect(screen.texts().some((t) => t.startsWith(words.passkey.none.split('{')[0] ?? ''))).toBe(false);
    await screen.unmount();
  });
});

describe('Teach Home on the phone', () => {
  const found: DiscoveredDevice = {
    id: 'airgradient:84f703a1b2c4',
    category: 'unsupported',
    support: 'can_learn',
    maker: null,
    brand: 'airgradient',
    name: 'AirGradient ONE',
    model: 'I-9PSL',
    address: '10.100.20.71',
    port: 80,
    via: 'mdns',
    hardwareId: null,
    state: 'new',
    deviceKind: 'sensor',
    needs: null,
    sleeps: false,
    generation: null,
    seenAt: '2026-12-12T15:10:00+01:00',
    existingDevice: null,
  };

  function home(as: FakeHomePerson) {
    const { here } = hereFor(as, { minor: 11 });
    const base = here.app;
    let learning = false;
    here.app = {
      call: (async (call, input) => {
        if (call === 'discovery' || call === 'discovery.scan') {
          return {
            items: [found],
            scanning: false,
            lastScanAt: found.seenAt,
            shellyPushUrl: null,
            next: null,
          };
        }
        if (call === 'builder.status' || call === 'builder.learning.set') {
          if (call === 'builder.learning.set') learning = (input as { on: boolean }).on;
          return {
            learning,
            ai: { state: 'signed_out' },
            build: null,
            canCancel: false,
            cannot: learning ? 'signed_out' : 'learning_off',
            client: null,
          };
        }
        return base.call(call, input);
      }) as HomeAppApi['call'],
    };
    return here;
  }

  it.each(['owner', 'admin', 'member'] as const)(
    'shows the right entries for a %s on a Home box',
    async (role) => {
      const here = home(role);
      const settings = await drawIn(here, <HomeLearningSettings here={here} />);
      const learning = settings.buttons().find((button) => button.label === 'Learning devices');
      expect(!!learning).toBe(role !== 'member');
      if (learning) {
        await learning.press();
        await settings.settle();
        expect(settings.all('Switch')).toHaveLength(role === 'owner' ? 1 : 0);
        if (role === 'owner') {
          await act(async () => {
            settings.all('Switch')[0]?.props.onValueChange(true);
          });
          await settings.settle();
          expect(settings.all('Switch')[0]?.props.value).toBe(true);
          const signIn = settings.buttons().find((button) => button.label === 'Sign in to Claude');
          expect(signIn?.disabled).toBe(false);
          await signIn?.press();
          await settings.settle();
          expect(settings.texts()).toEqual(
            expect.arrayContaining(['Claude subscription', 'Anthropic API key']),
          );
        } else {
          expect(settings.buttons().some((button) => button.label.includes('Claude'))).toBe(false);
        }
      }
      await settings.unmount();

      const { screen } = await drawHome(here, 'devices');
      const words = homeDiscoveryWords('en');
      const find = screen.buttons().find((button) => button.label === words.addDevices);
      expect(!!find).toBe(role !== 'member');
      if (find) {
        await find.press();
        await screen.settle();
        expect(screen.texts()).toContain(found.name);
        expect(screen.texts()).not.toContain(words.empty);
        expect(screen.texts().some((text) => text.includes(words.unsupportedTitle))).toBe(false);
        const teach = screen.buttons().find((button) => button.label === `Teach Home, ${found.name}`);
        expect(teach?.disabled).toBe(false);
        await teach?.press();
        await screen.settle();
        expect(screen.texts().some((text) => text.includes('Claude'))).toBe(true);
        expect(screen.buttons().find((button) => button.label === 'Teach Home')?.disabled).toBe(true);
        expect(screen.buttons().some((button) => button.label === words.scanAgain)).toBe(false);
      }
      await screen.unmount();
    },
  );

  function panelBody(panel: TeachingPanel) {
    const here = home('owner');
    const teaching: HomeTeaching = {
      panel,
      busy: false,
      teach: 'Teach Home',
      hint: '',
      ask: vi.fn(),
      close: { label: 'Back', run: vi.fn() },
      settings: { label: 'Learning devices', run: vi.fn() },
      current: null,
    };
    return drawIn(here, <HomeTeachingPanel teaching={teaching} here={here} panel={panel} />);
  }

  it('masks a private answer and clears it on submit even while the step stays open', async () => {
    const run = vi.fn();
    const screen = await panelBody({
      key: 'secret',
      kind: 'signin',
      title: 'Claude',
      link: { url: 'https://example.com/claude', label: 'Open Claude' },
      fields: [{ key: 'code', label: 'Code', secret: true }],
      primary: { label: 'Sign in', run },
    });
    await screen
      .buttons()
      .find((button) => button.label === 'Open Claude')
      ?.press();
    expect(openSignInPage).toHaveBeenCalledWith('https://example.com/claude');
    const field = () => screen.all('TextInput')[0]?.props;
    expect(field()).toMatchObject({ secureTextEntry: true, autoComplete: 'off' });
    await act(async () => {
      field()?.onChangeText('test input');
    });
    await screen
      .buttons()
      .find((button) => button.label === 'Sign in')
      ?.press();
    expect(run).toHaveBeenCalledWith({ code: 'test input' });
    expect(field()?.value).toBe('');
    await screen.unmount();
  });

  it('shows the readings and waits for Start reading before sending the name and room', async () => {
    const run = vi.fn();
    const screen = await panelBody({
      key: 'ready',
      kind: 'ready',
      title: found.name,
      steps: { label: '4/4', items: ['Looking', 'Reading', 'Checking', 'Ready'], current: 3 },
      groups: [{ title: 'Readings', rows: [{ label: 'Humidity', value: '46 %' }] }],
      fields: [{ key: 'name', label: 'Name', secret: false, initial: found.name }],
      room: { label: 'Room', none: 'No room' },
      primary: { label: 'Start reading', run },
    });
    expect(screen.texts()).toEqual(expect.arrayContaining(['Ready', '46 %']));
    const kitchen = screen
      .all('Pressable')
      .find(
        (node) => node.props.accessibilityLabel === 'Kitchen' && node.props.accessibilityRole === 'radio',
      );
    expect(kitchen).toBeDefined();
    await act(async () => {
      screen.all('TextInput')[0]?.props.onChangeText('Air quality');
      kitchen?.props.onPress();
    });
    expect(run).not.toHaveBeenCalled();
    await screen
      .buttons()
      .find((button) => button.label === 'Start reading')
      ?.press();
    expect(run).toHaveBeenCalledWith({ name: 'Air quality', room: 'kitchen' });
    await screen.unmount();
  });
});
