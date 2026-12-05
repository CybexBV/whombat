/**
 * Several Whombats in one app (unified-app.md): All Whombats is the same app with the Chat and Inbox of every Whombat,
 * each row naming its Whombat; the name at the top of the sidebar switches between All Whombats and each Whombat, and
 * beside one Whombat's name a red count says what waits in the others.
 */
import { expect, type Page, test } from '@playwright/test';
import { agreeToTerms, type Console, claimFresh, consoles, fake, fresh, signIn, skipToApp } from './support';

/** Where the review screenshots go (`MANAGED_SHOTS_DIR`, default the repository's `tmp/shots`). */
const SHOTS = process.env.MANAGED_SHOTS_DIR ?? '../../tmp/shots';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');

/** The spare box, found on this network from the list's Claim; ends in its app. */
async function claimSpare(page: Page) {
  await fake(page, 'nearby', ['spare']);
  await page.goto('/appliances');
  await page.getByRole('button', { name: 'Claim a Whombat' }).click();
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  const screen = (await consoles(page)).spare as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
}

test('All Whombats: one Chat and one Inbox of every Whombat, and the name switches', async ({ page }) => {
  test.setTimeout(120_000);
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = await claimFresh(page);
  await claimSpare(page);
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;

  // All Whombats: the same sidebar and Chat list, every Whombat's threads in it.
  await page.goto('/all');
  const sidebar = page.locator('[data-all-whombats-sidebar]');
  await expect(sidebar).toBeVisible({ timeout: 30_000 });
  await expect(switcher(page)).toContainText('All Whombats');
  await expect(sidebar.locator(`[data-whombat-row="${hq.device}"]`)).toBeVisible();
  await expect(sidebar.locator(`[data-whombat-row="${spare}"]`)).toBeVisible();
  const rows = page.locator('[data-screen="chat"] [data-inbox-row]');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  // Each row says its Whombat.
  await expect(page.locator('[data-screen="chat"] [data-whombat-tag]').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/all-whombats-chat.png` });

  // A row opens its thread beside the list, on its Whombat.
  await rows.first().click();
  await expect(page.getByRole('complementary', { name: 'Thread' })).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole('complementary', { name: 'Thread' }).locator('[data-whombat-tag]'),
  ).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/all-whombats-thread.png` });

  // A new chat asks who answers.
  await page.locator('[data-new-chat-button]').click();
  await expect(page.locator('[data-who-answers]')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-who-answers]').click();
  await page.screenshot({ path: `${SHOTS}/all-whombats-new-chat.png` });
  await page.keyboard.press('Escape');

  // The Inbox of both.
  await sidebar.locator('[data-nav="needsYou"]').click();
  await expect(page).toHaveURL(/\/all\/inbox$/);
  await expect(page.locator('[data-screen="inbox"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/all-whombats-inbox.png` });

  // The name's menu: All Whombats first and ticked, then each Whombat.
  await switcher(page).click();
  await expect(page.locator('[data-whombat="all"]')).toHaveAttribute('aria-current', 'true');
  await page.screenshot({ path: `${SHOTS}/all-whombats-menu.png` });

  // Choosing one opens it: its own app, its name at the top.
  await page.locator(`[data-whombat="${hq.device}"]`).click();
  await expect(page.locator('[data-all-whombats-sidebar]')).toHaveCount(0, { timeout: 20_000 });
  await expect(switcher(page)).toBeVisible({ timeout: 20_000 });
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${hq.device}"]`)).toHaveAttribute('aria-current', 'true');
  await page.screenshot({ path: `${SHOTS}/all-whombats-box-menu.png` });

  // And back to All Whombats from there.
  await page.locator('[data-whombat="all"]').click();
  await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/all$/);

  // The same in the dark.
  await page.emulateMedia({ colorScheme: 'dark' });
  await rows.first().click();
  await expect(page.getByRole('complementary', { name: 'Thread' })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: `${SHOTS}/all-whombats-thread-dark.png` });
});
