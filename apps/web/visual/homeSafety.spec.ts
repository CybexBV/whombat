/**
 * The home's safety sensors (Home API 2.59), drawn by the harness (`/visual/homeSafety.html`) in light and dark, English
 * and Dutch, on a phone and a desktop: a warning says where and what to do before anything else, stays when the detector
 * or the session is lost, and a test is no alarm; the quiet card with the detector that needs a look; and the settings.
 * No baselines: these check that everything fits, reads and can be tapped. Every state is saved to
 * `tmp/visual/home-safety/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeSafetyWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { expectClean, inspect } from './support/inspect';

const SHOTS = resolve(OUT, 'home-safety');
mkdirSync(SHOTS, { recursive: true });
const LANGS = ['en', 'nl'] as const;
const WIDTHS = [390, 1440] as const;
const AREA = '[data-home-safety-area]';
const warning = (kind: string) => `[data-home-safety-warning="${kind}"]`;

async function open(page: Page, area: string, theme: Theme, lang: string, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeSafety.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`${AREA} [data-household-card]`).first().waitFor();
  await settle(page);
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });

test.describe.configure({ mode: 'parallel' });

const AREAS = [
  'quiet',
  'smoke',
  'leak',
  'both',
  'offline',
  'member',
  'settings',
  'fresh',
  'fresh-settings',
  'none-settings',
] as const;
for (const theme of THEMES)
  for (const lang of LANGS)
    for (const width of WIDTHS)
      test(`everything fits and reads (${theme}, ${lang}, ${width})`, async ({ page }) => {
        for (const area of AREAS) {
          await open(page, area, theme, lang, width);
          if (area === 'offline')
            await expect(page.locator(warning('smoke'))).toContainText(
              homeSafetyWords(lang).saidAt.slice(0, 20),
            );
          expectClean(await inspect(page, AREA, width < 720), `${area} at ${width}, ${theme}, ${lang}`);
          await shot(page, `${area}-${width}-${theme}-${lang}`);
        }
      });

for (const lang of LANGS)
  test(`a warning says where and what to do first, and “I know” keeps it (${lang})`, async ({ page }) => {
    const w = homeSafetyWords(lang);
    await open(page, 'smoke', 'light', lang, 390);
    const smoke = page.locator(warning('smoke'));
    await expect(smoke).toHaveAttribute('role', 'alert');
    await expect(smoke.locator('h2')).toContainText(w.kinds.smoke);
    await expect(smoke.locator('p').first()).toHaveText(w.act.smoke);
    await smoke.getByRole('button', { name: w.know, exact: true }).click();
    await expect(smoke).toContainText('Femke');
    await expect(smoke.getByRole('button')).toHaveCount(0);
    await open(page, 'leak', 'light', lang, 390);
    await expect(page.locator(warning('water'))).toContainText(w.lostActive);
  });

test('a detector Home can’t name is added by a person, saved and tested', async ({ page }) => {
  const w = homeSafetyWords('en');
  await open(page, 'settings', 'light', 'en', 390);
  await expect(page.locator('[data-household-notice="safety-not-certified"]')).toBeVisible();
  // Others on the network could fake the one Home found; it says so and can still be added.
  await expect(page.locator('[data-home-safety-imitable]')).toHaveText(w.imitable);
  await expect(page.locator('[data-home-safety-routine]')).toContainText('Leak in the bathroom');
  await page.locator('[data-household-row^="safety-found:"]').getByRole('button').click();
  await page
    .locator('[data-household-sheet="safety-kind"]')
    .getByRole('button', { name: w.kinds.heat })
    .click();
  const sheet = page.locator('[data-household-sheet="safety-sensor"]');
  await expect(sheet).toBeVisible();
  await settle(page, 150);
  expectClean(
    await inspect(page, '[data-household-sheet="safety-sensor"]', true),
    'a detector’s own settings',
  );
  await shot(page, 'sensor-390-light-en');
  await sheet.getByRole('button', { name: w.done, exact: true }).click();
  await page.getByRole('button', { name: w.save, exact: true }).click();
  await expect(page.locator('[data-household-notice="safety-setup-saved"]')).toBeVisible();
  await page.getByRole('button', { name: `${w.test.go} · Landing`, exact: true }).click();
  await expect(page.locator('[data-household-notice="safety-testing"]')).toBeVisible();
  await expect(page.locator('[data-household-notice="safety-testing"]')).toHaveText(w.test.ok, {
    timeout: 20_000,
  });
  await expect(page.locator(warning('smoke'))).toHaveAttribute('role', 'status');
  await shot(page, 'testing-390-light-en');
});

for (const lang of LANGS)
  test(`Home’s own choice shows before anyone saved it, and is kept with one button (${lang})`, async ({
    page,
  }) => {
    const w = homeSafetyWords(lang);
    await open(page, 'fresh', 'light', lang, 390);
    await expect(page.locator(AREA)).toContainText(w.unheardLine);
    await expect(page.locator(AREA)).not.toContainText(w.openSetup);
    await open(page, 'fresh-settings', 'light', lang, 390);
    await expect(page.locator('[data-household-notice="safety-setup-defaults"]')).toHaveText(w.defaults);
    await expect(page.getByRole('radio', { name: w.people.admins })).toBeChecked();
    await expect(page.getByRole('button', { name: w.save, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: w.keepDefaults, exact: true }).click();
    await expect(page.locator('[data-household-notice="safety-setup-saved"]')).toBeVisible();
    await expect(page.locator('[data-household-notice="safety-setup-defaults"]')).toHaveCount(0);
    await expect(page.getByRole('radio', { name: w.people.admins })).toBeChecked();
    await expect(page.getByRole('button', { name: w.save, exact: true })).toBeDisabled();
  });

test('large text wraps', async ({ page }) => {
  for (const area of ['smoke', 'settings', 'fresh-settings']) {
    await open(page, area, 'light', 'nl', 390, true);
    expectClean(await inspect(page, AREA, true), `${area} at twice the text size`);
    await shot(page, `${area}-390-big-nl`);
  }
});
