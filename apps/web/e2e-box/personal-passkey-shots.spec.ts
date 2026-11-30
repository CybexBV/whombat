/**
 * Review screenshots of your passkey on a Whombat's own page (docs/app/decisions/one-passkey.md; not baselines): the
 * setup's “Set up your passkey” step (at a desktop's width), the line “Use your passkey here too” in the app, Sign-in and security's
 * PASSKEYS with your passkey's row, and a browser the box doesn't know offered “Sign in with your passkey” first. Light
 * and dark, 1440×900 and a phone's 390×844. `PERSONAL_PASSKEY_SHOTS=<dir>` writes them.
 */
import { expect, test } from '@playwright/test';
import { anotherBrowser, fake, fresh, inTheApp } from './support';

const DIR = process.env.PERSONAL_PASSKEY_SHOTS ?? '';

for (const size of ['desktop', 'phone'] as const)
  for (const theme of ['light', 'dark'] as const)
    test(`your passkey on the box's page (${size}, ${theme})`, async ({ page }) => {
      test.skip(!DIR, 'set PERSONAL_PASSKEY_SHOTS=<dir> to write review screenshots');
      test.setTimeout(240_000);
      const width = size === 'phone' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
      // The setup at a desktop's width (its steps pane hides the page's heading on a phone); the shots at the size.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      const shot = async (name: string) => {
        await page.mouse.move(0, 0);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${DIR}/${size}-${theme}-${name}.png` });
      };

      await fresh(page);
      await fake(page, 'ownBox', true);
      const claimLink = await fake<string>(page, 'ownClaimLink');
      await anotherBrowser(page, `/c/${claimLink}`);
      await expect(page.getByRole('heading', { name: 'Claim your Whombat' })).toBeVisible({
        timeout: 20_000,
      });
      await page.getByLabel('Letters').fill(await fake<string>(page, 'ownLetters'));
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByLabel('Your name').fill('Mara Visser');
      await page.getByLabel('Email').fill('mara@lumio.example.org');
      await page.getByRole('button', { name: 'Claim it' }).click();
      await expect(page.getByRole('heading', { name: 'Set up your passkey' })).toBeVisible({
        timeout: 20_000,
      });
      // The setup's steps pane fills a phone's width and leaves its step no room: the step at a desktop's width only.
      if (size === 'desktop') await shot('1-setup-step');

      await page.getByRole('button', { name: 'Later' }).click();
      const ai = page.getByRole('heading', { name: 'Connect your AI' });
      await expect(ai.or(page.getByRole('navigation').first())).toBeVisible({ timeout: 20_000 });
      if (await ai.isVisible()) await page.getByRole('button', { name: 'Skip for now' }).click();
      await inTheApp(page);
      await page.setViewportSize(width);
      await expect(page.getByTestId('personal-passkey-nudge')).toBeVisible({ timeout: 20_000 });
      await shot('2-use-it-here-too');

      await page.goto('/settings?tab=security');
      const passkeys = page.locator('[data-box-passkeys]');
      await expect(passkeys.locator('[data-row="personal-passkey"]')).toBeVisible({ timeout: 20_000 });
      await passkeys.scrollIntoViewIfNeeded();
      await shot('3-settings-passkeys');

      await anotherBrowser(page, '/');
      await expect(page.getByRole('button', { name: 'Sign in with your passkey' })).toBeVisible({
        timeout: 20_000,
      });
      await shot('4-sign-in');
    });
