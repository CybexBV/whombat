/**
 * Home's dashboards on a shared Home box, in Whombat Home's own look (HOM-287): the start dashboard in place of Home (or
 * Home as it was without one) with its date line and tabs, a pushed page, All off, a page of many lights, Manage
 * dashboards and the editor's save, against the fixture world's made-up Home box (`@whombat/client/home-box-app/fake`)
 * speaking Home API 2.16, which answers a dashboard one page at a time.
 */
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  dashboardEverydayLayout,
  dashPage,
  dashSections,
  homeDashboardWords,
  refreshDashboardReadings,
} from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS, FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import {
  homeAppQueryKey,
  useHomeBoxQueryClient,
  useHomeDashboard,
  useHomeDashboardAct,
} from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type fixtureHomeBoxHub, HOME_DASHBOARDS_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from '../homeBoxApp/context';
import { type DashCtx, DashSections } from './dashboardSections';
import { HomeDashboardPage, HomeDashboardStart } from './HomeDashboard';
import { HomeDashboardEdit } from './HomeDashboardEdit';
import { HomeDashboardsManage } from './HomeDashboardsManage';

const W = homeDashboardWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

function services(as: 'owner' | 'admin' | 'member', starts: 'none' | 'family' | 'many'): AppServices {
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, starts);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_DASHBOARDS_FIXTURE_KEY);
  localStorage.removeItem('whombat:home:room-display');
  vi.unstubAllGlobals();
});

function renderIn(app: AppServices, ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return Object.assign(
    render(
      <Providers services={app}>
        <RouterProvider router={router} />
      </Providers>,
    ),
    { router },
  );
}

function InHomeBox({ children }: { children: ReactNode }) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const connection = hub && entry ? hub.connection(entry.box) : null;
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

/** The screen once the Home box is open, with the `here` it needs. */
function Here({
  children,
}: {
  children: (here: NonNullable<ReturnType<typeof useHomeBoxHere>>) => ReactNode;
}) {
  const here = useHomeBoxHere();
  return here && here.state.phase === 'open' ? children(here) : null;
}

async function found(selector: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el as HTMLElement;
    },
    { timeout: 5_000 },
  );
}

function buttonNamed(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!button) throw new Error(`no button “${text}”`);
  return button;
}

describe('the start', () => {
  it('opens on the person’s start dashboard, without another way to Rooms beside the places', async () => {
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <HomeDashboardStart o={O} fallback={<p data-was-home="">Home as it was</p>} />
      </InHomeBox>,
    );
    const dash = await found(`[data-dash="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(dash.dataset.dashPage).toBe('home');
    expect(document.querySelector('[data-was-home]')).toBeNull();
    expect(dash.querySelector('a[href$="/rooms"]')).toBeNull();
    // The owner may change the shared dashboard.
    expect(document.querySelector('[data-dash-edit]')).not.toBeNull();
  });

  it('has the dashboard’s name as its title, the date line under it and the tabs, with no greeting', async () => {
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <HomeDashboardStart o={O} fallback={null} />
      </InHomeBox>,
    );
    const dash = await found(`[data-dash="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(dash.querySelector('h1')?.textContent).toBe('Family');
    // The date line: the weekday and date, outside, then the mode as a quiet button that opens its menu.
    const line = await found('[data-dash-date]');
    expect(line.textContent).toMatch(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day \d{1,2} [A-Z][a-z]+/);
    expect(line.textContent).toContain('outside');
    expect(line.textContent).not.toMatch(/Good (morning|afternoon|evening)/);
    expect((await found('[data-dash-mode]')).getAttribute('aria-haspopup')).toBe('menu');
    // The tabs: the current one marked, the Lights tab with how many are on.
    expect((await found('[data-dash-tab="home"]')).getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-dash-tab="lights"]')?.getAttribute('aria-current')).toBeNull();
    await waitFor(() =>
      expect(document.querySelector('[data-dash-tab="lights"] span')?.textContent).toMatch(/^\d+$/),
    );
    // Rooms as Home's room cards.
    await waitFor(() => expect(document.querySelectorAll('[data-dash-room]').length).toBeGreaterThan(0));
  });

  it('has the home’s own name under a dashboard that starts with a clock', async () => {
    const owner = services('owner', 'family');
    const { session } = (owner.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
    const made = await session.call('dashboards.save', { dashboard: dashboardEverydayLayout([], 'en') });
    renderIn(
      owner,
      <InHomeBox>
        <Here>{(here) => <HomeDashboardPage here={here} id={made.id} pageKey={null} o={O} />}</Here>
      </InHomeBox>,
    );
    await found('[data-dash-widget="clock"]');
    const heading = document.querySelector('h1')?.parentElement?.textContent;
    expect(heading).toContain('Linden Lane');
    expect(heading).not.toContain('Amsterdam');
  });

  it('keeps the room lights dialog open during routine refreshes and closes it on invalidation', async () => {
    const user = userEvent.setup();
    let client!: QueryClient;
    function Start() {
      client = useQueryClient();
      return <HomeDashboardStart o={O} fallback={null} />;
    }
    const owner = services('owner', 'family');
    renderIn(
      owner,
      <InHomeBox>
        <Start />
      </InHomeBox>,
    );
    await user.click(await found('[data-dash-room="kitchen"] button'));
    const dialog = await found('[role="dialog"]');
    await waitFor(() => expect(dialog.querySelector('[role="switch"]')).toBeTruthy());
    const key = homeAppQueryKey('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: '' });
    const session = (owner.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app.session;
    const call = session.call.bind(session);
    // Hold the real page read through both a timer refresh and the recheck after a scene or contact change.
    for (const refresh of [
      () => client.refetchQueries({ queryKey: key, exact: true }),
      () => refreshDashboardReadings(client, key),
    ]) {
      let done!: () => void;
      const pending = new Promise<void>((resolve) => {
        done = resolve;
      });
      session.call = (async (name: string, input: Record<string, unknown>) => {
        if (name === 'dashboard') await pending;
        return call(name as never, input as never);
      }) as typeof session.call;
      await act(async () => {
        void refresh();
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(client.isFetching({ queryKey: key })).toBe(1);
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
      expect(dialog.isConnected).toBe(true);
      await act(async () => {
        done();
      });
      await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
      expect(dialog.isConnected).toBe(true);
    }
    session.call = call;
    await act(async () => {
      await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  });

  it('keeps saved links, filters and folds rooms, and opens their lights separately', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <HomeDashboardStart o={O} fallback={null} />
      </InHomeBox>,
    );
    const scene = await found('[data-dashboard-lights]');
    expect(scene.querySelector('h2 a')?.getAttribute('href')).toContain('page=lights');
    expect(document.querySelectorAll('[data-dash-lights-off="off:home"]')).toHaveLength(1);
    const kitchen = await found('[data-dash-room="kitchen"]');
    expect(kitchen.querySelector('a')?.getAttribute('href')).toContain('page=kitchen');
    expect((await found('[data-dash-room="bathroom"] a')).getAttribute('href')).toContain('/rooms/bathroom');
    const toggle = await found('h2 button[aria-controls]');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const page = within(await found('[data-dash]'));
    await user.click(page.getByRole('button', { name: W.overview.find }));
    const find = page.getByRole('searchbox');
    await user.type(find, 'kitCH');
    expect(document.querySelectorAll('[data-dash-room]')).toHaveLength(1);
    expect(kitchen.parentElement?.hidden).toBe(false);
    await user.type(find, 'x');
    expect(page.getByRole('status').textContent).toBe(W.overview.empty);
    await user.keyboard('{Escape}');
    expect(page.queryByRole('searchbox')).toBeNull();
    const restored = await found('h2 button[aria-controls]');
    expect(restored.getAttribute('aria-expanded')).toBe('false');
    await user.click(restored);
    const list = page.getByRole('button', { name: W.overview.list });
    await user.click(list);
    expect(list.getAttribute('aria-pressed')).toBe('true');
    await user.click(await found('[data-dash-room="kitchen"] button'));
    const dialog = await found('[role="dialog"]');
    expect(dialog.textContent).toContain('Kitchen');
    await waitFor(() => expect(dialog.querySelector('[role="switch"]')).toBeTruthy());
    await user.keyboard('{Escape}');
    await user.click(page.getByRole('button', { name: W.overview.appearance }));
    await user.click(within(await found('[role="dialog"]')).getByLabelText(W.overview.illustration));
    expect(JSON.parse(localStorage.getItem('whombat:home:room-display') ?? '{}')).toMatchObject({
      illustration: false,
      layout: 'list',
    });
  });

  it('stays Home as it was for someone without a start', async () => {
    renderIn(
      services('owner', 'none'),
      <InHomeBox>
        <HomeDashboardStart o={O} fallback={<p data-was-home="">Home as it was</p>} />
      </InHomeBox>,
    );
    await found('[data-was-home]');
    expect(document.querySelector('[data-dash]')).toBeNull();
  });
});

describe('a dashboard’s pages', () => {
  it('opens a pushed page with its own answer and Back', async () => {
    // jsdom lays nothing out: every element is 0 wide, as narrow as a phone.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const view = renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>
          {(here) => <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="kitchen" o={O} />}
        </Here>
      </InHomeBox>,
    );
    const dash = await found(`[data-dash="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(dash.dataset.dashPage).toBe('kitchen');
    await found('[data-dash-light]');
    expect(dash.querySelector('[aria-busy="true"]')).toBeNull();
    // A pushed page: Back to the first page, named after it, and the page's title; no tabs.
    expect(dash.querySelector('h1')?.textContent).toBe('Kitchen');
    expect(dash.textContent).toContain('Home');
    expect(dash.querySelector('[data-dash-tab]')).toBeNull();
    view.unmount();
  });
});

describe('All off and a page of many lights', () => {
  it('asks with how many are on, then switches its place’s lights off', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>
          {(here) => <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    const chip = await found('[data-dash-lights-off]');
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
    // Wait until the home overview loads the light count into the chip's spoken label.
    await waitFor(() => expect(chip.getAttribute('aria-label')).toMatch(/\d/));
    await user.click(chip);
    const ask = await found('[data-dash-lights-off-ask]');
    expect(ask.textContent).toMatch(/\d/);
    // Cancel leaves the lights as they are.
    await user.click(buttonNamed(W.lightsOff.no));
    await waitFor(() => expect(document.querySelector('[data-dash-lights-off-ask]')).toBeNull());
    await user.click(await found('[data-dash-lights-off]'));
    await user.click(await found('[data-dash-lights-off-yes]'));
    // With nothing on any more, the chip goes.
    await waitFor(() => expect(document.querySelector('[data-dash-lights-off]')).toBeNull(), {
      timeout: 5_000,
    });
  });

  it('draws all 96 lights of a page, and lists 16 shared dashboards and 8 of one’s own', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    renderIn(
      services('owner', 'many'),
      <InHomeBox>
        <Here>
          {(here) => (
            <>
              <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.everyLight} pageKey={null} o={O} />
              <HomeDashboardsManage here={here} o={O} />
            </>
          )}
        </Here>
      </InHomeBox>,
    );
    await waitFor(() => expect(document.querySelectorAll('[data-dash-light]').length).toBe(96), {
      timeout: 5_000,
    });
    await waitFor(() => expect(document.querySelectorAll('[data-dash-row]').length).toBe(24));
  });
});

describe('a device with two channels', () => {
  it('keeps the handle where the pointer lifted and takes the next key from there', () => {
    const view = FAKE_TWO_CHANNEL_DASHBOARD;
    const page = dashPage(view, 'hall');
    if (!page) throw new Error('no hall page');
    const sections = dashSections({ view, page, homeLights: null, o: O });
    const call = vi.fn(() => new Promise<never>(() => {}));
    const app = { call };
    function Hall() {
      const { act, press, dimmers } = useHomeDashboardAct(app, undefined, undefined, sections);
      return (
        <DashSections
          sections={sections}
          ctx={{
            view,
            o: O,
            w: W,
            app,
            api: null as never,
            act,
            press,
            dimmers,
            link: () => ({ to: '/', search: {} }),
            homeLights: null,
          }}
        />
      );
    }
    const screen = render(
      <QueryClientProvider client={new QueryClient()}>
        <Hall />
      </QueryClientProvider>,
    );
    const slider = screen.getByRole('slider', { name: /Hall left/ });
    const track = slider.firstElementChild;
    if (!track) throw new Error('no track');
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 6));
    fireEvent.pointerDown(slider, { button: 0, clientX: 60 });
    fireEvent.pointerMove(slider, { clientX: 80 });
    expect(slider.getAttribute('aria-valuenow')).toBe('80');
    fireEvent.pointerUp(slider, { clientX: 80 });
    expect(slider.getAttribute('aria-valuenow')).toBe('80');
    expect(call).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('85');
    expect(call).toHaveBeenLastCalledWith(
      'control',
      expect.objectContaining({ control: 'level', value: 85 }),
    );
    fireEvent.pointerDown(slider, { button: 0, clientX: 10 });
    fireEvent.pointerCancel(slider);
    expect(slider.getAttribute('aria-valuenow')).toBe('85');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('draws each light and blind on its own, and each control sets its own channel', async () => {
    const user = userEvent.setup();
    const view = FAKE_TWO_CHANNEL_DASHBOARD;
    const page = dashPage(view, 'hall');
    if (!page) throw new Error('no hall page');
    const act = vi.fn();
    const ctx: DashCtx = {
      view,
      o: O,
      w: W,
      app: null as never,
      api: null as never,
      act,
      press: null,
      link: () => ({ to: '/', search: {} }),
      homeLights: null,
    };
    const drawn = render(
      <DashSections sections={dashSections({ view, page, homeLights: null, o: O })} ctx={ctx} />,
    );
    const target = (value: string, set: unknown) =>
      expect.objectContaining({ kind: 'control', target: expect.objectContaining({ value }), value: set });
    expect(drawn.container.querySelectorAll('[data-dash-light]')).toHaveLength(2);
    await user.click(drawn.getByRole('switch', { name: 'Hall right' }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), target('hall-dimmer.on-2', true));
    await user.click(drawn.getByRole('switch', { name: 'Hall left' }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), target('hall-dimmer.on', false));
    // The right blind stops on its own channel; the screen that only moves goes up and down.
    const blind = (key: string) => {
      const el = drawn.container.querySelector<HTMLElement>(`[data-dash-blind="${key}"]`);
      if (!el) throw new Error(`no blind ${key}`);
      return within(el);
    };
    await user.click(blind('hall-blinds.position-2').getByRole('button', { name: W.room.stop }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), target('hall-blinds.move-2', 'stop'));
    await user.click(blind('porch-screen.move').getByRole('button', { name: W.room.up }));
    expect(act).toHaveBeenLastCalledWith(expect.any(String), target('porch-screen.move', 'up'));
  });
});

describe('Manage dashboards', () => {
  it('lists the dashboards with the person’s start and makes another one the start', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>{(here) => <HomeDashboardsManage here={here} o={O} />}</Here>
      </InHomeBox>,
    );
    const family = await found(`[data-dash-row="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(family.textContent).toContain(W.manage.yourStart);
    const evening = await found(`[data-dash-row="${FAKE_DASHBOARD_IDS.evening}"]`);
    const make = [...evening.querySelectorAll('button')].find((b) => b.textContent === W.manage.makeStart);
    await user.click(make as HTMLButtonElement);
    await waitFor(() => expect(evening.textContent).toContain(W.manage.yourStart));
    expect(family.textContent).not.toContain(W.manage.yourStart);
    // A Home Assistant dashboard isn't copied here any more (HOM-287), not even by the owner.
    expect(document.querySelector('[data-dash-bring-in]')).toBeNull();
  });
});

describe('the editor', () => {
  it('takes a section out, adds a note and saves the dashboard at its next revision', async () => {
    const user = userEvent.setup();
    let revisionNow = 0;
    function Revision() {
      const here = useHomeBoxHere();
      revisionNow =
        useHomeDashboard(here?.app ?? null, FAKE_DASHBOARD_IDS.family).data?.dashboard.revision ?? 0;
      return null;
    }
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Revision />
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    await found('[data-dash-edit-section="people"]');
    const before = revisionNow;
    const people = document.querySelector('[data-dash-edit-section="people"]') as HTMLElement;
    const remove = people.querySelector(`button[aria-label="${W.edit.remove}"]`) as HTMLButtonElement;
    await user.click(remove);
    expect(document.querySelector('[data-dash-edit-section="people"]')).toBeNull();

    await user.click(await found('[data-dash-kind="note"]'));
    await user.type(await found(`textarea[aria-label="${W.edit.pick.note}"]`), 'Bins out on Tuesday');
    await user.click(await found('[data-dash-pick-add]'));
    await found('[data-dash-edit-section="note"]');

    await user.click(await found('[data-dash-done]'));
    await waitFor(() => expect(revisionNow).toBe(before + 1));
  });

  it('adds All off for the whole home, a floor or a room as a figure', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    await found('[data-dash-edit-section="people"]');
    const before = document.querySelectorAll('[data-dash-edit-section="chips"]').length;
    await user.click(await found('[data-dash-kind="chips"]'));
    const offs = await found('[data-dash-pick-offs]');
    const rows = [...offs.querySelectorAll<HTMLElement>('[role="checkbox"]')];
    // The whole home first, then each floor and room.
    expect(rows[0]?.textContent).toContain(W.chips.home);
    expect(rows.length).toBeGreaterThan(2);
    await user.click(rows[0] as HTMLElement);
    await user.click(await found('[data-dash-pick-add]'));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-dash-edit-section="chips"]').length).toBe(before + 1),
    );
    const added = [...document.querySelectorAll('[data-dash-edit-section="chips"]')].at(-1);
    expect(added?.textContent).toContain(W.edit.offItem.replace('{place}', W.chips.home));
  });

  it('finds Lights on and All off rows as it finds values, and keeps what was picked', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    await found('[data-dash-edit-section="people"]');
    const before = document.querySelectorAll('[data-dash-edit-section="chips"]').length;
    await user.click(await found('[data-dash-kind="chips"]'));
    const offs = await found('[data-dash-pick-offs]');
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-dash-picker] [role="checkbox"]')];
    const offRows = () => [
      ...(document
        .querySelector('[data-dash-pick-offs]')
        ?.querySelectorAll<HTMLElement>('[role="checkbox"]') ?? []),
    ];
    const lightsOn = () => rows().some((r) => r.textContent === W.edit.lightsOn);
    expect(lightsOn()).toBe(true);
    // A room's own All off row, by the room's name.
    const room = offs.querySelectorAll<HTMLElement>('[role="checkbox"]')[offRows().length - 1];
    const roomName = room?.querySelector('b')?.textContent ?? '';
    expect(roomName).not.toBe('');
    await user.click(room as HTMLElement);
    const find = await found(`[data-dash-picker] input[aria-label="${W.edit.find}"]`);
    await user.type(find, roomName.toUpperCase());
    expect(lightsOn()).toBe(false);
    expect(offRows().map((r) => r.querySelector('b')?.textContent)).toEqual([roomName]);
    // “All off” finds every All off row, and nothing else of Lights on.
    await user.clear(find);
    await user.type(find, W.edit.allOff);
    expect(lightsOn()).toBe(false);
    expect(offRows().length).toBeGreaterThan(2);
    // Nothing found says so.
    await user.clear(find);
    await user.type(find, 'zzz-nothing');
    expect(rows()).toHaveLength(0);
    expect(document.querySelector('[data-dash-pick-offs]')).toBeNull();
    expect(document.querySelector('[data-dash-picker]')?.textContent).toContain(W.edit.nothing);
    // The room picked before stays picked though Find hides it, and is added.
    await user.click(await found('[data-dash-pick-add]'));
    await waitFor(() =>
      expect(document.querySelectorAll('[data-dash-edit-section="chips"]').length).toBe(before + 1),
    );
    const added = [...document.querySelectorAll('[data-dash-edit-section="chips"]')].at(-1);
    expect(added?.textContent).toContain(W.edit.offItem.replace('{place}', roomName));
  });

  it('keeps each section’s title with it when a section of the same kind moves or goes', async () => {
    const user = userEvent.setup();
    let saved: string[] = [];
    function Saved() {
      const here = useHomeBoxHere();
      const view = useHomeDashboard(here?.app ?? null, FAKE_DASHBOARD_IDS.family).data;
      saved = (view?.dashboard.pages[0]?.sections ?? []).flatMap((s) =>
        s.kind === 'note' ? [s.title ?? ''] : [],
      );
      return null;
    }
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Saved />
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    await found('[data-dash-edit-section="people"]');
    // Two notes side by side: sections of one kind, which the editor tells apart only by their place.
    for (const text of ['One', 'Two']) {
      await user.click(await found('[data-dash-kind="note"]'));
      await user.type(await found(`textarea[aria-label="${W.edit.pick.note}"]`), text);
      await user.click(await found('[data-dash-pick-add]'));
    }
    const notes = () => [...document.querySelectorAll<HTMLElement>('[data-dash-edit-section="note"]')];
    await waitFor(() => expect(notes()).toHaveLength(2));
    const title = (note: HTMLElement | undefined) => {
      const input = note?.querySelector<HTMLInputElement>(`input[aria-label="${W.edit.titleLabel}"]`);
      if (!input) throw new Error('no title field');
      return input;
    };
    await user.type(title(notes()[0]), 'Kitchen');
    await user.type(title(notes()[1]), 'Garden');
    await user.tab();
    const first = notes()[0]?.querySelector<HTMLButtonElement>(`button[aria-label="${W.edit.laterShort}"]`);
    if (!first) throw new Error('no Move later');
    await user.click(first);
    expect(notes().map((n) => title(n).value)).toEqual(['Garden', 'Kitchen']);
    const remove = notes()[0]?.querySelector<HTMLButtonElement>(`button[aria-label="${W.edit.remove}"]`);
    if (!remove) throw new Error('no Remove');
    await user.click(remove);
    expect(notes().map((n) => title(n).value)).toEqual(['Kitchen']);
    await user.click(await found('[data-dash-done]'));
    await waitFor(() => expect(saved).toEqual(['Kitchen']));
  });
  it('adds a new widget and saves when each widget shows, every widget still shown while editing', async () => {
    const user = userEvent.setup();
    let saved: { kind: string; showWhen?: string }[] = [];
    function Saved() {
      const here = useHomeBoxHere();
      const view = useHomeDashboard(here?.app ?? null, FAKE_DASHBOARD_IDS.family).data;
      saved = (view?.dashboard.pages[0]?.sections ?? []).map((s) => ({
        kind: s.kind,
        ...(s.showWhen ? { showWhen: s.showWhen } : {}),
      }));
      return null;
    }
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Saved />
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    const people = await found('[data-dash-edit-section="people"]');
    // From Home API 2.39 Show when is in the widget's layout, opened from its size.
    await user.click(people.querySelector('[data-dash-size]') as HTMLButtonElement);
    const when = people.querySelector('[data-dash-show-when] select') as HTMLSelectElement;
    expect(when.value).toBe('');
    await user.selectOptions(when, 'lights_on');
    expect(people.querySelector('[data-dash-show-when]')?.getAttribute('data-dash-show-when')).toBe(
      'lights_on',
    );
    expect(people.textContent).toContain(W.edit.showWhenHint);
    await user.click(await found('[data-dash-kind="favourites"]'));
    await found('[data-dash-edit-section="favourites"]');
    await user.click(await found('[data-dash-done]'));
    await waitFor(() => {
      expect(saved).toContainEqual({ kind: 'people', showWhen: 'lights_on' });
      expect(saved.at(-1)).toEqual({ kind: 'favourites' });
    });
  });
  it('starts a section with a heading, moves a widget into it, sizes it and saves the layout', async () => {
    const user = userEvent.setup();
    let saved: { kind: string; width?: string; title?: string }[] = [];
    function Saved() {
      const here = useHomeBoxHere();
      const view = useHomeDashboard(here?.app ?? null, FAKE_DASHBOARD_IDS.family).data;
      saved = (view?.dashboard.pages[0]?.sections ?? []).map((s) => ({
        kind: s.kind,
        ...(s.width ? { width: s.width } : {}),
        ...(s.kind === 'heading' ? { title: s.title } : {}),
      }));
      return null;
    }
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Saved />
        <Here>
          {(here) => <HomeDashboardEdit here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="home" o={O} />}
        </Here>
      </InHomeBox>,
    );
    await found('[data-dash-edit-section="people"]');
    await user.click(await found('[data-dash-add-heading]'));
    await user.type(await found(`input[aria-label="${W.edit.heading}"]`), 'Around the house');
    await user.click(await found('[data-dash-pick-add]'));
    const heading = await found('[data-dash-edit-section="heading"]');
    expect(heading.textContent).toContain(W.edit.emptySection);
    const people = await found('[data-dash-edit-section="people"]');
    await user.click(people.querySelector('[data-dash-size]') as HTMLButtonElement);
    const layout = await found('[data-dash-layout]');
    await user.click(
      [...layout.querySelectorAll('button')].find((b) => b.textContent === W.edit.widths.full) as HTMLElement,
    );
    const group = [...layout.querySelectorAll('select')].find((s) =>
      [...s.options].some((o) => o.textContent === 'Around the house'),
    ) as HTMLSelectElement;
    await user.selectOptions(
      group,
      [...group.options].find((o) => o.textContent === 'Around the house') as HTMLOptionElement,
    );
    // The widget lands under the heading with its layout still open.
    await waitFor(() =>
      expect(document.querySelector('[data-dash-edit-section="heading"]')?.textContent).toContain(
        W.edit.widgetCount(1, { count: 1 }),
      ),
    );
    expect(document.querySelector('[data-dash-layout]')).not.toBeNull();
    await user.click(await found('[data-dash-done]'));
    await waitFor(() => {
      expect(saved.slice(-2)).toEqual([
        { kind: 'heading', title: 'Around the house' },
        { kind: 'people', width: 'full' },
      ]);
    });
  });
});
