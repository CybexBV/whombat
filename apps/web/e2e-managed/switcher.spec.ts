/**
 * The burrow name opens the organization's other Whombats (whombat-switcher.md AP-3080…AP-3083): with one Whombat it
 * is the name alone; with two, its menu lists both, the open one ticked, and choosing the other opens it in place.
 */
import { expect, type Page, test } from '@playwright/test';
import { pushFromCode } from '@whombat/client/managed/boot';
import { notificationClick } from './notification';
import { agreeToTerms, type Console, claimFresh, consoles, fake, fresh, signIn, skipToApp } from './support';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');

/** The spare box, found on this network by the claim; ends in its app. */
async function claimSpare(page: Page) {
  await fake(page, 'nearby', ['spare']);
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  const screen = (await consoles(page)).spare as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  // No kit step (BX-01): straight into the Whombat.
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
}

test('the burrow name switches between the organization’s Whombats', async ({ page }) => {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = await claimFresh(page);
  // One Whombat: the name, no menu.
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible({ timeout: 20_000 });
  await expect(switcher(page)).toHaveCount(0);

  await claimSpare(page);
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;
  await expect(switcher(page)).toBeVisible({ timeout: 20_000 });
  await switcher(page).click();
  await expect(switcher(page)).toHaveAttribute('aria-expanded', 'true');
  const here = page.locator(`[data-whombat="${spare}"]`);
  const other = page.locator(`[data-whombat="${hq.device}"]`);
  await expect(here).toHaveAttribute('aria-current', 'true');
  await expect(here).toContainText('This Whombat');
  await expect(other).toContainText('Burrow HQ');
  await expect(page.getByRole('button', { name: 'All Whombats' })).toBeVisible();

  // Esc closes it; choosing the other Whombat opens it in place.
  await page.keyboard.press('Escape');
  await expect(switcher(page)).toHaveAttribute('aria-expanded', 'false');
  await switcher(page).click();
  await other.click();
  await expect(page).not.toHaveURL(/\/(appliances|whombats)/);
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${hq.device}"]`)).toHaveAttribute('aria-current', 'true', {
    timeout: 20_000,
  });

  // All Whombats: the list.
  await page.getByRole('button', { name: 'All Whombats' }).click();
  await expect(page.getByRole('heading', { name: 'Your Whombats' })).toBeVisible();
  await expect(page).toHaveURL(/\/whombats$/);

  // You name the spare there (AP-3086); the menu shows that name from then on.
  await page
    .locator(`[data-whombat="${spare}"]`)
    .getByRole('button', { name: /^More for / })
    .click();
  await page.getByRole('button', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: /^Name for / });
  await field.fill('Spare room');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Your Whombats' })).toContainText('Spare room');
  await page.getByRole('button', { name: 'Open Burrow HQ' }).click();
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${spare}"]`)).toContainText('Spare room');
});

test('a live notification for a different Whombat keeps both drafts and the reading position on Back', async ({
  page,
}) => {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = await claimFresh(page);
  const composer = page.getByRole('textbox', { name: 'Comment on PR #482' });
  await page.goto('/pr/482');
  await composer.fill('Draft in the office');
  await claimSpare(page);
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;
  await page.goto('/pr/482');
  await expect(composer).toHaveValue('');
  await composer.fill('Draft in the spare room');
  const list = page.locator('[data-conversation-scroll]');
  await list.evaluate((element) => {
    element.scrollTop = 42;
  });
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(42);
  const endpoint = 'https://push.example.com/test';
  await page.evaluate(
    (address) => localStorage.setItem('whombat:push', JSON.stringify({ address })),
    endpoint,
  );
  const ref = await fake<string>(page, 'pushRef', hq.device, { type: 'pr', number: 482 });
  await notificationClick(page, `/?push=message&ref=${ref}&from=${pushFromCode(endpoint, hq.device)}`);
  await expect(composer).toHaveValue('Draft in the office');
  await expect(page).toHaveURL('/pr/482');
  await page.goBack();
  await expect(composer).toHaveValue('Draft in the spare room');
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(42);
  await expect.poll(() => page.evaluate(() => history.state.whombatSelection?.device)).toBe(spare);

  // The name menu resumes each box's own screen, including after a fresh page load.
  await page.goto('/settings?tab=security');
  await expect(page.getByText('This browser', { exact: false }).first()).toBeVisible();
  await switcher(page).click();
  await page.locator(`[data-whombat="${hq.device}"]`).click();
  await expect(composer).toHaveValue('Draft in the office');
  await switcher(page).click();
  await page.locator(`[data-whombat="${spare}"]`).click();
  await expect(page).toHaveURL('/settings?tab=security');
});
