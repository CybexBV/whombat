/**
 * Review screenshots of Network and access with the Open from anywhere row (Whombat own-address.md; not baselines):
 * the row on, the question before it turns off, and the row off. Light and dark at 1440×900.
 * `REACH_SHOTS=<dir>` writes them.
 */
import { expect, test } from '@playwright/test';
import { fake, ownBoxSetUp } from './support';

const DIR = process.env.REACH_SHOTS ?? '';

for (const theme of ['light', 'dark'] as const)
  test(`Open from anywhere on Network and access (${theme})`, async ({ page }) => {
    test.skip(!DIR, 'set REACH_SHOTS=<dir> to write review screenshots');
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const shot = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DIR}/web-${theme}-${name}.png` });
    };

    // The row needs Whombat Link and a Whombat that opens from anywhere: the A3 box, its Link on.
    await ownBoxSetUp(page);
    await fake(page, 'linkState', 'on');
    await page.goto('/settings?tab=network');
    // A page at the box's address first offers app.whombat.com; the row is on the box's own page.
    const direct = page.getByRole('button', { name: 'Open this Whombat directly' });
    const open = page.locator('[data-row="open"]');
    await expect(direct.or(open)).toBeVisible({ timeout: 20_000 });
    if (await direct.isVisible()) {
      await direct.click();
      await page.goto('/settings?tab=network');
    }
    await expect(open).toContainText('Open from anywhere', { timeout: 20_000 });
    await expect(open).toHaveAttribute('data-open', 'on');
    await shot('network-open-on');

    await open.getByRole('switch').click();
    const ask = page.getByRole('dialog');
    await expect(ask).toBeVisible();
    await shot('network-open-turn-off');

    await ask.getByRole('button', { name: 'Turn off' }).click();
    await expect(open).toHaveAttribute('data-open', 'off');
    await shot('network-open-off');
  });
