/**
 * Review screenshots of Device and network with the Open from anywhere and Old address rows (Whombat own-address.md;
 * not baselines): each row on, the question before it turns off (Old address's with how many sign in only there), and
 * the row off. Light and dark at 1440×900. `REACH_SHOTS=<dir>` writes them.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { fake, ownBoxSetUp } from './support';

const DIR = process.env.REACH_SHOTS ?? '';

/** Device and network on the A3 box, its Link on: the rows need Whombat Link and the box's own address. */
async function networkPage(page: Page, row: Locator, onlyHere = 0) {
  await ownBoxSetUp(page);
  await fake(page, 'linkState', 'on');
  if (onlyHere) await fake(page, 'ownOnlyHere', onlyHere);
  await page.goto('/settings?tab=network#reach');
  // A page at the box's address first offers app.whombat.com; the rows are on the box's own page.
  const direct = page.getByRole('button', { name: 'Open this Whombat directly' });
  await expect(direct.or(row)).toBeVisible({ timeout: 20_000 });
  if (await direct.isVisible()) {
    await direct.click();
    await page.goto('/settings?tab=network#reach');
  }
}

for (const theme of ['light', 'dark'] as const)
  test(`Open from anywhere on Device and network (${theme})`, async ({ page }) => {
    test.skip(!DIR, 'set REACH_SHOTS=<dir> to write review screenshots');
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const shot = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DIR}/web-${theme}-${name}.png` });
    };

    const open = page.locator('[data-row="open"]');
    await networkPage(page, open);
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

for (const theme of ['light', 'dark'] as const)
  test(`Old address on Device and network (${theme})`, async ({ page }) => {
    test.skip(!DIR, 'set REACH_SHOTS=<dir> to write review screenshots');
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const shot = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DIR}/web-${theme}-${name}.png` });
    };

    const old = page.locator('[data-row="old-address"]');
    await networkPage(page, old, 2);
    await expect(old).toContainText('Old address', { timeout: 20_000 });
    await expect(old).toHaveAttribute('data-old-address', 'on');
    await shot('network-old-on');

    await old.getByRole('switch').click();
    const ask = page.getByRole('dialog');
    await expect(ask.locator('[data-shut-out]')).toContainText('2 people');
    await shot('network-old-close');

    await ask.getByRole('button', { name: 'Close it' }).click();
    await expect(old).toHaveAttribute('data-old-address', 'off');
    await shot('network-old-off');
  });
