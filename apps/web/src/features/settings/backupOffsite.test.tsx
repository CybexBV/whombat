/**
 * Settings → This Whombat → Backups, the copy away from home (Whombat offsite-copy.md), in the fixture world: without
 * one an open slot offers it, set up through the form (a refused key says which step failed, in the person's words);
 * with one its card says where and when, the summary counts two places, and a copy that keeps failing says why.
 * Whombat Link (Link Backup; Whombat link-per-account.md) is a choice in the slot, turned on with the terms ticked, its
 * space shown, and a copy whose Link Backup ended says until when it is kept. Words come from the shared text, so
 * rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { backupCardsText, offsiteLinkDialogText, offsiteText } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const C = backupCardsText('en');
const W = offsiteText();

const PATH = '/settings?tab=appliance&section=backups';
/** The Away from home card, or the open slot where it goes: both go by their kicker. */
const away = () => screen.findByRole('article', { name: C.kicker.away }, { timeout: 5000 });
/** The Away from home card once the copy is there (the slot gives way to it). */
const awayCard = () =>
  waitFor(
    () => {
      const card = document.querySelector<HTMLElement>('article[data-backup-offsite-state]');
      if (!card) throw new Error('no copy yet');
      return card;
    },
    { timeout: 5000 },
  );
/** The card's ⋯ menu, opened. */
const menu = async (user: ReturnType<typeof userEvent.setup>, card: HTMLElement) => {
  await user.click(within(card).getByRole('button', { name: C.away.more }));
  return within(card).getByRole('menu');
};

describe('A copy away from home', () => {
  it('is offered while there is none, and set up through the form', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices());
    const slot = await away();
    await user.click(within(slot).getByRole('button', { name: C.offer.setUp }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: W.form.providers.hetzner }));
    await user.type(within(dialog).getByLabelText(W.form.endpoint), 'fsn1.your-objectstorage.com');
    await user.type(within(dialog).getByLabelText(W.form.bucket), 'wrong-key-bucket');
    await user.type(within(dialog).getByLabelText(W.form.keyId), 'KEYID');
    await user.type(within(dialog).getByLabelText(W.form.secret), 'not-shown');
    await user.click(within(dialog).getByRole('button', { name: W.form.save }));
    // The key was refused: the form says which step, and stays open.
    expect((await within(dialog).findByRole('alert')).textContent).toBe(W.steps.keys);
    const bucket = within(dialog).getByLabelText(W.form.bucket);
    await user.clear(bucket);
    await user.type(bucket, 'blackbox-copy');
    await user.click(within(dialog).getByRole('button', { name: W.form.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 });
    const card = await awayCard();
    expect(within(card).getAllByText(/Hetzner/).length).toBeGreaterThan(0);
    expect(within(await menu(user, card)).getByRole('menuitem', { name: W.remove })).toBeTruthy();
  });

  it('is the second place: its card says when it copied, and the summary counts two', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'ok' } }));
    expect(await screen.findByRole('region', { name: C.summary.twoPlaces }, { timeout: 5000 })).toBeTruthy();
    const card = await awayCard();
    expect(card.getAttribute('data-backup-offsite-state')).toBe('ok');
    expect(within(card).getByText('Backblaze B2')).toBeTruthy();
    expect(within(card).getByRole('button', { name: W.copyNow })).toBeTruthy();
  });

  it('says why a copy keeps failing and when Whombat tries again', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'failing' } }));
    const card = await awayCard();
    const problem = await within(card).findByRole('alert');
    expect(problem.textContent).toContain(W.steps.keys);
    expect(card.getAttribute('data-backup-offsite-state')).toBe('failing');
    // The summary says the copy needs the person, not that all is well.
    expect(await screen.findByRole('region', { name: C.summary.awayNeedsYou })).toBeTruthy();
  });
});

describe('Whombat Link as the place', () => {
  const D = offsiteLinkDialogText();

  it('is a choice turned on with the terms ticked', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices({ backupFake: { offsite: null, linkChoice: true } }));
    const slot = await away();
    const row = await waitFor(() => {
      const found = slot.querySelector<HTMLElement>('[data-backup-offsite-link]');
      if (!found) throw new Error('no choice yet');
      return found;
    });
    expect(row.textContent).toContain(W.link.name);
    await user.click(within(row).getByRole('button', { name: W.link.turnOn }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: D.confirm });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 });
    const card = await awayCard();
    // The choice is gone once the copy is at Link, and the account's space is shown.
    expect(card.querySelector('[data-backup-offsite-link]')).toBeNull();
    expect(within(card).getByText(/12\.3\sGB/)).toBeTruthy();
  });

  it('isn’t offered when Whombat Link doesn’t offer it', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: null } }));
    const slot = await away();
    await within(slot).findByRole('button', { name: C.offer.setUp });
    expect(slot.querySelector('[data-backup-offsite-link]')).toBeNull();
  });

  it('says until when a copy whose Link Backup ended is kept, and copies nothing new', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'linkReadOnly', linkChoice: true } }));
    const card = await awayCard();
    const kept = await waitFor(() => {
      const found = card.querySelector('[data-backup-offsite-kept]');
      if (!found) throw new Error('no kept line yet');
      return found;
    });
    expect(kept.textContent?.length).toBeGreaterThan(0);
    // Nothing to copy now: turning it on again carries on with the same copies.
    expect(within(card).queryByRole('button', { name: W.copyNow })).toBeNull();
    expect(within(card).getByRole('button', { name: W.link.turnOn })).toBeTruthy();
    // Link Backup is off already: nothing to turn off for the account, only this Whombat stops using it.
    const items = await menu(user, card);
    expect(within(items).queryByRole('menuitem', { name: W.link.turnOff })).toBeNull();
    expect(within(items).getByRole('menuitem', { name: W.link.stopHere })).toBeTruthy();
  });

  it('offers no Turn on for a read-only copy while Link itself is off, and stops using it here only', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'linkReadOnly', linkChoice: false } }));
    const card = await awayCard();
    await waitFor(() => expect(card.querySelector('[data-backup-offsite-kept]')).not.toBeNull());
    expect(within(card).queryByRole('button', { name: W.link.turnOn })).toBeNull();
    expect(within(card).queryByRole('button', { name: W.copyNow })).toBeNull();
    await user.click(within(await menu(user, card)).getByRole('menuitem', { name: W.link.stopHere }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: W.link.stopTitle })).toBeTruthy();
    expect(within(dialog).queryByText(W.link.offTitle)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: W.link.stopConfirm }));
    await within(await away()).findByRole('button', { name: C.offer.setUp }, { timeout: 5000 });
  });
});
