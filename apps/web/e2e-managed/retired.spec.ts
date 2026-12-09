/**
 * A retired Whombat (AP-693…AP-697): control retires the Whombat this browser opens. Refreshing `/` (or the session
 * ending while it's open) goes to Manage your Whombats with a notice, never “You’re offline” for ever; the list shows it
 * as Retired, to forget, and a new one claimed after it is listed beside it. A Whombat control doesn't list for the
 * organization is retried with its own words; a real network loss still says “You’re offline”.
 */
import { expect, type Page, test } from '@playwright/test';
import { agreeToTerms, type Console, claimFresh, consoles, fake, fresh, signIn, skipToApp } from './support';

const NOTICE = 'Burrow HQ was retired. It can’t be opened any more.';

async function setup(page: Page) {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  return claimFresh(page);
}

/** Its row on Manage your Whombats, while listed as retired. */
const retiredRow = (page: Page, device: string) =>
  page.locator(`[data-whombat="${device}"][data-state="retired"]`);
const notice = (page: Page) => page.getByTestId('home-notice');

/** From the claim found on this network: the letters, the terms, Connect your AI skipped; ends in the app (no kit, BX-01). */
async function claimFound(page: Page, box: 'spare') {
  const screen = (await consoles(page))[box] as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
}

test('refreshing / on a retired Whombat goes to the list with a notice, and it isn’t reopened (AP-694, AP-695)', async ({
  page,
}) => {
  const c = await setup(page);
  await fake(page, 'nearby', []);
  await fake(page, 'retire', c.device);
  await page.goto('/');
  await expect(page).toHaveURL(/\/whombats$/);
  await expect(notice(page)).toHaveText(NOTICE);
  await expect(retiredRow(page, c.device)).toBeVisible();
  await expect(page.getByRole('button', { name: /Open Burrow HQ/ })).toHaveCount(0);
  await expect(page.getByText('You’re offline.', { exact: false })).toHaveCount(0);
  // The last used is cleared: `/` is the home, which doesn't open it again; it still lists it as Retired, without the
  // notice.
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
  await expect(retiredRow(page, c.device)).toBeVisible();
  await expect(page.getByRole('button', { name: /Open Burrow HQ/ })).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  // Forget: gone from this browser's list at once; the organization still has no Whombat in use.
  await page.goto('/whombats');
  await page.getByRole('button', { name: 'Forget Burrow HQ' }).click();
  await expect(retiredRow(page, c.device)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await expect(retiredRow(page, c.device)).toHaveCount(0);
});

test('retired while open: when its connection ends, the list says so', async ({ page }) => {
  const c = await setup(page);
  await fake(page, 'nearby', []);
  await fake(page, 'retire', c.device);
  await fake(page, 'dropConnections', c.device);
  await expect(notice(page)).toHaveText(NOTICE, { timeout: 15_000 });
  await expect(page).toHaveURL(/\/whombats$/);
  await expect(retiredRow(page, c.device)).toBeVisible();
});

test('a link into a retired Whombat goes to the list with the notice', async ({ page }) => {
  const c = await setup(page);
  await fake(page, 'nearby', []);
  await fake(page, 'retire', c.device);
  await page.goto(`/appliances/${c.device}/settings`);
  await expect(notice(page)).toHaveText(NOTICE);
  await expect(page).toHaveURL(/\/whombats$/);
});

test('every Whombat retired: a new one is claimed, then both are listed', async ({ page }) => {
  const c = await setup(page);
  await fake(page, 'retire', c.device);
  await fake(page, 'nearby', ['spare']);
  // The page doesn't look on the network by itself any more: the claim is opened.
  await page.goto('/');
  await expect(retiredRow(page, c.device)).toBeVisible();
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  await claimFound(page, 'spare');
  await page.goto('/whombats');
  await expect(page.getByRole('button', { name: 'Open New Whombat' })).toBeVisible();
  await expect(retiredRow(page, c.device)).toBeVisible();
  // The new one is in use: `/` opens it.
  await page.goto('/');
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  await expect(page).not.toHaveURL(/\/whombats$/);
});

test('a Whombat control doesn’t list for the organization: retried with its own words, never “offline” (AP-693)', async ({
  page,
}) => {
  const c = await setup(page);
  await fake(page, 'release', c.device);
  await fake(page, 'dropConnections', c.device);
  const strip = page
    .getByRole('status')
    .filter({ hasText: 'This Whombat isn’t in your organization right now. Trying again.' });
  await expect(strip).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('You’re offline.', { exact: false })).toHaveCount(0);
  // Back in the organization (a late claim report): it connects again.
  await fake(page, 'release', c.device, false);
  await page.getByRole('button', { name: 'Try now' }).click();
  await expect(strip).toHaveCount(0, { timeout: 15_000 });
});

test('a real network loss still says “You’re offline” and comes back', async ({ page }) => {
  const c = await setup(page);
  await fake(page, 'controlDown', true);
  await fake(page, 'dropConnections', c.device);
  const offline = page
    .getByRole('status')
    .filter({ hasText: 'You’re offline. We’ll reconnect when you’re back.' });
  await expect(offline).toBeVisible({ timeout: 15_000 });
  await fake(page, 'controlDown', false);
  await page.getByRole('button', { name: 'Try now' }).click();
  await expect(offline).toHaveCount(0, { timeout: 15_000 });
  await expect(page).not.toHaveURL(/\/whombats$/);
});
