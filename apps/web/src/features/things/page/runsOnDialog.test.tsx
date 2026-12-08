import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ThingPage } from '@whombat/core';
import type { HostGuest, HostGuestPage } from '@whombat/core/domain';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../../../app/providers';
import { fixtureServices } from '../../../test/renderApp';
import { RunsOnDialog } from './RunsOnDialog';

const makeGuest = (id: string, name: string): HostGuest => ({
  id,
  serverId: 'pve-02',
  serverOnline: true,
  kind: 'container',
  platform: 'pve',
  image: 'debian',
  name,
  state: 'running',
  cpuPct: 1,
  memoryUsedMb: 128,
  memoryLimitMb: 512,
  uptimeS: 120,
  console: { available: false },
});

const stubPage = {
  id: 'con_ha',
  connectionId: 'con_ha',
  name: 'Home Assistant',
  runsOn: null,
} as unknown as ThingPage;

describe('RunsOnDialog server search and cursor paging', () => {
  it('forwards the search query as q to listGuests and supports loading the next cursor via Show more', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ hosts: true });
    const queries: Array<{ q?: string; cursor?: string }> = [];
    const origCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === 'hosts.listGuests') {
        const qObj = (input as { query?: { q?: string; cursor?: string } })?.query ?? {};
        queries.push({ q: qObj.q, cursor: qObj.cursor });
        if (qObj.q) {
          const body: HostGuestPage = {
            guests: [makeGuest('ct:555', 'far-away-match')],
            total: 1,
            counts: { all: 1, running: 1, stopped: 0, unhealthy: 0 },
            tags: {},
            nextCursor: null,
          };
          return { status: 200, body, requestId: 'req_q' };
        }
        if (qObj.cursor === 'cur_next') {
          const body: HostGuestPage = {
            guests: [makeGuest('ct:202', 'second-page-guest')],
            total: 2,
            counts: { all: 2, running: 2, stopped: 0, unhealthy: 0 },
            tags: {},
            nextCursor: null,
          };
          return { status: 200, body, requestId: 'req_p2' };
        }
        const body: HostGuestPage = {
          guests: [makeGuest('ct:201', 'first-page-guest')],
          total: 2,
          counts: { all: 2, running: 2, stopped: 0, unhealthy: 0 },
          tags: {},
          nextCursor: 'cur_next',
        };
        return { status: 200, body, requestId: 'req_p1' };
      }
      return origCall(ep, input, options);
    });

    render(
      <Providers services={services}>
        <RunsOnDialog burrow="burrow-hq" page={stubPage} onClose={() => {}} />
      </Providers>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: /^first-page-guest/ })).toBeTruthy();

    // Clicking Show more loads the next cursor page.
    await user.click(within(dialog).getByRole('button', { name: 'Show more' }));
    expect(await within(dialog).findByRole('button', { name: /^second-page-guest/ })).toBeTruthy();
    expect(queries.some((x) => x.cursor === 'cur_next')).toBe(true);

    // Typing a query sends q to listGuests and shows the server-matched guest.
    await user.type(within(dialog).getByRole('searchbox'), 'far-away');
    await waitFor(() => expect(queries.some((x) => x.q === 'far-away')).toBe(true));
    expect(await within(dialog).findByRole('button', { name: /^far-away-match/ })).toBeTruthy();
  });
});
