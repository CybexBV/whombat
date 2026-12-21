/** The household's real Energy route, on the fixture box. No external price requests. */
import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import {
  homeBoxPath,
  homeEnergyPricesWords,
  homeEnergyProviderWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, test } from './support/harness';

test.use({ hasTouch: true });

async function checkLayout(scope: Locator) {
  const issues = await scope.evaluate((root) => {
    const found: string[] = [];
    if (root.scrollWidth > root.clientWidth + 1) found.push('horizontal overflow');
    for (const control of root.querySelectorAll('button, input, select, a')) {
      const target = control.closest('label') ?? control;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.left < -1 || rect.right > window.innerWidth + 1 || rect.height < 44 || rect.width < 44)
        found.push(`${target.textContent || control.tagName} ${rect.width}×${rect.height}`);
    }
    return found;
  });
  expect(issues).toEqual([]);
}

for (const theme of THEMES) {
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`electricity prices and dated settings · ${width} · ${lang} · ${theme}`, async ({ page }) => {
      const w = homeEnergyPricesWords(lang);
      await page.addInitScript(() => {
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-household', 'ready');
        localStorage.setItem('whombat:fixture-home-energy', 'none');
      });
      await openApp(page, { path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=${lang}`, width, theme });
      const prices = page.getByRole('region', { name: w.title });
      const chart = prices.getByRole('slider');
      await expect(chart).toBeVisible();
      await settle(page);
      await expect(page.locator('[data-home-energy-empty]')).toBeVisible();
      await expect(prices.locator('[data-home-price-window]')).toHaveCount(3);
      await checkLayout(prices);
      await chart.press('Home');
      await expect(chart).toHaveValue('0');
      await chart.press('ArrowRight');
      await expect(chart).toHaveValue('1');
      await chart.press('End');
      await expect(chart).toHaveValue('95');
      const box = await chart.boundingBox();
      if (!box) throw new Error('Missing chart');
      await chart.tap({ position: { x: box.width * 0.55, y: box.height / 2 } });
      await expect(chart).toHaveValue(/^5[23]$/);
      await expect(prices).toContainText(w.negativeMarket);
      const filename = `${width}-${theme}-${lang}.png`;
      if (width === 390) {
        // The narrow card is taller than the scrolling area between the two navigation bars.
        await page.screenshot({ path: resolve(OUT, 'home-energy-prices', `chart-${filename}`) });
        await prices.evaluate((card) => card.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await page.screenshot({ path: resolve(OUT, 'home-energy-prices', filename) });
      } else {
        await prices.screenshot({ path: resolve(OUT, 'home-energy-prices', filename) });
      }
      await prices.getByRole('button', { name: w.follow }).click();
      await expect(chart).toHaveValue('45');
      // Tomorrow is unpublished at the harness's 11:22 in Amsterdam.
      await prices.getByText(w.tomorrow, { exact: true }).click();
      await expect(prices).toContainText(w.unpublished);
      await expect(chart).toHaveCount(0);
      await page.clock.setFixedTime(new Date('2026-09-23T12:06:00Z'));
      await prices.getByRole('button', { name: w.refresh }).click();
      await expect(chart).toBeVisible();
      await prices.getByRole('button', { name: homeEnergyWords(lang).settings.open }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: homeEnergyProviderWords(lang).manual }).click();
      await expect(dialog.getByLabel(w.contract.startDate)).toBeFocused();
      await checkLayout(dialog);
      await dialog.screenshot({ path: resolve(OUT, 'home-energy-prices', `settings-${filename}`) });
      await dialog.getByRole('button', { name: w.contract.save }).scrollIntoViewIfNeeded();
      await dialog.screenshot({ path: resolve(OUT, 'home-energy-prices', `export-${filename}`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    });
  }
}
