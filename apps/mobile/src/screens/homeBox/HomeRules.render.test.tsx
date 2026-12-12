/**
 * Whombat Home's automations and scenes on the phone, drawn over the made-up shared Home box (Home API 2.1): the
 * Automations tab shows only where the Home box runs them, a member reads them without switches, a switch waits for
 * the Home box's answer before it settles, Delete asks first, a scene press says how it went, and a room shows its
 * scenes and its automations. A Home box that doesn't know this phone says so, and offers the person's passkey.
 */
import { homeBoxWords, homeRuleEditorWords, homeRulesWords } from '@whombat/client/home-box';
import {
  type HomeAppApi,
  homeAppApi,
  homeBoxAppWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import {
  PasskeyCancelled,
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
} from '@whombat/client/managed';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { demoHomeBox } from '../../fixtures/homeBox';
import { type HomeDevice, HomeDeviceContext } from '../../homeBoxApp/device';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { HomeChatHost } from '../../homeBoxApp/questionHost';
import { memoryHomeIdentityStore } from '../../homeBoxApp/stores';
import { ManagedContext, type ManagedContextValue } from '../../managed/context';
import { renderOnPhone } from '../../test/render';
import { HomeRoomScreen } from './HomeRoomScreen';
import { HomeRuleEditScreen, HomeSceneEditScreen } from './HomeRuleEditor';
import { HomeRuleScreen } from './HomeRuleScreen';
import { HomeScreen } from './HomeScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
// The move's card opens its page through the app's navigation, which a test doesn't load.
vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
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
const E = homeRuleEditorWords('en');
const W = homeBoxWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

/**
 * The made-up shared Home box as its pages see it. `minor` says another Home API 2.x; `hold` keeps the Home box's
 * answer to a switch back until the test lets it through.
 */
function hereFor(as: FakeHomePerson, options: { minor?: number; hold?: boolean } = {}) {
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
  const app: HomeAppApi = {
    call: ((call, input) =>
      options.hold && call === 'rules.switch'
        ? new Promise((resolve, reject) => held.push(() => void base.call(call, input).then(resolve, reject)))
        : base.call(call, input)) as HomeAppApi['call'],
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
  return { here, fake, release, rule };
}

function navigationStub() {
  return {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
  };
}

/** The person's Whombat around a Home box's page, as in the app; `device` the phone's part of Whombat Home. */
async function drawIn(here: HomeBoxHere | null, page: ReactNode, device: HomeDevice | null = null) {
  const inWhombat = (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {page}
    </BurrowProvider>
  );
  const inBox = here ? <HomeBoxHereProvider value={here}>{inWhombat}</HomeBoxHereProvider> : inWhombat;
  const screen = await renderOnPhone(
    device ? <HomeDeviceContext.Provider value={device}>{inBox}</HomeDeviceContext.Provider> : inBox,
    { inner: createFixtureFetch() },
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

describe('Home’s automations on the phone', () => {
  it('offers help only with an open Whombat and Home access, and waits for consent', async () => {
    const w = homeQuestionWords('en');
    const call = vi.fn();
    const managed = {
      applianceId: 'box',
      applianceName: 'Mine',
      connection: { status: 'open' },
      session: { state: () => ({ status: 'open', info: { channel: 'app' } }), call },
    } as unknown as ManagedContextValue;
    const page = (host: ManagedContextValue | null) => (
      <ManagedContext.Provider value={host}>
        <HomeChatHost>
          <HomeScreen
            navigation={navigationStub() as unknown as ComponentProps<typeof HomeScreen>['navigation']}
            route={{ key: 'home', name: 'Home', params: { tab: 'automations', back: 'Chat' } }}
          />
        </HomeChatHost>
      </ManagedContext.Provider>
    );
    const alone = await drawIn(hereFor('owner').here, page(null));
    expect(alone.texts()).not.toContain(w.newRule);
    await alone.unmount();
    const member = await drawIn(hereFor('member').here, page(managed));
    expect(member.texts()).not.toContain(w.newRule);
    await member.unmount();
    const owner = await drawIn(hereFor('owner').here, page(managed));
    const ask = owner.buttons().find((button) => button.label === w.newRule);
    expect(ask).toBeDefined();
    expect(call).not.toHaveBeenCalled();
    await ask?.press();
    await owner.settle();
    expect(owner.texts()).toContain(w.privacy);
    expect(owner.buttons().find((button) => button.label === w.send)?.disabled).toBe(true);
    expect(call).not.toHaveBeenCalled();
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
    expect(member.screen.texts().some((t) => t.includes(R.tab.closingMember))).toBe(true);
    await member.screen.unmount();

    const owner = await drawHome(hereFor('owner').here, 'automations');
    expect(switches(owner.screen).length).toBeGreaterThan(0);
    await owner.screen.unmount();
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
    expect(texts()).toContain(R.scenes.title);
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

describe('making and changing automations and scenes on the phone', () => {
  it('opens the editor from the tab, and saves a change the Home box has read', async () => {
    const { here, fake, rule } = hereFor('owner');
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
    expect(navigation.goBack).toHaveBeenCalled();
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
