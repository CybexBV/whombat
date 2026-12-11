import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DevicesList, homeBoxWords } from '@whombat/client/home-box';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

describe('HomeDevices cursor paging', () => {
  it('appends pages when clicking Show more and resets paging when the filter changes', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'owner' });
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    const origCall = hub.app.session.call.bind(hub.app.session);
    const calls: Array<Record<string, unknown>> = [];

    vi.spyOn(hub.app.session, 'call').mockImplementation(async (name, input) => {
      if (name === 'devices') {
        const req = (input ?? {}) as Record<string, unknown>;
        calls.push(req);
        const full = (await origCall('devices', {})) as DevicesList;
        const first = full.rows[0];
        const second = full.rows[1] ?? full.rows[0];
        if (!first || !second) return full;
        if (req.differs) {
          return { ...full, rows: [second], next: null };
        }
        if (req.after === 'cur_page_2') {
          return {
            ...full,
            rows: [{ ...second, id: 'dev_page2', name: 'Second Page Sensor' }],
            next: null,
          };
        }
        return {
          ...full,
          rows: [{ ...first, id: 'dev_page1', name: 'First Page Sensor' }],
          next: 'cur_page_2',
        };
      }
      return origCall(name as never, input as never);
    });

    renderApp(`${BASE}/devices`, services);

    expect((await screen.findAllByText('First Page Sensor')).length).toBeGreaterThan(0);
    const showMore = await screen.findByRole('button', { name: 'Show more' });
    await user.click(showMore);

    expect((await screen.findAllByText('Second Page Sensor')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('First Page Sensor').length).toBeGreaterThan(0);
    expect(calls.some((c) => c.after === 'cur_page_2')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    // Changing the filter resets cursor paging (requests without `after`).
    const beforeFilter = calls.length;
    const filters = screen.getByRole('group', { name: W.devices.filters });
    await user.click(within(filters).getByRole('button', { name: new RegExp(W.devices.differs) }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(beforeFilter));
    const latest = calls[calls.length - 1];
    expect(latest?.differs).toBe(true);
    expect(latest?.after).toBeUndefined();
  });
});
