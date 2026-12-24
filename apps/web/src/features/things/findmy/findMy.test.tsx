/**
 * The Find My connection's page against the fixture world's studio: the screen's own reason stops a read, the tab reads
 * when it opens, the people come in Find My's words with how the box reads under the map, Show exactly opens the
 * picture's dialog while it is taken, and Follow, once it is on, a dialog that stops it when it closes. The Mac's page
 * has no Find My tab, only a link to this page.
 */
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FIND_MY_FIXTURE_READ_MS } from '@whombat/client/hosts/fixtures';
import { setFindMyFollowPollMsForTests, setFindMyPollMsForTests } from '@whombat/client/hosts/react';
import { burrow } from '@whombat/fixtures';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { Providers } from '../../../app/providers';
import { mockedServices } from '../../../test/renderApp';
import { ThingScreen } from '../ThingScreen';

/**
 * The fixture world with servers, studio in `scenario` and its Find My connection, at `path`, recording Find My's
 * requests that change something.
 */
function open(scenario: string, path = '/things/connection%3Acon_findmy', { olderBox = false } = {}) {
  localStorage.setItem('whombat.fixtures.mac', scenario);
  const inner = createWebFixtureFetch({ hosts: true, connectors: 'connected' });
  const posts: string[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(url, init);
    if (req.method !== 'GET' && url.pathname.includes('/find-my'))
      posts.push(url.pathname.replace(/^.*\/find-my/, ''));
    const res = await inner(req);
    // A Whombat from before Find My was a connection: its catalog doesn't list it.
    if (olderBox && url.pathname.endsWith('/connections/catalog')) {
      const body = (await res.json()) as { entries: { catalogId: string }[] };
      return Response.json({ ...body, entries: body.entries.filter((e) => e.catalogId !== 'findmy') });
    }
    return res;
  });
  const root = createRootRoute({ component: () => <Outlet /> });
  const thing = createRoute({
    getParentRoute: () => root,
    path: 'things/$thing',
    component: function Thing() {
      const { thing: id } = thing.useParams();
      return <ThingScreen burrow={burrow.slug} thing={id} />;
    },
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({ routeTree: root.addChildren([thing]), history });
  render(
    <Providers services={mockedServices(fetch)}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { posts };
}

// The tab asks again every couple of seconds while a read is under way; here after a few milliseconds, so the test waits
// on the read and not on the clock.
beforeAll(() => {
  setFindMyPollMsForTests(20);
  setFindMyFollowPollMsForTests(20);
});
afterAll(() => {
  setFindMyPollMsForTests();
  setFindMyFollowPollMsForTests();
});

describe('the Find My connection’s tab', () => {
  afterEach(() => {
    localStorage.removeItem('whombat.fixtures.mac');
    vi.useRealTimers();
  });

  it('says the screen’s own reason and doesn’t read', async () => {
    const { posts } = open('sharing-off');
    expect(await screen.findByText('Screen Sharing is off on the Mac.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Read again' })).toHaveProperty('disabled', true);
    expect(posts).toEqual([]);
  });

  it('reads when it opens, lists the people, and takes the exact picture of one', async () => {
    // Only the clock is fake: the fixture Mac's read finishes by it.
    vi.useFakeTimers({ toFake: ['Date'] });
    const { posts } = open('1');
    const user = userEvent.setup({ delay: null });
    expect(await screen.findByText('Reading Find My on studio…')).toBeTruthy();
    await waitFor(() => expect(posts).toEqual(['/refresh']));

    // While it reads the tab asks again; the next answer has the people.
    vi.setSystemTime(Date.now() + FIND_MY_FIXTURE_READ_MS);
    expect(await screen.findByText('Ruben Visser')).toBeTruthy();
    expect(posts).toEqual(['/refresh']);
    expect(screen.getByText('Home · Kerkpad, Wilgendam · seen just now')).toBeTruthy();
    expect(screen.getByText('No location found')).toBeTruthy();
    // Under the map: how the box reads while nobody looks, and for which automation.
    expect(screen.getByText(/^Reads every 15 minutes for/).textContent).toContain(
      'Tell me when Ruben gets home',
    );
    // Three people have a place, so three can be shown exactly.
    const show = screen.getAllByRole('button', { name: /^Show exactly where/ });
    expect(show).toHaveLength(3);

    expect(show[2]?.getAttribute('aria-label')).toContain('Ilse de Wit');
    await user.click(show[2] as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Exactly where Ilse de Wit is' })).toBeTruthy();
    expect(within(dialog).getByText('Taking the picture on studio…')).toBeTruthy();
    expect(posts.at(-1)).toBe('/exact');
  });
});

describe('following someone', () => {
  afterEach(() => {
    localStorage.removeItem('whombat.fixtures.mac');
    vi.useRealTimers();
  });

  /** The tab with its people read, on the world's own clock. */
  async function read(scenario: string) {
    vi.useFakeTimers({ toFake: ['Date'] });
    const world = open(scenario);
    await waitFor(() => expect(world.posts).toEqual(['/refresh']));
    vi.setSystemTime(Date.now() + FIND_MY_FIXTURE_READ_MS);
    await screen.findByText('Ruben Visser');
    return { ...world, user: userEvent.setup({ delay: null }) };
  }

  it('is off until the person turns it on, which its line leads to', async () => {
    const { user } = await read('1');
    expect(screen.queryByRole('button', { name: /^Follow/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Turn it on' }));
    // The connection's settings, where it is one of the choices.
    expect(await screen.findByRole('tab', { name: 'Connection', selected: true })).toBeTruthy();
  });

  it('shows Find My’s map with when it was looked at, and stops when the dialog closes', async () => {
    const { posts, user } = await read('follow');
    expect(screen.queryByRole('button', { name: /^Show exactly/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn it on' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Follow Ruben Visser' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Following Ruben Visser' })).toBeTruthy();
    expect(within(dialog).getByText('Opening Find My on studio…')).toBeTruthy();
    await waitFor(() => expect(posts.at(-1)).toBe('/follow'));

    vi.setSystemTime(Date.now() + FIND_MY_FIXTURE_READ_MS + 1000);
    expect(
      await within(dialog).findByRole('img', { name: 'Find My’s map around Ruben Visser' }),
    ).toBeTruthy();
    expect(within(dialog).getByRole('status').textContent).toBe('Stationsweg 12, Wilgendam · seen just now');
    expect(within(dialog).getByText(/^Find My’s map at \d\d:\d\d:\d\d\. Stops at/)).toBeTruthy();

    // Its time is up: it says why, and the last map stays.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect(await within(dialog).findByRole('heading', { name: /^Stopped following/ })).toBeTruthy();
    expect(within(dialog).getByRole('img')).toBeTruthy();
    expect(within(dialog).getByText(/isn’t kept busy/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Follow again' }));
    expect(await within(dialog).findByRole('heading', { name: 'Following Ruben Visser' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(posts.at(-1)).toBe('/follow/stop'));
  });
});

describe('the Mac’s page', () => {
  afterEach(() => localStorage.removeItem('whombat.fixtures.mac'));

  it('has no Find My tab, and links to the Find My connection that reads it', async () => {
    open('1', '/things/server%3Astudio');
    const link = await screen.findByRole('link', { name: /^Find My/ });
    expect(link.getAttribute('href')).toBe('/things/connection%3Acon_findmy');
    expect(screen.queryByRole('tab', { name: /Find My/ })).toBeNull();
  });

  it('keeps its own Find My tab on a Whombat from before Find My was a connection', async () => {
    open('1', '/things/server%3Astudio?tab=findmy', { olderBox: true });
    expect(await screen.findByRole('tab', { name: /Find My/ })).toBeTruthy();
    expect(await screen.findByText('Reading Find My on studio…')).toBeTruthy();
  });
});
