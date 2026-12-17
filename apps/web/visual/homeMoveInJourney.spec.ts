/** A current box, from the combined read to the familiar start, and back from the dependency list to Take over. */
import { expect, openApp, test } from './support/harness';

const MOVE = '/homebox/12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL/migrate';

test('a different source needs its own preview before Bring in', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'bring_in');
  });
  await openApp(page, { path: MOVE, theme: 'light' });
  const next = page.locator('[data-home-migrate-continue]').filter({ visible: true });
  await expect(next).toBeEnabled();
  await page.locator('label:has([data-home-move-in-source="both"])').click();
  await expect(next).toBeDisabled();
  await page.locator('[data-home-move-in-read]').click();
  await expect(page.locator('[data-home-move-in-from-files]')).toBeVisible();
  await next.click();
  await expect(page.locator('[data-home-move-in-copies]')).toBeVisible();
  await next.click();
  await expect(page.locator('[data-home-move-in-open]')).toBeVisible();
  await page.locator('[data-home-move-in-compat-on]').click();
  await page.locator('[data-home-move-in-compat-yes]').click();
  await expect(page.locator('[data-home-move-in-compat="on"]')).toBeVisible();
});

test('Take over from a readiness blocker opens the staged handover without switching anything', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'choose');
  });
  await openApp(page, { path: MOVE, theme: 'dark' });
  await page.locator('[data-home-move-in-entry-open]').click();
  await page.locator('[data-home-move-in-blocker="routines_in_home_assistant"] button').click();
  await expect(page.locator('[data-home-migrate-screen="take_over"]')).toBeVisible();
});

test('a readiness link during Rooms opens the handover plan directly', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'rooms');
  });
  await openApp(page, { path: `${MOVE}?status=true`, theme: 'light' });
  await page.locator('[data-home-move-in-blocker="routines_in_home_assistant"] button').click();
  await expect(page.locator('[data-home-migrate-screen="take_over"]')).toBeVisible();
  await page.goBack();
  await page.locator('[data-home-move-in-back]').click();
  await expect(page.locator('[data-home-migrate-step="rooms"]')).toBeVisible();
  await expect(page.locator('[data-home-move-in-entry-starts]')).toBeVisible();
  await page.locator('[data-home-move-in-entry-open]').click();
  await expect(page.locator('[data-home-move-in-summary]')).toBeVisible();
});
