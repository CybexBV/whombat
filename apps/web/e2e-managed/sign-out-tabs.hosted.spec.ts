/**
 * Signing out in one tab of the hosted app reaches the browser's other tabs of either product: each starts again at its
 * own address, signed out, while the tab that signed out stays as it is. What the browser keeps apart from the account
 * (Home's own homes, here a stand-in list) stays, and a Home page keeps Home's tab icon. Under the hosted build's strict
 * policy, in every tab.
 */
import { expect, type Page, test } from '@playwright/test';
import { fake, fresh, signIn } from './support';

/** Marks the page as it is now: a page that starts again loses the mark. */
const mark = (page: Page) => page.evaluate(() => Object.assign(window, { __beforeSignOut: true }));
/** Whether the page kept the mark; a page in the middle of starting again can't say yet. */
const kept = (page: Page) =>
  page.evaluate(() => '__beforeSignOut' in window).catch(() => 'starting again' as const);

/** The stand-in list of homes this browser joined itself (`whombat:home-boxes`): account-free, so a sign-out keeps it. */
const OWN_HOMES = 'whombat:home-boxes';

/** What the policy refused, in any tab of the test. */
let violations: string[] = [];

test.beforeEach(async ({ page, context }) => {
  violations = [];
  context.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
});

test('signing out in one tab starts the other tabs of both products again, signed out, where they were', async ({
  page,
  context,
}) => {
  await signIn(page, { nearby: [] });
  await page.evaluate((key) => localStorage.setItem(key, '[]'), OWN_HOMES);
  const whombat = await context.newPage();
  await whombat.goto('/whombats');
  await expect(whombat.getByRole('heading', { name: /^(Your Whombats?|Add your Whombat)$/ })).toBeVisible();
  const home = await context.newPage();
  // A home's own page (a dashboard or wall link): the start page `/homebox` comes with Home's entry.
  await home.goto('/homebox/k1');
  await expect(home.locator('link[rel="icon"]')).toHaveAttribute('href', '/home-icon-192.png');
  for (const tab of [page, whombat, home]) await mark(tab);

  await page.getByTestId('account-menu').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();

  // The other tabs started again, each at its own address and as its own product.
  await expect.poll(() => kept(whombat)).toBe(false);
  await expect.poll(() => kept(home)).toBe(false);
  await expect(whombat).toHaveURL(/\/whombats$/);
  await expect(whombat.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
  await expect(home).toHaveURL(/\/homebox\/k1$/);
  await expect(home.locator('link[rel="icon"]')).toHaveAttribute('href', '/home-icon-192.png');
  await expect(home.locator('link[rel="manifest"]')).toHaveAttribute('href', '/home.webmanifest');
  // The tab that signed out didn't start again, and nothing set the tabs off each other.
  expect(await kept(page)).toBe(true);
  for (const tab of [whombat, home]) await mark(tab);
  await page.waitForTimeout(500);
  for (const tab of [whombat, home]) expect(await kept(tab)).toBe(true);
  // Only a random mark was left behind; the homes this browser joined itself stay.
  expect(await page.evaluate(() => localStorage.getItem('whombat:signed-out'))).toMatch(
    /^[A-Za-z0-9-]{8,64}$/,
  );
  expect(await page.evaluate((key) => localStorage.getItem(key), OWN_HOMES)).toBe('[]');
  await whombat.close();
  await home.close();
});

test('a sign-in still going on in another tab keeps its link', async ({ page, context }) => {
  await signIn(page, { nearby: [] });
  // Another sign-in link, opened but not used yet: its secret has left the address for the page.
  const other = await context.newPage();
  await other.goto(`/auth/verify#token=${'k'.repeat(32)}`);
  await expect(other.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(other).toHaveURL(/\/auth\/verify$/);
  await mark(other);

  await page.getByTestId('account-menu').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();

  await page.waitForTimeout(500);
  expect(await kept(other)).toBe(true);
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(other.getByRole('heading', { name: /^(Your Whombats?|Add your Whombat)$/ })).toBeVisible();
  await other.close();
});

test.afterEach(() => {
  expect(violations).toEqual([]);
});
