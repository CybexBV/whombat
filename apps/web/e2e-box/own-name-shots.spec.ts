/**
 * Review screenshots of a Whombat renamed before names stopped changing, while its old address still works (Whombat
 * own-address.md; not baselines): the banner at the old address. Light and dark, 1440×900 and a phone's 390×844.
 * `OWN_NAME_SHOTS=<dir>` writes them.
 */
import { expect, test } from '@playwright/test';
import { fake, ownBoxSetUp } from './support';

const DIR = process.env.OWN_NAME_SHOTS ?? '';

for (const size of ['desktop', 'phone'] as const)
  for (const theme of ['light', 'dark'] as const)
    test(`an earlier rename on the box's page (${size}, ${theme})`, async ({ page }) => {
      test.skip(!DIR, 'set OWN_NAME_SHOTS=<dir> to write review screenshots');
      test.setTimeout(240_000);
      // The setup at a desktop's width (its steps pane hides the page's heading on a phone); the shots at the size.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const shot = async (name: string) => {
        await page.mouse.move(0, 0);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${DIR}/box-${size}-${theme}-${name}.png` });
      };

      await ownBoxSetUp(page);
      if (size === 'phone') await page.setViewportSize({ width: 390, height: 844 });

      // Renamed earlier: the page is at the old address (the banner).
      await fake(page, 'ownRenamed', { label: 'home', page: 'old' });
      await page.goto('/');
      // A page at the address first offers app.whombat.com; the banner is on the box's own page.
      const direct = page.getByRole('button', { name: 'Open this Whombat directly' });
      const banner = page.getByTestId('own-address-moved');
      await expect(direct.or(banner)).toBeVisible({ timeout: 20_000 });
      if (await direct.isVisible()) await direct.click();
      await expect(banner).toBeVisible({ timeout: 20_000 });
      await shot('banner-old-address');
    });
