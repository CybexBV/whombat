/**
 * “Look around without a Whombat” (docs/app/decisions/look-around.md): the sign-in page opens the demo world, every
 * screen says it is a demo, and Leave the demo goes back.
 */
import { expect, test } from '@playwright/test';
import { fake, fresh } from './support';

test('the sign-in page opens the demo world, which says so and goes back', async ({ page }) => {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
  await page.getByRole('button', { name: 'Look around without a Whombat' }).click();
  const notice = page.getByTestId('demo-notice');
  await expect(notice).toContainText('This is a demo Whombat.', { timeout: 20_000 });
  // The address bar stays: a reload is the sign-in page again.
  await expect(page).toHaveURL(/\/$/);
  await notice.getByRole('button', { name: 'Leave the demo' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
});
