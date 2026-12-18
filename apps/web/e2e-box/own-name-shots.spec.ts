/**
 * Review screenshots of a Whombat renamed before names stopped changing, while its old address still works (Whombat
 * own-address.md; not baselines): the banner at the old address. Light and dark, 1440×900 and a phone's 390×844.
 * `OWN_NAME_SHOTS=<dir>` writes them.
 */
import { expect, type Page, test } from '@playwright/test';
import { anotherBrowser, fake, fresh, inTheApp } from './support';

const DIR = process.env.OWN_NAME_SHOTS ?? '';

/** The A3 box claimed at its own address, its passkey and the AI left for later. */
async function ownBoxSetUp(page: Page) {
  await fresh(page);
  await fake(page, 'ownBox', true);
  const claimLink = await fake<string>(page, 'ownClaimLink');
  await anotherBrowser(page, `/c/${claimLink}`);
  await expect(page.getByRole('heading', { name: 'Claim your Whombat' })).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Letters').fill(await fake<string>(page, 'ownLetters'));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill('Mara Visser');
  await page.getByLabel('Email').fill('mara@lumio.example.org');
  await page.getByRole('button', { name: 'Claim it' }).click();
  // The passkey step (its words depend on whether passkeys are made at app.whombat.com): later.
  await expect(page.getByText('STEP 3 OF 4')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Later' }).click();
  const ai = page.getByRole('heading', { name: 'Connect your AI' });
  await expect(ai.or(page.getByRole('navigation').first())).toBeVisible({ timeout: 20_000 });
  if (await ai.isVisible()) await page.getByRole('button', { name: 'Skip for now' }).click();
  await inTheApp(page);
}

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
