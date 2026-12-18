/**
 * Review screenshots of Whombat Home's own pages on the hosted site beside Whombat's (docs/decisions/product-apps.md;
 * not baselines): the welcome, the emailed link's page, Your homes, Add a home, the account and the phone page, then
 * the same pages of Whombat. English and Dutch, light and dark, a desktop and a phone. `HOME_SHOTS=<dir>` writes them.
 * One journey per language and theme also adds the fake world's Home box and opens the name's menu on its pages.
 */
import { writeFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { claimHomeByLink, fake, homeBox } from './support';

const DIR = process.env.HOME_SHOTS ?? '';

const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

type Lang = 'en' | 'nl';
type Theme = 'light' | 'dark';
type Size = keyof typeof SIZES;

const PHONE_HASH = '#t=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

/** A browser that has never been here: no account, no keys, no remembered home. */
async function clean(page: Page) {
  await page.goto('/legal/privacy');
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('whombat-keys');
  });
}

function shooter(page: Page, lang: Lang, theme: Theme, size: Size) {
  return async (name: string) => {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${DIR}/${name}-${size}-${theme}-${lang}.png`, fullPage: true });
  };
}

/** Asks for an emailed link from the form on the page and returns it, as the fake world mailed it. */
async function mailLink(
  page: Page,
  form = page.locator('form').filter({ has: page.locator('input[type=email]') }),
) {
  await form.locator('input[type=email]').fill('mara@example.com');
  await form.locator('button[type=submit]').click();
  await expect.poll(() => fake<string | null>(page, 'lastLink')).not.toBeNull();
  return fake<string>(page, 'lastLink');
}

/** The emailed link's page: its one button signs in. */
const linkButton = (page: Page) => page.locator('main').getByRole('button').first();

for (const lang of ['en', 'nl'] as const)
  test.describe(`${lang}`, () => {
    test.use({ locale: lang === 'nl' ? 'nl-NL' : 'en-GB' });
    for (const theme of ['light', 'dark'] as const)
      for (const size of ['desktop', 'phone'] as const) {
        test(`Home and Whombat front doors (${lang} ${theme} ${size})`, async ({ page }) => {
          test.skip(!DIR, 'set HOME_SHOTS=<dir> to write review screenshots');
          test.setTimeout(240_000);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await page.setViewportSize(SIZES[size]);
          const shot = shooter(page, lang, theme, size);

          // Whombat Home, signed out.
          await clean(page);
          await page.goto('/homebox');
          await expect(page.getByTestId('home-entry-welcome')).toBeVisible();
          await shot('home-01-welcome');
          await page.goto('/mobile?app=home');
          await expect(page.getByTestId('android-download')).toBeVisible();
          await shot('home-02-mobile-public');
          await page.goto(`/home/auth/phone${PHONE_HASH}`);
          await expect(page.getByTestId('android-download')).toBeVisible();
          await shot('home-03-phone-link');

          // Home's emailed link: the page, then a Whombat link opened on Home's page (refused).
          await page.goto('/homebox');
          await expect(page.getByTestId('home-entry-welcome')).toBeVisible();
          const homeLink = await mailLink(page, page.getByTestId('home-entry-signin'));
          await shot('home-04-welcome-sent');
          await page.goto(homeLink);
          await expect(linkButton(page)).toBeVisible();
          await shot('home-05-verify');
          await linkButton(page).click();
          await expect(page.getByTestId('home-entry-list')).toBeVisible();
          await shot('home-06-homes');
          await page.getByTestId('account-menu').click();
          await shot('home-07-account-menu');
          await page.goto('/homebox/add');
          await expect(page.getByTestId('home-entry-add')).toBeVisible();
          await shot('home-08-add');
          await page.goto('/account?app=home');
          await expect(page.locator('h1').first()).toBeVisible();
          await shot('home-09-account');
          await page.goto('/mobile?app=home');
          await expect(page.getByTestId('phone-qr')).toBeVisible();
          await shot('home-10-mobile');

          // Whombat, signed out, then signed in.
          await clean(page);
          await page.goto('/');
          await expect(page.locator('input[type=email]')).toBeVisible();
          await shot('whombat-01-signin');
          await page.goto('/mobile');
          await expect(page.getByTestId('android-download')).toBeVisible();
          await shot('whombat-02-mobile-public');
          await page.goto('/');
          const whombatLink = await mailLink(page);
          await page.goto(`/home/auth/verify${new URL(whombatLink, page.url()).hash}`);
          await expect(linkButton(page)).toBeVisible();
          const calls = await fake<number>(page, 'verifyCalls');
          await linkButton(page).click();
          await expect.poll(() => fake<number>(page, 'verifyCalls')).toBeGreaterThan(calls);
          await shot('home-11-verify-refused');
          await page.goto(whombatLink);
          await expect(linkButton(page)).toBeVisible();
          await shot('whombat-03-verify');
          await linkButton(page).click();
          await expect(page.locator('h1').first()).toBeVisible();
          await shot('whombat-04-home');
          await page.goto('/add');
          await expect(page.locator('h1').first()).toBeVisible();
          await shot('whombat-05-add');
          await page.goto('/account');
          await expect(page.locator('h1').first()).toBeVisible();
          await shot('whombat-06-account');
          await page.goto('/mobile');
          await expect(page.getByTestId('phone-qr')).toBeVisible();
          await shot('whombat-07-mobile');
        });
      }

    for (const theme of ['light', 'dark'] as const)
      test(`a Home-only person's home and its name menu (${lang} ${theme})`, async ({ page }) => {
        test.skip(!DIR, 'set HOME_SHOTS=<dir> to write review screenshots');
        test.setTimeout(240_000);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const size: Size = theme === 'light' ? 'desktop' : 'phone';
        const shot = shooter(page, lang, theme, size);
        // Adding a home goes through English-named controls (`claimHomeByLink`); the language follows afterwards.
        await clean(page);
        await page.goto('/homebox?lang=en');
        await expect(page.getByTestId('home-entry-welcome')).toBeVisible();
        await fake(page, 'reset');
        await page.reload();
        const link = await mailLink(page, page.getByTestId('home-entry-signin'));
        await page.goto(link);
        await linkButton(page).click();
        await expect(page.getByTestId('home-entry-list')).toBeVisible();
        await homeBox(page, 'scenario', 'new');
        await page.reload();
        await expect(page.getByTestId('home-entry-list')).toBeVisible();
        const key = await claimHomeByLink(page);
        await page.setViewportSize(SIZES[size]);
        await page.evaluate(() => sessionStorage.clear());
        await page.goto(`/homebox/${key}?lang=${lang}`);
        // A desktop shows the person in the sidebar, a phone the household's tabs at its foot.
        await expect(
          page.locator('[data-homebox-me]:visible, [data-household-tabs]:visible').first(),
        ).toBeVisible({
          timeout: 30_000,
        });
        await shot('home-12-a-home');
        const name = page.locator('[data-whombat-switcher]').first();
        if (await name.isVisible()) {
          await name.click();
          await shot('home-13-name-menu');
          const add = page.locator('[data-menu-add]');
          await expect(add).toBeVisible();
          await add.click();
          await page.waitForURL((u) => u.pathname !== `/homebox/${key}`, { timeout: 15_000 }).catch(() => {});
          await shot('home-14-name-menu-add');
          writeFileSync(`${DIR}/home-14-name-menu-add-${size}-${theme}-${lang}.txt`, `${page.url()}\n`);
        }
        await page.goto(`/homebox/homes?lang=${lang}`);
        await expect(page.getByTestId('home-entry-list')).toBeVisible();
        await shot('home-15-homes-with-home');
      });
  });
