/** The owner's supplier picker, with only the local fixture Home box answering. */
import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import {
  fillWords,
  homeBoxPath,
  homeEnergyPriceDate,
  homeEnergyPricesWords,
  homeEnergyProviderWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, test } from './support/harness';

test.use({ hasTouch: true });

async function checkLayout(dialog: Locator) {
  const issues = await dialog.evaluate((root) => {
    const found: string[] = [];
    const bounds = root.getBoundingClientRect();
    if (bounds.left < 0 || bounds.right > innerWidth || root.scrollWidth > root.clientWidth + 1)
      found.push('dialog overflow');
    for (const control of root.querySelectorAll('button, input, a')) {
      const target = control.closest('label') ?? control;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.left < bounds.left || rect.right > bounds.right || rect.height < 44 || rect.width < 44)
        found.push(`${target.textContent || control.tagName} ${rect.width}×${rect.height}`);
    }
    return found;
  });
  expect(issues).toEqual([]);
}

for (const theme of THEMES) {
  for (const lang of ['en', 'nl'] as const) {
    for (const width of [1440, 360]) {
      test(`electricity supplier · ${width} · ${lang} · ${theme}`, async ({ page }) => {
        const w = homeEnergyProviderWords(lang);
        const contract = homeEnergyPricesWords(lang).contract;
        await page.addInitScript(() => {
          localStorage.setItem('whombat:fixture-homeboxes', 'owner');
          localStorage.setItem('whombat:fixture-home-household', 'ready');
          localStorage.setItem('whombat:fixture-home-connectors', 'empty');
          localStorage.setItem('whombat:fixture-home-energy', 'none');
        });
        await openApp(page, { path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=${lang}`, width, theme });
        // The visual harness opens in September. Start the fixture Home and the app on the same December day.
        await page.clock.setFixedTime(new Date('2026-12-21T11:00:00Z'));
        await page.reload();
        await page.getByRole('button', { name: homeEnergyWords(lang).settings.open }).click();
        const dialog = page.getByRole('dialog');
        const button = (name: string) => dialog.getByRole('button', { name, exact: true });
        const answer = (question: string, name: string) =>
          dialog
            .getByRole('group', { name: question, exact: true })
            .getByRole('radio', { name, exact: true })
            .check();
        async function capture(state: string) {
          await checkLayout(dialog);
          await dialog.screenshot({
            path: resolve(OUT, 'home-energy-providers', `${state}-${width}-${theme}-${lang}.png`),
          });
        }

        await button(w.choose).click();
        const search = dialog.getByRole('searchbox', { name: w.search });
        await expect(search).toBeFocused();
        await expect(dialog.getByLabel(w.date, { exact: true })).toHaveValue('2026-12-21');
        const zonneplan = dialog.getByRole('button', { name: /Zonneplan/ });
        await expect(zonneplan).toBeVisible();
        await settle(page);
        await capture('suppliers');
        await search.fill('haven');
        await dialog.getByRole('button', { name: /Havenstroom/ }).click();
        await answer(contract.settlement, contract.hour);
        await answer(w.manualExport, w.enterExport);
        await expect(button(w.review)).toBeDisabled();
        await dialog.getByRole('textbox', { name: contract.importMarkupPerKwh }).scrollIntoViewIfNeeded();
        await capture('missing-rates');

        await button(w.change).click();
        await expect(search).toBeFocused();
        await search.fill('zonne');
        await zonneplan.click();
        await answer(contract.settlement, contract.quarter);
        await answer(w.solar, w.yes);
        await answer(w.battery, w.no);
        await dialog.getByRole('textbox', { name: w.history }).fill('125');
        await dialog.getByRole('textbox', { name: w.maxExportKw }).fill('4,5');
        await expect(dialog.getByText(w.sellSun, { exact: false })).toBeVisible();
        await expect(button(w.review)).toBeEnabled();
        const preview = dialog.getByRole('heading', { name: w.example });
        await preview.evaluate((heading) => heading.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await capture('zonneplan-example');

        await button(w.review).click();
        await expect(dialog.getByRole('heading', { name: w.reviewTitle })).toBeFocused();
        await expect(dialog.getByRole('textbox')).toHaveCount(0);
        await capture('review');
        await button(w.confirm).scrollIntoViewIfNeeded();
        await capture('confirmation');
        await button(w.confirm).click();
        await expect(dialog.getByText(w.saved)).toBeVisible();
        await expect(dialog.getByRole('checkbox', { name: contract.downloads })).not.toBeChecked();
        await expect(dialog.getByRole('checkbox', { name: contract.control })).not.toBeChecked();
        const january = button(
          fillWords(w.nextPlan, { supplier: 'Zonneplan', date: homeEnergyPriceDate('2027-01-01', lang) }),
        );
        await january.scrollIntoViewIfNeeded();
        await capture('next-tax');
        await january.click();
        await expect(dialog.getByLabel(w.date, { exact: true })).toHaveValue('2027-01-01');
        await expect(zonneplan).toBeVisible();
        await expect(dialog.getByRole('button', { name: /Havenstroom/ })).toHaveCount(0);
        await expect(button(w.confirm)).toHaveCount(0);
        await checkLayout(dialog);
      });
    }
  }
}
