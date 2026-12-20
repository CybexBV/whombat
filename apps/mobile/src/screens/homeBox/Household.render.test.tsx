/**
 * A Home box's own pages on the phone at Home API 2.13 (docs/design-handoff/home-everywhere/), drawn over the made-up
 * Home box's household stories: Home leads with what needs the person and the one button that goes there, a preference
 * is only ever previewed (a conflict with the household goal, Done and no Save), an unknown price stays unknown, a
 * private reason stays private, Set up this home is the owner's, Stop sharing withdraws on Home, and an older Home box
 * keeps today's tabs. Words come from the catalogs, so these check facts (labels, values, calls), not sentences.
 */

import { homeBoxWords, homeRulesWords } from '@whombat/client/home-box';
import {
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homeHouseholdWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomePerson,
  type FakeHouseholdScenario,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { Alert } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeScreen } from './HomeScreen';
import { HouseholdSettingsPart } from './HouseholdSettings';
import { householdState } from './householdHere';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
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
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return { PlaceState: ({ title }: { title: string }) => createElement(T, null, title) };
});
// The test's React Native draws no SVG.
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('./TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const H = homeHouseholdWords('en');
const D = homeDashboardWords('en');
const W = homeBoxWords('en');
const R = homeRulesWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');

/**
 * The made-up Home box with a household story, as its pages see it, writing down every call. `minor` says another Home
 * API 2.x; `noTariff` has Home answer that the person set no price.
 */
function hereFor(
  scenario: FakeHouseholdScenario,
  as: FakeHomePerson = 'member',
  options: { minor?: number; noTariff?: boolean } = {},
) {
  const fake = createFakeHomeApp({ as, household: scenario, now: () => new Date(NOW) });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    options.minor !== undefined && opened.phase === 'open'
      ? { ...opened, api: { ...opened.api, minor: options.minor } }
      : opened;
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.connection.session());
  const calls: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    call: ((call, input) => {
      calls.push({ call, input });
      if (options.noTariff && call === 'energy.tariff') return Promise.resolve({ tariff: null });
      return base.call(call, input);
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
  return { here, calls };
}

function navigationStub() {
  return { canGoBack: () => true, goBack: vi.fn(), navigate: vi.fn(), push: vi.fn(), setParams: vi.fn() };
}

async function draw(here: HomeBoxHere, page: ReactNode) {
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {page}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  const until = async (check: () => boolean, ms = 4000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check()).toBe(true);
  };
  const pressables = (role: string) =>
    screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
  const labels = () => screen.buttons().map((b) => b.label);
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeDefined();
    await act(async () => {
      node?.props.onPress?.({});
    });
  };
  const button = (label: string) =>
    screen
      .all('Pressable')
      .find((n) => n.props.accessibilityLabel === label && n.props.accessibilityRole === 'button');
  const sheetButtons = () =>
    screen
      .all('Modal')
      .filter((m) => m.props.visible !== false)
      .flatMap((m) =>
        m.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'button'),
      )
      .map((n) => String(n.props.accessibilityLabel));
  return { screen, until, pressables, labels, press, button, sheetButtons, texts: () => screen.texts() };
}

async function drawHome(here: HomeBoxHere, tab?: string) {
  const navigation = navigationStub();
  const drawn = await draw(
    here,
    <HomeScreen
      navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
      route={{ key: 'home', name: 'Home', params: { tab, back: 'Chat' } }}
    />,
  );
  return { ...drawn, navigation };
}

const tabLabels = (drawn: Awaited<ReturnType<typeof draw>>) =>
  drawn.pressables('tab').map((t) => String(t.props.accessibilityLabel));

describe('a Home box at 2.13 on the phone', () => {
  it('opens on Home: what needs the person, with the one button that goes there', async () => {
    const { here, calls } = hereFor('ready');
    const home = await drawHome(here);
    await home.until(() => tabLabels(home).length > 0);
    expect(tabLabels(home).slice(0, 5)).toEqual([
      H.nav.home,
      H.nav.rooms,
      H.nav.routines,
      H.nav.energy,
      H.nav.activity,
    ]);
    // Devices and Automations stay reachable after the five.
    expect(tabLabels(home)).toEqual(expect.arrayContaining([W.tabs.devices, R.tab.label]));
    expect(
      home.pressables('tab').find((t) => t.props.accessibilityLabel === H.nav.home)?.props.accessibilityState,
    ).toMatchObject({ selected: true });
    await home.until(() => home.labels().some((l) => l.startsWith(`${H.act.seeEnergy} · `)));
    expect(home.texts()).toEqual(expect.arrayContaining([H.home.around, H.home.upNext]));
    const action = home.labels().find((l) => l.startsWith(`${H.act.seeEnergy} · `));
    await home.press(home.button(action ?? '?'));
    expect(home.navigation.setParams).toHaveBeenCalledWith({ tab: 'energy' });
    // Reading is all it did.
    expect(calls.some((c) => c.call === 'targets.choose' || c.call === 'lights.off')).toBe(false);
    await home.screen.unmount();
  });

  it('previews a preference against the household goal, and offers Done, never Save', async () => {
    const { here, calls } = hereFor('ready');
    const home = await drawHome(here, 'routines');
    await home.until(() => home.texts().includes(H.routines.preferences));
    expect(home.texts()).toEqual(expect.arrayContaining([H.routines.private, H.routines.goals]));
    await home.press(home.button(H.act.choose));
    await home.until(() => home.sheetButtons().includes(H.act.preview));
    // 22 °C is inside the goal; one step up is outside it.
    const higher = home.screen.all('Pressable').find((n) => n.props.accessibilityLabel === H.act.higher);
    await home.press(higher);
    await home.press(home.button(H.act.preview));
    await home.until(() => home.texts().includes(H.routines.unsaved));
    const [outside] = H.routines.outside.split('{band}');
    expect(home.texts().some((t) => t.startsWith(outside ?? '?') && t.includes('20–22 °C'))).toBe(true);
    expect(home.texts().some((t) => t.includes('23 °C'))).toBe(true);
    expect(home.texts()).toContain(H.routines.cantSave);
    const sheet = home.sheetButtons();
    expect(sheet).toContain(H.act.done);
    expect(sheet).not.toContain(H.act.preview);
    expect(home.labels().some((l) => /save/i.test(l))).toBe(false);
    // A preview sends nothing to Home.
    expect(calls.some((c) => /\.set$|choose|save/.test(c.call))).toBe(false);
    await home.screen.unmount();
  });

  it('keeps a price Home doesn’t have unknown', async () => {
    const { here } = hereFor('stale', 'member', { noTariff: true });
    const home = await drawHome(here, 'energy');
    // The cost card also renders while the separate tariff request is still in flight.
    await home.until(() => home.texts().includes(H.energy.costMissing));
    expect(home.texts()).toContain(H.energy.cost);
    const texts = home.texts();
    expect(texts[texts.indexOf(H.energy.cost) + 1]).toBe(H.energy.costUnknown);
    await home.screen.unmount();
  });

  it('keeps a private reason private in Activity', async () => {
    const { here } = hereFor('private');
    const home = await drawHome(here, 'activity');
    await home.until(() => home.texts().includes(H.activity.private));
    expect(home.texts()).toContain(H.activity.reasons);
    expect(home.texts().some((t) => t.includes('21.1 °C'))).toBe(false);
    await home.screen.unmount();
  });

  it('keeps household tabs when reopening a known box while it reconnects', async () => {
    const { here } = hereFor('ready');
    const home = await drawHome({
      ...here,
      state: { phase: 'connecting' },
      version: { major: 2, minor: 21 },
      role: null,
      powers: { setUp: false, decide: false },
    });
    await home.until(() => tabLabels(home).length > 0);
    expect(tabLabels(home)[0]).toBe(H.nav.home);
    expect(tabLabels(home)).toContain(H.nav.routines);
    await home.screen.unmount();
  });

  it('keeps today’s tabs on an older Home box', async () => {
    const { here } = hereFor('ready', 'member', { minor: 12 });
    const home = await drawHome(here);
    await home.until(() => tabLabels(home).length > 0);
    const labels = tabLabels(home);
    expect(labels[0]).toBe(W.tabs.rooms);
    expect(labels).toContain(W.tabs.devices);
    expect(labels).not.toContain(H.nav.routines);
    expect(labels).not.toContain(H.nav.activity);
    expect(home.texts()).not.toContain(H.home.around);
    await home.screen.unmount();
  });
});

describe('Home’s default dashboard for someone without a start, at 2.13', () => {
  const hasView = (home: Awaited<ReturnType<typeof drawHome>>, id: string) =>
    home.screen.all('View').some((n) => n.props.testID === id);
  const byId = (home: Awaited<ReturnType<typeof drawHome>>, id: string) =>
    home.screen.all('Pressable').find((n) => n.props.testID === id);

  it('keeps what needs the person first, then the lights and the rooms; a tile and its bulb open the room', async () => {
    const { here, calls } = hereFor('ready', 'owner');
    const home = await drawHome(here);
    await home.until(() => hasView(home, 'dash-lights-hero') && hasView(home, 'dash-room-kitchen'));
    const texts = home.texts();
    // Genuine attention stays above the lights; Up next stays below the rooms.
    expect(texts.indexOf(H.home.needsYou)).toBeLessThan(texts.indexOf(D.overview.turnOff));
    expect(texts.indexOf('Ground floor')).toBeLessThan(texts.indexOf(H.home.upNext));
    expect(texts).not.toContain(H.home.calm);
    // The rooms the tiles show aren't listed again under Around the house.
    expect(home.labels().some((l) => l.startsWith('Kitchen, '))).toBe(false);
    await home.press(
      home.pressables('link').find((n) => String(n.props.accessibilityLabel).startsWith('Kitchen, ')),
    );
    expect(home.navigation.push).toHaveBeenLastCalledWith(
      'HomeRoom',
      expect.objectContaining({ room: 'kitchen' }),
    );
    // The bulb says how many are on and opens the room's own controls: it never switches a lamp it guessed.
    const bulb = byId(home, 'dash-room-lights-kitchen');
    expect(String(bulb?.props.accessibilityLabel)).toMatch(/\d+ lights? on$/);
    await home.press(bulb);
    expect(home.navigation.push).toHaveBeenLastCalledWith(
      'HomeRoom',
      expect.objectContaining({ room: 'kitchen' }),
    );
    expect(calls.some((c) => c.call === 'control' || c.call === 'lights.off')).toBe(false);
    await home.screen.unmount();
  });

  it('asks before Turn all off, then has Home switch the whole home’s lights off', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const { here, calls } = hereFor('ready', 'owner');
    const home = await drawHome(here);
    await home.until(() => byId(home, 'dash-lights-hero-off') !== undefined);
    await home.press(byId(home, 'dash-lights-hero-off'));
    expect(calls.some((c) => c.call === 'lights.off')).toBe(false);
    const [title, , actions] = alert.mock.calls[0] ?? [];
    expect(title).toMatch(/\d/);
    const yes = actions?.find((a) => a.text === D.lightsOff.yes);
    await act(async () => yes?.onPress?.());
    await home.until(() => calls.some((c) => c.call === 'lights.off'));
    expect(calls.find((c) => c.call === 'lights.off')?.input).toMatchObject({ where: { home: true } });
    alert.mockRestore();
    await home.screen.unmount();
  });

  it('folds a group, shows the rooms as a list, and finds a room by name', async () => {
    const { here } = hereFor('ready', 'owner');
    const home = await drawHome(here);
    await home.until(() => hasView(home, 'dash-room-bedroom'));
    await home.press(home.button('First floor, 2 rooms'));
    expect(hasView(home, 'dash-room-bedroom')).toBe(false);
    expect(home.button('First floor, 2 rooms')?.props.accessibilityState).toMatchObject({ expanded: false });
    await home.press(home.button('First floor, 2 rooms'));
    expect(hasView(home, 'dash-room-bedroom')).toBe(true);

    await home.press(byId(home, 'dash-rooms-list'));
    expect(byId(home, 'dash-rooms-list')?.props.accessibilityState).toMatchObject({ selected: true });
    expect(hasView(home, 'dash-room-kitchen')).toBe(true);
    await home.press(byId(home, 'dash-rooms-grid'));

    await home.press(byId(home, 'dash-find-room'));
    const input = home.screen.all('TextInput').find((n) => n.props.accessibilityLabel === D.overview.find);
    await act(async () => input?.props.onChangeText('bath'));
    const found = () =>
      home.screen
        .all('Pressable')
        .filter((n) => String(n.props.testID ?? '').startsWith('dash-found-'))
        .map((n) => String(n.props.testID));
    expect(found()).toEqual(['dash-found-bathroom']);
    await act(async () => input?.props.onChangeText('nowhere'));
    expect(found()).toEqual([]);
    expect(home.texts()).toContain(D.overview.empty);
    await act(async () => input?.props.onChangeText('bath'));
    await home.press(byId(home, 'dash-found-bathroom'));
    expect(home.navigation.push).toHaveBeenLastCalledWith(
      'HomeRoom',
      expect.objectContaining({ room: 'bathroom' }),
    );
    await home.screen.unmount();
  });
});

describe('Settings at 2.13', () => {
  async function drawSettings(here: HomeBoxHere) {
    const onDevices = vi.fn();
    const drawn = await draw(here, <HouseholdSettingsPart here={here} onDevices={onDevices} />);
    await drawn.until(() => drawn.texts().includes(H.settings.privacy));
    return { ...drawn, onDevices };
  }

  it('shows Set up this home only to an account Home lets set it up', async () => {
    const owner = await drawSettings(hereFor('ready', 'owner').here);
    await owner.until(() => owner.texts().includes(H.settings.setup));
    expect(owner.texts()).toEqual(expect.arrayContaining([H.settings.impact, H.settings.diagnostics]));
    await owner.press(owner.button(`${H.settings.devices}, ${H.settings.devicesDetail}`));
    expect(owner.onDevices).toHaveBeenCalled();
    await owner.screen.unmount();

    const member = await drawSettings(hereFor('ready', 'member').here);
    await member.until(() => member.texts().includes(H.settings.thisDevice));
    expect(member.texts()).not.toContain(H.settings.setup);
    await member.screen.unmount();
  });

  it('Stop sharing withdraws the person’s presence on Home', async () => {
    const { here, calls } = hereFor('ready');
    await here.app?.call('presence.share.set', { sharing: true });
    const settings = await drawSettings(here);
    await settings.until(() => settings.button(H.act.stopSharing) !== undefined);
    await settings.press(settings.button(H.act.stopSharing));
    await settings.until(() => settings.texts().includes(H.settings.stopped));
    expect(calls.filter((c) => c.call === 'presence.share.set').map((c) => c.input)).toEqual([
      { sharing: true },
      { sharing: false },
    ]);
    await settings.screen.unmount();
  });

  it('marks an expired house snapshot cached on the phone even while the session stays open', async () => {
    const { here } = hereFor('ready');
    const targets = await here.app.call('targets', {});
    const house = { pages: [{ page: targets, receivedAt: NOW }] };
    const query = {
      data: house,
      error: null,
      isError: false,
      isFetching: false,
      status: 'success',
      refetch: vi.fn(),
    } as never;
    const base = {
      phase: 'open' as const,
      reconnect: vi.fn(),
      o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
      here: { minor: 13 },
    };
    const fresh = householdState(base, house, [query], NOW + 1_000);
    expect(fresh).toMatchObject({ problem: null, cached: false, active: true, asOf: null });
    const expiredAt = NOW + (Date.parse(targets.expires) - Date.parse(targets.at)) + 5_000;
    const expired = householdState(base, house, [query], expiredAt);
    expect(expired).toMatchObject({ problem: null, cached: true, active: false });
    expect(expired.asOf).toBeTruthy();
  });
});
