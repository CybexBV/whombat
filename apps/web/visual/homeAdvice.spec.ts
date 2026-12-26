/** The owner's private checks on Routines and in Settings, in both languages and both themes. */
import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { homeAdviceWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, test } from './support/harness';

const base = homeBoxPath(FAKE_HOME_BOX.key);

async function capture(panel: Locator, name: string) {
  await settle(panel.page());
  const metrics = await panel.evaluate((root) => {
    const bounds = root.getBoundingClientRect();
    const buttons = [...root.querySelectorAll('button, a')];
    return {
      fits: bounds.left >= 0 && bounds.right <= innerWidth && root.scrollWidth <= root.clientWidth,
      missed: buttons
        .filter(
          (button) =>
            button.getBoundingClientRect().height < (innerWidth < 720 ? 48 : 44) ||
            button.scrollWidth > button.clientWidth,
        )
        .map((button) => ({
          label: button.textContent,
          height: button.getBoundingClientRect().height,
          width: button.clientWidth,
          content: button.scrollWidth,
        })),
    };
  });
  expect(metrics).toEqual({ fits: true, missed: [] });
  await panel.screenshot({ path: resolve(OUT, 'home-advice', `${name}.png`) });
}

for (const theme of THEMES) {
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`review a suggestion and inspect a restore test (${theme} ${width})`, async ({ page }) => {
      const w = homeAdviceWords(lang);
      const s = w.suggestions;
      const frame = { theme, width, height: width < 720 ? 960 : 900 };
      await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
      await openApp(page, { ...frame, path: `${base}/routines?lang=${lang}` });
      const panel = page.locator('[data-home-suggestions]');
      await panel.getByRole('button').click();
      await panel.getByRole('button', { name: s.enable }).click();
      await expect(panel.getByText(s.replay, { exact: false })).toBeVisible();
      await capture(panel, `suggestions-${theme}-${width}`);
      await panel.getByRole('button', { name: new RegExp(s.review) }).click();
      const sheet = page.locator('[data-household-sheet="suggested-routine"]');
      await expect(sheet.locator('[data-home-draft-operations="ready"]')).toBeVisible();
      await expect(sheet.getByRole('button', { name: s.save })).toBeEnabled();
      await capture(sheet, `review-${theme}-${width}`);
      await sheet.getByRole('button', { name: s.save }).click();
      await expect(panel.getByRole('status')).toContainText(s.saved);
      await expect(panel.getByRole('link', { name: s.open })).toHaveAttribute('href', /\/automations\/hr_/);
      await page.goto(`${base}/settings?section=updates&lang=${lang}`);
      const check = page.locator('[data-home-restore-test]');
      await expect(check.getByRole('status')).toContainText(w.backup.state.verified);
      await expect(check.getByText(w.backup.success)).toBeVisible();
      await capture(check, `backup-${theme}-${width}`);
      const beta = page.locator('[data-home-update-test]');
      await expect(beta.getByRole('status')).toContainText(w.rehearsal.changed(2));
      await expect(beta).toContainText(w.rehearsal.heating(2));
      await expect(beta).toContainText(w.rehearsal.incomplete);
      await capture(beta, `beta-${theme}-${width}`);
    });
  }
}
