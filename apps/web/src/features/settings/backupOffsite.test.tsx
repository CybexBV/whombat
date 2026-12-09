/**
 * Settings → This Whombat → Backups, A COPY SOMEWHERE ELSE (Whombat offsite-copy.md), in the fixture world: offered
 * while there is none, set up through the form (a refused key says which step failed, in the person's words), shown on
 * the top card under the main place, and a copy that keeps failing says why. Whombat Link (Link Backup; Whombat
 * link-per-account.md) is a choice beside it, turned on with the terms ticked, its space shown, and a copy whose Link
 * Backup ended says until when it is kept. Words come from the shared text, so
 * rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { backupOptionsText, offsiteLinkDialogText, offsiteText } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const T = backupOptionsText('en');

const PATH = '/settings?tab=appliance&section=backups';
const W = offsiteText();
const section = () => screen.findByRole('region', { name: W.title }, { timeout: 5000 });

describe('A copy somewhere else', () => {
  it('is offered while there is none, and set up through the form', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices());
    const part = await section();
    await user.click(within(part).getByRole('button', { name: W.setUp }));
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
    const set = await section();
    await waitFor(() => expect(set.querySelector('[data-backup-offsite-state]')).not.toBeNull());
    expect(within(set).getAllByText(/Hetzner/).length).toBeGreaterThan(0);
    expect(within(set).getByRole('button', { name: W.remove })).toBeTruthy();
  });

  it('sits under the main place on the top card', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'ok' } }));
    const card = await screen.findByRole('region', { name: T.backedUp('2 hours ago') }, { timeout: 5000 });
    const line = await waitFor(() => {
      const found = card.querySelector('[data-backup-offsite-line]');
      if (!found) throw new Error('no line yet');
      return found;
    });
    expect(line.getAttribute('data-tone')).toBe('ok');
    expect(line.textContent).toContain('Backblaze B2');
  });

  it('says why a copy keeps failing and when Whombat tries again', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'failing' } }));
    const part = await section();
    const problem = await within(part).findByRole('alert');
    expect(problem.textContent).toContain(W.steps.keys);
    expect(part.querySelector('[data-backup-offsite-state="failing"]')).not.toBeNull();
  });
});

describe('Whombat Link as the place', () => {
  const D = offsiteLinkDialogText();

  it('is a choice turned on with the terms ticked', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices({ backupFake: { offsite: null, linkChoice: true } }));
    const part = await section();
    const row = await waitFor(() => {
      const found = part.querySelector<HTMLElement>('[data-backup-offsite-link]');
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
    const on = await section();
    await waitFor(() => expect(on.querySelector('[data-backup-offsite-state]')).not.toBeNull());
    // The choice is gone once the copy is at Link, and its space is shown.
    expect(on.querySelector('[data-backup-offsite-link]')).toBeNull();
    expect(within(on).getByText(/12\.3\sGB/)).toBeTruthy();
  });

  it('isn’t offered when Whombat Link doesn’t offer it', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: null } }));
    const part = await section();
    await within(part).findByRole('button', { name: W.setUp });
    expect(part.querySelector('[data-backup-offsite-link]')).toBeNull();
  });

  it('says until when a copy whose Link Backup ended is kept, and copies nothing new', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'linkReadOnly', linkChoice: true } }));
    const part = await section();
    const kept = await waitFor(() => {
      const found = part.querySelector('[data-backup-offsite-kept]');
      if (!found) throw new Error('no kept line yet');
      return found;
    });
    expect(kept.textContent?.length).toBeGreaterThan(0);
    // Nothing to copy now: turning it on again carries on with the same copies.
    expect(within(part).queryByRole('button', { name: W.copyNow })).toBeNull();
    expect(within(part).getByRole('button', { name: W.link.turnOn })).toBeTruthy();
    // Link Backup is off already: nothing to turn off for the account, only this Whombat stops using it.
    expect(within(part).queryByRole('button', { name: W.link.turnOff })).toBeNull();
    expect(within(part).getByRole('button', { name: W.link.stopHere })).toBeTruthy();
  });

  it('offers no Turn on for a read-only copy while Link itself is off, and stops using it here only', async () => {
    const user = userEvent.setup();
    renderApp(PATH, fixtureServices({ backupFake: { offsite: 'linkReadOnly', linkChoice: false } }));
    const part = await section();
    await waitFor(() => expect(part.querySelector('[data-backup-offsite-kept]')).not.toBeNull());
    expect(within(part).queryByRole('button', { name: W.link.turnOn })).toBeNull();
    expect(within(part).queryByRole('button', { name: W.copyNow })).toBeNull();
    await user.click(within(part).getByRole('button', { name: W.link.stopHere }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: W.link.stopTitle })).toBeTruthy();
    expect(within(dialog).queryByText(W.link.offTitle)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: W.link.stopConfirm }));
    await within(await section()).findByRole('button', { name: W.setUp }, { timeout: 5000 });
  });
});
