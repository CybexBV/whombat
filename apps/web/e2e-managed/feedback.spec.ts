/**
 * Website feedback on a managed Whombat (AP-105, Whombat FD-25 … FD-37) on the fake world: with the drop, the
 * integration shows the snippets from the embed origin with the site key and the delivery through Whombat's cloud,
 * and you switch intake on; without it (the cloud connection can't carry the drop), AP-102's notice and a
 * switch that can't be turned on. `FEEDBACK_SHOTS_DIR=<dir>` also writes screenshots for review, light and dark at
 * 1440×900.
 */
import { expect, type Page, test } from '@playwright/test';
import { claimAndSaveKit, fake, fresh, signIn } from './support';

const SHOTS = process.env.FEEDBACK_SHOTS_DIR ?? '';

/** Review screenshots in both themes, only when asked for: the checks don't depend on the theme. */
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    // The theme's colours ease in: the still is taken once they are there.
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/managed-${name}-${theme}.png` });
  }
}

async function openIntegration(page: Page) {
  await page.goto('/burrow-hq/settings?tab=connections&connection=feedback');
  await page.getByRole('link', { name: 'Open Billing portal' }).click();
  // The integration's own page (AP-400), no longer a modal.
  const view = page.locator('[data-screen="feedback-integration"]');
  await expect(view.getByText('HEALTH', { exact: true })).toBeVisible();
  return view;
}

test('feedback integration on a managed Whombat', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const { device } = await claimAndSaveKit(page);

  const view = await openIntegration(page);
  const basic = view.locator('pre').first();
  await expect(basic).toContainText('src="https://embed.whombat.com/embed/v1/widget.js"');
  await expect(basic).toContainText(/data-key="fbk_[A-Za-z0-9_-]{22}"/);
  await expect(view.getByText('Delivery', { exact: true })).toBeVisible();
  await expect(view.getByText('Widget address')).toBeVisible();
  await expect(view.locator('[data-feedback-managed]')).toHaveCount(0);
  await shot(page, 'integration');
  if (SHOTS) {
    await view.getByText('INSTALL', { exact: true }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, 'integration-install');
  }

  // You switch intake off and on again.
  const intake = view.getByRole('switch', { name: 'Accept reports' });
  await intake.click();
  await expect(page.getByText('Billing portal stopped accepting reports.')).toBeVisible();
  await intake.click();
  await expect(page.getByText('Billing portal accepts reports again.')).toBeVisible();

  // Without the drop: the notice, no snippets, and intake can't be switched on.
  await fake(page, 'feedbackDrop', device, 'unsupported');
  await page.reload();
  const unsupported = await openIntegration(page);
  await expect(unsupported.locator('[data-feedback-managed]')).toBeVisible();
  await expect(unsupported.locator('pre')).toHaveCount(0);
  await expect(unsupported.getByText('Feedback needs an update', { exact: false })).toBeVisible();
  await shot(page, 'integration-unsupported');
});
