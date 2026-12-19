/**
 * Home's controls on the web (docs/design-handoff/home-controls/) against the fixture world's made-up Home box at Home
 * API 1.2: a row's name opens the device while its switch switches, a switch waits for the device before it shows on,
 * the pause shows on every page and greys the controls, and an owner pauses and lets control go on in Settings.
 * Which control a value gets, the words and the pacing are the client's (packages/client/src/homeBox/control.test.ts).
 * From Home API 2.46 a control Home's engine holds sends nothing: Home's review opens, and only Confirm sends.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { homeBoxPath, homeRoomWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const SLOW = { timeout: 3000 };

const row = (device: string) =>
  waitFor(() => {
    const found = document.querySelector(`[data-home-row="${device}"]`);
    if (!found) throw new Error(`no row ${device} yet`);
    return found as HTMLElement;
  });

describe('Home’s controls', () => {
  it('a row’s name opens the device; its switch waits for the light, then shows it on', async () => {
    const user = userEvent.setup();
    const app = renderApp(`${BASE}/rooms/kitchen`, fixtureServices({ homeBoxes: 'owner' }));
    const ceiling = await row('kitchen-ceiling');
    const link = within(ceiling).getByRole('link');
    expect(link.getAttribute('href')).toContain(`${BASE}/devices/kitchen-ceiling`);
    const sw = within(ceiling).getByRole('switch', { name: 'Ceiling' });
    expect(link.contains(sw)).toBe(false);
    expect(within(ceiling).getByRole('slider', { name: /Ceiling/ })).toBeTruthy();
    expect(sw.getAttribute('aria-checked')).toBe('true');

    await user.click(sw);
    // Asked off: drawn off and waiting until the light says so, and the page stays on the room.
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'));
    expect(within(ceiling).getByText(W.control.waiting)).toBeTruthy();
    expect(app.location()).toBe(`${BASE}/rooms/kitchen`);
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull(), SLOW);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(within(ceiling).queryByText(W.control.waiting)).toBeNull();
  });

  it('minus and plus on a device’s page set the set point within its range', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/devices/kitchen-thermostat`, fixtureServices({ homeBoxes: 'owner' }));
    const card = await screen.findByText(W.control.setItHere);
    const section = card.closest('section') as HTMLElement;
    const stepper = within(section).getByRole('group');
    const figure = () => stepper.querySelector('[aria-live]')?.textContent ?? '';
    const before = figure();
    await user.click(within(stepper).getByRole('button', { name: /Raise/ }));
    await waitFor(() => expect(figure()).not.toBe(before));
    // The thermostat reports the new set point after the taps settle.
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-home-control-row="kitchen-thermostat.set-to"]')?.textContent,
        ).not.toContain(W.control.waiting),
      SLOW,
    );
  });

  it('while paused, every Home page says so and greys the controls', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'owner' });
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    await hub.app.session.call('pause.set', { paused: true });
    const app = renderApp(BASE, services);
    const card = await screen.findByText(W.control.pausedTitle);
    expect(card.closest('[data-home-paused]')).toBeTruthy();
    // An owner looks: Settings goes to the Home box's own settings page.
    expect(
      within(card.closest('section') as HTMLElement)
        .getByRole('link', { name: W.control.settings })
        .getAttribute('href'),
    ).toContain(`${BASE}/settings`);

    await app.history.push(`${BASE}/rooms/kitchen`);
    await screen.findByText(W.control.pausedTitle);
    const ceiling = await row('kitchen-ceiling');
    const sw = within(ceiling).getByRole('switch', { name: 'Ceiling' });
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(sw.getAttribute('aria-describedby')).toBeTruthy();
    const was = sw.getAttribute('aria-checked');
    await user.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe(was);
    expect(within(ceiling).queryByText(W.control.waiting)).toBeNull();
  });

  it('shows and announces an unconfirmed favourite without sending it again', async () => {
    const services = fixtureServices({ homeBoxes: 'owner' });
    const { session } = (services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
    await session.call('favourites.set', { items: [{ kind: 'value', value: 'kitchen-ceiling.on' }] });
    let sends = 0;
    const real = session.call.bind(session);
    session.call = (async (call: string, input: Record<string, unknown>) => {
      if (call !== 'control') return real(call as never, input as never);
      sends++;
      throw new HomeBoxV2Error({
        code: 'not_confirmed',
        value: 'kitchen-ceiling.on',
        request: String(input.request),
        sentAt: new Date().toISOString(),
      });
    }) as typeof session.call;
    renderApp(BASE, services);
    const tile = await waitFor(() => {
      const t = document.querySelector<HTMLButtonElement>(
        'button[data-home-favourite="value:kitchen-ceiling.on"]',
      );
      if (!t) throw new Error('No ceiling tile');
      return t;
    }, SLOW);
    await userEvent.setup().click(tile);
    await waitFor(() => expect(tile.textContent).toContain(W.control.notConfirmed));
    expect(tile.getAttribute('aria-label')).toContain(W.control.notConfirmed);
    expect(tile.querySelector('[aria-live="polite"]')?.textContent).toContain(W.control.notConfirmed);
    expect(sends).toBe(1);
  });

  it('a control Home holds opens Home’s review, and only Confirm sends the choice, once (Home API 2.46)', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'owner' });
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    const session = hub.app.session;
    const real = session.call.bind(session);
    const sent: { call: string; input: Record<string, unknown> }[] = [];
    const at = new Date().toISOString();
    session.call = (async (call: string, input: Record<string, unknown>) => {
      if (call === 'control') {
        sent.push({ call, input });
        throw new HomeBoxV2Error({
          code: 'held',
          value: `${input.device}.${input.control}`,
          request: input.request,
          target: 'ht_kitchenceilingaa',
          revision: 3,
          name: 'Ceiling',
          intent: { action: 'power', value: input.value },
          at,
          clock: 'trusted',
          problem: 'confirmation_required',
        } as never);
      }
      if (call === 'targets.review') {
        sent.push({ call, input });
        return {
          status: 'review',
          review: 'rv-ceiling-1',
          request: input,
          expires: new Date(Date.parse(at) + 600_000).toISOString(),
          current: { kind: 'session' },
          proposed: null,
          confirm: true,
        };
      }
      if (call === 'targets.choose') {
        sent.push({ call, input });
        return {
          status: 'accepted',
          request: input.request,
          target: 'ht_kitchenceilingaa',
          revision: 4,
          decision: null,
          hold: null,
        };
      }
      return real(call as never, input as never);
    }) as typeof session.call;
    renderApp(`${BASE}/rooms/kitchen`, services);
    const ceiling = await row('kitchen-ceiling');
    await user.click(within(ceiling).getByRole('switch', { name: 'Ceiling' }));
    const review = await screen.findByRole('dialog', { name: 'Turn off · Ceiling' });
    expect(within(review).getByText(homeRoomWords('en').review.held)).toBeTruthy();
    // A switch keeps the review's power mark.
    const mark = review.querySelector('h2')?.previousElementSibling?.firstElementChild;
    expect(mark?.querySelector('svg')?.classList.contains('lucide-power')).toBe(true);
    expect(sent.map((s) => s.call)).toEqual(['control', 'targets.review']);
    await user.click(within(review).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.map((s) => s.call)).toEqual(['control', 'targets.review', 'targets.choose']);
    expect(sent[2]?.input).toMatchObject({ review: 'rv-ceiling-1', confirmed: true });
  });

  it('an Ask me connector setting shows its exact choice, and only Confirm sends Home’s control once', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ homeBoxes: 'owner' });
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    const session = hub.app.session;
    const real = session.call.bind(session);
    const sent: Record<string, unknown>[] = [];
    const at = new Date().toISOString();
    session.call = (async (call: string, input: Record<string, unknown>) => {
      if (call !== 'control') return real(call as never, input as never);
      sent.push(input);
      if ('connectorReview' in input)
        return {
          request: input.request,
          value: `${input.device}.${input.control}`,
          outcome: 'confirmed',
          reading: null,
          at,
          again: false,
        };
      throw new HomeBoxV2Error({
        code: 'confirm_control',
        value: `${input.device}.${input.control}`,
        request: input.request,
        name: 'Kitchen thermostat',
        setting: 'Set point',
        range: { kind: 'number', min: 0, max: 40, step: 0.01, unit: '°C' },
        set: input.value,
        at,
        expires: new Date(Date.parse(at) + 30_000).toISOString(),
        review: 'bddee5b1-b0f2-4c57-ba74-3bfabc082de7',
        nextRequest: 'thermostat_ok_01',
      } as never);
    }) as typeof session.call;
    renderApp(`${BASE}/devices/kitchen-thermostat`, services);
    const card = await screen.findByText(W.control.setItHere);
    const stepper = within(card.closest('section') as HTMLElement).getByRole('group');
    await user.click(within(stepper).getByRole('button', { name: /Raise/ }));
    const review = await screen.findByRole('dialog', { name: 'Change · Kitchen thermostat' }, SLOW);
    const words = homeRoomWords('en').review;
    const mark = review.querySelector('h2')?.previousElementSibling?.firstElementChild;
    expect(mark?.querySelector('svg')?.classList.contains('lucide-sliders-horizontal')).toBe(true);
    expect(within(review).getByText('Set point')).toBeTruthy();
    const asked = Number(sent[0]?.value);
    expect(within(review).getByText(words.connector.choice).nextElementSibling?.textContent).toBe(
      `${asked.toFixed(1)} °C`,
    );
    expect(within(review).queryByText(words.resumes)).toBeNull();
    // Confirm shows its own word; its name also says the device, the setting and the exact choice it allows.
    const confirm = within(review).getByRole('button', {
      name: `Change · Kitchen thermostat · Set point · ${asked.toFixed(1)} °C`,
    });
    expect(confirm.textContent).toBe('Change');
    expect(sent).toHaveLength(1);
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({
      device: sent[0]?.device,
      control: sent[0]?.control,
      value: sent[0]?.value,
      request: 'thermostat_ok_01',
      connectorReview: 'bddee5b1-b0f2-4c57-ba74-3bfabc082de7',
    });
  });
});
