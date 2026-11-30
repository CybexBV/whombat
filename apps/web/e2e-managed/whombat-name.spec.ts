/**
 * Renaming the Whombat in Settings → Help and about (docs/decisions/settings-pages.md STP-09): NAME shows the name in the
 * side bar, Rename asks for a new one and the side bar takes it. `NAME_SHOTS=<dir>` also writes review screenshots,
 * light and dark, 1440×900.
 */
import { expect, type Page, test } from '@playwright/test';
import { claimFresh, fake, fresh, signIn } from './support';

const SHOTS = process.env.NAME_SHOTS ?? '';

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/whombat-name-${name}-${theme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('rename the Whombat under Help and about', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await page.goto('/settings?tab=help');
  const section = page.locator('section[data-whombat-name]');
  await expect(section.getByRole('heading', { name: 'NAME' })).toBeVisible({ timeout: 20_000 });
  const before = 'Burrow HQ';
  await expect(section.getByText(before, { exact: true })).toBeVisible();
  await shoot(page, 'row');

  await section.getByRole('button', { name: `Rename ${before}` }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Rename this Whombat' })).toBeVisible();
  const field = dialog.getByRole('textbox', { name: 'Name' });
  await field.fill('');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await field.fill('Attic');
  await shoot(page, 'dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(section.getByText('Attic', { exact: true })).toBeVisible();
  await expect(page.getByText('Renamed to Attic.')).toBeVisible();
  await shoot(page, 'renamed');
});
