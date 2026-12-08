import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HostGuest, HostGuestPage } from '@whombat/core/domain';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { ThingScreen } from './ThingScreen';

const tempGuest = (id: string, name: string): HostGuest => ({
  id,
  serverId: 'pve-01',
  serverOnline: true,
  kind: 'container',
  platform: 'incus',
  project: 'ci',
  image: 'debian',
  name,
  state: 'running',
  cpuPct: 1,
  memoryUsedMb: 128,
  memoryLimitMb: 512,
  uptimeS: 120,
  console: { available: false },
});

const permanentGuest = (id: string, name: string): HostGuest => ({
  ...tempGuest(id, name),
  platform: 'pve',
  project: undefined,
});

describe('FleetGuests temporary-only pages and paging', () => {
  it('keeps the temporary-machine toggle and pager buttons visible when a page has only temporary machines', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ hosts: true });
    const origCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === 'hosts.listGuests') {
        const cursor = (input as { query?: { cursor?: string } })?.query?.cursor;
        const page: HostGuestPage = !cursor
          ? {
              guests: [tempGuest('ct:901', 'ci-job-1'), tempGuest('ct:902', 'ci-job-2')],
              total: 3,
              counts: { all: 3, running: 3, stopped: 0, unhealthy: 0 },
              tags: {},
              nextCursor: 'cur_2',
            }
          : {
              guests: [permanentGuest('ct:101', 'prod-web')],
              total: 3,
              counts: { all: 3, running: 3, stopped: 0, unhealthy: 0 },
              tags: {},
              nextCursor: null,
            };
        return { status: 200, body: page, requestId: 'req_guests' };
      }
      return origCall(ep, input, options);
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
    const history = createMemoryHistory({ initialEntries: ['/things/servers?view=guests'] });
    const router = createRouter({ routeTree: root.addChildren([thing]), history });
    render(
      <Providers services={services}>
        <RouterProvider router={router} />
      </Providers>,
    );

    // Page 1 has only temporary machines: empty state is shown, AND both the temporary toggle and Next › remain reachable.
    expect(await screen.findByText('Nothing matches these filters.')).toBeTruthy();
    const showTemp = screen.getByRole('button', { name: 'Show' });
    const nextBtn = screen.getByRole('button', { name: 'Next ›' });
    expect(showTemp).toBeTruthy();
    expect(nextBtn).toBeTruthy();

    // Toggling temporary machines reveals them in the table.
    await user.click(showTemp);
    expect(await screen.findByText('ci-job-1')).toBeTruthy();

    // Moving to page 2 loads the next cursor and shows ‹ Previous.
    await user.click(nextBtn);
    expect(await screen.findByText('prod-web')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: '‹ Previous' })).toBeTruthy());
  });
});
