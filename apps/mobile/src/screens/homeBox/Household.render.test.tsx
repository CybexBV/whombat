/**
 * A Home box's own pages on the phone at Home API 2.13 (docs/design-handoff/home-everywhere/), drawn over the made-up
 * Home box's household stories: Home leads with what needs the person and the one button that goes there, a preference
 * is only ever previewed (a conflict with the household goal, Done and no Save), an unknown price stays unknown, a
 * private reason stays private, Set up this home is the owner's, Stop sharing withdraws on Home, and an older Home box
 * keeps today's tabs. Words come from the catalogs, so these check facts (labels, values, calls), not sentences.
 */

import { useQueryClient } from '@tanstack/react-query';
import { homeBoxWords } from '@whombat/client/home-box';
import { useHomeRoom } from '@whombat/client/home-box/react';
import {
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homeEnergyPlanWords,
  homeEnergyPricesWords,
  homeEnergyProviderWords,
  homeEnergyWords,
  homeHouseholdWords,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomePerson,
  type FakeHouseholdScenario,
} from '@whombat/client/home-box-app/fake';
import { useHomeLive } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { Alert, Linking, StyleSheet } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { mobileTranslator } from '../../i18n';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { deferred } from '../../test/deferred';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider } from '../../theme/theme';
import { meetsMinTouchTarget } from '../../ui/touchTarget';
import { EnergySettings } from './EnergyPeriod';
import { EnergyPricesPart } from './EnergyPrices';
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
const P = homeEnergyPricesWords('en');
const E = homeEnergyWords('en');
const D = homeDashboardWords('en');
const W = homeBoxWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');

/**
 * The made-up Home box with a household story, as its pages see it, writing down every call. `minor` says another Home
 * API 2.x; `noTariff` has Home answer that the person set no price.
 */
function hereFor(
  scenario: FakeHouseholdScenario,
  as: FakeHomePerson = 'member',
  options: {
    minor?: number;
    now?: () => Date;
    noTariff?: boolean;
    energy?: 'none';
    prices?: 'off' | 'market' | 'contract';
  } = {},
) {
  const fake = createFakeHomeApp({
    as,
    household: scenario,
    energy: options.energy,
    prices: options.prices,
    now: options.now ?? (() => new Date(NOW)),
  });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    options.minor !== undefined && opened.phase === 'open'
      ? { ...opened, api: { ...opened.api, minor: options.minor } }
      : opened;
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.connection.session());
  const calls: { call: string; input: unknown }[] = [];
  /** A room (or only `room`) is answered only once this is, when a test sets it. */
  const slow: { answer: ReturnType<typeof deferred<void>> | null; room?: string } = { answer: null };
  const app: HomeAppApi = {
    reviewSession: base.reviewSession,
    call: ((call, input) => {
      calls.push({ call, input });
      if (options.noTariff && call === 'energy.tariff') return Promise.resolve({ tariff: null });
      const waits = !slow.room || (input as { room?: string }).room === slow.room;
      if (call === 'room' && slow.answer && waits)
        return slow.answer.promise.then(() => base.call(call, input));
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
  return { here, calls, fake, slow };
}

function navigationStub() {
  return { canGoBack: () => true, goBack: vi.fn(), navigate: vi.fn(), push: vi.fn(), setParams: vi.fn() };
}

async function draw(
  here: HomeBoxHere,
  page: ReactNode,
  clock = () => new Date(),
  locale = 'en',
  nodeMock?: (element: { type: unknown }) => unknown,
) {
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={clock} renderState={() => null}>
        {page}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch(), locale, nodeMock },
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

async function drawHome(here: HomeBoxHere, tab?: string, clock?: () => Date) {
  const navigation = navigationStub();
  const drawn = await draw(
    here,
    <HomeScreen
      navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
      route={{ key: 'home', name: 'Home', params: { tab, back: 'Chat' } }}
    />,
    clock,
  );
  return { ...drawn, navigation };
}

const tabLabels = (drawn: Awaited<ReturnType<typeof draw>>) =>
  drawn.pressables('tab').map((t) => String(t.props.accessibilityLabel));

describe('a Home box at 2.13 on the phone', () => {
  it('opens on Home: what needs the person, with the one button that goes there', async () => {
    const { here, calls } = hereFor('ready');
    const home = await drawHome(here);
    await home.until(() => home.labels().some((l) => l.startsWith(`${H.act.seeEnergy} · `)));
    expect(home.texts()).toEqual(expect.arrayContaining([H.home.around, H.home.upNext]));
    // The bar under the page has the five places (`homePlaces.render.test.tsx`): no row of tabs says them again.
    expect(tabLabels(home)).toEqual([]);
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

  it('keeps a missing fixed price unknown on an earlier box', async () => {
    const { here, calls } = hereFor('stale', 'member', { minor: 47, noTariff: true });
    const home = await drawHome(here, 'energy');
    // The heading appears while the tariff is still loading. Wait for Home’s answer.
    await home.until(() => home.texts().includes(H.energy.costMissing));
    expect(home.texts()).toContain(H.energy.cost);
    const texts = home.texts();
    expect(texts[texts.indexOf(H.energy.cost) + 1]).toBe(H.energy.costUnknown);
    expect(home.texts()).not.toContain(P.title);
    expect(calls.some(({ call }) => call === 'energy.prices' || call.startsWith('energy.contract'))).toBe(
      false,
    );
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

  it('keeps the household’s Rooms when reopening a known box while it reconnects, with Compare where it has it', async () => {
    for (const [minor, parts] of [
      [21, [W.tabs.rooms, W.tabs.devices, W.tabs.compare]],
      [23, [W.tabs.rooms, W.tabs.devices]],
    ] as const) {
      const { here } = hereFor('ready');
      const home = await drawHome(
        {
          ...here,
          state: { phase: 'connecting' },
          version: { major: 2, minor },
          role: null,
          powers: { setUp: false, decide: false },
        },
        'rooms',
      );
      await home.until(() => tabLabels(home).length > 0);
      expect(tabLabels(home).map((l) => l.split(',')[0])).toEqual(parts);
      await home.screen.unmount();
    }
  });

  it('opens Rooms from a link to Compare once the home has none', async () => {
    for (const [minor, part] of [
      [21, W.tabs.compare],
      [23, W.tabs.rooms],
    ] as const) {
      const { here } = hereFor('ready', 'member', { minor });
      const home = await drawHome({ ...here, version: { major: 2, minor } }, 'compare');
      await home.until(() => tabLabels(home).length > 0);
      const open = home.pressables('tab').filter((t) => t.props.accessibilityState?.selected);
      expect(open.map((t) => String(t.props.accessibilityLabel).split(',')[0])).toEqual([part]);
      await home.screen.unmount();
    }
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

  it('switches the one lamp of a room whose page it read, from its bulb; a room it never read opens', async () => {
    const { here, calls } = hereFor('ready', 'owner');
    const navigation = navigationStub();
    /** The person looked at the bedroom before. */
    const Seen = () => {
      useHomeRoom(here.api, 'bedroom');
      return null;
    };
    const drawn = await draw(
      here,
      <>
        <Seen />
        <HomeScreen
          navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
          route={{ key: 'home', name: 'Home', params: { back: 'Chat' } }}
        />
      </>,
    );
    const home = { ...drawn, navigation };
    const bulb = (room: string) => byId(home, `dash-room-lights-${room}`);
    await home.until(() => bulb('bedroom')?.props.accessibilityRole === 'switch');
    expect(bulb('bedroom')?.props.accessibilityState).toMatchObject({ checked: false });
    await home.press(bulb('bedroom'));
    await home.until(() => calls.some((c) => c.call === 'control'));
    expect(calls.find((c) => c.call === 'control')?.input).toMatchObject({
      device: 'bedroom-lamp',
      value: true,
    });
    expect(navigation.push).not.toHaveBeenCalled();
    // The living room has one lamp too, but nothing read it: no guess, and no read of its own either.
    expect(bulb('living-room')?.props.accessibilityRole).toBe('button');
    expect(calls.filter((c) => c.call === 'room').map((c) => c.input)).toEqual([{ room: 'bedroom' }]);
    await home.press(bulb('living-room'));
    expect(navigation.push).toHaveBeenLastCalledWith(
      'HomeRoom',
      expect.objectContaining({ room: 'living-room' }),
    );
    await home.screen.unmount();
  });

  it('goes by the lamp the room has now, also after another came or its own left', async () => {
    const { here, fake, calls, slow } = hereFor('ready', 'owner');
    /** The app hears what the home says; the person looked at the bedroom before and left it. */
    const Heard = () => {
      useHomeLive(here.connection, useQueryClient());
      const [left, setLeft] = useState(false);
      const read = useHomeRoom(here.api, left ? null : 'bedroom');
      useEffect(() => {
        if (read.data) setLeft(true);
      }, [read.data]);
      return null;
    };
    const home = await draw(
      here,
      <>
        <Heard />
        <HomeScreen
          navigation={navigationStub() as unknown as ComponentProps<typeof HomeScreen>['navigation']}
          route={{ key: 'home', name: 'Home', params: { back: 'Chat' } }}
        />
      </>,
    );
    const bulb = () =>
      home.screen.all('Pressable').find((n) => n.props.testID === 'dash-room-lights-bedroom')?.props;
    await home.until(() => bulb()?.accessibilityLabel === 'Bedside lamp, Bedroom');
    const told = () => act(async () => fake.emit({ kind: 'changed', what: ['devices', 'rooms'] }));
    // While the room is read again the bulb stays that lamp's; a tap goes once the home has answered.
    const sent = () => calls.filter((c) => c.call === 'control').map((c) => c.input);
    const rooms = () => calls.filter((c) => c.call === 'room').length;
    const asked = rooms();
    slow.answer = deferred<void>();
    await told();
    await home.until(() => rooms() > asked);
    expect(bulb()?.accessibilityLabel).toBe('Bedside lamp, Bedroom');
    await act(async () => {
      bulb()?.onPress({});
    });
    expect(sent()).toEqual([]);
    await act(async () => slow.answer?.resolve());
    await home.until(() => sent().length === 1);
    expect(sent()).toMatchObject([{ device: 'bedroom-lamp', value: true }]);
    slow.answer = null;
    const things = fake.home.homeState?.devices ?? [];
    const at = things.findIndex((x) => x.id === 'bedroom-lamp');
    const lamp = things[at];
    if (!lamp) throw new Error('no bedside lamp');
    things.push({
      ...lamp,
      id: 'bedroom-shelf',
      name: 'Shelf light',
      mainId: 'bedroom-shelf.on',
      values: lamp.values.map((v) => ({ ...v, id: 'bedroom-shelf.on' })),
    });
    await told();
    await home.until(() => bulb()?.accessibilityRole === 'button');
    things[at] = { ...lamp, room: 'hall' };
    await told();
    await home.until(() => bulb()?.accessibilityLabel === 'Shelf light, Bedroom');
    expect(bulb()?.accessibilityRole).toBe('switch');
    await home.screen.unmount();
  });

  it('goes by the room that was tapped while two rooms swap their lamps', async () => {
    const { here, fake, calls, slow } = hereFor('ready', 'owner');
    const Heard = () => {
      useHomeLive(here.connection, useQueryClient());
      useHomeRoom(here.api, 'bedroom');
      useHomeRoom(here.api, 'living-room');
      return null;
    };
    const home = await draw(
      here,
      <>
        <Heard />
        <HomeScreen
          navigation={navigationStub() as unknown as ComponentProps<typeof HomeScreen>['navigation']}
          route={{ key: 'home', name: 'Home', params: { back: 'Chat' } }}
        />
      </>,
    );
    const bulb = (room: string) =>
      home.screen.all('Pressable').find((n) => n.props.testID === `dash-room-lights-${room}`)?.props;
    await home.until(() => bulb('bedroom')?.accessibilityLabel === 'Bedside lamp, Bedroom');
    await home.until(() => bulb('living-room')?.accessibilityRole === 'switch');
    const things = fake.home.homeState?.devices ?? [];
    const at = things.findIndex((x) => x.id === 'bedroom-lamp');
    const other = things.findIndex((x) => x.kind === 'light' && x.room === 'living-room');
    const [lamp, second] = [things[at], things[other]];
    if (!lamp || !second) throw new Error('no two lamps');
    things[at] = { ...lamp, room: 'living-room' };
    things[other] = { ...second, room: 'bedroom' };
    // The living room answers at once, the bedroom later.
    slow.room = 'bedroom';
    slow.answer = deferred<void>();
    await act(async () => fake.emit({ kind: 'changed', what: ['devices', 'rooms'] }));
    await home.until(() => bulb('living-room')?.accessibilityLabel === 'Bedside lamp, Living room');
    expect(bulb('bedroom')?.accessibilityLabel).toBe('Bedside lamp, Bedroom');
    await act(async () => {
      bulb('bedroom')?.onPress({});
    });
    expect(bulb('bedroom')?.accessibilityState).toMatchObject({ busy: true });
    await act(async () => slow.answer?.resolve());
    await home.until(() => bulb('bedroom')?.accessibilityLabel === `${second.name}, Bedroom`);
    expect(calls.some((c) => c.call === 'control')).toBe(false);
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

  it('gives a finger 44 on Grid view and List view and on Turn all off, whose words stay on one line', async () => {
    const { here } = hereFor('ready', 'owner');
    const home = await drawHome(here);
    await home.until(() => byId(home, 'dash-lights-hero-off') !== undefined);
    const drawn = (id: string) => {
      const { style, hitSlop } = byId(home, id)?.props ?? {};
      const s = StyleSheet.flatten(typeof style === 'function' ? style({ pressed: false }) : style);
      return { width: Number(s.width ?? 200), height: Number(s.height ?? s.minHeight), hitSlop };
    };
    for (const id of ['dash-rooms-grid', 'dash-rooms-list', 'dash-lights-hero-off'])
      expect(meetsMinTouchTarget(drawn(id), drawn(id).hitSlop)).toBe(true);
    // Side by side: each grows to its own side, never over the other.
    expect(drawn('dash-rooms-grid').hitSlop).not.toHaveProperty('right');
    expect(drawn('dash-rooms-list').hitSlop).not.toHaveProperty('left');
    const words = home.screen.all('Text').find((n) => n.props.children === D.overview.turnOff);
    expect(words?.props.numberOfLines).toBe(1);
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

describe('The forecast on the Energy tab', () => {
  const w = homeEnergyPlanWords('en');

  it('lets a member refresh the forecast and removes the old periods when no plan is available', async () => {
    const { here, calls, fake } = hereFor('ready');
    const { until, button, press, texts, screen } = await drawHome(here, 'energy');
    try {
      await until(() => texts().includes(w.forecast));
      expect(texts()).toContain(w.planned);
      expect(texts()).toContain(w.advice);
      expect(button(w.reviewOn)).toBeUndefined();
      expect(texts()).toContain(w.baseline);
      expect(texts().some((t) => t.includes(w.action.charge))).toBe(true);
      expect(calls).toContainEqual({ call: 'energy.plan', input: { language: 'en' } });
      await act(async () => fake.tellEnergySetup({ story: 'fresh' }));
      await press(button(w.refresh));
      await until(() => texts().includes(w.unavailable));
      expect(texts()).not.toContain(w.planned);
    } finally {
      await screen.unmount();
    }
  });

  it('lets only a second tap change the owner’s scheduling choice, including off with no plan', async () => {
    const { here, calls, fake } = hereFor('ready', 'owner', { now: () => new Date() });
    const { until, button, press, texts, screen } = await drawHome(here, 'energy');
    const writes = () => calls.filter((c) => c.call === 'energy.plan.use').map((c) => c.input);
    try {
      await until(() => !!button(w.reviewOn));
      await press(button(w.reviewOn));
      expect(texts()).toContain(w.risk);
      await press(button(w.cancel));
      expect(writes()).toHaveLength(0);
      await press(button(w.reviewOn));
      await press(button(w.confirmOn));
      await until(() => texts().includes(w.active));
      expect(writes()).toEqual([{ enabled: true, revision: '1.0' }]);
      await act(async () => fake.tellEnergySetup({ story: 'fresh' }));
      await press(button(w.refresh));
      await until(() => texts().includes(w.unavailable));
      await press(button(w.reviewOff));
      expect(texts()).toContain(w.stop);
      await press(button(w.confirmOff));
      await until(() => texts().includes(w.advice));
      expect(button(w.reviewOn)).toBeUndefined();
      expect(writes()).toEqual([
        { enabled: true, revision: '1.0' },
        { enabled: false, revision: '1.1' },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('keeps prices and skips the forecast on an earlier box', async () => {
    const { here, calls } = hereFor('ready', 'owner', { minor: 62 });
    const { until, texts, screen } = await drawHome(here, 'energy');
    try {
      await until(() => texts().includes(P.title));
      expect(texts()).not.toContain(w.title);
      expect(calls.some(({ call }) => call === 'energy.plan')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });
});

describe('Electricity prices on the Energy tab', () => {
  it('lets a member inspect prices, history and measured costs without reading the private contract', async () => {
    const { here, calls } = hereFor('ready', 'member', { prices: 'contract' });
    const home = await drawHome(here, 'energy', () => new Date(NOW));
    const { screen, texts, pressables, press, button, until } = home;
    const plot = () =>
      pressables('adjustable').find((n) => String(n.props.accessibilityLabel).startsWith(P.title));
    const bars = () =>
      pressables('adjustable').find((n) =>
        String(n.props.accessibilityLabel).startsWith(`${E.charts.electricity},`),
      );
    const radio = (name: string) => pressables('radio').find((n) => n.props.accessibilityLabel === name);
    await until(() => !!plot() && !!bars());
    expect(texts().filter((t) => t === P.title)).toHaveLength(1);
    expect(texts()).not.toContain(H.energy.cost);
    expect(home.labels()).not.toContain(E.settings.open);
    expect(texts()).toContain(P.hour);
    expect(texts()).toContain(P.next);
    expect(texts()).toContain(P.now);
    expect(texts()).toContain(P.cost);
    for (const hours of [1, 2, 4]) expect(texts()).toContain(P.duration(hours));
    const current = plot()?.props.accessibilityValue.text;
    expect(current).toContain('22:00');
    await act(async () => plot()?.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }));
    expect(plot()?.props.accessibilityValue.text).toContain('22:15');
    await press(button(P.follow));
    expect(plot()?.props.accessibilityValue.text).toBe(current);
    await act(async () => plot()?.props.onLayout({ nativeEvent: { layout: { width: 304 } } }));
    await act(async () => plot()?.props.onPress({ nativeEvent: { locationX: 186 } }));
    expect(texts()).toContain(P.negativeMarket);
    expect(texts()).toContain(P.negativeExport);
    await press(radio(P.tomorrow));
    expect(plot()?.props.accessibilityValue.text).toContain('00:00');
    expect(button(P.nextDay)?.props.disabled).toBe(true);
    await press(radio(P.history));
    await until(() =>
      calls.some((c) => c.call === 'energy.prices' && (c.input as { day?: string }).day === '2026-12-11'),
    );
    const date = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === P.day);
    await act(async () => date()?.props.onChangeText('2026-03-29'));
    await press(button(H.act.done));
    await until(() => texts().includes(P.marketOnly));
    expect(plot()?.props.accessibilityValue.text).not.toContain(P.import);
    expect(texts()).toContain(P.zone);
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    for (const label of ['SMARD via Energy-Charts', 'CC BY 4.0']) {
      await press(pressables('link').find((n) => n.props.accessibilityLabel === label));
    }
    expect(open).toHaveBeenCalledWith('https://api.energy-charts.info/');
    expect(open).toHaveBeenCalledWith('https://creativecommons.org/licenses/by/4.0/');
    open.mockRestore();
    await act(async () => bars()?.props.onLayout({ nativeEvent: { layout: { width: 300 } } }));
    await act(async () => bars()?.props.onPress({ nativeEvent: { locationX: 30 } }));
    expect(bars()?.props.accessibilityValue.text).toContain(`${E.totals.cost} · €`);
    await act(async () => bars()?.props.onPress({ nativeEvent: { locationX: 295 } }));
    expect(bars()?.props.accessibilityValue.text).toContain(E.totals.noTariff);
    expect(calls.some(({ call }) => call.startsWith('energy.contract') || call === 'energy.tariff')).toBe(
      false,
    );
    await screen.unmount();
  });

  it('counts known import prices and conditional export credits separately', async () => {
    const { here } = hereFor('ready', 'member', { prices: 'contract' });
    const answer = await here.app.call('energy.prices', {});
    const day = answer.days[0];
    const quarter = day?.intervals[0];
    if (!day || !quarter || here.state.phase !== 'open') throw new Error('Missing fixture day');
    day.conditionalExport = true;
    quarter.exportPerKwh = null;
    const app: HomeAppApi = { call: (async () => answer) as HomeAppApi['call'] };
    const scope = { ...here, app, version: here.state.api };
    const screen = await renderOnPhone(<EnergyPricesPart scope={scope} o={{ locale: 'en' }} />);
    await screen.settle();
    expect(screen.texts()).toContain(`${P.import} · 96/96 · ${P.export} · 95/96`);
    await screen.unmount();
  });

  it('keeps a missing quarter selectable in Dutch, including offline, and labels an unpublished day', async () => {
    const { here } = hereFor('ready', 'member', { prices: 'market' });
    const answer = await here.app.call('energy.prices', {});
    const [day, tomorrow] = answer.days;
    if (!day || !tomorrow || !answer.current || here.state.phase !== 'open')
      throw new Error('Missing fixture day');
    day.status = 'partial';
    day.intervals = day.intervals.filter((p) => p.start !== answer.current?.start);
    answer.current = null;
    tomorrow.status = 'unpublished';
    tomorrow.intervals = [];
    const app: HomeAppApi = { call: (async () => answer) as HomeAppApi['call'] };
    const scope = { ...here, app, version: here.state.api };
    const nl = homeEnergyPricesWords('nl');
    const page = (props: HomeBoxHere) => <EnergyPricesPart scope={props} o={{ locale: 'nl' }} />;
    const screen = await renderOnPhone(page(scope), { locale: 'nl' });
    await screen.settle();
    const plot = () => screen.all('Pressable').find((n) => n.props.accessibilityRole === 'adjustable');
    expect(screen.texts()).toContain(nl.title);
    expect(screen.texts().some((t) => t.includes('95') && t.includes('96'))).toBe(true);
    expect(plot()?.props.accessibilityValue.text).toContain(nl.unknown);
    expect(plot()?.props.accessibilityValue.text).not.toContain('€');
    await screen
      .buttons()
      .find((b) => b.label === nl.nextQuarter)
      ?.press();
    expect(plot()?.props.accessibilityValue.text).toContain('€0,');
    await screen.rerender(page({ ...scope, state: { phase: 'connecting' } }));
    expect(screen.texts()).toContain(nl.offline);
    expect(plot()?.props.accessibilityValue.text).toContain('22:15');
    await screen
      .buttons()
      .find((b) => b.label === nl.nextDay)
      ?.press();
    expect(screen.texts()).toContain(nl.unpublished);
    expect(plot()).toBeUndefined();
    await screen.unmount();
  });

  it('keeps downloads and control opt-in and saves dated manual rates separately from gas on 2.48', async () => {
    const { here, calls } = hereFor('ready', 'admin', { minor: 48, energy: 'none', prices: 'off' });
    const home = await drawHome(here, 'energy');
    const { screen, texts, press, button, until } = home;
    const w = P.contract;
    const writes = () => calls.filter((c) => c.call === 'energy.contract.set').map((c) => c.input);
    const toggle = (name: string) => screen.all('Switch').find((n) => n.props.accessibilityLabel === name);
    const change = async (name: string, value: string) => {
      const input = screen.all('TextInput').find((n) => n.props.accessibilityLabel === name);
      expect(input).toBeDefined();
      await act(async () => input?.props.onChangeText(value));
    };
    await until(() => texts().includes(E.empty.title) && texts().includes(P.disabled));
    expect(home.labels().filter((label) => label === E.settings.open)).toHaveLength(1);
    expect(calls.some((c) => c.call === 'energy.contract')).toBe(false);
    await press(button(E.settings.open));
    await until(() => !!toggle(w.downloads));
    expect(toggle(w.downloads)?.props.value).toBe(false);
    expect(toggle(w.control)?.props.value).toBe(false);
    expect(toggle(w.control)?.props.disabled).toBe(true);
    await act(async () => toggle(w.downloads)?.props.onValueChange(true));
    await press(button(w.save));
    await until(() => texts().includes(w.saved) && texts().includes(P.marketOnly));
    expect(writes()).toEqual([{ enabled: true, useForControl: false }]);
    expect(button(homeEnergyProviderWords('en').choose)).toBeUndefined();
    expect(calls.some((c) => c.call === 'energy.providers')).toBe(false);
    await press(button(w.add));
    await change(w.effectiveFrom, '2026-02-31');
    await press(button(w.save));
    expect(texts()).toContain(w.badDate);
    expect(writes()).toHaveLength(1);
    await change(w.effectiveFrom, '2026-12-01');
    await change(w.supplier, 'Linden Power');
    await press(home.pressables('radio').find((n) => n.props.accessibilityLabel === w.hour));
    await change(w.importMarkupPerKwh, '0,01');
    await change(w.energyTaxPerKwh, '0.1');
    await change(w.vatPercent, '21');
    await change(w.exportMarketFactor, '0.8');
    await change(w.exportMarkupPerKwh, '-0,02');
    await change(w.exportFeePerKwh, '0.01');
    await act(async () => toggle(w.exportVat)?.props.onValueChange(true));
    await press(button(w.save));
    await until(() => texts().includes(w.active) && texts().includes(P.hour));
    expect(writes()[1]).toEqual({
      enabled: true,
      useForControl: false,
      version: {
        effectiveFrom: '2026-12-01',
        contract: {
          supplier: 'Linden Power',
          settlement: 'hour',
          importMarkupPerKwh: 0.01,
          energyTaxPerKwh: 0.1,
          vatPercent: 21,
          exportMarketFactor: 0.8,
          exportMarkupPerKwh: -0.02,
          exportFeePerKwh: 0.01,
          exportVat: 'apply',
        },
      },
    });
    await act(async () => toggle(w.control)?.props.onValueChange(true));
    await press(button(w.save));
    await until(() => texts().includes(w.saved));
    expect(writes()[2]).toEqual({ enabled: true, useForControl: true });
    await press(button(w.end));
    await change(w.effectiveFrom, '2027-01-01');
    await press(button(w.save));
    await until(() => texts().includes(w.ended));
    expect(writes()[3]).toMatchObject({ version: { effectiveFrom: '2027-01-01', contract: null } });
    const saved = home.labels().find((l) => l.startsWith(w.change) && !l.includes(w.ended));
    await press(button(saved ?? ''));
    expect(texts()).toContain(w.replace);
    expect(
      screen.all('TextInput').find((n) => n.props.accessibilityLabel === w.exportMarkupPerKwh)?.props.value,
    ).toBe('-0.02');
    await press(button(w.cancel));
    expect(writes()).toHaveLength(4);
    await press(button(`${E.settings.meters} · ${E.settings.tariff}`));
    await until(() => texts().includes(E.settings.gasPerM3));
    expect(
      screen.all('TextInput').find((n) => n.props.accessibilityLabel === E.settings.gasPerM3)?.props.value,
    ).toBe('1.38');
    await press(button(w.title));
    await until(() => texts().includes(w.ended));
    const ended = home.labels().find((l) => l.startsWith(w.change) && l.includes(w.ended));
    await press(button(ended ?? ''));
    expect(texts()).toContain(w.replace);
    expect(screen.all('TextInput').some((n) => n.props.accessibilityLabel === w.supplier)).toBe(true);
    expect(writes()).toHaveLength(4);
    expect(calls.some((c) => c.call === 'energy.tariff.set' || c.call === 'energy.sources.set')).toBe(false);
    await screen.unmount();
  });
});

describe('suppliers in the Energy settings sheet on the phone', () => {
  async function settings(
    locale: 'en' | 'nl',
    theme: 'light' | 'dark',
    { holdSave, failRead }: { holdSave?: Promise<void>; failRead?: boolean } = {},
  ) {
    const { here, calls } = hereFor('ready', 'admin', { prices: 'off' });
    const w = homeEnergyProviderWords(locale);
    const c = homeEnergyPricesWords(locale).contract;
    const fixed = homeEnergyWords(locale).settings;
    const send = here.app.call;
    if (holdSave || failRead) {
      here.app.call = (async (call, input) => {
        if (call === 'energy.providers' && failRead) {
          failRead = false;
          throw new Error('Supplier list unavailable');
        }
        const answer = await send(call, input);
        if (call === 'energy.provider.set' || call === 'energy.contract.set') await holdSave;
        return answer;
      }) as HomeAppApi['call'];
    }
    const scrollTo = vi.fn();
    const home = await draw(
      here,
      <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
        <EnergySettings app={here.app} o={{ locale }} prices={{ scope: here, today: '2026-12-12' }} />
      </ThemeProvider>,
      () => new Date(NOW),
      locale,
      (element) => (element.type === 'ScrollView' ? { scrollTo } : null),
    );
    const { screen, button, press, until } = home;
    const tap = (label: string) => press(button(label));
    const input = (label: string) =>
      screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    const type = async (label: string, value: string) => {
      const field = input(label);
      expect(field).toBeDefined();
      await act(async () => field?.props.onChangeText(value));
    };
    const toggle = (label: string) => screen.all('Switch').find((n) => n.props.accessibilityLabel === label);
    const pick = (label: string, answer: string) => {
      const group = screen
        .all('View')
        .find((n) => n.props.accessibilityRole === 'radiogroup' && n.props.accessibilityLabel === label);
      return press(
        group?.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === answer)[0],
      );
    };
    const plan = (name: string) =>
      home.pressables('button').find((n) => n.props.accessibilityLabel?.startsWith(`${name} ·`));
    const writes = () =>
      calls.filter(({ call }) => call === 'energy.provider.set' || call === 'energy.contract.set');
    await until(() => !!button(fixed.open));
    await tap(fixed.open);
    await until(() => !!button(w.choose) && !button(w.choose)?.props.disabled);
    const sheet = screen.all('Modal')[0];
    const singleSheet = () => {
      const modals = screen.all('Modal');
      expect(modals).toHaveLength(1);
      expect(modals[0]).toBe(sheet);
      expect(screen.all('ScrollView')).toHaveLength(1);
      return modals[0];
    };
    scrollTo.mockClear();
    return { ...home, w, c, tap, input, type, toggle, pick, plan, writes, singleSheet, scrollTo };
  }

  it('keeps the settings sheet open until the box acknowledges price downloads', async () => {
    const gate = deferred();
    const h = await settings('en', 'light', { holdSave: gate.promise });
    await act(async () => h.toggle(h.c.downloads)?.props.onValueChange(true));
    await h.tap(h.c.save);
    expect(h.writes()).toHaveLength(1);
    await act(async () => h.singleSheet()?.props.onRequestClose());
    h.singleSheet();
    await act(async () => gate.resolve());
    await h.until(() => h.texts().includes(h.c.saved));
    await act(async () => h.singleSheet()?.props.onRequestClose());
    expect(h.screen.all('Modal')).toHaveLength(0);
    await h.screen.unmount();
  });

  it('previews Zonneplan in Dutch, saves only on confirmation and reopens the chosen rates', async () => {
    const gate = deferred();
    const h = await settings('nl', 'dark', { holdSave: gate.promise });
    const { w, c, button, press, tap, type, pick, toggle, screen, plan, texts, until, writes } = h;
    await act(async () => toggle(c.downloads)?.props.onValueChange(true));
    expect(button(w.choose)?.props.disabled).toBe(true);
    await tap(c.cancel);
    await tap(w.choose);
    h.singleSheet();
    expect(toggle(c.downloads)).toBeUndefined();
    expect(button(c.save)).toBeUndefined();
    await until(() => !!plan('Zonneplan'));
    await type(w.search, 'zonne');
    expect(plan('Havenstroom')).toBeUndefined();
    await press(plan('Zonneplan'));
    expect(button(w.review)?.props.disabled).toBe(true);
    expect(texts()).toContain(w.zonneplan);
    expect(texts()).toContain(w.transition);
    await tap(w.change);
    expect(h.input(w.search)?.props.value).toBe('zonne');
    await press(plan('Zonneplan'));
    await pick(c.settlement, c.quarter);
    await pick(w.solar, w.yes);
    await pick(w.battery, w.no);
    await type(w.history, '125,5');
    await type(w.maxExportKw, '4,5');
    await tap(w.advanced);
    await act(async () => toggle(w.customImport)?.props.onValueChange(true));
    await type(c.importMarkupPerKwh, '0,015');
    expect(texts()).toContain(w.example);
    expect(texts()).toContain(w.buy);
    expect(screen.all('View').some((n) => n.props.accessibilityLabel?.startsWith(`${w.buy} · €0,`))).toBe(
      true,
    );
    expect(texts().some((t) => t.includes(w.sellSun))).toBe(true);
    expect(button(w.confirm)).toBeUndefined();
    await tap(w.review);
    h.singleSheet();
    expect(texts()).toContain(w.reviewTitle);
    expect(texts()).toContain(w.permission);
    expect(screen.all('TextInput')).toHaveLength(0);
    expect(screen.all('Switch')).toHaveLength(0);
    const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      for (const label of [w.source, w.taxSource]) {
        await press(h.pressables('link').find((link) => link.props.accessibilityLabel === label));
      }
      expect(open).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/www\.zonneplan\.nl\//));
    } finally {
      open.mockRestore();
    }
    await tap(w.back);
    expect(h.input(c.importMarkupPerKwh)?.props.value).toBe('0,015');
    await tap(w.review);
    expect(writes()).toHaveLength(0);
    const close = mobileTranslator('nl').t('screens2.common.close');
    expect(button(close)?.props.onPress).toBeTypeOf('function');
    await tap(w.confirm);
    expect(button(w.saving)?.props.disabled).toBe(true);
    expect(button(w.cancel)?.props.disabled).toBe(true);
    expect(button(close)?.props.onPress).toBeUndefined();
    await act(async () => h.singleSheet()?.props.onRequestClose());
    expect(texts()).toContain(w.reviewTitle);
    await act(async () => gate.resolve());
    const saved = () =>
      h
        .pressables('button')
        .find(
          (n) =>
            n.props.accessibilityLabel?.startsWith(c.change) &&
            n.props.accessibilityLabel.includes('Zonneplan'),
        );
    await until(() => texts().includes(w.saved) && !!saved() && !saved()?.props.disabled);
    h.singleSheet();
    expect(button(close)?.props.onPress).toBeTypeOf('function');
    expect(writes()).toMatchObject([
      {
        call: 'energy.provider.set',
        input: {
          confirmed: true,
          selection: {
            effectiveFrom: '2026-12-12',
            plan: { supplier: 'Zonneplan' },
            settlement: 'quarter',
            overrides: { importMarkupPerKwh: 0.015 },
            zonneplan: { solar: true, battery: false, exportedKwhBeforeStart: 125.5, maxExportKw: 4.5 },
          },
        },
      },
    ]);
    expect(toggle(c.downloads)?.props.value).toBe(false);
    expect(toggle(c.control)?.props.value).toBe(false);
    expect(button(c.end)).toBeDefined();
    await press(saved());
    await until(() => !!button(w.advanced));
    expect(texts()).toContain(c.replace);
    expect(h.input(w.maxExportKw)?.props.value).toBe('4,5');
    await tap(w.advanced);
    expect(h.input(c.importMarkupPerKwh)?.props.value).toBe('0,015');
    await tap(w.cancel);
    expect(button(w.choose)).toBeDefined();
    expect(writes()).toHaveLength(1);
    await act(async () => h.singleSheet()?.props.onRequestClose());
    expect(screen.all('Modal')).toHaveLength(0);
    await screen.unmount();
  });

  it('opens the same supplier for January without carrying over the old terms', async () => {
    const h = await settings('en', 'light');
    const { w, c, tap, press, plan, until, pick, type, writes } = h;
    await tap(w.choose);
    await until(() => !!plan('Havenstroom'));
    await press(plan('Havenstroom'));
    await pick(c.settlement, c.hour);
    await pick(w.manualExport, w.noExport);
    await type(c.importMarkupPerKwh, '0.012');
    await tap(w.review);
    await tap(w.confirm);
    const next = () =>
      h.pressables('button').find((n) => n.props.accessibilityLabel?.startsWith('Review Havenstroom plans'));
    await until(() => !!next() && !next()?.props.disabled);
    await press(next());
    await until(() => !!plan('Havenstroom'));
    h.singleSheet();
    expect(h.input(w.dateHint)?.props.value).toBe('2027-01-01');
    expect(plan('Zonneplan')).toBeUndefined();
    await press(plan('Havenstroom'));
    await pick(c.settlement, c.quarter);
    await pick(w.manualExport, w.noExport);
    await tap(w.review);
    expect(writes()).toHaveLength(1);
    await tap(w.confirm);
    await until(() => writes().length === 2 && h.texts().includes(w.saved));
    expect(writes()[1]).toMatchObject({
      input: {
        selection: { effectiveFrom: '2027-01-01', plan: { id: 'havenstroom-2027', importFee: 0.02 } },
      },
    });
    await h.screen.unmount();
  });

  it('keeps manual entry available when the list fails and can read it again', async () => {
    const { w, tap, until, button, plan, screen, writes } = await settings('nl', 'light', { failRead: true });
    await tap(w.choose);
    await until(() => !!button(w.refresh));
    expect(screen.all('Text').some((n) => n.props.accessibilityRole === 'alert')).toBe(true);
    expect(button(w.manual)?.props.accessibilityState.disabled).toBe(false);
    await tap(w.refresh);
    await until(() => !!plan('Zonneplan'));
    expect(button(w.refresh)).toBeUndefined();
    await tap(w.cancel);
    expect(writes()).toHaveLength(0);
    await screen.unmount();
  });

  it('requires missing rates, supports dismissal and carries the chosen date into manual entry', async () => {
    const h = await settings('en', 'light');
    const { w, c, button, press, tap, type, pick, screen, plan, texts, until } = h;
    const atTop = () => {
      h.singleSheet();
      expect(h.scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
      h.scrollTo.mockClear();
    };
    await tap(w.choose);
    await until(() => !!plan('Havenstroom'));
    atTop();
    await press(plan('Havenstroom'));
    atTop();
    await pick(c.settlement, c.hour);
    expect(button(w.review)?.props.disabled).toBe(true);
    expect(
      h.pressables('radio').find((n) => n.props.accessibilityLabel === w.noExport)?.props.accessibilityState
        .checked,
    ).toBe(false);
    await pick(w.manualExport, w.enterExport);
    expect(h.input(c.exportMarkupPerKwh)?.props.keyboardType).toBe('numbers-and-punctuation');
    await pick(w.manualExport, w.noExport);
    expect(h.input(c.exportMarkupPerKwh)).toBeUndefined();
    expect(button(w.review)?.props.disabled).toBe(true);
    await type(c.importMarkupPerKwh, '0.012');
    expect(h.scrollTo).not.toHaveBeenCalled();
    await tap(w.review);
    atTop();
    expect(texts()).toContain(w.noExport);
    await act(async () => h.singleSheet()?.props.onRequestClose());
    atTop();
    expect(button(w.confirm)).toBeUndefined();
    await tap(w.choose);
    await type(w.dateHint, '2026-02-31');
    expect(texts()).toContain(c.badDate);
    expect(button(w.manual)?.props.disabled).toBe(true);
    await type(w.dateHint, '2027-01-01');
    await until(() => !!plan('Havenstroom'));
    await type(w.search, 'not a supplier');
    expect(texts()).toContain(w.noResults);
    h.scrollTo.mockClear();
    await tap(w.manual);
    atTop();
    expect(h.input(c.effectiveFrom)?.props.value).toBe('2027-01-01');
    expect(h.input(c.supplier)).toBeDefined();
    await tap(c.cancel);
    await tap(w.manual);
    expect(h.input(c.effectiveFrom)?.props.value).toBe('2026-12-12');
    await tap(c.cancel);
    expect(h.writes()).toHaveLength(0);
    await screen.unmount();
  });
});
