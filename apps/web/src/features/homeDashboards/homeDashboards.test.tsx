/**
 * Home's dashboards on a shared Home box: the start dashboard in place of Home (or Home as it was without one), All off,
 * a page of many lights, Manage dashboards, Bring in from Home Assistant and the editor's save, against the fixture
 * world's made-up Home box (`@whombat/client/home-box-app/fake`) speaking Home API 2.16, which answers a dashboard one
 * page at a time.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dashPage, dashSections, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS, FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient, useHomeDashboard } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_DASHBOARDS_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from '../homeBoxApp/context';
import { DashBarShownContext } from '../homeBoxApp/dashBar';
import { type DashCtx, DashSections } from './dashboardSections';
import { HomeDashboardPage, HomeDashboardStart } from './HomeDashboard';
import { HomeDashboardEdit } from './HomeDashboardEdit';
import { HomeDashboardsManage } from './HomeDashboardsManage';
import { HomeDashboardsScreen } from './HomeDashboardsScreen';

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
  vi.unstubAllGlobals();
});

function renderIn(app: AppServices, ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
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
  it('opens on the person’s start dashboard, with Rooms and devices one tap away', async () => {
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <HomeDashboardStart o={O} fallback={<p data-was-home="">Home as it was</p>} />
      </InHomeBox>,
    );
    const dash = await found(`[data-dash="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(dash.dataset.dashPage).toBe('home');
    expect(document.querySelector('[data-was-home]')).toBeNull();
    expect((await found('[data-dash-rooms]')).textContent).toContain(W.top.roomsDevices);
    // The owner may change the shared dashboard.
    expect(document.querySelector('[data-dash-edit]')).not.toBeNull();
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
  it('opens a page with its own answer, and its bar takes the bottom of a phone from the frame’s tabs', async () => {
    // jsdom lays nothing out: every element is 0 wide, as narrow as a phone.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const shown: boolean[] = [];
    const view = renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <DashBarShownContext.Provider value={(b) => shown.push(b)}>
          <Here>
            {(here) => (
              <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="kitchen" o={O} />
            )}
          </Here>
        </DashBarShownContext.Provider>
      </InHomeBox>,
    );
    const dash = await found(`[data-dash="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(dash.dataset.dashPage).toBe('kitchen');
    await found('[data-dash-light]');
    expect(dash.querySelector('[aria-busy="true"]')).toBeNull();
    expect(shown.at(-1)).toBe(true);
    view.unmount();
    expect(shown.at(-1)).toBe(false);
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
    // Owners bring dashboards in from Home Assistant.
    expect(document.querySelector('[data-dash-bring-in]')).not.toBeNull();
  });

  it('offers a member no Bring in', async () => {
    renderIn(
      services('member', 'family'),
      <InHomeBox>
        <Here>{(here) => <HomeDashboardsManage here={here} o={O} />}</Here>
      </InHomeBox>,
    );
    await found(`[data-dash-row="${FAKE_DASHBOARD_IDS.family}"]`);
    expect(document.querySelector('[data-dash-bring-in]')).toBeNull();
  });
});

describe('Bring in', () => {
  it('copies a Home Assistant dashboard and lists what stayed behind, with the AI move after', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'family'),
      <InHomeBox>
        <Here>{() => <HomeDashboardsScreen view={{ kind: 'bringIn' }} />}</Here>
      </InHomeBox>,
    );
    const wall = await waitFor(() => {
      const radio = [...document.querySelectorAll('[role="radio"]')].find((r) =>
        r.textContent?.includes('dashboard-wall'),
      );
      if (!radio) throw new Error('no Home Assistant dashboards yet');
      return radio as HTMLElement;
    });
    await user.click(wall);
    await user.click(buttonNamed(W.bringIn.go));
    const done = await found('[role="status"]');
    expect(done.textContent).toContain('Wall tablet');
    expect(document.querySelectorAll('[data-dash-not-copied]').length).toBeGreaterThan(0);
    expect((await found('[data-dash-ai-move]')).getAttribute('href')).toMatch(/\/migrate\?sort=true$/);
    // The shell's frame doesn't scroll: a long Not copied list scrolls in the page's own scroller, so the AI
    // move under it can be reached.
    const scroll = done.closest('[data-dash-scroll]');
    expect(scroll?.className).toContain('scroll');
    expect(scroll?.contains(document.querySelector('[data-dash-ai-move]'))).toBe(true);
  });

  it('says one page, not “1 pages”', () => {
    expect(W.bringIn.doneText(1, { copied: 0, cards: 30 })).toMatch(/^1 page, 0 of 30 cards copied\./);
    expect(W.bringIn.doneText(3, { copied: 24, cards: 31 })).toMatch(/^3 pages, 24 of 31 cards copied\./);
    expect(homeDashboardWords('nl').bringIn.doneText(1, { copied: 0, cards: 30 })).toMatch(/^1 pagina, /);
    expect(W.bringIn.views(1, { c: 30 })).toBe('1 page · 30 cards');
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
    const first = notes()[0]?.querySelector<HTMLButtonElement>(`button[aria-label="${W.edit.down}"]`);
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
});
