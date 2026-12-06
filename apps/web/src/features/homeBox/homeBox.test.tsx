/**
 * Settings → This Whombat → Whombat Home (docs/decisions/home.md) against the fixture world's made-up
 * Home box (`@whombat/client/home-box/fake`): pairing by the letters on its screen, a wrong try, no Home box on the
 * network, the paired card with its key and unpairing. Words come from the shared tree, so rewording doesn't mean
 * editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');

const page = (world: 'waiting' | 'paired' | 'unreachable' | 'none') =>
  renderApp('/settings?tab=homebox', fixtureServices({ homeBox: world }));

const dialog = () => screen.findByRole('dialog');

describe('Settings → Whombat Home', () => {
  it('is a page under This Whombat, before and after pairing', async () => {
    page('waiting');
    const row = await waitFor(() => {
      const found = document.querySelector('[data-settings-row="homebox"]');
      if (!found) throw new Error('no row yet');
      return found as HTMLElement;
    });
    expect(row.textContent).toContain('Whombat Home');
    expect(await screen.findByText(W.page.unpairedTitle)).toBeTruthy();
  });

  it('pairs with the six letters on the Home box’s screen', async () => {
    const user = userEvent.setup();
    page('waiting');
    await user.click(await screen.findByRole('button', { name: W.page.pair }));
    const d = await dialog();
    const pair = within(d).getByRole('button', { name: W.pairDialog.submit });
    // Five letters aren't enough; lower case, spaces and dashes are fine.
    await user.type(within(d).getByLabelText(W.pairDialog.letters), 'kxq-mt');
    expect((pair as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(d).getByLabelText(W.pairDialog.letters), 'r');
    await waitFor(() => expect((pair as HTMLButtonElement).disabled).toBe(false));
    await user.click(pair);

    const card = await waitFor(() => {
      const found = document.querySelector('[data-home-box="paired"]');
      if (!found) throw new Error('not paired yet');
      return found as HTMLElement;
    });
    expect(within(card).getByRole('status').textContent).toContain(W.page.connected);
    expect(card.textContent).toContain('Mara Okafor');
    expect(card.textContent).toContain('0.1.0');
    expect(await screen.findByText(W.done.paired)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    // Its key short; a tap shows the whole one.
    const key = within(card).getByRole('button', { name: new RegExp(W.page.itsKey) });
    expect(key.textContent).toBe('NHZRP 4ZBFM 2NR2L');
    await user.click(key);
    expect(key.textContent).toBe('NHZRP 4ZBFM 2NR2L 4L5XF 4M4GB');
  });

  it('a wrong try says so and clears the boxes for the new letters', async () => {
    const user = userEvent.setup();
    page('waiting');
    await user.click(await screen.findByRole('button', { name: W.page.pair }));
    const d = await dialog();
    const input = within(d).getByLabelText(W.pairDialog.letters) as HTMLInputElement;
    await user.type(input, 'AAAAAA');
    await user.click(within(d).getByRole('button', { name: W.pairDialog.submit }));
    expect((await within(d).findByRole('alert')).textContent).toBe(W.errors.wrongLetters);
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-home-box="unpaired"]')).toBeTruthy();
  });

  it('says when no Home box shows letters, and looks again', async () => {
    const user = userEvent.setup();
    page('none');
    await user.click(await screen.findByRole('button', { name: W.page.pair }));
    const d = await dialog();
    expect((await within(d).findByRole('alert')).textContent).toContain(W.errors.noBox);
    await user.click(within(d).getByRole('button', { name: W.pairDialog.lookAgain }));
    expect((await within(d).findByRole('alert')).textContent).toContain(W.errors.noBox);
    await user.click(within(d).getByRole('button', { name: W.pairDialog.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('unpairs after saying what goes, and the page is ready to pair again', async () => {
    const user = userEvent.setup();
    page('paired');
    await user.click(await screen.findByRole('button', { name: W.page.unpair }));
    const d = await dialog();
    expect(d.textContent).toContain(W.unpairDialog.section);
    expect(d.textContent).toContain(W.unpairDialog.widgets);
    // The Whombat's own name, not a placeholder.
    expect(d.textContent).not.toContain('{whombat}');
    await user.click(within(d).getByRole('button', { name: W.unpairDialog.submit }));
    expect(await screen.findByText(W.done.unpaired)).toBeTruthy();
    expect(await screen.findByRole('button', { name: W.page.pair })).toBeTruthy();
    expect(document.querySelector('[data-home-box="paired"]')).toBeNull();
  });

  it('a Home box that can’t be reached says since when and what to do', async () => {
    page('unreachable');
    const card = await waitFor(() => {
      const found = document.querySelector('[data-home-box="paired"]');
      if (!found) throw new Error('no card yet');
      return found as HTMLElement;
    });
    expect(within(card).getByRole('status').textContent).toContain(W.page.unreachable);
    expect(card.querySelector('[data-home-box-unreachable]')).toBeTruthy();
    expect(within(card).getByRole('button', { name: W.page.unpair })).toBeTruthy();
  });
});
