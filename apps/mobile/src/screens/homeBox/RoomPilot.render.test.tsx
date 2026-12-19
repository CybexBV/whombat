/**
 * A pilot room on the phone, drawn over the made-up Home box's living room (Home API 2.13): Right now finds the lamp
 * the wall switch turned back on and offers what Home allows for it, a resident reverses it through Home's review
 * (waiting first, then the reading), Good night's preview sends nothing and its press sends one request, the owner's
 * pause and an offline lamp offer nothing to send, and a room outside the pilot keeps today's page. Words come from the
 * catalog, so these check facts (names, values, which buttons and switches there are, what was sent), not sentences.
 */

import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  fillQuick,
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeQuickWords,
  homeRoomWords,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomePerson,
  type FakeRoomScenario,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeRoomScreen } from './HomeRoomScreen';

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
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('./TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const w = homeRoomWords('en');
const Q = homeQuickWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');
const LAMP = 'Reading lamp';
const CEILING = 'Ceiling light';
const DESK = 'Desk lamp';

/** The made-up Home box with the living room's story, as its pages see it, writing down every call. */
function hereFor(scenario: FakeRoomScenario, as: FakeHomePerson = 'member', minor?: number) {
  const fake = createFakeHomeApp({ as, room: scenario, minor, now: () => new Date(NOW) });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.connection.session());
  const calls: { call: string; input: unknown }[] = [];
  // Calls Home refuses to this person from now on, as when an owner takes their access away.
  const denied = new Set<string>();
  const app: HomeAppApi = {
    call: ((call, input) => {
      calls.push({ call, input });
      if (denied.has(call))
        return Promise.reject(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }));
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
  /** What changes something at home: a choice or a Good night press. */
  const sent = () => calls.filter((c) => c.call === 'targets.choose' || c.call === 'lights.off');
  return { here, fake, calls, sent, denied };
}

async function drawRoom(here: HomeBoxHere, room = 'living-room') {
  const navigation = { canGoBack: () => true, goBack: vi.fn(), navigate: vi.fn(), push: vi.fn() };
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <HomeRoomScreen
          navigation={navigation as unknown as ComponentProps<typeof HomeRoomScreen>['navigation']}
          route={{ key: 'room', name: 'HomeRoom', params: { room } }}
        />
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  const until = async (check: () => boolean, ms = 3000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check()).toBe(true);
  };
  const texts = () => screen.texts();
  const pressables = (role: string) =>
    screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
  const switchNamed = (name: string) => pressables('switch').find((n) => n.props.accessibilityLabel === name);
  const labels = () => screen.buttons().map((b) => b.label);
  /** The buttons in the open sheet, by their labels. */
  const sheetButtons = () =>
    screen
      .all('Modal')
      .flatMap((m) =>
        m.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'button'),
      )
      .map((n) => ({ label: String(n.props.accessibilityLabel), node: n }));
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeDefined();
    await act(async () => {
      node?.props.onPress?.({});
    });
  };
  const pressButton = (label: string) =>
    press(screen.all('Pressable').find((n) => n.props.accessibilityLabel === label));
  const pressInSheet = (label: string) => press(sheetButtons().find((b) => b.label === label)?.node);
  const sheetOpen = () => screen.all('Modal').length > 0;
  return {
    screen,
    until,
    texts,
    pressables,
    switchNamed,
    labels,
    sheetButtons,
    press,
    pressButton,
    pressInSheet,
    sheetOpen,
  };
}

const named = (action: string, light: string) => `${action} · ${light}`;
const showing = (light: string, value: string) => `${light} · ${value}`;

describe('a pilot room on the phone', () => {
  it('shows the lamp the wall switch turned back on in Right now, with what Home allows for it', async () => {
    const { here, sent } = hereFor('wall');
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes(showing(LAMP, w.value.on)));
    expect(room.texts()).toContain(w.rightNow);
    // Why, in the catalog's words: the wall switch turned it back on (at Home's time).
    const [why] = w.why.wallBackOn.split('{time}');
    expect(room.texts().some((t) => t.startsWith(why ?? '?'))).toBe(true);
    expect(room.labels()).toEqual(
      expect.arrayContaining([
        named(w.act.turnOff, LAMP),
        named(w.act.resume, LAMP),
        named(w.act.extend, LAMP),
        // The press of a minute ago is still open: Good night reopens its results.
        w.night.results,
      ]),
    );
    expect(room.labels()).not.toContain(w.act.check);
    // Room and Activity, Room open; the room's lights and its activity.
    const tabs = room.pressables('tab');
    expect(tabs.map((t) => [t.props.accessibilityLabel, t.props.accessibilityState?.selected])).toEqual([
      [w.nav.room, true],
      [w.nav.activity, false],
    ]);
    expect(room.texts()).toEqual(expect.arrayContaining([w.lights, w.recent, CEILING, DESK]));
    // Good night takes the place of the room's own Lights off.
    expect(room.labels()).not.toContain(fillQuick(Q.lightsOff.room, { room: 'Living room' }));
    // Activity: the whole day, the same choice on top.
    await room.pressButton(w.nav.activity);
    expect(
      room.pressables('tab').find((t) => t.props.accessibilityLabel === w.nav.activity)?.props
        .accessibilityState,
    ).toMatchObject({ selected: true });
    expect(room.texts()).toContain(w.today);
    expect(room.labels()).toContain(w.viewResults);
    expect(sent()).toEqual([]);
    await room.screen.unmount();
  });

  it('labels each switch with its light, says what it reads, and only where Home allows a change', async () => {
    const { here } = hereFor('wall');
    const room = await drawRoom(here);
    await room.until(() => room.switchNamed(LAMP) !== undefined);
    const lamp = room.switchNamed(LAMP);
    expect(lamp?.props.accessibilityState).toMatchObject({ checked: true });
    // Its line under the name (until when the wall's choice lasts) is its hint.
    expect(typeof lamp?.props.accessibilityHint).toBe('string');
    expect(room.texts()).toContain(lamp?.props.accessibilityHint);
    expect(room.switchNamed(CEILING)?.props.accessibilityState).toMatchObject({ checked: false });
    expect(room.switchNamed(DESK)?.props.accessibilityState).toMatchObject({ checked: false });
    // A light's name shows it in Right now; it changes nothing.
    await room.pressButton(CEILING);
    await room.until(() => room.texts().includes(showing(CEILING, w.value.off)));
    await room.screen.unmount();
  });

  it('reverses the wall switch: the switch opens Home’s review, confirm sends one choice, Check again reads the result', async () => {
    const { here, calls, sent } = hereFor('wall');
    const spoken = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const room = await drawRoom(here);
    await room.until(() => room.switchNamed(LAMP) !== undefined);
    await room.press(room.switchNamed(LAMP));
    await room.until(() => room.sheetOpen());
    // The review: Home's current and proposed ends, and nothing sent yet.
    expect(room.texts()).toEqual(expect.arrayContaining([w.review.resumes, w.review.after]));
    expect(room.sheetButtons().map((b) => b.label)).toEqual(
      expect.arrayContaining([w.act.close, w.act.cancel, named(w.act.turnOff, LAMP)]),
    );
    expect(calls.map((c) => c.call)).toContain('targets.review');
    expect(sent()).toEqual([]);

    await room.pressInSheet(named(w.act.turnOff, LAMP));
    await room.until(() => !room.sheetOpen() && room.texts().includes(w.detail.waiting));
    expect(sent().map((c) => c.call)).toEqual(['targets.choose']);
    expect(spoken).toHaveBeenCalledWith(expect.stringContaining(LAMP));
    // A receipt is not a reading: the lamp still reads On, waits, and offers only Check again.
    expect(room.texts()).toEqual(expect.arrayContaining([showing(LAMP, w.value.on), w.why.youAskedOff]));
    expect(room.switchNamed(LAMP)).toBeUndefined();
    expect(room.labels()).not.toContain(named(w.act.turnOff, LAMP));

    await room.pressButton(w.act.check);
    await room.until(() => room.texts().includes(showing(LAMP, w.value.off)));
    expect(room.switchNamed(LAMP)?.props.accessibilityState).toMatchObject({ checked: false });
    expect(room.labels()).toContain(named(w.act.turnOn, LAMP));
    expect(sent().map((c) => c.call)).toEqual(['targets.choose']);
    spoken.mockRestore();
    await room.screen.unmount();
  });

  it('previews Good night without sending anything; Turn off lights sends one request and shows each light', async () => {
    const { here, sent } = hereFor('ready');
    const room = await drawRoom(here);
    await room.until(() => room.labels().includes(w.night.title));
    await room.pressButton(w.night.title);
    await room.until(() => room.sheetOpen());
    expect(room.texts()).toEqual(
      expect.arrayContaining([LAMP, CEILING, DESK, w.night.plan.turnOff, w.night.plan.already]),
    );
    expect(room.sheetButtons().map((b) => b.label)).toEqual(
      expect.arrayContaining([w.act.cancel, w.night.start]),
    );
    expect(sent()).toEqual([]);

    await room.pressInSheet(w.night.start);
    await room.until(() => room.texts().includes(w.night.checkOnly));
    expect(sent().map((c) => c.call)).toEqual(['lights.off']);
    expect(sent()[0]?.input).toMatchObject({ where: { room: 'living-room' } });
    // One light still waits: Check again only reads, until every light has its answer.
    expect(room.texts()).toContain(w.night.outcome.pending);
    await room.pressInSheet(w.act.check);
    await room.until(() => !room.texts().includes(w.night.checkOnly));
    expect(room.sheetButtons().map((b) => b.label)).not.toContain(w.act.check);
    expect(sent().map((c) => c.call)).toEqual(['lights.off']);
    await room.screen.unmount();
  });

  it('while the owner paused control, says so and offers nothing to send', async () => {
    const { here, sent } = hereFor('paused');
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes(w.notice.paused));
    expect(room.texts()).toContain(w.rightNow);
    const acts = [w.act.turnOff, w.act.turnOn, w.act.resume, w.act.extend];
    expect(room.labels().some((l) => acts.some((a) => l.startsWith(`${a} · `)))).toBe(false);
    expect(room.pressables('switch')).toEqual([]);
    expect(room.labels()).not.toContain(w.night.title);
    expect(room.labels()).not.toContain(w.night.results);
    expect(sent()).toEqual([]);
    await room.screen.unmount();
  });

  it('a quiet lamp offers Turn on and Turn off, each reviewed and sent once, and no switch that guesses', async () => {
    const { here, calls, sent } = hereFor('quiet');
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes(showing(LAMP, w.value.unknown)));
    // No switch for a lamp whose state Home doesn't know; its last reading is said apart.
    expect(room.switchNamed(LAMP)).toBeUndefined();
    expect(room.switchNamed(DESK)).toBeUndefined();
    expect(room.texts().some((t) => t.includes(w.lower.on))).toBe(true);
    expect(room.labels()).toEqual(
      expect.arrayContaining([
        named(w.act.turnOn, LAMP),
        named(w.act.turnOff, LAMP),
        named(w.act.resume, LAMP),
        named(w.act.extend, LAMP),
        w.act.check,
      ]),
    );
    // Check again only reads.
    await room.pressButton(w.act.check);
    expect(sent()).toEqual([]);

    await room.pressButton(named(w.act.turnOn, LAMP));
    await room.until(() => room.sheetOpen());
    expect(calls.filter((c) => c.call === 'targets.review').map((c) => c.input)).toEqual([
      expect.objectContaining({ choice: { kind: 'set', intent: { action: 'power', value: true } } }),
    ]);
    expect(sent()).toEqual([]);
    await room.pressInSheet(named(w.act.turnOn, LAMP));
    await room.until(() => !room.sheetOpen() && room.texts().includes(w.detail.waiting));
    expect(sent().map((c) => c.call)).toEqual(['targets.choose']);
    // While Home waits for the lamp, neither choice is offered again.
    expect(room.labels()).not.toContain(named(w.act.turnOn, LAMP));
    expect(room.labels()).not.toContain(named(w.act.turnOff, LAMP));
    await room.screen.unmount();
  });

  it('an offline lamp offers only Check again', async () => {
    const { here } = hereFor('offline');
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes(showing(LAMP, w.value.unknown)));
    expect(room.texts()).toContain(w.detail.offline);
    const acts = [w.act.turnOff, w.act.turnOn, w.act.resume, w.act.extend];
    expect(room.labels().filter((l) => acts.some((a) => l.startsWith(`${a} · `)))).toEqual([]);
    expect(room.labels()).toContain(w.act.check);
    expect(room.switchNamed(LAMP)).toBeUndefined();
    await room.screen.unmount();
  });

  it('says plainly when the room has no lights yet, and offers Try again when Home can’t be reached', async () => {
    // Through 2.45 a box could explicitly ask for the empty lights page.
    const empty = await drawRoom(hereFor('empty', 'member', 45).here);
    await empty.until(() => empty.texts().includes(w.state.emptyTitle));
    expect(empty.texts()).toContain(w.state.emptyLine);
    expect(empty.labels()).not.toContain(w.night.title);
    await empty.screen.unmount();

    const failing = await drawRoom(hereFor('error').here);
    await failing.until(() => failing.texts().includes(w.state.errorTitle));
    expect(failing.texts()).toContain(w.state.errorLine);
    await failing.pressButton(w.act.retry);
    await failing.until(() => failing.switchNamed(LAMP) !== undefined);
    expect(failing.texts()).not.toContain(w.state.errorTitle);
    await failing.screen.unmount();
  });

  it('takes the room-first page away at once when Home refuses the person, and sends nothing', async () => {
    const { here, sent, denied } = hereFor('wall');
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes(showing(LAMP, w.value.on)));
    denied.add('targets');
    denied.add('lights.results');
    // Pulling down reads the room again, as a live word from Home does.
    const refresh = room.screen.all('ScrollView').find((n) => n.props.refreshControl)?.props.refreshControl;
    expect(refresh?.props.onRefresh).toBeTypeOf('function');
    await act(async () => {
      refresh?.props.onRefresh?.();
    });
    await room.until(() => !room.texts().includes(w.rightNow));
    expect(room.pressables('tab')).toEqual([]);
    expect(room.texts().some((t) => t.includes(w.why.wallBackOn.split('{time}')[0] ?? '-'))).toBe(false);
    // Today's page takes its place, showing only what Home still lets this person read.
    expect(room.labels()).not.toContain(w.night.title);
    expect(sent()).toEqual([]);
    await room.screen.unmount();
  });

  it('keeps device controls reachable on 2.46 when the target list is empty', async () => {
    const { here, sent } = hereFor('empty', 'member', 46);
    const room = await drawRoom(here);
    await room.until(() => room.texts().includes('Living room') && room.pressables('switch').length > 0);
    expect(room.pressables('tab')).toEqual([]);
    expect(room.texts()).not.toContain(w.state.emptyTitle);
    expect(sent()).toEqual([]);
    await room.screen.unmount();
  });

  it('keeps the switches in a room without a supported target', async () => {
    const { here, sent } = hereFor('wall');
    const room = await drawRoom(here, 'kitchen');
    await room.until(() => room.texts().includes('Kitchen') && room.pressables('switch').length > 0);
    expect(room.pressables('tab')).toEqual([]);
    expect(room.texts()).not.toContain(w.rightNow);
    // Today's Lights group with its own switches, named after each device.
    expect(room.switchNamed('Ceiling')).toBeDefined();
    expect(room.labels()).toContain(fillQuick(Q.lightsOff.room, { room: 'Kitchen' }));
    expect(sent()).toEqual([]);
    await room.screen.unmount();
  });
});
