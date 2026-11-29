/**
 * Review screenshots of inviting someone (docs/app/decisions/members-channels.md; not baselines): Settings → People
 * with the invitation's link shown once, the open invitation, and the page that link opens in another browser
 * (`/join`). Light and dark, 1440×900. `MEMBERS_SHOTS=<dir>` writes them.
 */
import { expect, test } from '@playwright/test';
import { anotherBrowser, fake, setUp } from './support';

const DIR = process.env.MEMBERS_SHOTS ?? '';

for (const theme of ['light', 'dark'] as const)
  test(`inviting someone (${theme})`, async ({ page }) => {
    test.skip(!DIR, 'set MEMBERS_SHOTS=<dir> to write review screenshots');
    test.setTimeout(300_000);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const shot = async (name: string) => {
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${DIR}/${theme}-${name}.png` });
    };

    await setUp(page);
    await page.goto('/settings?tab=people');
    await expect(page.locator('[data-invite-name]')).toBeVisible({ timeout: 20_000 });
    await page.locator('[data-invite-name]').fill('Noor Bakker');
    await shot('4a-people');
    await page.locator('[data-invite-make]').click();
    await expect(page.locator('[data-invite-link]')).toBeVisible();
    await shot('4b-people-invite-link');
    const link = await fake<string>(page, 'lastLocalLink');
    expect(link).toMatch(/\/join#s=/);
    await page.getByRole('button', { name: 'Done' }).click();
    await shot('4c-people-open-invite');

    await anotherBrowser(page, link);
    await expect(page.locator('[data-join-name]')).toBeVisible({ timeout: 20_000 });
    await shot('6-join');
  });
