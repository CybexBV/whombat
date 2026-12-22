/**
 * Home's dashboards on the phone, drawn over the made-up shared Home box speaking Home API 2.16 (and 2.14), in Whombat
 * Home's own look (HOM-287): Home opens on the person's start dashboard (or stays Home as it was without one) with its
 * name as the title, the date line and the tabs as a segmented row, and a page with its own answer; All off asks
 * first, a page of 96 lights is a list, the pencil shows only for who may change it, Manage makes another dashboard
 * the person's start and has no Bring in, and the editor saves the dashboard at its next revision.
 */

import { QueryClientProvider } from '@tanstack/react-query';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  type DashboardsList,
  type DashboardView,
  dashboardEverydayLayout,
  dashPage,
  dashSections,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homePowers,
  homeSessionApi,
  patchDashboardReadings,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_DASHBOARD_IDS,
  FAKE_TWO_CHANNEL_DASHBOARD,
  type FakeHomePerson,
} from '@whombat/client/home-box-app/fake';
import { homeAppQueryKey, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { Alert, AppState } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../../homeBoxApp/here';
import { deferred } from '../../../test/deferred';
import { renderOnPhone } from '../../../test/render';
import { Text } from '../../../theme/Text';
import { RoomsTab } from '../RoomsTab';
import { DashboardScreen, HomeBoxStart } from './DashboardScreen';
import { DashboardEditPage } from './EditScreen';
import { DashboardsManagePage } from './ManageScreen';
import { type DashCtx, DashSections } from './sections';

vi.mock('../../../ui/haptics', () => ({ haptic: vi.fn() }));
const navigation = vi.hoisted(() => ({
  navigate: () => {},
  goBack: () => {},
  canGoBack: () => true,
  isFocused: () => true,
  addListener: vi.fn((_event: string, _listener: () => void) => () => {}),
}));
vi.mock('../../../navigation/appNavigation', () => ({ useAppNavigation: () => navigation }));
// The page's frame is every page's; drawn plainly here, its back row as a button named by its words.
vi.mock('../../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Pressable, View } = await import('react-native');
  return {
    BackBar: ({ label, onPress, right }: { label: string; onPress: () => void; right?: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: `‹ ${label}`, onPress }),
        right ?? null,
      ),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeDashboardWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };
const WAS_HOME = 'Home as it was';

function hereFor(as: FakeHomePerson, dashboards: 'none' | 'family' | 'many', wholeDashboards = false) {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT, dashboards, wholeDashboards });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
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
  return here;
}

function navigationStub() {
  return { canGoBack: () => true, goBack: vi.fn(), navigate: vi.fn(), push: vi.fn(), setParams: vi.fn() };
}
type Nav = ComponentProps<typeof HomeBoxStart>['navigation'];

async function drawIn(here: HomeBoxHere, page: ReactNode) {
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {page}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  await screen.settle();
  return screen;
}

type Drawn = Awaited<ReturnType<typeof drawIn>>;

/** The made-up Home box answers after a moment, as a real one does: waits for it. */
async function until(screen: Drawn, check: () => boolean, ms = 5000) {
  for (let waited = 0; waited < ms && !check(); waited += 50) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const hasButton = (screen: Drawn, label: string) => screen.buttons().some((b) => b.label === label);

function drawStart(here: HomeBoxHere, page?: string) {
  return drawIn(
    here,
    <HomeBoxStart
      navigation={navigationStub() as unknown as Nav}
      page={page}
      tab={undefined}
      fallback={<Text>{WAS_HOME}</Text>}
    />,
  );
}

describe('the start dashboard on the phone', () => {
  it('opens Home on the person’s start dashboard, with its pencil for the owner', async () => {
    const screen = await drawStart(hereFor('owner', 'family'));
    await until(screen, () => hasButton(screen, W.top.edit));
    expect(screen.texts()).toContain('Family');
    expect(screen.texts()).not.toContain(WAS_HOME);
    expect(hasButton(screen, W.top.menuLabel)).toBe(true);
  });

  it('has the home’s own name under a dashboard that starts with a clock', async () => {
    const here = hereFor('owner', 'family');
    const made = await here.app.call('dashboards.save', { dashboard: dashboardEverydayLayout([], 'en') });
    const screen = await drawIn(
      here,
      <DashboardScreen
        here={here}
        id={made.id}
        pageKey={null}
        asStart={false}
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    await until(screen, () => screen.texts().includes(made.name));
    expect(screen.texts()).toContain(here.name);
    await screen.unmount();
  });

  it('only reads rooms ahead when both the app and start screen are visible', async () => {
    const here = hereFor('owner', 'family');
    const call = vi.spyOn(here.app, 'call');
    const warmed = () =>
      call.mock.calls.some(([name, arg]) => name === 'dashboard' && 'page' in arg && arg.page === 'kitchen');
    const app = vi.spyOn(AppState, 'addEventListener');
    const screen = await drawStart(here);
    try {
      await until(screen, () => hasButton(screen, W.top.edit));
      const event = (name: string) =>
        navigation.addListener.mock.calls.findLast(([type]) => type === name)?.[1]();
      const change = app.mock.calls.findLast(([type]) => type === 'change')?.[1];
      if (!change) throw new Error('Expected to observe app visibility');
      await act(async () => {
        event('blur');
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 750));
      });
      expect(warmed()).toBe(false);
      await act(async () => {
        change('background');
        event('focus');
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 750));
      });
      expect(warmed()).toBe(false);
      await act(async () => {
        change('active');
      });
      await until(screen, warmed);
    } finally {
      app.mockRestore();
      await screen.unmount();
    }
  });

  it('draws the start page in Home’s own look: the date line, the tabs as a segmented row, the room cards', async () => {
    const screen = await drawStart(hereFor('owner', 'family'));
    await until(screen, () => screen.all('View').some((n) => n.props.testID === 'dash-room-kitchen'));
    // The name is the title; the date line is under it, not a greeting.
    expect(screen.all('View').some((n) => n.props.testID === 'dash-date')).toBe(true);
    // The tabs: the first page selected, a page of lights with its count, and no floating bar.
    const tabs = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'tab');
    expect(tabs.map((t) => String(t.props.testID))).toEqual([
      'dash-tab-home',
      'dash-tab-lights',
      'dash-tab-energy',
      'dash-tab-charger',
    ]);
    expect(tabs[0]?.props.accessibilityState).toMatchObject({ selected: true });
    expect(String(tabs[1]?.props.accessibilityLabel)).toMatch(/^Lights, \d+ lights? on$/);
    // A room card names its room; its facts say what is on there.
    expect(screen.texts()).toContain('Kitchen');
    // All off is a button with its words, never a chip of figures.
    const off = screen.buttons().find((b) => b.label.startsWith(W.chips.allOff));
    expect(off).toBeDefined();
  });

  it('draws the first page’s lights as the hero and its rooms as tiles, each opening its page or its room', async () => {
    const here = hereFor('owner', 'family');
    const call = vi.spyOn(here.app, 'call');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeBoxStart
        navigation={navigation as unknown as Nav}
        page={undefined}
        tab={undefined}
        fallback={<Text>{WAS_HOME}</Text>}
      />,
    );
    const view = (id: string) => screen.all('View').find((n) => n.props.testID === id);
    const pressable = (id: string) => screen.all('Pressable').find((n) => n.props.testID === id);
    const tap = async (node: ReactTestInstance | undefined) => {
      expect(node).toBeDefined();
      await act(async () => node?.props.onPress?.({}));
    };
    const tile = (room: string) =>
      view(`dash-room-${room}`)?.findAll(
        (n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'link',
      )[0];
    await until(
      screen,
      () => view('dash-lights-hero') !== undefined && view('dash-room-bedroom') !== undefined,
    );
    // The home's lights are the hero, not a figure as well; the band's All off is its Turn all off.
    expect(screen.texts()).not.toContain(W.chips.lightsOn);
    expect(screen.texts()).toContain(W.overview.turnOff);
    expect(String(pressable('dash-lights-hero-off')?.props.accessibilityLabel)).toMatch(
      new RegExp(`^${W.chips.allOff}`),
    );
    // A room with its own page opens it; one without opens the room itself.
    await act(async () => tile('kitchen')?.props.onPressIn({}));
    expect(call).toHaveBeenCalledWith('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: 'kitchen' });
    expect(navigation.push).not.toHaveBeenCalled();
    await tap(tile('kitchen'));
    expect(navigation.push).toHaveBeenLastCalledWith(
      'HomeBoxDashboard',
      expect.objectContaining({ dashboard: FAKE_DASHBOARD_IDS.family, page: 'kitchen' }),
    );
    await tap(tile('bedroom'));
    expect(navigation.push).toHaveBeenLastCalledWith('HomeRoom', {
      room: 'bedroom',
      back: 'Home',
      homeBox: here.box,
    });
    // The bulb always opens the room's own controls, even where the room has a page.
    await tap(pressable('dash-room-lights-kitchen'));
    expect(navigation.push).toHaveBeenLastCalledWith(
      'HomeRoom',
      expect.objectContaining({ room: 'kitchen' }),
    );
  });

  it('keeps Home’s room cards on a page other than the first', async () => {
    const screen = await drawStart(hereFor('owner', 'family'), 'lights');
    await until(screen, () => hasButton(screen, W.top.edit));
    expect(screen.all('View').some((n) => n.props.testID === 'dash-lights-hero')).toBe(false);
  });

  it('opens Edit on the page it shows', async () => {
    const here = hereFor('owner', 'family');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <HomeBoxStart
        navigation={navigation as unknown as Nav}
        page="lights"
        tab={undefined}
        fallback={<Text>{WAS_HOME}</Text>}
      />,
    );
    await until(screen, () => hasButton(screen, W.top.edit));
    await screen
      .buttons()
      .find((b) => b.label === W.top.edit)
      ?.press();
    expect(navigation.push).toHaveBeenCalledWith('HomeBoxDashboardEdit', {
      box: here.box,
      dashboard: FAKE_DASHBOARD_IDS.family,
      page: 'lights',
    });
  });

  it('shows a member the shared dashboard without the pencil', async () => {
    const screen = await drawStart(hereFor('member', 'family'));
    await until(screen, () => hasButton(screen, W.top.menuLabel));
    expect(hasButton(screen, W.top.edit)).toBe(false);
  });

  it('stays Home as it was for someone without a start', async () => {
    const screen = await drawStart(hereFor('owner', 'none'));
    await until(screen, () => screen.texts().includes(WAS_HOME));
  });

  it('opens a room’s page with its own sections, from a Home box at 2.15 and at 2.14', async () => {
    for (const whole of [false, true]) {
      const screen = await drawStart(hereFor('owner', 'family', whole), 'kitchen');
      // Blinds is a section of the kitchen's page only.
      await until(screen, () => screen.texts().includes('Blinds'));
      expect(screen.texts()).toContain('Kitchen');
      expect(screen.texts()).not.toContain(W.page.loading);
    }
  });
});

describe('a room while its dashboard page is on the way', () => {
  async function waitingForKitchen(cached: 'home' | 'kitchen' | 'confirmed') {
    const here = hereFor('owner', 'family');
    const id = FAKE_DASHBOARD_IDS.family;
    const qc = makeHomeBoxQueryClient();
    const key = homeAppQueryKey('dashboard', { id, page: cached === 'home' ? '' : 'kitchen' });
    const view = await here.app.call('dashboard', { id, page: cached === 'home' ? 'home' : 'kitchen' });
    qc.setQueryData(key, view);
    if (cached === 'kitchen') await qc.invalidateQueries({ queryKey: key });
    qc.setQueryData(homeAppQueryKey('overview'), await here.api.call('overview', {}));
    const reply = deferred();
    const original = here.app.call;
    here.app.call = async (name, input) => {
      if (name === 'dashboard') await reply.promise;
      return original(name, input);
    };
    const calls = vi.spyOn(here.api, 'call');
    const screen = await drawIn(
      here,
      <QueryClientProvider client={qc}>
        <DashboardScreen
          here={here}
          id={id}
          pageKey="kitchen"
          asStart={false}
          navigation={navigationStub() as unknown as Nav}
        />
      </QueryClientProvider>,
    );
    const switches = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'switch');
    return { screen, reply, switches, calls, qc, key };
  }

  it('shows only kitchen readings and placeholders until the kitchen answers', async () => {
    const { screen, reply, switches, calls } = await waitingForKitchen('home');
    await until(screen, () => screen.texts().includes(W.page.loading));
    expect(screen.texts()).toEqual(expect.arrayContaining(['Kitchen', '21.8 °C', '49 %', '–']));
    expect(screen.texts()).not.toContain('Living room');
    expect(switches()).toHaveLength(0);
    expect(screen.all('View').some((n) => n.props.testID === 'dash-slider')).toBe(false);
    expect(screen.all('Pressable').some((n) => n.props.testID?.startsWith('dash-scene-'))).toBe(false);
    expect(calls.mock.calls.some(([name]) => name === 'history')).toBe(false);

    await act(async () => reply.resolve());
    await until(screen, () => switches().some((n) => !n.props.disabled));
    expect(screen.texts()).not.toContain(W.page.loading);
    expect(screen.texts()).toContain('Blinds');
    await screen.unmount();
  });

  it('keeps kitchen switches and scenes available while checking a successful scene press', async () => {
    const { screen, reply, switches, qc, key } = await waitingForKitchen('confirmed');
    const scene = () => screen.all('Pressable').find((n) => n.props.testID?.startsWith('dash-scene-'));
    await until(screen, () => !!scene() && switches().some((n) => !n.props.disabled));
    await act(async () => scene()?.props.onPress({}));
    await until(screen, () => qc.getQueryState(key)?.fetchStatus === 'fetching');
    await screen.settle();
    expect(switches().some((n) => !n.props.disabled)).toBe(true);
    expect(scene()?.props.disabled).toBe(false);
    await act(async () => reply.resolve());
    await until(screen, () => qc.getQueryState(key)?.fetchStatus === 'idle');
    await screen.unmount();
  });

  it('keeps confirmed switches available while a background refresh is in flight', async () => {
    const { screen, reply, switches, qc, key } = await waitingForKitchen('confirmed');
    const active = () => switches().some((n) => !n.props.disabled);
    await until(screen, active);
    await act(async () => {
      void qc.refetchQueries({ queryKey: key, exact: true });
    });
    await screen.settle();
    expect(qc.getQueryState(key)?.fetchStatus).toBe('fetching');
    expect(active()).toBe(true);
    await act(async () => reply.resolve());
    await until(screen, () => qc.getQueryState(key)?.fetchStatus === 'idle');
    expect(active()).toBe(true);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
    });
    await screen.settle();
    expect(qc.getQueryState(key)?.fetchStatus).toBe('idle');
    expect(active()).toBe(false);
    await screen.unmount();
  });

  it('keeps Home/Away available to a member when the box is only watching', async () => {
    const here = hereFor('member', 'family');
    const qc = makeHomeBoxQueryClient();
    const overview = await here.api.call('overview', {});
    qc.setQueryData(homeAppQueryKey('overview'), { ...overview, mode: 'watching' });
    const screen = await drawIn(
      here,
      <QueryClientProvider client={qc}>
        <DashboardScreen
          here={here}
          id={FAKE_DASHBOARD_IDS.family}
          pageKey={null}
          asStart={false}
          navigation={navigationStub() as unknown as Nav}
        />
      </QueryClientProvider>,
    );
    await until(screen, () => screen.buttons().some((b) => b.label.includes('Change the mode')));
    await screen.unmount();
  });

  it('keeps cached controls disabled during a stale page refresh and after it fails', async () => {
    const { screen, reply, switches, qc, key } = await waitingForKitchen('kitchen');
    await until(screen, () => switches().length > 0);
    expect(switches().every((n) => n.props.disabled)).toBe(true);
    await act(async () =>
      reply.reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() })),
    );
    await screen.settle();
    expect(qc.getQueryState(key)?.status).toBe('error');
    expect(switches().length).toBeGreaterThan(0);
    expect(switches().every((n) => n.props.disabled)).toBe(true);
    // A sensor update is no proof of access to the rest of the room.
    const before = qc.getQueryData<DashboardView>(key);
    const sensor = before?.values.find((v) => v.reading?.kind === 'number');
    if (!sensor) throw new Error('Expected a cached kitchen sensor');
    await act(async () => {
      patchDashboardReadings(qc, [{ value: sensor.value, reading: null }]);
    });
    await screen.settle();
    expect(qc.getQueryData(key)).not.toBe(before);
    expect(qc.getQueryState(key)?.status).toBe('error');
    expect(switches().length).toBeGreaterThan(0);
    expect(switches().every((n) => n.props.disabled)).toBe(true);
    await screen.unmount();
  });
});

describe('All off and a page of many lights on the phone', () => {
  it('asks with how many are on, then has the Home box switch its lights off', async () => {
    const alert = vi.spyOn(Alert, 'alert');
    const here = hereFor('owner', 'family');
    const screen = await drawStart(here);
    const chip = () => screen.buttons().find((b) => b.label.startsWith(W.chips.allOff));
    // Wait until the home overview loads the light count into the chip's spoken label.
    await until(screen, () => /\d/.test(chip()?.label ?? ''));
    await chip()?.press();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, , actions] = alert.mock.calls[0] ?? [];
    expect(title).toMatch(/\d/);
    const yes = actions?.find((a) => a.text === W.lightsOff.yes);
    if (!yes?.onPress) throw new Error('no Switch off');
    await act(async () => yes.onPress?.());
    // The Home box switched every light off.
    const lightsOn = async () =>
      ((await here.app.call('dashboard', { id: FAKE_DASHBOARD_IDS.family })) as DashboardView).lights.filter(
        (l) => l.on,
      ).length;
    for (let waited = 0; waited < 5000 && (await lightsOn()) > 0; waited += 50)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    expect(await lightsOn()).toBe(0);
    alert.mockRestore();
  });

  it('draws all 96 lights of a page as rows of a list', async () => {
    const here = hereFor('owner', 'many');
    const screen = await drawIn(
      here,
      <DashboardScreen
        here={here}
        id={FAKE_DASHBOARD_IDS.everyLight}
        pageKey={null}
        asStart={false}
        back={undefined}
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    // One row a light card, so the list draws only those near the screen.
    const lights = () =>
      ((screen.all('FlatList')[0]?.props.data ?? []) as { kind: string }[]).filter((r) => r.kind === 'light')
        .length;
    await until(screen, () => lights() > 0);
    expect(lights()).toBe(96);
  });

  it('names a floor’s or a room’s All off by its place: “All off · {place}”', async () => {
    const here = hereFor('owner', 'many');
    const screen = await drawIn(
      here,
      <DashboardScreen
        here={here}
        id={FAKE_DASHBOARD_IDS.everyLight}
        pageKey={null}
        asStart={false}
        back={undefined}
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    const textOf = (node: ReactTestInstance): string =>
      node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
    // Each All off as drawn: its spoken label (with the place, if it has one) and the words it shows.
    const chips = () =>
      screen
        .all('Pressable')
        .filter((n) => String(n.props.accessibilityLabel ?? '').startsWith(W.chips.allOff))
        .map((n) => ({
          spoken: String(n.props.accessibilityLabel),
          shown: n.findAll((c) => (c.type as unknown) === 'Text').map((t) => textOf(t)),
        }));
    await until(screen, () => chips().length >= 5);
    const before = W.chips.allOffPlace.split('{place}')[0] ?? '';
    const placed = chips().filter((c) => c.spoken.startsWith(before));
    // The whole home's and four of a floor or a room.
    expect(placed).toHaveLength(chips().length - 1);
    for (const c of placed) {
      const place = c.spoken.slice(before.length).split('. ')[0] ?? '';
      expect(place).not.toBe('');
      expect(c.shown).toEqual([W.chips.allOffPlace.replace('{place}', place)]);
    }
    expect(chips().find((c) => !placed.includes(c))?.shown).toEqual([W.chips.allOff]);
  });
});

describe('a dashboard opened over another screen', () => {
  it('goes back to what opened it, not to its own first page', async () => {
    const here = hereFor('owner', 'family');
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <DashboardScreen
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="kitchen"
        asStart={false}
        back="Lights"
        navigation={navigation as unknown as Nav}
      />,
    );
    await until(screen, () => screen.texts().includes('Blinds'));
    const back = screen.buttons().find((b) => b.label === '‹ Lights');
    if (!back) throw new Error('no Back');
    await back.press();
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(navigation.setParams).not.toHaveBeenCalled();
  });

  it('on the start dashboard, goes back to its first page', async () => {
    const navigation = navigationStub();
    const screen = await drawIn(
      hereFor('owner', 'family'),
      <HomeBoxStart
        navigation={navigation as unknown as Nav}
        page="kitchen"
        tab={undefined}
        fallback={<Text>{WAS_HOME}</Text>}
      />,
    );
    await until(screen, () => screen.texts().includes('Blinds'));
    const back = screen.buttons().find((b) => b.label.startsWith('‹ '));
    await back?.press();
    expect(navigation.setParams).toHaveBeenCalledTimes(1);
    expect(navigation.goBack).not.toHaveBeenCalled();
  });
});

describe('Manage dashboards on the phone', () => {
  it('makes another dashboard the person’s start, and brings in no copy of Home Assistant’s', async () => {
    const here = hereFor('owner', 'family');
    const screen = await drawIn(
      here,
      <DashboardsManagePage here={here} navigation={navigationStub() as unknown as Nav} back={undefined} />,
    );
    await until(screen, () => screen.texts().includes(W.manage.yourStart));
    expect(screen.texts().some((t) => /Home Assistant|Bring/.test(t))).toBe(false);
    const make = screen.buttons().find((b) => b.label === W.manage.makeStart && !b.disabled);
    if (!make) throw new Error('no Make it my start');
    await make.press();
    const startNow = async () => ((await here.app.call('dashboards', {})) as DashboardsList).start;
    for (let n = 0; n < 50 && (await startNow()) === FAKE_DASHBOARD_IDS.family; n++) await screen.settle();
    expect(await startNow()).not.toBe(FAKE_DASHBOARD_IDS.family);
  });
});

describe('the way into dashboards from Rooms on the phone', () => {
  it('has Manage dashboards, also for someone without a start', async () => {
    const here = hereFor('owner', 'none');
    const overview = (await here.app.call('overview', {})) as ComponentProps<
      typeof RoomsTab
    >['overview']['data'];
    const open = vi.fn();
    const screen = await drawIn(
      here,
      <RoomsTab
        overview={{ data: overview, isError: false, refetch: () => undefined }}
        open={() => {}}
        dashboards={{ title: W.top.manage, open }}
        o={{ locale: 'en' }}
      />,
    );
    await until(screen, () => screen.texts().includes(W.top.manage));
    const row = screen.buttons().find((b) => b.label.startsWith(W.top.manage));
    if (!row)
      throw new Error(
        `no ${W.top.manage}: ${screen
          .buttons()
          .map((b) => b.label)
          .join(' | ')}`,
      );
    await row.press();
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('the phone editor', () => {
  it('uses the dashboard cards for library and draft, keeps controls passive and undoes a removal', async () => {
    const here = hereFor('owner', 'family');
    const call = vi.spyOn(here.app, 'call');
    const screen = await drawIn(
      here,
      <DashboardEditPage
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="kitchen"
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    const tap = async (label: string) => {
      const button = screen.buttons().find((b) => b.label === label);
      if (!button) throw new Error(label);
      await button.press();
      await screen.settle();
    };
    const card = (kind: string) =>
      screen.all('View').find((n) => n.props.testID === `widget-preview-${kind}`);
    await until(screen, () => !!card('lights'));
    expect(card('lights')?.props.pointerEvents).toBe('none');
    expect(card('climate')?.props.importantForAccessibility).toBe('no-hide-descendants');
    await tap(W.edit.editWidget.replace('{name}', 'Lights'));
    expect(screen.texts()).toContain(W.edit.allRow);
    await tap(W.edit.remove);
    expect(card('readings')).toBeUndefined();
    await tap(W.edit.undo);
    expect(card('readings')).toBeDefined();
    await tap(W.edit.addSection);
    await until(screen, () => !!card('lights'));
    await act(async () =>
      screen
        .all('TextInput')
        .find((n) => n.props.accessibilityLabel === W.edit.searchWidgets)
        ?.props.onChangeText('lights'),
    );
    expect(card('scenes')).toBeUndefined();
    expect(card('lights')?.props.accessibilityElementsHidden).toBe(true);
    await tap(W.edit.close);
    await tap(W.edit.preview);
    expect(
      screen
        .all('View')
        .some((n) => n.props.testID === 'dashboard-preview' && n.props.pointerEvents === 'none'),
    ).toBe(true);
    await tap(W.edit.backToEdit);
    expect(call.mock.calls.map(([name]) => name)).not.toContain('control');
    expect(call.mock.calls.map(([name]) => name)).not.toContain('dashboards.save');
  });

  it('takes a section out and saves the dashboard at its next revision', async () => {
    const here = hereFor('owner', 'family');
    const read = async () =>
      (await here.app.call('dashboard', { id: FAKE_DASHBOARD_IDS.family })) as DashboardView;
    const before = await read();
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <DashboardEditPage
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="home"
        navigation={navigation as unknown as Nav}
      />,
    );
    await until(screen, () => hasButton(screen, W.edit.done));
    const removes = () => screen.buttons().filter((b) => b.label === W.edit.remove);
    const count = removes().length;
    expect(count).toBeGreaterThan(1);
    await removes()[0]?.press();
    await screen.settle();
    expect(removes().length).toBe(count - 1);
    await screen
      .buttons()
      .find((b) => b.label === W.edit.done)
      ?.press();
    await until(screen, () => navigation.goBack.mock.calls.length > 0);
    const after = await read();
    expect(after.dashboard.revision).toBe(before.dashboard.revision + 1);
    expect(after.dashboard.pages[0]?.sections.length).toBe(
      (before.dashboard.pages[0]?.sections.length ?? 0) - 1,
    );
  });
  it('keeps each section’s title with it when a section of the same kind moves or goes', async () => {
    const here = hereFor('owner', 'family');
    const read = async () =>
      (await here.app.call('dashboard', { id: FAKE_DASHBOARD_IDS.family })) as DashboardView;
    // Two notes side by side: sections of one kind, which the editor tells apart only by their place.
    const { dashboard } = await read();
    const notes = [
      { kind: 'note' as const, title: 'First', text: 'One' },
      { kind: 'note' as const, title: 'Second', text: 'Two' },
    ];
    await here.app.call('dashboards.save', {
      revision: dashboard.revision,
      dashboard: {
        id: dashboard.id,
        name: dashboard.name,
        shared: dashboard.shared,
        pages: dashboard.pages.map((p, i) => (i === 0 ? { ...p, sections: [...notes, ...p.sections] } : p)),
      },
    });
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <DashboardEditPage
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="home"
        navigation={navigation as unknown as Nav}
      />,
    );
    await until(screen, () => hasButton(screen, W.edit.done));
    const fields = () =>
      screen.all('TextInput').filter((n) => n.props.accessibilityLabel === W.edit.titleLabel);
    // A field shows its value or, left to itself, what was typed into it since it was drawn.
    const typedInto = new Map<ReactTestInstance, string>();
    const shown = () =>
      fields()
        .slice(0, 2)
        .map((n) =>
          typeof n.props.value === 'string' ? n.props.value : (typedInto.get(n) ?? n.props.defaultValue),
        );
    const type = async (at: number, text: string) => {
      const field = fields()[at];
      if (!field) throw new Error(`no title field ${at}`);
      typedInto.set(field, text);
      await act(async () => {
        field.props.onChangeText?.(text);
        field.props.onEndEditing?.({ nativeEvent: { text } });
      });
    };
    expect(shown()).toEqual(['First', 'Second']);
    await type(0, 'Kitchen');
    await type(1, 'Garden');
    await screen
      .buttons()
      .find((b) => b.label === W.edit.laterShort)
      ?.press();
    expect(shown()).toEqual(['Garden', 'Kitchen']);
    await screen
      .buttons()
      .find((b) => b.label === W.edit.remove)
      ?.press();
    expect(shown()[0]).toBe('Kitchen');
    await screen
      .buttons()
      .find((b) => b.label === W.edit.done)
      ?.press();
    await until(screen, () => navigation.goBack.mock.calls.length > 0);
    const saved = (await read()).dashboard.pages[0]?.sections ?? [];
    expect(saved.filter((s) => s.kind === 'note').map((s) => s.title)).toEqual(['Kitchen']);
  });

  it('saves when a widget shows, chosen from each widget’s Show when', async () => {
    const here = hereFor('owner', 'family');
    const read = async () =>
      (await here.app.call('dashboard', { id: FAKE_DASHBOARD_IDS.family })) as DashboardView;
    const navigation = navigationStub();
    const screen = await drawIn(
      here,
      <DashboardEditPage
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="home"
        navigation={navigation as unknown as Nav}
      />,
    );
    await until(screen, () => hasButton(screen, W.edit.done));
    const always = `${W.edit.showWhen}: ${W.edit.when.always}`;
    // From Home API 2.39 each widget's Show when is in its layout, opened from its size.
    const layoutFor = W.edit.layoutFor.split('{name}')[0] ?? '';
    expect(screen.buttons().filter((b) => b.label === always)).toHaveLength(0);
    await screen
      .buttons()
      .find((b) => b.label.startsWith(layoutFor))
      ?.press();
    await screen.settle();
    expect(screen.buttons().filter((b) => b.label === always)).toHaveLength(1);
    await screen
      .buttons()
      .find((b) => b.label === always)
      ?.press();
    await screen.settle();
    // The menu's sheet picks once it is down: the next frame, here at once.
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    await screen
      .buttons()
      .find((b) => b.label === W.edit.when.lights_on)
      ?.press();
    await screen.settle();
    vi.unstubAllGlobals();
    expect(hasButton(screen, `${W.edit.showWhen}: ${W.edit.when.lights_on}`)).toBe(true);
    expect(screen.texts()).toContain(W.edit.showWhenHint);
    await screen
      .buttons()
      .find((b) => b.label === W.edit.done)
      ?.press();
    await until(screen, () => navigation.goBack.mock.calls.length > 0);
    const saved = (await read()).dashboard.pages[0]?.sections ?? [];
    expect(saved[0]?.showWhen).toBe('lights_on');
    expect(saved.slice(1).every((s) => s.showWhen === undefined)).toBe(true);
  });
});

describe('the phone editor’s Find', () => {
  it('finds Lights on and All off rows as it finds values', async () => {
    const here = hereFor('owner', 'family');
    const screen = await drawIn(
      here,
      <DashboardEditPage
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="home"
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    await until(screen, () => hasButton(screen, W.edit.done));
    const tap = async (match: (label: string) => boolean) => {
      const node = screen.all('Pressable').find((n) => match(String(n.props.accessibilityLabel ?? '')));
      if (!node) throw new Error('nothing to tap');
      await act(async () => node.props.onPress?.({}));
      await screen.settle();
    };
    await tap((l) => l === W.edit.addSection);
    await tap((l) => l.startsWith(`${W.kinds.chips.name}. `));
    const ticks = () =>
      screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === 'checkbox')
        .map((n) => String(n.props.accessibilityLabel));
    // The whole home's All off row, then each floor's and each room's with its floor.
    await until(screen, () => ticks().includes(W.chips.home));
    expect(ticks()).toContain(W.edit.lightsOn);
    const room = ticks().at(-1) ?? '';
    const roomName = room.split(', ')[0] ?? '';
    expect(roomName).not.toBe('');
    const type = async (text: string) => {
      const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.edit.find);
      await act(async () => field?.props.onChangeText?.(text));
      await screen.settle();
    };
    await type(roomName.toLocaleUpperCase());
    expect(ticks()).not.toContain(W.edit.lightsOn);
    expect(ticks().filter((t) => t.startsWith(`${roomName}, `))).toEqual([room]);
    expect(ticks()).not.toContain(W.chips.home);
    await type(W.edit.lightsOn);
    expect(ticks()).toEqual([W.edit.lightsOn]);
  });
});

describe('a device with two channels on the phone', () => {
  it('moves All lights and its dimmers together while the phone waits for replies', async () => {
    const here = hereFor('owner', 'family');
    const original = here.app.call;
    const writes: unknown[] = [];
    here.app.call = (name, input) => {
      if (name !== 'control') return original(name, input);
      writes.push(input);
      return new Promise<never>(() => {});
    };
    const screen = await drawIn(
      here,
      <DashboardScreen
        here={here}
        id={FAKE_DASHBOARD_IDS.family}
        pageKey="kitchen"
        asStart={false}
        back={undefined}
        navigation={navigationStub() as unknown as Nav}
      />,
    );
    const sliders = () => screen.all('View').filter((n) => n.props.testID === 'dash-slider');
    const all = () =>
      sliders().find((n) => n.props.accessibilityLabel === W.room.brightness.replace('{name}', W.room.all));
    await until(screen, () => all()?.props.accessibilityState.disabled === false);
    const next = all()?.props.accessibilityValue.now - 10;
    await act(async () => {
      all()?.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    });
    expect(writes).toHaveLength(2);
    expect(
      sliders()
        .slice(0, 3)
        .map((n) => n.props.accessibilityValue.now),
    ).toEqual([next, next, next]);
    await act(async () => {
      all()?.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    });
    expect(all()?.props.accessibilityValue.now).toBe(next - 10);
    expect(writes).toHaveLength(4);
  });

  it('draws each light and blind on its own, and each control sets its own channel', async () => {
    const view = FAKE_TWO_CHANNEL_DASHBOARD;
    const page = dashPage(view, 'hall');
    if (!page) throw new Error('no hall page');
    const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
    const acted = vi.fn();
    const ctx: DashCtx = {
      view,
      o,
      w: W,
      app: null as never,
      api: null as never,
      act: acted,
      press: null,
      open: () => {},
      still: false,
    };
    const screen = await renderOnPhone(
      <DashSections sections={dashSections({ view, page, homeLights: null, o })} ctx={ctx} />,
    );
    // Every pressable by its label, switches too, in order on the screen.
    const pressables = (label: string) =>
      screen.all('Pressable').filter((n) => n.props.accessibilityLabel === label);
    const press = async (label: string, at = 0) => {
      const node = pressables(label)[at];
      if (!node) throw new Error(`no “${label}”`);
      await act(async () => node.props.onPress?.({}));
    };
    const target = (what: string, value: unknown) =>
      expect.objectContaining({
        kind: 'control',
        target: expect.objectContaining({ value: what }),
        value,
      });
    expect(screen.texts()).toEqual(expect.arrayContaining(['Hall left', 'Hall right']));
    await press('Hall right');
    expect(acted).toHaveBeenLastCalledWith(expect.any(String), target('hall-dimmer.on-2', true));
    await press('Hall left');
    expect(acted).toHaveBeenLastCalledWith(expect.any(String), target('hall-dimmer.on', false));
    // The right blind stops on its own channel; the screen that only moves goes up and down.
    await press(W.room.stop, 1);
    expect(acted).toHaveBeenLastCalledWith(expect.any(String), target('hall-blinds.move-2', 'stop'));
    expect(pressables(W.room.up)[2]?.props.disabled).toBe(false);
    await press(W.room.up, 2);
    expect(acted).toHaveBeenLastCalledWith(expect.any(String), target('porch-screen.move', 'up'));
  });
});

describe('people on the phone', () => {
  it('shows everyone who shares presence, a fifth person too', async () => {
    const names = ['Anna Visser', 'Bas de Wit', 'Cor Smit', 'Dina Bakker', 'Eli Mol'];
    const people = names.map((name, n) => ({
      person: `p${n}`,
      name,
      state: n % 2 === 0 ? 'home' : 'away',
      since: null,
    }));
    const app = { call: async () => ({ sharing: true, people }) } as unknown as DashCtx['app'];
    const base = FAKE_TWO_CHANNEL_DASHBOARD;
    const hall = dashPage(base, 'hall');
    if (!hall) throw new Error('no hall page');
    const page = { ...hall, sections: [{ kind: 'people' as const, title: 'Who’s home' }] };
    const view = { ...base, dashboard: { ...base.dashboard, pages: [page] } };
    const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
    const ctx: DashCtx = {
      view,
      o,
      w: W,
      app,
      api: null as never,
      act: () => {},
      press: null,
      open: () => {},
      still: false,
    };
    const screen = await renderOnPhone(
      <DashSections sections={dashSections({ view, page, homeLights: null, o })} ctx={ctx} />,
    );
    await until(screen, () => screen.texts().includes('Anna'));
    expect(screen.texts()).toEqual(expect.arrayContaining(['Anna', 'Bas', 'Cor', 'Dina', 'Eli']));
  });
});
