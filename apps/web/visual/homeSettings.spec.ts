import { resolve } from 'node:path';
import { expect, OUT, openApp, settle, test } from './support/harness';
import { expectClean, inspect } from './support/inspect';

const path = '/homebox/12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL/settings';

test('Home settings on the web put household controls before phone preferences', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  for (const theme of ['light', 'dark'] as const) {
    await openApp(page, { path, theme, width: 1440 });
    await expect(page.locator('[data-setting]')).toHaveCount(17, { timeout: 20_000 });
    await settle(page);
    await page.screenshot({ path: resolve(OUT, 'home-settings-energy', `settings-${theme}.png`) });
    await page.locator('[data-setting="android"]').click();
    await expect(page.locator('[data-household-card="app-sensors"]')).toBeVisible();
    await expect(page.locator('[data-home-notify-here]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`android-${theme}.png`) });
    await page.goBack();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-setting="ios"]').click();
    await expect(page.locator('[data-home-notify-here]')).toHaveCount(0);
    await page.locator('summary').first().click();
    await expect(page.locator('details[open] p')).toBeVisible();
    expect(
      await page.locator('[data-home-box-settings]').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`ios-${theme}.png`) });
    await page.locator('[data-settings-back]').click();
    await expect(page.getByRole('searchbox')).toBeVisible();
    await page.locator('[data-setting="energy"]').click();
    await expect(page.locator('[data-home-energy-prices]')).toBeVisible();
  }
});

test('this browser can be sent a test message, which says no more than that it was sent', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  for (const theme of ['light', 'dark'] as const) {
    await openApp(page, { path: `${path}?section=web`, theme, width: 390 });
    const row = page.locator('[data-home-notify-row="test"]');
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole('button').first().click();
    await expect(row.locator('[data-home-notify-test]')).not.toBeEmpty();
    await expect(row).not.toContainText('It arrived');
    expectClean(
      await inspect(page, '[data-home-notify-row="test"]', true),
      `the test of this browser, ${theme}`,
    );
    await settle(page);
    await page.screenshot({ path: resolve(OUT, 'home-settings-energy', `test-this-browser-${theme}.png`) });
  }
});
