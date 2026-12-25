/**
 * Whombat Home on each screen in the web app (Home API 2.13) against fixture mode's made-up household, as Teo (a
 * member) and Mara (the owner) see it: Home leads with the car's out-of-reach goal and takes them to its energy plan,
 * a preference preview shows its conflict and never saves, Energy keeps a missing price unknown, Activity says a
 * private reason is private, Settings shows the setup only to the owner and stops sharing on Home, and the wall shows
 * neutral labels only. A Home box below 2.13 keeps today's frame and pages. Words come from the shared catalogs, so
 * rewording doesn't mean editing these.
 */
import { act, getConfig, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import {
  homeBoxAppWords,
  homeBoxPath,
  homeDashboardWords,
  homeHouseholdWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeHouseholdScenario } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_HEALTH_FIXTURE_KEY,
  HOME_HOUSEHOLD_FIXTURE_KEY,
  HOME_ROOM_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import * as webStartCache from '../homeBoxApp/startCache';

const w = homeHouseholdWords('en');
const W = homeBoxAppWords('en');
const T = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
/** An alert opened from its notification: a page of its own, under none of the places. */
const ALERT = `${BASE}/alerts/R3Ar5nL9iNPp8YhRj8fC_2`;
// The living room's lights in the made-up home: a shared screen never names them.
const LIGHT_NAMES = ['Reading lamp', 'Ceiling light', 'Desk lamp'];
// What changes something on Home; a preview or a read sends none of these.
const WRITES = ['targets.choose', 'targets.review', 'presence.share.set', 'energy.tariff.set'];

type Hub = ReturnType<typeof fixtureHomeBoxHub>;

/** The household's story (null: none) for `as`, recording every call the pages make with what they sent. */
function setUp(story: FakeHouseholdScenario | null, as: 'owner' | 'member' = 'member') {
  if (story) localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, story);
  else localStorage.removeItem(HOME_HOUSEHOLD_FIXTURE_KEY);
  const services = fixtureServices({ homeBoxes: as });
  const hub = services.homeBoxes as Hub;
  const calls: { name: string; input: unknown }[] = [];
  const session = hub.app.session;
  const call = session.call.bind(session);
  session.call = ((name: string, input: unknown) => {
    calls.push({ name, input });
    return call(name as never, input as never);
  }) as typeof session.call;
  const named = () => calls.map((c) => c.name);
  const writes = () => named().filter((n) => WRITES.includes(n));
  return { services, hub, calls, named, writes };
}

function open(story: FakeHouseholdScenario | null, path: string, as: 'owner' | 'member' = 'member') {
  const here = setUp(story, as);
  return { ...here, ...renderApp(path, here.services) };
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

const announced = () => document.querySelector('[data-household-said]')?.textContent ?? '';

afterEach(() => {
  for (const key of [HOME_HOUSEHOLD_FIXTURE_KEY, HOME_ROOM_FIXTURE_KEY, HOME_HEALTH_FIXTURE_KEY])
    localStorage.removeItem(key);
});

describe('Whombat Home on a Home box at 2.13', () => {
  it('leads Home with the car’s out-of-reach goal, and See energy plan opens its plan', async () => {
    const user = userEvent.setup();
    const { writes, named } = open('ready', BASE);
    const hero = await waitFor(() => {
      const found = document.querySelector('[data-household-hero]') as HTMLElement | null;
      if (!found?.textContent?.includes(w.goal.chargeShort)) throw new Error('no charging goal yet');
      return found;
    });
    expect(screen.getByRole('heading', { level: 1, name: w.nav.home })).toBeTruthy();
    // Opening Home does not blast the Home box with full devices/rules lists until a screen needs them.
    expect(named()).not.toContain('devices');
    expect(named()).not.toContain('rules');
    // The frame has the household's places, then People and Settings; Home is the page.
    const places = screen.getByRole('navigation', { name: W.nav.label });
    for (const name of [w.nav.rooms, w.nav.routines, w.nav.energy, w.nav.activity, W.nav.people])
      expect(within(places).getByRole('link', { name })).toBeTruthy();
    expect(within(places).getByRole('link', { name: w.nav.home }).getAttribute('aria-current')).toBe('page');

    await user.click(within(hero).getByRole('link', { name: w.act.seeEnergy }));
    const charging = await waitForEl('[data-household-charging="blocked"]');
    expect(charging.textContent).toContain(w.problem.protection);
    expect(screen.getByRole('heading', { level: 1, name: w.nav.energy })).toBeTruthy();
    expect(within(places).getByRole('link', { name: w.nav.energy }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(writes()).toEqual([]);
  });

  it('shows the home’s real lights and rooms without creating a start or reading each room', async () => {
    const { named } = open('calm', BASE);
    await waitForEl('[data-dashboard-lights]');
    const kitchen = await waitForEl('[data-dash-room="kitchen"] a');
    expect(kitchen.getAttribute('href')).toContain('/rooms/kitchen');
    expect(document.querySelector('[data-dash]')).toBeNull();
    expect(named()).not.toContain('room');
    expect(named()).not.toContain('dashboards.save');
    expect(named()).not.toContain('dashboards.start.set');
    expect(named()).not.toContain('lights.off');
  });

  it('makes the bulb of a room it read the switch of its one lamp, and stops once there are more or another', async () => {
    const user = userEvent.setup();
    const { hub, calls } = open('calm', `${BASE}/rooms/bedroom`, 'owner');
    await screen.findByRole('switch', { name: 'Bedside lamp' });
    const places = screen.getByRole('navigation', { name: W.nav.label });
    await user.click(within(places).getByRole('link', { name: w.nav.home }));
    const bulb = (room: string) =>
      document.querySelector<HTMLElement>(`[data-dash-room="${room}"] button`)?.dataset.dashLamp;
    await waitFor(() => expect(bulb('bedroom')).toBe('bedroom-lamp.on'));
    // The study has one lamp too, but nobody opened it: its bulb opens its lights, and it isn't read for that.
    const study = document.querySelector('[data-dash-room="study"] button');
    expect(study?.getAttribute('aria-haspopup')).toBe('dialog');
    await user.click(screen.getByRole('switch', { name: 'Bedside lamp, Bedroom' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.name === 'control').map((c) => c.input)).toMatchObject([
        { device: 'bedroom-lamp', value: true },
      ]),
    );

    const told = () => act(async () => hub.app.emit({ kind: 'changed', what: ['devices', 'rooms'] }));
    const things = hub.app.home.homeState?.devices ?? [];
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
    await waitFor(() => expect(bulb('bedroom')).toBeUndefined());
    // The bedside lamp went to another room: the room's one lamp is the other one now.
    things[at] = { ...lamp, room: 'hall' };
    await told();
    await waitFor(() => expect(bulb('bedroom')).toBe('bedroom-shelf.on'));
    expect(calls.filter((c) => c.name === 'room').map((c) => c.input)).not.toContainEqual({ room: 'study' });
  });

  it('has a tap on that bulb wait while the room is read again, and drops it when the lamp has moved', async () => {
    const user = userEvent.setup();
    const { hub, calls } = open('calm', `${BASE}/rooms/bedroom`, 'owner');
    await screen.findByRole('switch', { name: 'Bedside lamp' });
    const places = screen.getByRole('navigation', { name: W.nav.label });
    await user.click(within(places).getByRole('link', { name: w.nav.home }));
    const bulb = () => screen.findByRole('switch', { name: 'Bedside lamp, Bedroom' });
    await bulb();
    const sent = () => calls.filter((c) => c.name === 'control').map((c) => c.input);
    // The home takes a while to answer for the room.
    const { session } = hub.app;
    const call = session.call.bind(session);
    let answer: (() => void)[] = [];
    session.call = (async (name: string, input: unknown) => {
      if (name === 'room') await new Promise<void>((resolve) => answer.push(resolve));
      return call(name as never, input as never);
    }) as typeof session.call;
    const told = () => act(async () => hub.app.emit({ kind: 'changed', what: ['devices'] }));
    const answered = () =>
      act(async () => {
        for (const go of answer) go();
        answer = [];
      });

    await told();
    await waitFor(() => expect(answer).toHaveLength(1));
    // Still the lamp's switch: another device changed. The tap goes once the home has answered, also when that takes
    // two answers.
    await user.click(await bulb());
    expect((await bulb()).getAttribute('aria-busy')).toBe('true');
    await told();
    await waitFor(() => expect(answer).toHaveLength(2));
    expect(sent()).toEqual([]);
    await answered();
    await waitFor(() => expect(sent()).toMatchObject([{ device: 'bedroom-lamp', value: true }]));

    const things = hub.app.home.homeState?.devices ?? [];
    const at = things.findIndex((x) => x.id === 'bedroom-lamp');
    const lamp = things[at];
    if (!lamp) throw new Error('no bedside lamp');
    await told();
    await waitFor(() => expect(answer.length).toBeGreaterThan(0));
    await user.click(await bulb());
    things[at] = { ...lamp, room: 'hall' };
    await answered();
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Bedside lamp, Bedroom' })).toBeNull());
    // Dropped, and said.
    await screen.findByText(homeDashboardWords('en').page.failedAct);
    expect(sent()).toHaveLength(1);
  });

  it('reads Home again on the way back to it: what changed meanwhile wasn’t heard', async () => {
    const user = userEvent.setup();
    const here = setUp('calm', 'owner');
    // The session keeps what the home said when it opened.
    const overview = await here.hub.app.session.call('overview', {});
    const inner = here.hub.connection(FAKE_HOME_BOX.key);
    if (!inner) throw new Error('expected fixture connection');
    const opened = { ...inner.state(), start: { overview } } as ReturnType<typeof inner.state>;
    const wrapped: typeof inner = { ...inner, state: () => opened };
    here.hub.connection = (box) => (box === FAKE_HOME_BOX.key ? wrapped : null);
    const { history } = renderApp(`${BASE}/rooms/bedroom`, here.services);
    await screen.findByRole('switch', { name: 'Bedside lamp' });
    const places = screen.getByRole('navigation', { name: W.nav.label });
    await user.click(within(places).getByRole('link', { name: w.nav.home }));
    await screen.findByRole('switch', { name: 'Bedside lamp, Bedroom' });
    const lit = () => document.querySelector('[data-dashboard-lights]')?.getAttribute('aria-label');
    const before = lit();

    await act(async () => history.push('/settings'));
    await waitFor(() => expect(document.querySelector('[data-dash-room]')).toBeNull());
    const things = here.hub.app.home.homeState?.devices ?? [];
    const at = things.findIndex((x) => x.id === 'bedroom-lamp');
    const lamp = things[at];
    if (!lamp) throw new Error('no bedside lamp');
    things[at] = { ...lamp, room: 'hall' };
    things.push({
      ...lamp,
      id: 'bedroom-shelf',
      name: 'Shelf light',
      mainId: 'bedroom-shelf.on',
      values: lamp.values.map((v) => ({
        ...v,
        id: 'bedroom-shelf.on',
        reading: { kind: 'on' as const, on: true },
      })),
    });
    await act(async () => here.hub.app.emit({ kind: 'changed', what: ['devices', 'rooms'] }));

    await act(async () => history.push(BASE));
    const shelf = await screen.findByRole('switch', { name: 'Shelf light, Bedroom' });
    expect(shelf.getAttribute('aria-checked')).toBe('true');
    expect(lit()).not.toBe(before);
    expect(screen.queryByRole('switch', { name: 'Bedside lamp, Bedroom' })).toBeNull();
  });

  it('keeps rooms readable with control paused, without a switch or all-off action', async () => {
    localStorage.setItem(HOME_HEALTH_FIXTURE_KEY, 'paused');
    open('ready', BASE);
    await waitForEl('[data-dashboard-lights]');
    await waitForEl('[data-household-hero]');
    expect(document.querySelector('[data-dash-room="kitchen"] a')).toBeTruthy();
    expect(document.querySelector('[data-dash-room] button,[data-dash-lights-off]')).toBeNull();
  });

  it('marks one place current: Home on the move from Home Assistant, and only Rooms on Rooms', async () => {
    const current = (selector: string) =>
      [...document.querySelectorAll(`${selector}[aria-current="page"]`)].map(
        (a) => a.getAttribute('data-nav') ?? a.getAttribute('data-household-tab'),
      );
    const move = open('ready', `${BASE}/migrate`, 'owner');
    await waitForEl('[data-household-tabs]');
    await waitFor(() => expect(current('[data-nav]')).toEqual(['home']));
    expect(current('[data-household-tab]')).toEqual(['home']);
    move.unmount();

    open('ready', `${BASE}/rooms`, 'owner');
    await waitForEl('[data-household-tabs]');
    await waitFor(() => expect(current('[data-household-tab]')).toEqual(['rooms']));
    expect(current('[data-nav]')).toEqual(['rooms']);
  });

  it('marks no place current on an alert, in the sidebar or the phone tabs', async () => {
    open('ready', ALERT, 'owner');
    await waitForEl('[data-home-alert]');
    await waitForEl('[data-household-tabs]');
    expect(document.querySelectorAll('[data-nav]').length).toBeGreaterThan(0);
    expect(
      document.querySelectorAll('[data-nav][aria-current],[data-household-tab][aria-current]'),
    ).toHaveLength(0);
  });

  it.each(['automations', 'automations/new', 'automations/hr_livingsunaaaaaaa'])(
    'keeps Routines current on %s in the sidebar and phone tabs',
    async (path) => {
      open('ready', `${BASE}/${path}`, 'owner');
      await waitForEl('[data-household-tabs]');
      for (const attr of ['data-nav', 'data-household-tab']) {
        const current = [...document.querySelectorAll(`[${attr}][aria-current="page"]`)];
        expect(current.map((link) => link.getAttribute(attr))).toEqual(['routines']);
      }
    },
  );

  it('previews a preference outside the household goal with its conflict, and has no Save', async () => {
    const user = userEvent.setup();
    const { writes } = open('ready', `${BASE}/routines`);
    const choose = await screen.findByRole('button', { name: w.act.choose });
    await user.click(choose);
    const picker = await screen.findByRole('dialog');
    const picked = () =>
      Number(picker.querySelector('[data-household-picked]')?.getAttribute('data-household-picked'));
    // Up past the living room's 20–22 °C goal.
    while (picked() <= 22) await user.click(within(picker).getByRole('button', { name: w.act.higher }));
    await user.click(within(picker).getByRole('button', { name: w.act.preview }));

    const preview = await screen.findByRole('dialog');
    await waitFor(() => expect(preview.querySelector('[data-household-notice="conflict"]')).toBeTruthy());
    expect(preview.querySelector('[data-household-notice="conflict"]')?.textContent).toContain('20–22 °C');
    expect(preview.textContent).toContain(w.routines.unsaved);
    // Done is the only thing to press: nothing is saved, and nothing was sent.
    expect(
      within(preview)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([w.act.done]);
    expect(writes()).toEqual([]);

    // Closing gives focus back to the button that opened it.
    await user.click(within(preview).getByRole('button', { name: w.act.done }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(choose));
  });

  it('keeps a missing fixed price and a missing charging reading unknown on an earlier Home', async () => {
    const user = userEvent.setup();
    localStorage.setItem('whombat:fixture-home-api', '2.47');
    const here = setUp('stale', 'owner');
    // Without a fixed tariff an earlier Home has no price to show.
    await here.hub.app.session.call('energy.tariff.set' as never, { tariff: null } as never);
    renderApp(`${BASE}/energy`, here.services);
    const charging = await waitForEl('[data-household-charging]');
    expect(charging.textContent).toContain(w.problem.missing);
    await waitFor(() =>
      expect(document.querySelector('[data-household-price]')?.textContent).toBe(w.energy.costUnknown),
    );
    expect(here.named()).not.toContain('energy.prices');
    // How to reach the goal: the charger's reading is unknown, never a number.
    await user.click(within(charging).getByRole('button', { name: w.act.reachGoal }));
    const facts = await screen.findByRole('dialog');
    expect(facts.textContent).toContain(w.comfort.unknown);
    expect(facts.textContent).not.toMatch(/\d+ A\b/);
    // The existing Energy tab stays below the household's part.
    expect(document.querySelector('[data-household-place="energy"]')).toBeTruthy();
  });

  it('says a private reason is private on Activity', async () => {
    open('private', `${BASE}/activity`);
    expect(await screen.findByRole('heading', { level: 1, name: w.nav.activity })).toBeTruthy();
    const reasons = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-household-reason]')];
      if (!found.length) throw new Error('no reasons yet');
      return found;
    });
    expect(reasons.some((r) => r.textContent?.includes(w.activity.private))).toBe(true);
  });

  it('shows the setup only to the owner, and Stop sharing tells Home at once', async () => {
    const user = userEvent.setup();
    const member = open('ready', `${BASE}/settings?section=privacy`);
    const share = await waitForEl('[data-household-row="share"]');
    await waitFor(() => expect(within(share).getByRole('button', { name: w.act.stopSharing })).toBeTruthy());
    expect(document.querySelector('[data-household-card="setup"]')).toBeNull();

    await user.click(within(share).getByRole('button', { name: w.act.stopSharing }));
    await waitFor(() => expect(announced()).toBe(w.settings.stopped));
    expect(member.calls.filter((c) => c.name === 'presence.share.set').map((c) => c.input)).toEqual([
      { sharing: false },
    ]);
    await waitFor(() => expect(share.textContent).toContain(w.settings.shareOff));
    await user.click(screen.getByRole('link', { name: 'All settings' }));
    await user.click(await waitForEl('[data-setting="rooms"]'));
    await waitForEl('div[data-household-settings]');
    expect(document.querySelector('[data-household-card="setup"]')).toBeNull();
    member.unmount();

    open('ready', `${BASE}/settings?section=rooms`, 'owner');
    const setup = await waitForEl('[data-household-card="setup"]');
    expect(
      within(setup)
        .getByRole('link', { name: new RegExp(w.settings.devices) })
        .getAttribute('href'),
    ).toBe(`${BASE}/devices`);
  });

  it('shows the wall’s lights by neutral labels only, and asks before changing one', async () => {
    const user = userEvent.setup();
    const { named } = open('ready', `${BASE}/wall`);
    const wall = await waitForEl('[data-household-wall="ready"]');
    await waitFor(() => expect(wall.querySelector('[data-household-tile]')).toBeTruthy());
    const labels = [...wall.querySelectorAll('[data-household-tile]')].map((t) =>
      t.getAttribute('data-household-tile'),
    );
    expect(labels).toEqual(expect.arrayContaining(['Light 1', 'Light 2', 'Light 3']));
    for (const name of LIGHT_NAMES) expect(wall.textContent).not.toContain(name);
    // The wall reads only its own shared view.
    expect(named().filter((n) => n.startsWith('targets'))).toEqual(['targets.shared']);

    // A light the person may change has one action, named with its label (a held one has none).
    const tile = [...wall.querySelectorAll<HTMLElement>('[data-household-tile]')].find((t) =>
      t.querySelector('button'),
    ) as HTMLElement;
    const action = within(tile).getByRole('button');
    expect(action.getAttribute('aria-label')).toContain(tile.getAttribute('data-household-tile'));
    await user.click(action);
    const confirm = await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(action));
    expect(confirm.textContent).toBeTruthy();
    expect(named()).not.toContain('targets.choose');

    // Leaving the wall goes to Home's start.
    await user.click(screen.getByRole('button', { name: w.act.leaveWall }));
    await waitForEl('[data-household-place="home"]');
  });

  it('shows an expired wall view as unavailable', async () => {
    open('expired', `${BASE}/wall`);
    const wall = await waitForEl('[data-household-wall="unavailable"]');
    await waitFor(() => expect(wall.textContent).toContain(w.shared.unavailable));
    expect(wall.querySelector('[data-household-tile]')).toBeNull();
  });

  it('closes an open wall confirmation sheet and clears tiles right when the shared view expires', async () => {
    vi.useFakeTimers();
    try {
      const here = setUp('ready', 'member');
      const session = here.hub.app.session;
      const baseCall = session.call.bind(session);
      const deadline = Date.now() + 10_000;
      const shortExpiry = new Date(deadline).toISOString();
      session.call = (async (name: string, input: unknown) => {
        const answer = await baseCall(name as never, input as never);
        if (name === 'targets.shared' && answer && typeof answer === 'object') {
          return { ...(answer as Record<string, unknown>), expires: shortExpiry };
        }
        return answer;
      }) as typeof session.call;

      renderApp(`${BASE}/wall`, here.services);
      const button = await vi.waitFor(
        async () => {
          await act(async () => vi.advanceTimersByTimeAsync(1));
          const tile = document.querySelector<HTMLElement>(
            '[data-household-wall="ready"] [data-household-tile] button',
          );
          if (!tile) throw new Error('no actionable wall tile');
          return tile;
        },
        { timeout: getConfig().asyncUtilTimeout },
      );
      await act(async () => button.click());
      await act(async () => vi.advanceTimersByTimeAsync(deadline - Date.now() - 1));
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(document.querySelector('[data-household-tile]')).toBeTruthy();

      // The exact expiry alarm should clear both before the 15 second clock tick.
      await act(async () => vi.advanceTimersByTimeAsync(25));
      expect(document.querySelector('[data-household-wall="unavailable"]')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.querySelector('[data-household-tile]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('paints cached HouseholdHome immediately while connecting and refreshes live on first open', async () => {
    const here = setUp('ready', 'owner');
    const savedAt = Date.now() - 60_000;
    const rawTargets = await here.hub.app.session.call('targets', {});
    const rawPlans = await here.hub.app.session.call('plans', {});
    const rawDashboards = await here.hub.app.session.call('dashboards', {});
    here.calls.length = 0;

    // Wrap the fixture connection so it starts in `connecting` and opens on demand (first open).
    const inner = here.hub.connection(FAKE_HOME_BOX.key);
    if (!inner) throw new Error('expected fixture connection');
    const openState = inner.state();
    let currentState: ReturnType<typeof inner.state> = { phase: 'connecting' };
    const listeners = new Set<() => void>();
    const wrapped: typeof inner = {
      ...inner,
      state: () => currentState,
      session: () => (currentState.phase === 'open' ? inner.session() : null),
      subscribe(listener) {
        listeners.add(listener);
        const off = inner.subscribe(listener);
        return () => {
          listeners.delete(listener);
          off();
        };
      },
    };
    here.hub.connection = (box) => (box === FAKE_HOME_BOX.key ? wrapped : null);

    const loadSpy = vi.spyOn(webStartCache, 'loadWebHomeStartSnapshot').mockResolvedValue({
      v: 1,
      savedAt,
      box: FAKE_HOME_BOX.key,
      api: { major: 2, minor: 18 },
      start: { dashboards: rawDashboards },
      targets: [rawTargets],
      plans: rawPlans,
    });

    try {
      renderApp(BASE, here.services);
      // Cached HouseholdHome paints immediately with the thin connecting bar and never shows "Checking with Home…".
      const hero = await waitFor(() => {
        const found = document.querySelector('[data-household-hero]') as HTMLElement | null;
        if (!found?.textContent?.includes(w.goal.chargeShort)) throw new Error('cached hero not painted');
        return found;
      });
      expect(hero).toBeTruthy();
      expect(document.querySelector('[data-home-connection="connecting"]')).toBeTruthy();
      expect(document.body.textContent).not.toContain(w.state.loading);
      // No doomed RPCs fired while the session is still connecting.
      expect(here.named()).toEqual([]);

      // When the session finishes its first open, stale hydrated queries refresh live immediately.
      currentState = openState;
      for (const listener of [...listeners]) listener();
      await waitFor(() => expect(document.querySelector('[data-home-connection="connecting"]')).toBeNull());
      await waitFor(() => {
        expect(here.named()).toContain('targets');
        expect(here.named()).toContain('plans');
      });
      expect(here.named()).not.toContain('devices');
      expect(here.named()).not.toContain('rules');
    } finally {
      loadSpy.mockRestore();
    }
  });
});

describe('a Home box below 2.13', () => {
  it('keeps today’s frame and pages, and asks nothing of the household', async () => {
    localStorage.setItem(HOME_HEALTH_FIXTURE_KEY, 'legacy');
    const first = open(null, BASE);
    await waitForEl('[data-home-section="paired"]');
    expect(await screen.findByText('Kitchen')).toBeTruthy();
    const places = screen.getByRole('navigation', { name: W.nav.label });
    expect(
      within(places)
        .getAllByRole('link')
        .map((a) => a.getAttribute('data-nav')),
    ).toEqual(['home', 'people', 'settings']);
    expect(within(places).getByRole('link', { name: W.nav.home }).getAttribute('aria-current')).toBe('page');
    // Rooms is the start, in its tabs.
    const tabs = screen.getByRole('navigation', { name: T.tabs.label });
    expect(within(tabs).getByRole('link', { name: T.tabs.rooms }).getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-household-place]')).toBeNull();
    expect(document.querySelector('[data-household-tabs]')).toBeNull();
    first.unmount();

    // An alert is none of its places either: Home isn't current there.
    const alert = open(null, ALERT);
    await waitForEl('[data-home-alert]');
    expect(document.querySelectorAll('[data-nav]').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-nav][aria-current]')).toHaveLength(0);
    alert.unmount();

    // Routines has no page there: it goes to the start.
    const routines = open(null, `${BASE}/routines`);
    await waitFor(() => expect(routines.history.location.pathname).toBe(BASE));
    expect(await screen.findByText('Kitchen')).toBeTruthy();
    expect(document.querySelector('[data-household-place]')).toBeNull();
    for (const call of ['plans', 'rules.decisions', 'targets.shared'])
      expect([...first.named(), ...routines.named()]).not.toContain(call);
  });
});
