/**
 * Whombat Home's Android app before its first Production build: the hosted pages offer Beta's build by hand, named as
 * a Beta, and Whombat's page keeps its own Production download. `HOME_BETA_SHOTS=<dir>` also writes review
 * screenshots of the Home pages (English and Dutch, light and dark, a desktop and a phone).
 */
import { expect, type Page, test } from '@playwright/test';
import { fake, requestProductLink } from './support';

const DIR = process.env.HOME_BETA_SHOTS ?? '';

const BETA = {
  version: '1.0.1',
  versionCode: 1_000_100,
  size: 28_456_789,
  sha256: '2'.repeat(64),
  publishedAt: '2026-12-18T12:00:00.000Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.1.apk',
  app: 'home',
} as const;

const PHONE_HASH = '#t=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

/** Control with no Home build in Production and one in Beta (kept across reloads by the fake world). */
async function betaOnly(page: Page) {
  await page.goto('/homebox');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await fake(page, 'androidDownload', null, 'home');
  await fake(page, 'androidDownload', BETA, 'home', 'beta');
}

const card = (page: Page) => page.getByTestId('android-download');

async function expectBeta(page: Page, button = 'Download the Beta') {
  await expect(card(page)).toHaveAttribute('data-app', 'home');
  await expect(card(page)).toHaveAttribute('data-channel', 'beta');
  await expect(card(page).getByRole('link', { name: button })).toHaveAttribute('href', BETA.url);
}

test('Home: with none in Production, each Home page offers Beta’s build as a Beta; Whombat’s is unchanged', async ({
  page,
}) => {
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.url()));
  await betaOnly(page);

  await page.goto('/mobile?app=home');
  await expectBeta(page);
  await expect(card(page).getByRole('link', { name: 'Download for Android' })).toHaveCount(0);
  await expect(card(page)).toContainText('Beta 1.0.1');

  await page.goto(`/home/auth/phone${PHONE_HASH}`);
  await expectBeta(page);

  // Whombat's page: Production's Whombat build, as ever.
  await page.goto('/mobile');
  await expect(card(page)).toHaveAttribute('data-app', 'whombat');
  await expect(card(page)).not.toHaveAttribute('data-channel', 'beta');
  await expect(card(page).getByRole('link', { name: 'Download for Android' })).toHaveAttribute(
    'href',
    /\/whombat-0\.16\.0\.apk$/,
  );

  // Signed in to Home: the QR page offers the same Beta.
  const link = await requestProductLink(page, 'home');
  await page.goto(link.href);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/homebox/homes');
  await page.goto('/mobile?app=home');
  await expect(page.getByTestId('phone-qr')).toBeVisible();
  await expectBeta(page);

  // Nothing downloaded by itself.
  expect(downloads).toEqual([]);
});

for (const lang of ['en', 'nl'] as const)
  test.describe(`${lang} shots`, () => {
    test.use({ locale: lang === 'nl' ? 'nl-NL' : 'en-GB' });
    for (const theme of ['light', 'dark'] as const)
      for (const size of ['desktop', 'phone'] as const)
        test(`Home's Beta download (${lang} ${theme} ${size})`, async ({ page }) => {
          test.skip(!DIR, 'set HOME_BETA_SHOTS=<dir> to write review screenshots');
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          await page.setViewportSize(SIZES[size]);
          await betaOnly(page);
          const shot = async (name: string) => {
            await page.waitForLoadState('networkidle').catch(() => {});
            await page.screenshot({ path: `${DIR}/${name}-${size}-${theme}-${lang}.png`, fullPage: true });
          };
          const button = lang === 'nl' ? 'De bèta downloaden' : 'Download the Beta';
          await page.goto('/mobile?app=home');
          await expectBeta(page, button);
          await shot('home-beta-01-mobile-public');
          await page.goto(`/home/auth/phone${PHONE_HASH}`);
          await expectBeta(page, button);
          await shot('home-beta-02-phone-link');
        });
  });
