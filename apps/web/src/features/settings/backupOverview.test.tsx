/**
 * Settings → This Whombat → Backups (app backup-options.md AP-6800…, backup-v2.md AP-6880…), in the fixture world: the
 * summary with whether it can be brought back, the At home card with the settings, Back up now saying “Backed up just
 * now” once it is made, the older backups still on the box with Move and Remove, the list with Show all and one backup's page with
 * what's in it and its check, Details, the options dialog's Save, the same page while the backup service isn't
 * answering, the line about older backups on a place used before, and a box from before showing only what it showed
 * before. Words come from the shared text, so rewording doesn't mean editing these.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { backupCardsText, backupOptionsText, earlierPlacesLine } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const T = backupOptionsText('en');
const C = backupCardsText('en');

const PATH = '/settings?tab=appliance&section=backups';
// No copy away from home in the fixture world: blackbox at home keeps the backups.
const hero = () => screen.findByRole('region', { name: C.summary.atHome });
const home = () => screen.findByRole('article', { name: C.kicker.home });
const list = () => document.querySelector('[data-backup-list]') as HTMLElement;
const rows = () => list().querySelectorAll('[data-backup]').length;

describe('Backups', () => {
  it('answers “am I safe?” on top, the settings on the At home card, the rest behind Details', async () => {
    const user = userEvent.setup({ delay: null });
    renderApp(PATH, fixtureServices());
    const card = await hero();
    expect(card.getAttribute('data-state')).toBe('ok');
    expect(within(card).getByText(/^Checked \w+/)).toBeTruthy();
    // When, how often, how long and the space are the place's own, on its card.
    const place = await home();
    expect(within(place).getByText('blackbox')).toBeTruthy();
    expect(within(place).getByText(T.backedUp('2 hours ago'))).toBeTruthy();
    expect(within(place).getByText(new RegExp(`^${T.chips.frequency['6h']} · .*\\d\\d:00$`))).toBeTruthy();
    expect(within(place).getByText(new RegExp(`^${T.chips.keptYear} · oldest`))).toBeTruthy();
    expect(within(place).getByText(/6\.2\sGB used/)).toBeTruthy();
    expect(within(place).getByText(/1\.9\sTB free/)).toBeTruthy();
    // No copy away from home yet: the open slot offers one.
    expect(await screen.findByRole('article', { name: C.kicker.away })).toBeTruthy();
    // “Can be brought back” is part of being backed up; no passkey ask while a passkey holds the key.
    expect(within(card).getByText(T.wayBack.ready)).toBeTruthy();
    expect(card.querySelector('[data-backup-passkey]')).toBeNull();
    expect(within(card).queryByRole('button', { name: /to fix it$/ })).toBeNull();
    // No line about older backups on another place when there were none.
    expect(list().querySelector('[data-backup-earlier]')).toBeNull();

    // Who clears, the place and checking the newest wait behind Details.
    const details = document.querySelector('[data-backup-details]') as HTMLElement;
    expect(within(details).queryByText(T.details.noDelete, { exact: false })).toBeNull();
    await user.click(within(details).getByRole('button', { name: T.details.show }));
    expect(within(details).getByText(T.details.where('blackbox'))).toBeTruthy();
    expect(within(details).getByText(T.details.clears.place('blackbox'))).toBeTruthy();
    expect(within(details).getByText(`${T.details.noDelete}.`)).toBeTruthy();
    await user.click(within(details).getByRole('button', { name: T.details.checkNewest }));
    expect(await within(details).findByText(T.detail.checkQueued)).toBeTruthy();
  });

  it('says “Backed up just now” once Back up now made the backup', async () => {
    const user = userEvent.setup({ delay: null });
    renderApp(PATH, fixtureServices({ backupFake: { runNowMs: 150 } }));
    const card = await hero();
    await user.click(within(card).getByRole('button', { name: T.backUpNow }));
    expect(await screen.findByRole('region', { name: T.running })).toBeTruthy();
    const done = await screen.findByRole('region', { name: T.justNow });
    expect(done.getAttribute('data-state')).toBe('justNow');
  });

  it('lists the first backups by day, Show all the rest, and opens one with what’s in it', async () => {
    const user = userEvent.setup({ delay: null });
    renderApp(PATH, fixtureServices());
    await hero();
    expect(rows()).toBe(9);
    expect(within(list()).getByText('Before the update to 0.198')).toBeTruthy();
    await user.click(within(list()).getByRole('button', { name: /^Show all \d+$/ }));
    expect(rows()).toBeGreaterThan(9);
    expect(within(list()).getByText('First backup')).toBeTruthy();
    expect(within(list()).getAllByText(`✓ ${T.list.checkedOk}`).length).toBe(1);
    // The one that left an attachment out says so in the list and on its page.
    const gap = within(list()).getByText(T.list.leftOut).closest('[data-backup]') as HTMLElement;
    await user.click(gap);
    const page = await screen.findByRole('dialog');
    expect(page.querySelector('[data-line="files"][data-gap]')).toBeTruthy();
    expect(within(page).getByText(T.detail.lines.filesMissing(1))).toBeTruthy();
    expect(within(page).getByText(T.detail.lines.voices)).toBeTruthy();
    expect(within(page).getByText(T.detail.lines.voicesNote)).toBeTruthy();
    // No servers on this box: no servers' line.
    expect(page.querySelector('[data-line="servers"]')).toBeNull();
    await user.click(within(page).getByRole('button', { name: T.detail.checkNow }));
    expect(await within(page).findByText(T.detail.checkQueued)).toBeTruthy();
    expect(within(page).queryByRole('button', { name: /as files/ })).toBeNull();
  });

  it('removes the older backups on this Whombat after its confirm', async () => {
    const user = userEvent.setup({ delay: null });
    renderApp(PATH, fixtureServices());
    await hero();
    const needs = document.querySelector('[data-needs="local"]') as HTMLElement;
    expect(within(needs).getByText(T.local.title(14))).toBeTruthy();
    expect(within(needs).getByRole('button', { name: T.local.move('blackbox') })).toBeTruthy();
    await user.click(within(needs).getByRole('button', { name: T.local.remove }));
    const confirm = await screen.findByRole('dialog', { name: T.local.removeTitle });
    await user.click(within(confirm).getByRole('button', { name: T.local.removeConfirm }));
    await waitFor(() => expect(document.querySelector('[data-needs="local"]')).toBeNull());
  });

  it('saves the options all at once, and the At home card says them', async () => {
    const user = userEvent.setup({ delay: null });
    renderApp(PATH, fixtureServices());
    const card = await hero();
    await user.click(within(card).getByRole('button', { name: T.options }));
    const dialog = await screen.findByRole('dialog', { name: T.dialog.title });
    expect(within(dialog).getByText(/^Backups are kept up to a year\./)).toBeTruthy();
    // The limit off says the place's real free space.
    expect(within(dialog).getByText(/^Off\. blackbox has 1\.9\sTB free\.$/)).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: T.dialog.frequency.hourly }));
    expect(within(dialog).getByText(T.dialog.frequencyHint.hourly)).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /^Everything for 90 days/ }));
    expect(within(dialog).getByText(/^Backups are kept 90 days\./)).toBeTruthy();
    await user.click(within(dialog).getByRole('switch', { name: T.dialog.limit }));
    expect(within(dialog).getByText(/^Use at most 50\sGB/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: T.dialog.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const place = await home();
    expect(await within(place).findByText(new RegExp(`^${T.chips.frequency.hourly} ·`))).toBeTruthy();
    expect(within(place).getByText(new RegExp(`^${T.chips.kept90}`))).toBeTruthy();
  });

  it('stays on this page while the backup service isn’t answering, says so and offers Ask to fix it', async () => {
    renderApp(PATH, fixtureServices({ backupFake: { serviceDown: true } }));
    await waitFor(() => expect(document.querySelector('[data-backup-hero]')).toBeTruthy());
    const card = document.querySelector('[data-backup-hero]') as HTMLElement;
    expect(card.getAttribute('data-state')).toBe('unknown');
    expect(within(card).getByText(/backup service isn’t answering/)).toBeTruthy();
    expect(within(card).getByRole('button', { name: /to fix it$/ })).toBeTruthy();
    // Nothing it doesn't know: no empty list, no options without the options.
    expect(document.querySelector('[data-backup-list]')).toBeNull();
    expect(within(card).queryByRole('button', { name: T.options })).toBeNull();
  });

  it('says where the older backups are when they were made on another place', async () => {
    const earlierPlaces = [{ placeId: 'connection:con_attic', name: 'Attic' }];
    renderApp(PATH, fixtureServices({ backupFake: { earlierPlaces } }));
    await hero();
    const line = list().querySelector('[data-backup-earlier]');
    expect(line?.textContent).toBe(earlierPlacesLine(earlierPlaces));
  });

  it('shows what it showed before on a box from before', async () => {
    renderApp(PATH, fixtureServices({ backupOptions: false }));
    await screen.findByRole('heading', { name: 'On your network' });
    expect(document.querySelector('[data-backup-hero]')).toBeNull();
    expect(document.querySelector('[data-backup-list]')).toBeNull();
    // Nor a copy away from home.
    expect(screen.queryByRole('article', { name: C.kicker.away })).toBeNull();
  });
});
