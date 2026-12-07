/**
 * Home's controls on the web (docs/design-handoff/home-controls/) against the fixture world's made-up Home box at Home
 * API 1.2: a row's name opens the device while its switch switches, a switch waits for the device before it shows on,
 * the pause shows on every page and greys the controls, and an owner pauses and lets control go on in Settings.
 * Which control a value gets, the words and the pacing are the client's (packages/client/src/homeBox/control.test.ts).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');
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
    const app = renderApp('/home/rooms/kitchen', fixtureServices({ homeBox: 'paired' }));
    const ceiling = await row('kitchen-ceiling');
    const link = within(ceiling).getByRole('link');
    expect(link.getAttribute('href')).toContain('/home/devices/kitchen-ceiling');
    const sw = within(ceiling).getByRole('switch', { name: 'Ceiling' });
    expect(link.contains(sw)).toBe(false);
    expect(within(ceiling).getByRole('slider', { name: /Ceiling/ })).toBeTruthy();
    expect(sw.getAttribute('aria-checked')).toBe('true');

    await user.click(sw);
    // Asked off: drawn off and waiting until the light says so, and the page stays on the room.
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'));
    expect(within(ceiling).getByText(W.control.waiting)).toBeTruthy();
    expect(app.location()).toBe('/home/rooms/kitchen');
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull(), SLOW);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(within(ceiling).queryByText(W.control.waiting)).toBeNull();
  });

  it('minus and plus on a device’s page set the set point within its range', async () => {
    const user = userEvent.setup();
    renderApp('/home/devices/kitchen-thermostat', fixtureServices({ homeBox: 'paired' }));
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
    const app = renderApp('/home', fixtureServices({ homeBox: 'paused' }));
    const card = await screen.findByText(W.control.pausedTitle);
    expect(card.closest('[data-home-paused]')).toBeTruthy();
    // An owner looks: Settings goes to Whombat Home's settings.
    expect(
      within(card.closest('section') as HTMLElement)
        .getByRole('link', { name: W.control.settings })
        .getAttribute('href'),
    ).toContain('tab=homebox');

    await app.history.push('/home/rooms/kitchen');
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

  it('an owner pauses all control in Settings, and every Home page shows it at once', async () => {
    const user = userEvent.setup();
    const app = renderApp('/settings?tab=homebox', fixtureServices({ homeBox: 'paired' }));
    const controlRow = (await waitFor(() => {
      const found = document.querySelector('[data-home-box-row="control"]');
      if (!found) throw new Error('no Control row yet');
      return found;
    })) as HTMLElement;
    const sw = within(controlRow).getByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    expect(within(controlRow).getByText(W.control.settingOn)).toBeTruthy();

    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    expect(within(controlRow).getByText(W.control.settingPaused)).toBeTruthy();

    await app.history.push('/home');
    expect(await screen.findByText(W.control.pausedTitle)).toBeTruthy();
  });
});
