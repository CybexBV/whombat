/**
 * Climate by room (Home API 2.57) and watering by place (2.58) on the web, over the apps' own made-up Home box: the page
 * says plainly that it rehearses and what Home would do; stopping all watering is there in one press for everyone, in
 * every state, even when nothing else could be read or another control hangs; a room is made warmer for a while; a check
 * is started and walked through while Home only watches; a missing release is nobody's to clear and offers no switch; a
 * setup starts from what Home found and is chosen by name; and below those minors nothing of it shows.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  type HomeAppApi,
  type HomeRole,
  homeWorkflowReadyWords,
  homeWorkflowsWords,
  type WorkflowKind,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeWorkflows, type HomeWorkflowsPlace } from './HomeWorkflows';

const W = homeWorkflowsWords('en');
const R = homeWorkflowReadyWords('en');
type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;
type Over = (name: string, input: Record<string, unknown>, ask: Call) => Promise<unknown>;

afterEach(cleanup);

function show(
  kind: WorkflowKind,
  o: {
    role?: HomeRole;
    route?: 'home_network' | 'whombat';
    minor?: number;
    connected?: boolean;
    over?: Over;
  } = {},
) {
  const { role = 'owner', route = 'home_network', minor = 60, connected = true } = o;
  const { session } = createFakeHomeApp({
    as: role,
    minor,
    route: route === 'whombat' ? 'own_link' : route,
  });
  const ask = session.call as unknown as Call;
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const call: Call = async (name, input) => {
    sent.push({ name, input });
    return o.over ? o.over(name, input, ask) : ask(name, input);
  };
  const place: HomeWorkflowsPlace = {
    app: { call: call as HomeAppApi['call'] },
    box: 'hb_fern',
    version: { major: 2, minor },
    role,
    route: connected ? route : null,
    connected,
    session: connected ? `me|${role}|${route}` : null,
    base: '/homebox/fern',
  };
  const client = makeHomeBoxQueryClient();
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <HomeWorkflows
            place={place}
            o={{ locale: 'en', timeZone: 'Europe/Amsterdam' }}
            kind={kind}
            onKind={() => {}}
          />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(<RouterProvider router={router as never} />);
  return { sent, controls: () => sent.filter((s) => s.name === 'workflows.control').map((s) => s.input) };
}

const card = (name: string) => document.querySelector<HTMLElement>(`[data-household-card="${name}"]`);
const stopButton = () => screen.findByRole('button', { name: W.control.action.stopAll });

describe('climate from 2.57', () => {
  it('starts with the rooms, says what Home would do, and makes one warmer for a while', async () => {
    const { controls } = show('climate');
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-climate-room="study"]');
      if (!el) throw new Error('no study');
      return el;
    });
    expect(screen.getByText(R.banner.climate)).toBeTruthy();
    expect(card('climate-rooms')?.textContent).toContain(R.rooms.would.heats);
    expect(card('climate-rooms')?.textContent).not.toContain(R.rooms.does.heats);
    // A room set by its thermostat is changed there.
    const living = document.querySelector<HTMLElement>('[data-climate-room="living"] a');
    expect(living?.getAttribute('href')).toContain('/devices/living-thermostat');
    fireEvent.click(within(row).getByRole('button'));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).toContain(R.rooms.simulatedLine);
    const save = within(sheet).getByRole('button', { name: R.rooms.save });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: R.rooms.warmer }));
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(controls()).toEqual([
      expect.objectContaining({ action: 'climate.target', zone: 'study', minutes: 120 }),
    ]);
  });

  it('walks through a check without ever sending a control', async () => {
    const { sent, controls } = show('climate');
    const item = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-check-item="equipment:heat-pump"]');
      if (!el) throw new Error('no heat pump');
      return el;
    });
    fireEvent.click(item);
    const start = within(item.closest('details') as HTMLElement).getAllByRole('button');
    fireEvent.click(start[1] as HTMLElement);
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).toContain(R.checks.steps.own_protection.high_limit);
    fireEvent.click(within(sheet).getByRole('button', { name: R.checks.yes }));
    const value = await within(sheet).findByLabelText(R.checks.value);
    fireEvent.click(within(sheet).getByRole('button', { name: R.checks.next }));
    expect(within(sheet).getByRole('alert').textContent).toBe(R.checks.valueWrong);
    fireEvent.change(value, { target: { value: '45' } });
    fireEvent.click(within(sheet).getByRole('button', { name: R.checks.next }));
    await within(sheet).findByText(R.checks.steps.own_protection.no_flow);
    fireEvent.click(within(sheet).getByRole('button', { name: R.checks.leave }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.filter((s) => s.name === 'workflows.checks').map((s) => s.input.action)).toContain('leave');
    expect(controls()).toEqual([]);
  });

  it('says a missing release as nobody’s to clear, beside what this home needs, with no switch', async () => {
    show('climate');
    await screen.findByText(R.live.release);
    const live = card('workflows-live') as HTMLElement;
    expect(within(live).queryByRole('button', { name: R.live.goOf.climate })).toBeNull();
    expect(live.textContent).toContain(R.live.inWayLater);
    // It is not listed as something that needs attention either.
    expect(card('workflows-gaps')?.textContent).not.toContain(W.gaps.gap.live_blocked);
  });

  it('starts a setup from what Home found, and lets a valve be chosen by name', async () => {
    const { sent } = show('climate');
    const setup = await waitFor(() => {
      const el = card('workflows-setup');
      if (!el) throw new Error('no setup');
      return el;
    });
    fireEvent.click(within(setup).getByRole('button', { name: W.show }));
    fireEvent.click(await within(setup).findByRole('button', { name: R.setup.found }));
    const add = await within(setup).findByRole('button', {
      name: W.setup.addTo.replace('{section}', R.setup.sections.climate.equipment),
    });
    await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(add);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByLabelText(W.field.id)).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: `${R.pick.choose} · ${W.field.pickOutput}` }));
    fireEvent.click(await within(sheet).findByRole('radio', { name: /^Study loop/ }));
    // The name follows from the choice, and so does how the valve moves.
    expect((within(sheet).getByLabelText(W.field.name) as HTMLInputElement).value).toBe('Study loop');
    expect((within(sheet).getByLabelText(W.field.drive) as HTMLSelectElement).value).toBe('switch');
    fireEvent.click(within(sheet).getByRole('button', { name: W.setup.form.put }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const put = sent.filter((s) => s.name === 'workflows.setup' && s.input.action === 'put').at(-1)?.input;
    expect(put?.put).toMatchObject({
      section: 'equipment',
      item: { id: 'study-loop', name: 'Study loop', deviceId: 'loop-relay', drive: { by: 'switch' } },
    });
  });

  it('shows nothing of it below 2.57', async () => {
    const { sent } = show('climate', { minor: 56 });
    await waitFor(() => expect(card('workflows-zones')).toBeTruthy());
    expect(screen.getByText(W.rehearsal.banner)).toBeTruthy();
    for (const name of ['climate-rooms', 'climate-circuits', 'workflows-checks', 'workflows-live'])
      expect(card(name)).toBeNull();
    expect(sent.some((s) => ['workflows.checks', 'workflows.live'].includes(s.name))).toBe(false);
  });
});

describe('stopping all watering', () => {
  it('is one press for a member through a Whombat', async () => {
    const { controls } = show('water', { role: 'member', route: 'whombat' });
    fireEvent.click(await stopButton());
    await waitFor(() => expect(controls()).toHaveLength(1));
    expect(controls()[0]).toEqual({ action: 'water.stop_all', request: expect.any(String) });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is there when nothing else could be read', async () => {
    const { controls } = show('water', {
      over: async (name, input, ask) => {
        if (name !== 'workflows.control') throw new Error('nothing comes');
        return ask(name, input);
      },
    });
    fireEvent.click(await stopButton());
    await waitFor(() => expect(controls()).toHaveLength(1));
  });

  it('never waits for another control that hangs', async () => {
    const { controls } = show('water', {
      over: (name, input, ask) =>
        name === 'workflows.control' && input.action !== 'water.stop_all'
          ? new Promise(() => {})
          : ask(name, input),
    });
    const beds = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-water-zone="beds"]');
      if (!el || !within(el).queryAllByRole('button').length) throw new Error('no beds');
      return el;
    });
    fireEvent.click(within(beds).getAllByRole('button')[0] as HTMLElement);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: W.control.send }));
    await waitFor(() => expect(controls()).toHaveLength(1));
    const stop = document.querySelector<HTMLButtonElement>('[data-household-card="water-stop"] button');
    expect(stop?.disabled).toBe(false);
    fireEvent.click(stop as HTMLElement);
    await waitFor(() => expect(controls().map((c) => c.action)).toEqual(['water.run', 'water.stop_all']));
  });

  it('says how to close it by hand while the session is away', async () => {
    show('water', { connected: false });
    expect(((await stopButton()) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(R.stop.offline)).toBeTruthy();
  });
});

describe('water from 2.58', () => {
  it('shows each place with how it closes without Home, and when each program is next', async () => {
    show('water');
    await waitFor(() => expect(document.querySelectorAll('[data-water-zone]')).toHaveLength(3));
    const lawn = document.querySelector('[data-water-zone="lawn"]');
    expect(lawn?.textContent).toContain(R.garden.limit.none);
    expect(lawn?.textContent).toMatch(/^Lawn.*Would water now/);
    await waitFor(() => expect(card('water-plan')?.textContent).toContain('Early morning'));
    expect(screen.getByText(R.banner.water)).toBeTruthy();
  });
});
