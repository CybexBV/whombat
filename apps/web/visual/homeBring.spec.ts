/**
 * What the person's own Whombat is connected to, coming along to Home, in fixture mode: before the yes, the results and
 * what is left to do, the notice when Home opens, and a login that is renewed on a connector's page. English and Dutch,
 * light and dark, at three widths. The pictures go to `tmp/visual/home-bring/`.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { bringAlongWords } from '@whombat/client/home-box-app';
import { connector, expectNext, openHome, picture, type View } from './support/connect';
import { expect, OUT, test } from './support/harness';

const VIEWS: readonly View[] = [
  { lang: 'en', theme: 'light', width: 1440 },
  { lang: 'nl', theme: 'dark', width: 1040 },
  { lang: 'nl', theme: 'light', width: 390 },
  { lang: 'en', theme: 'dark', width: 390 },
];

for (const view of VIEWS) {
  const name = `${view.lang}-${view.theme}-${view.width}`;
  const w = bringAlongWords(view.lang);
  const at = (step: string) => resolve(OUT, 'home-bring', `${step}-${name}.png`);
  const ask = async (page: Page, story: string) => {
    await openHome(page, '/assistant', view, { bring: story });
    // A cold development server compiles the page on its first visit.
    await page.locator('[data-home-assistant-whombat] button').first().click({ timeout: 40_000 });
    await page.locator('[data-connect-bring-line="comes"]').first().waitFor();
  };

  test.describe(`What a Whombat brings along (${name})`, () => {
    test('one press brings all of it, and each can go back', async ({ page }) => {
      await ask(page, 'choose');
      await picture(page, at('1-before'), view);
      await page.locator('[data-connect-bring-start]').click();
      await page.locator('[data-connect-bring-assistant="ready"]').waitFor();
      const undo = page.getByRole('button', { name: new RegExp(`^${w.undo.one} · `) });
      await expect(undo).toHaveCount(4);
      await picture(page, at('2-came'), view);
      await undo.first().click();
      await expect(undo).toHaveCount(3);
      await page.getByRole('button', { name: w.close, exact: true }).click();
      await page.locator('[data-connect-bring-chosen]').waitFor();
    });

    test('a passkey that is too new is said once, with the way on', async ({ page }) => {
      await ask(page, 'newpasskey');
      await page.locator('[data-connect-bring-start]').click();
      await page.locator('[data-connect-bring-assistant="ready"]').waitFor();
      await expect(page.getByText(w.step.passkey_new)).toHaveCount(1);
      await picture(page, at('3-too-new'), view);
      await page.locator('[data-connect-brought="unifi_protect"]').getByRole('button').click();
      await expect(page.locator('[data-connector="c-unifi-protect"]')).toBeVisible();
    });

    test('what came by itself and what asks for a yes, when Home opens', async ({ page }) => {
      await openHome(page, '', view, { bring: 'later' });
      const notice = page.locator('[data-connect-bring-later]');
      await expect(notice.locator('[data-connect-came]')).toBeVisible({ timeout: 40_000 });
      await picture(page, at('4-notice'), view, notice);
      await notice.getByRole('button', { name: w.notice.bring, exact: true }).click();
      await expect(notice.locator('[data-connect-went]')).toContainText(w.is.came);
      await picture(page, at('5-went'), view, notice);
    });

    test('a login that stopped working comes from the Whombat', async ({ page }) => {
      await openHome(page, connector('c-unifi-protect'), view, { bring: 'renew' });
      await expectNext(page, 'connected');
      const renew = page.locator('[data-connect-renew]');
      await expect(renew).toBeVisible();
      await picture(page, at('6-renew'), view);
      await renew.getByRole('button').click();
      await expect(page.locator('[data-connect-brought]')).toContainText(w.came.login);
      await picture(page, at('7-renewed'), view);
    });
  });
}
