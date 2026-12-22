/**
 * Home's review on a dashboard away from Home's start (`dashboards/<id>`, Home API 2.46), against the fixture world's
 * made-up Home box in its `another` story: another resident chose the kitchen's Ceiling, so its switch on the Kitchen
 * wall dashboard sends nothing and one review opens there, its title focused. Cancel sends nothing and gives focus back
 * to the switch; the next tap asks again, and Turn off sends the choice once.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxPath, homeDashboardWords, homeRoomWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS, FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type fixtureHomeBoxHub, HOME_HELD_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const w = homeRoomWords('en');
const D = homeDashboardWords('en');
const KITCHEN_WALL = `${homeBoxPath(FAKE_HOME_BOX.key)}/dashboards/${FAKE_DASHBOARD_IDS.kitchenWall}`;
const SLOW = { timeout: 5_000 };
/** The calls that send or review a control; what the page reads is left out. */
const SENDS = new Set(['control', 'targets.review', 'targets.choose']);

beforeEach(() => localStorage.setItem(HOME_HELD_FIXTURE_KEY, 'another'));
afterEach(() => localStorage.removeItem(HOME_HELD_FIXTURE_KEY));

const ceiling = () => screen.getByRole('switch', { name: /^Ceiling/ });

describe('a dashboard away from Home’s start', () => {
  it('shows the linked room’s readings while its page loads and only enables controls while live', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'member' });
    const { app } = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    const call = app.session.call.bind(app.session);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    let history = false;
    app.session.call = (async (name: string, input: Record<string, unknown>) => {
      if (
        name === 'history' &&
        Array.isArray(input.values) &&
        input.values.includes('kitchen-thermostat.temperature')
      )
        history = true;
      if (name === 'dashboard' && input.page === 'kitchen') {
        requests++;
        await pending;
      }
      return call(name as never, input as never);
    }) as typeof app.session.call;
    renderApp(`${homeBoxPath(FAKE_HOME_BOX.key)}/dashboards/${FAKE_DASHBOARD_IDS.family}`, services);

    const link = await waitFor(() => {
      const room = document.querySelector<HTMLElement>('[data-dash-room="kitchen"] a');
      if (!room) throw new Error('No kitchen link yet');
      return room;
    }, SLOW);
    await user.click(link);
    const heading = await screen.findByRole('heading', { level: 1, name: 'Kitchen' }, SLOW);
    const room = heading.closest('[data-dash-page="kitchen"]');
    if (!room) throw new Error('Missing kitchen page');
    const preview = room.querySelector('[data-dash-room-preview]');
    expect(requests).toBe(1);
    expect(history).toBe(false);
    expect(room.querySelector('[aria-busy="true"]')?.textContent).toBe(D.page.loading);
    expect(preview?.textContent).toContain('21.8');
    expect(preview?.textContent).not.toContain('21.2'); // Living room
    expect(preview?.textContent).toContain('—');
    // Hiding a row of what needs a look changes nothing at home; no control of the home is there yet.
    const controls = [...room.querySelectorAll('button, input, [role="slider"], [role="switch"]')];
    expect(controls.filter((el) => !el.closest('[data-dash-notice]'))).toEqual([]);

    release();
    await waitFor(() => expect(ceiling().matches(':enabled')).toBe(true), SLOW);
    expect(document.querySelector('[data-dash-room-preview]')).toBeNull();
    expect(screen.queryByText(D.page.loading)).toBeNull();
    await waitFor(() => expect(history).toBe(true));
    expect(requests).toBe(1);

    act(() => app.setReachable(false));
    await waitFor(() => expect(ceiling().matches(':disabled')).toBe(true));
    const cached = document.querySelector('[data-dash-page="kitchen"]');
    expect(cached?.textContent).toContain('21.8');
    expect(
      cached?.querySelector('[data-dash-scene]:enabled, [role="slider"]:not([aria-disabled="true"])'),
    ).toBeNull();
  });

  it('opens Home’s review of a held control once; Cancel sends nothing, Turn off sends it once', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'member' });
    const session = (services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app.session;
    const real = session.call.bind(session);
    const calls: string[] = [];
    const chosen: Record<string, unknown>[] = [];
    session.call = (async (call: string, input: Record<string, unknown>) => {
      if (SENDS.has(call)) calls.push(call);
      if (call === 'targets.choose') chosen.push(input);
      return real(call as never, input as never);
    }) as typeof session.call;
    renderApp(KITCHEN_WALL, services);
    const title = `${w.act.turnOff} · Ceiling`;

    await user.click(await screen.findByRole('switch', { name: /^Ceiling/ }, SLOW));
    let review = await screen.findByRole('dialog', { name: title }, SLOW);
    expect(document.querySelectorAll('[role="dialog"]'), 'one review').toHaveLength(1);
    expect(within(review).getByText(w.review.held)).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(review).getByRole('heading', { name: title })),
    );
    expect(calls).toEqual(['control', 'targets.review']);
    expect(screen.queryByText(D.page.failedAct), 'no “Couldn’t do that”').toBeNull();

    // Cancel sends nothing: the light stays on and focus is back on its switch.
    await user.click(within(review).getByRole('button', { name: w.act.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(ceiling()));
    expect(ceiling().getAttribute('aria-checked')).toBe('true');
    expect(calls).toEqual(['control', 'targets.review']);

    // The next tap asks again; Turn off sends that choice once and the switch follows the light.
    await user.click(ceiling());
    review = await screen.findByRole('dialog', { name: title }, SLOW);
    expect(document.querySelectorAll('[role="dialog"]'), 'one review').toHaveLength(1);
    await user.click(within(review).getByRole('button', { name: w.act.turnOff }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(ceiling().getAttribute('aria-checked')).toBe('false'), SLOW);
    expect(calls).toEqual(['control', 'targets.review', 'control', 'targets.review', 'targets.choose']);
    expect(chosen[0]).toMatchObject({ confirmed: true });
    expect(screen.queryByText(D.page.failedAct)).toBeNull();
  });
});
