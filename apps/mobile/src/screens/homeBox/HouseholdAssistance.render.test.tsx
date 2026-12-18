/**
 * Optional help for one light on the phone (docs/design-handoff/home-assistance/), drawn over the made-up help's
 * stories: nothing of it where the app has no source (a live Home box), Routines' entry first where it has one, the
 * consent preview before anything is sent, a report after Allow, a suggestion an owner can decline, edit into a routine
 * of their own and save turned off, Turn on as its own confirmed step and never while paused or another routine is in
 * charge, ended access clearing the page, Try again where Home didn't answer, no suggestion for a member, and the Dutch
 * words. Words come from the catalog, so these check facts (labels, ids, what the made-up Home was sent).
 */

import {
  type HomeAppApi,
  type HomeConnectionState,
  homeAppApi,
  homeAssistanceWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHouseholdWords,
  homePowers,
  homeSessionApi,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import {
  createFakeAssistance,
  createFakeHomeApp,
  type FakeAssistanceScenario,
  type FakeHomeApp,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeDevice, HomeDeviceContext } from '../../homeBoxApp/device';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { memoryHomeIdentityStore } from '../../homeBoxApp/stores';
import { renderOnPhone } from '../../test/render';
import { HomeScreen } from './HomeScreen';
import { type AssistancePageStart, HouseholdAssistancePage } from './HouseholdAssistance';

const nav = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: vi.fn(),
  canGoBack: () => true,
}));

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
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

const A = homeAssistanceWords('en');
const NL = homeAssistanceWords('nl');
const HH = homeHouseholdWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');
const LAMP = 'Reading lamp';
const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

afterEach(() => {
  nav.navigate.mockClear();
  nav.goBack.mockClear();
});

/**
 * The made-up Home box as its pages see it, with the phone's demo world around it: `scenario` the made-up help's story
 * (null: the app has none, as on a live Home box), `elsewhere` hands it for another Home box.
 */
function world(
  options: {
    scenario?: FakeAssistanceScenario | null;
    as?: 'owner' | 'admin' | 'member';
    elsewhere?: boolean;
  } = {},
) {
  const as = options.as ?? 'owner';
  const fake = createFakeHomeApp({ as, household: 'ready', room: 'ready', now: () => new Date(NOW) });
  const other = options.elsewhere ? ({ box: 'hb_elsewhere' } as unknown as FakeHomeApp) : fake;
  const assistance =
    options.scenario === null
      ? null
      : createFakeAssistance({ scenario: options.scenario ?? 'ready', role: as });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app: HomeAppApi = homeAppApi(() => fake.connection.session());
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
  const device: HomeDevice = {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: { app: other, whombat: { device: 'demo-whombat', name: 'Home Whombat' }, assistance },
  };
  return { here, device, assistance };
}

type World = ReturnType<typeof world>;

function tree(w: World, here: HomeBoxHere, page: ReactNode) {
  return (
    <HomeDeviceContext.Provider value={w.device}>
      <HomeBoxHereProvider value={here}>
        <BurrowProvider
          slug={FIXTURE_BURROW}
          mode="fixtures"
          clock={() => new Date()}
          renderState={() => null}
        >
          {page}
        </BurrowProvider>
      </HomeBoxHereProvider>
    </HomeDeviceContext.Provider>
  );
}

async function draw(w: World, page: ReactNode, locale = 'en') {
  const screen = await renderOnPhone(tree(w, w.here, page), { inner: createFixtureFetch(), locale });
  const until = async (check: () => boolean, ms = 4000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check()).toBe(true);
  };
  const buttonNodes = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button');
  const labels = () => buttonNodes().map((n) => String(n.props.accessibilityLabel));
  const button = (label: string) => buttonNodes().find((n) => n.props.accessibilityLabel === label);
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeDefined();
    await act(async () => {
      node?.props.onPress?.({});
    });
  };
  const pressButton = (label: string) => press(button(label));
  const modal = () => screen.all('Modal').find((m) => m.props.visible !== false);
  const panel = () => modal()?.find((n) => n.props.accessibilityViewIsModal === true);
  const sheetButtons = () =>
    panel()
      ?.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'button')
      .map((n) => String(n.props.accessibilityLabel)) ?? [];
  const pressInSheet = (label: string) =>
    press(panel()?.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label)[0]);
  const byId = (id: string) => screen.all('View').find((n) => n.props.testID === id);
  const type = async (text: string) => {
    const field = screen.all('TextInput').find((n) => n.props.testID === 'assistance-time');
    expect(field).toBeDefined();
    await act(async () => {
      field?.props.onChangeText?.(text);
    });
  };
  return {
    screen,
    until,
    labels,
    button,
    pressButton,
    modal,
    sheetButtons,
    pressInSheet,
    byId,
    type,
    texts: () => screen.texts(),
  };
}

const drawPage = (w: World, start?: AssistancePageStart, locale?: string) =>
  draw(w, <HouseholdAssistancePage box={w.here.box} {...(start && { start })} />, locale);

async function drawRoutines(w: World) {
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
  };
  const drawn = await draw(
    w,
    <HomeScreen
      navigation={navigation as unknown as ComponentProps<typeof HomeScreen>['navigation']}
      route={{ key: 'home', name: 'Home', params: { tab: 'routines', back: 'Chat' } }}
    />,
  );
  return { ...drawn, navigation };
}

const calls = (w: World) => w.assistance?.writes.map((x) => x.call) ?? [];

describe('optional help in Routines', () => {
  it('is nowhere without a source for this Home box: Routines stays as it is and the page reads nothing', async () => {
    for (const w of [world({ scenario: null }), world({ elsewhere: true })]) {
      const routines = await drawRoutines(w);
      await routines.until(() => routines.texts().includes(HH.routines.preferences));
      expect(routines.texts()).not.toContain(A.entry.choices);
      expect(routines.texts()).not.toContain(A.entry.manual);
      await routines.screen.unmount();

      const page = await drawPage(w);
      await page.until(() => page.texts().includes(A.state.unavailable));
      expect(page.texts()).not.toContain(A.simulation);
      expect(page.labels()).not.toContain(A.act.allow);
      await page.screen.unmount();
      expect(w.assistance?.calls ?? []).toEqual([]);
    }
  });

  it('starts Routines with Your choices and Do it yourself, and opens the page from there', async () => {
    const w = world();
    const routines = await drawRoutines(w);
    await routines.until(() => routines.labels().includes(`${A.title}, ${A.entry.off}`));
    expect(routines.texts()).toEqual(
      expect.arrayContaining([A.entry.choices, A.entry.manual, HH.routines.preferences]),
    );
    expect(routines.texts().indexOf(A.entry.choices)).toBeLessThan(
      routines.texts().indexOf(HH.routines.preferences),
    );
    expect(routines.labels()).toContain(`${A.entry.make}, ${A.entry.makeDetail}`);

    await routines.pressButton(`${A.title}, ${A.entry.off}`);
    expect(nav.navigate).toHaveBeenCalledWith('HomeBoxAssistance', {
      box: w.here.box,
      start: 'help',
      back: A.act.routines,
    });
    await routines.pressButton(`${A.entry.make}, ${A.entry.makeDetail}`);
    expect(nav.navigate).toHaveBeenLastCalledWith(
      'HomeBoxAssistance',
      expect.objectContaining({ start: 'manual' }),
    );
    await routines.pressButton(`${A.entry.controls}, ${A.entry.wallSwitch}`);
    expect(routines.navigation.setParams).toHaveBeenCalledWith({ tab: 'rooms' });
    // Looking sends nothing.
    expect(calls(w)).toEqual([]);
    await routines.screen.unmount();

    const member = world({ as: 'member' });
    const theirs = await drawRoutines(member);
    await theirs.until(() => theirs.labels().includes(`${A.title}, ${A.entry.off}`));
    expect(theirs.labels()).not.toContain(`${A.entry.make}, ${A.entry.makeDetail}`);
    await theirs.screen.unmount();
  });

  it('lists the saved routine with its schedule, and the pause after a restore instead of the link', async () => {
    const saved = world({ scenario: 'saved' });
    const routines = await drawRoutines(saved);
    const row = `Living room · ${LAMP}, Every day · 21:00 · ${A.act.turnOff} · ${A.entry.routineOff}`;
    await routines.until(() => routines.labels().includes(row));
    await routines.pressButton(row);
    expect(nav.navigate).toHaveBeenCalledWith(
      'HomeBoxAssistance',
      expect.objectContaining({ start: 'routine' }),
    );
    await routines.screen.unmount();

    const restore = world({ scenario: 'restore' });
    const paused = await drawRoutines(restore);
    await paused.until(() => paused.texts().includes(A.pause.restore));
    expect(paused.labels()).not.toContain(`${A.title}, ${A.entry.off}`);
    expect(paused.labels().some((l) => l.startsWith(`${A.entry.make},`))).toBe(false);
    await paused.screen.unmount();
  });
});

describe('the optional help page', () => {
  it('shows what Home would use before anything is sent; No thanks sends nothing', async () => {
    const w = world();
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.allow));
    expect(page.texts()).toEqual(
      expect.arrayContaining([
        A.simulation,
        A.title,
        `Living room · ${A.permission.helpOff}`,
        LAMP,
        A.permission.use,
        A.permission.choices,
        A.permission.last,
        A.permission.days,
      ]),
    );
    expect(page.labels()).toEqual(
      expect.arrayContaining([A.act.noThanks, `${A.entry.controls}, ${A.entry.wallSwitch}`]),
    );
    await page.pressButton(A.act.noThanks);
    await page.until(() => page.texts().includes(A.notice.noThanks));
    expect(calls(w)).toEqual([]);
    expect(w.assistance?.granted).toBe(false);
    await page.screen.unmount();
  });

  it('allows for 7 days, then shows the report and Your permission; stopping clears it', async () => {
    const w = world();
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.allow));
    await page.pressButton(A.act.allow);
    await page.until(() => page.texts().includes(A.access.title));
    expect(calls(w)).toEqual(['allow']);
    expect(page.texts()).toEqual(
      expect.arrayContaining([A.report.none, A.decision.title, A.decision.unknown]),
    );
    expect(page.byId('assistance-grant')?.props.accessibilityLabel).toMatch(
      /^Living room · Reading lamp · Until /,
    );

    await page.pressButton(A.act.withdraw);
    await page.until(() => page.texts().includes(A.notice.endedDetail));
    expect(calls(w)).toEqual(['allow', 'withdraw']);
    expect(page.texts()).not.toContain(A.access.title);
    expect(w.assistance?.granted).toBe(false);
    await page.screen.unmount();
  });

  it('declines a suggestion and keeps the permission', async () => {
    const w = world({ scenario: 'proposal' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.save));
    expect(page.texts()).toEqual(
      expect.arrayContaining([A.proposal.title, fill(A.proposal.why, { time: '21:00' }), A.proposal.limit]),
    );
    expect(page.byId('assistance-plan')?.props.accessibilityLabel).toBe(
      `21:00, Every day · ${A.act.turnOff}`,
    );
    await page.pressButton(A.act.decline);
    await page.until(() => page.texts().includes(A.notice.declined));
    expect(w.assistance?.writes).toEqual([
      { call: 'review', input: expect.objectContaining({ action: 'cancel' }) },
    ]);
    expect(page.texts()).toContain(A.access.title);
    expect(w.assistance?.granted).toBe(true);
    await page.screen.unmount();
  });

  it('edits a suggestion into a routine of its own, saves it turned off and turns it on only after asking', async () => {
    const w = world({ scenario: 'proposal' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.edit));
    await page.pressButton(A.act.edit);
    await page.until(() => page.texts().includes(A.manual.time));
    expect(w.assistance?.writes.map((x) => [x.call, (x.input as { action: string }).action])).toEqual([
      ['review', 'cancel'],
    ]);

    // A time Home doesn't take says so and asks nothing.
    await page.type('25:00');
    await page.pressButton(A.act.review);
    expect(page.texts()).toContain(A.manual.badTime);
    expect(w.assistance?.calls).not.toContain('preview');

    await page.type('21:30');
    await page.pressButton(`${A.manual.repeat}: ${A.plan.weekdays}`);
    await page.pressButton(A.act.review);
    await page.until(() => page.texts().includes(A.manual.reviewTitle));
    expect(page.byId('assistance-plan')?.props.accessibilityLabel).toBe(`21:30, Weekdays · ${A.act.turnOff}`);

    await page.pressButton(A.act.save);
    await page.until(() => page.texts().includes(A.saved.off));
    expect(w.assistance?.routineList).toEqual([
      expect.objectContaining({ plan: { at: '21:30', days: 'weekdays', on: false }, enabled: false }),
    ]);
    // A routine made by hand leaves the permission as it was.
    expect(w.assistance?.granted).toBe(true);
    expect(page.labels()).toContain(A.act.enable);

    // Turn on asks first, Cancel first; cancelling sends nothing.
    await page.pressButton(A.act.enable);
    await page.until(() => page.modal() !== undefined);
    expect(page.sheetButtons()).toEqual([A.act.cancel, A.act.turnOn]);
    expect(page.texts()).toContain(A.ask.enable);
    await page.pressInSheet(A.act.cancel);
    await page.until(() => page.modal() === undefined);
    expect(calls(w)).not.toContain('setRoutine');

    await page.pressButton(A.act.enable);
    await page.until(() => page.modal() !== undefined);
    await page.pressInSheet(A.act.turnOn);
    await page.until(() => page.texts().includes(A.saved.on));
    expect(w.assistance?.writes.at(-1)).toEqual({
      call: 'setRoutine',
      input: expect.objectContaining({ on: true }),
    });
    expect(w.assistance?.routineList[0]?.enabled).toBe(true);
    await page.screen.unmount();
  });

  it('never offers Turn on while the owner paused control, after a restore or with another routine in charge', async () => {
    for (const [scenario, why] of [
      ['paused', A.pause.owner],
      ['competing', A.saved.writer],
      ['restore', A.saved.restore],
    ] as const) {
      const w = world({ scenario });
      const page = await drawPage(w, 'routine');
      await page.until(() => page.texts().includes(A.saved.off));
      expect(page.texts()).toContain(why);
      expect(page.labels()).not.toContain(A.act.enable);
      expect(calls(w)).toEqual([]);
      await page.screen.unmount();
    }
  });

  it('clears everything when Home ends the person’s access', async () => {
    const w = world({ scenario: 'refused' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.save));
    await page.pressButton(A.act.save);
    await page.until(() => page.texts().includes(A.state.locked));
    expect(page.texts()).not.toContain(LAMP);
    expect(page.texts()).not.toContain(A.access.title);
    expect(page.texts()).not.toContain(A.simulation);
    expect(page.labels()).not.toContain(A.act.save);
    expect(page.labels()).not.toContain(A.act.withdraw);
    await page.screen.unmount();

    // The session ending the access clears the page at once too.
    const other = world({ scenario: 'proposal' });
    const shown = await drawPage(other);
    await shown.until(() => shown.labels().includes(A.act.save));
    const removed: HomeConnectionState = {
      phase: 'closed',
      why: 'removed',
      since: new Date(NOW).toISOString(),
      retryAt: null,
    };
    await shown.screen.rerender(
      tree(other, { ...other.here, state: removed }, <HouseholdAssistancePage box={other.here.box} />),
    );
    await shown.until(() => shown.texts().includes(A.state.locked));
    expect(shown.texts()).not.toContain(A.proposal.title);
    expect(shown.labels()).not.toContain(A.act.save);
    await shown.screen.unmount();
  });

  it('offers Try again where Home didn’t answer, and sends nothing', async () => {
    const w = world({ scenario: 'error' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(A.act.retry));
    expect(page.texts()).toContain(A.state.error);
    expect(page.labels()).not.toContain(A.act.allow);
    await page.pressButton(A.act.retry);
    await page.until(() => page.labels().includes(A.act.allow));
    expect(w.assistance?.calls.filter((c) => c === 'status')).toHaveLength(2);
    expect(calls(w)).toEqual([]);
    await page.screen.unmount();

    const away = world({ scenario: 'offline' });
    const offline = await drawPage(away);
    await offline.until(() => offline.texts().includes(A.state.offline));
    expect(offline.labels()).toContain(A.act.retry);
    expect(calls(away)).toEqual([]);
    await offline.screen.unmount();
  });

  it('shows a member the explanation and never a suggestion', async () => {
    const w = world({ scenario: 'proposal', as: 'member' });
    const page = await drawPage(w);
    await page.until(() => page.texts().includes(A.report.member));
    expect(page.texts()).not.toContain(A.proposal.title);
    for (const label of [A.act.save, A.act.edit, A.act.decline, `${A.entry.make}, ${A.entry.makeDetail}`])
      expect(page.labels()).not.toContain(label);
    expect(page.labels()).toContain(A.act.withdraw);
    expect(calls(w)).toEqual([]);
    await page.screen.unmount();
  });

  it('speaks Dutch', async () => {
    const w = world();
    const page = await drawPage(w, 'help', 'nl');
    await page.until(() => page.labels().includes(NL.act.allow));
    expect(page.texts()).toEqual(expect.arrayContaining([NL.simulation, NL.title, NL.permission.use]));
    expect(page.labels()).toContain(NL.act.noThanks);
    expect(page.texts()).not.toContain(A.permission.use);
    await page.screen.unmount();
  });
});
