/**
 * Keep Whombat Link: during the free month (no card yet) Reach's Link row offers it beside Turn off, and while Link
 * ends it is the main button, with Turn on Tailscale the second, and the web's line at the top has both. Both open the
 * account site's page with the subscription. Through the fake world's Link state.
 *
 * `LINK_SHOTS=<dir>` also writes review screenshots, light and dark, 1440×900.
 */
import { expect, type Page, test } from '@playwright/test';
import { claimAndSaveKit, fake, fresh, signIn } from './support';

const SHOTS = process.env.LINK_SHOTS ?? '';
const KEEP = 'https://app.whombat.com/account';

async function setup(page: Page) {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  return claimAndSaveKit(page);
}

/**
 * Both themes of this page, each loaded in its theme from the start, with the Reach section in view; then a phone's
 * width, where the line at the top puts its buttons under its words.
 */
async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const [size, viewport] of [
    ['desktop', { width: 1440, height: 900 }],
    ['phone', { width: 390, height: 844 }],
  ] as const)
    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.reload();
      await expect(page.locator('[data-row="link"]')).toBeVisible({ timeout: 20_000 });
      if (size === 'desktop') await page.locator('#reach').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/${name}-${size}-${theme}.png`, animations: 'disabled' });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('the free month offers keeping Link beside Turn off', async ({ page }) => {
  const c = await setup(page);
  const trialEndsAt = new Date(Date.now() + 20 * 86_400_000).toISOString();
  await fake(page, 'linkState', 'on', { trialEndsAt, email: 'mara@example.com' }, c.device);
  await page.goto('/settings?tab=network#reach');
  const row = page.locator('[data-row="link"]');
  await expect(row).toHaveAttribute('data-link-state', 'on', { timeout: 20_000 });
  await expect(row.getByText(/^Free month until/)).toBeVisible();
  await expect(row.getByRole('link', { name: 'Keep Whombat Link' })).toHaveAttribute('href', KEEP);
  await expect(row.getByRole('button', { name: 'Turn off' })).toBeVisible();
  await shoot(page, 'reach-trial');
});

test('while Link ends, keeping it is the main button and Tailscale the second', async ({ page }) => {
  const c = await setup(page);
  await fake(page, 'linkState', 'grace', {}, c.device);
  await page.goto('/settings?tab=network#reach');
  const row = page.locator('[data-row="link"]');
  await expect(row).toHaveAttribute('data-link-state', 'grace', { timeout: 20_000 });
  await expect(row.getByRole('link', { name: 'Keep Whombat Link' })).toHaveAttribute('href', KEEP);
  // The line at the top says the same, with Tailscale as the way in if the person would rather not.
  const strip = page.getByTestId('link-strip');
  await expect(strip.getByRole('link', { name: 'Keep Whombat Link' })).toHaveAttribute('href', KEEP);
  await expect(strip.getByRole('button', { name: 'Turn on Tailscale' })).toBeVisible();
  await shoot(page, 'reach-grace');
});
