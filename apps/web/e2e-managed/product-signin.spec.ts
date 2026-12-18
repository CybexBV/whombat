/** The hosted app, with an empty account and no boxes. The two apps share the account, never a sign-in code. */
import { expect, type Page, test } from '@playwright/test';
import { fake } from './support';

const products = {
  home: {
    entry: '/homebox',
    verify: '/home/auth/verify',
    mobile: '/mobile?app=home',
    phone: '/home/auth/phone',
    scheme: 'whombat-home://home/auth/phone',
    apk: /\/whombat-home-1\.0\.0\.apk$/,
  },
  whombat: {
    entry: '/',
    verify: '/auth/verify',
    mobile: '/mobile',
    phone: '/auth/phone',
    scheme: 'whombat://auth/phone',
    apk: /\/whombat-0\.16\.0\.apk$/,
  },
} as const;

type Product = keyof typeof products;

async function expectDownload(page: Page, app: Product) {
  const card = page.getByTestId('android-download');
  await expect(card).toHaveAttribute('data-app', app);
  await expect(card.getByRole('link', { name: 'Download for Android' })).toHaveAttribute(
    'href',
    products[app].apk,
  );
}

async function requestLink(page: Page, app: Product) {
  const product = products[app];
  await page.goto(product.entry);
  if (app === 'home') {
    await expect(page.getByTestId('home-entry-welcome')).toBeVisible();
    await expect(page).toHaveURL('/homebox/welcome');
    const form = page.getByTestId('home-entry-signin');
    await form.locator('input[type=email]').fill('mara@example.com');
    await form.getByRole('button', { name: 'Email me a link' }).click();
  } else {
    await page.getByLabel('Email').fill('mara@example.com');
    await page.getByRole('button', { name: 'Email me a link' }).click();
  }
  await expect.poll(() => fake<string | null>(page, 'lastLink')).not.toBeNull();
  const link = new URL(await fake<string>(page, 'lastLink'), page.url());
  expect(link.origin).toBe(new URL(page.url()).origin);
  expect(link.pathname).toBe(product.verify);
  expect(link.search).toBe('');
  const fragment = new URLSearchParams(link.hash.slice(1));
  expect(fragment.get('token')).toMatch(/^[\w-]{22,}$/);
  expect(fragment.get('next')).toBe(app === 'home' ? '/homebox' : null);
  return link;
}

async function confirmLink(page: Page, path: string, hash: string) {
  await page.goto(path + hash);
  const confirm = page.getByRole('button', { name: 'Sign in', exact: true });
  await expect(confirm).toBeVisible();
  await expect(page).toHaveURL(path);
  expect(await fake<number>(page, 'verifyCalls')).toBe(0);
  await confirm.click();
}

for (const app of ['home', 'whombat'] as const) {
  const product = products[app];
  const other = products[app === 'home' ? 'whombat' : 'home'];

  test(`${app}: the other email callback refuses the link and the original still signs in`, async ({
    page,
  }) => {
    const link = await requestLink(page, app);
    await confirmLink(page, other.verify, link.hash);
    await expect(page.getByRole('button', { name: 'Ask for a new link' })).toBeVisible();
    expect(await fake<number>(page, 'verifyCalls')).toBe(1);
    expect((await fake<{ signedIn: boolean }>(page, 'state')).signedIn).toBe(false);

    await confirmLink(page, product.verify, link.hash);
    if (app === 'home') {
      await expect(page.getByTestId('home-entry-list')).toBeVisible();
      await expect(page).toHaveURL('/homebox/homes');
      await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toHaveCount(0);
    } else {
      await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
      await expect(page).toHaveURL('/');
    }
    expect(await fake<number>(page, 'verifyCalls')).toBe(1);
    expect((await fake<{ signedIn: boolean }>(page, 'state')).signedIn).toBe(true);
  });

  test(`${app}: public mobile and phone links offer its APK and leave redemption to its app`, async ({
    page,
  }) => {
    await page.goto(product.mobile);
    await expectDownload(page, app);
    await expect(page).toHaveURL(product.mobile);
    await expect(page.getByTestId('phone-qr')).toHaveCount(0);
    const hash = '#t=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
    await page.goto(product.phone + hash);
    await expect(page.getByTestId('open-in-app')).toHaveAttribute('href', product.scheme + hash);
    await expect(page).toHaveURL(product.phone);
    await expectDownload(page, app);
    expect(await fake<number>(page, 'phoneRedeemCalls')).toBe(0);
    await page.reload();
    await expectDownload(page, app);
    await expect(page.getByTestId('open-in-app')).toHaveCount(0);
  });

  test(`${app}: a signed-in account gets a one-use QR code for just this app, without pairing a box`, async ({
    page,
  }) => {
    const link = await requestLink(page, app);
    await confirmLink(page, product.verify, link.hash);
    await expect.poll(async () => (await fake<{ signedIn: boolean }>(page, 'state')).signedIn).toBe(true);
    await page.goto(product.mobile);
    await expectDownload(page, app);
    const qr = page.getByTestId('phone-qr');
    await expect(qr).toBeVisible();
    const code = new URL((await qr.getAttribute('data-phone-link')) ?? '');
    expect(code.origin).toBe(new URL(page.url()).origin);
    expect(code.pathname).toBe(product.phone);
    expect(code.search).toBe('');
    expect(code.hash).toMatch(/^#t=[\w-]{22,}&k=[\w-]{43}$/);
    const wrong = new URL(other.phone + code.hash, code.origin);
    expect(await fake<boolean>(page, 'phoneScan', wrong.href)).toBe(false);
    expect(await fake<boolean>(page, 'phoneScan', code.href)).toBe(true);
    expect(await fake<boolean>(page, 'phoneScan', code.href)).toBe(false);
    await fake(page, 'phoneReport', code.href);
    await expect(page.getByTestId('phone-success')).toBeVisible();
    expect(await fake<boolean>(page, 'phoneLetIn')).toBe(false);
  });
}
