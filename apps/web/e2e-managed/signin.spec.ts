/**
 * First sign-in the way control sends it (fragment token): a new account lands on the home (Whombat Link,
 * LNK-35), and so does an account with an organization from before Link (Manage your Whombats lists its Whombats).
 */
import { expect, test } from '@playwright/test';
import { fake, fresh, openSignInLink } from './support';

test.beforeEach(async ({ page }) => {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
});

test('the emailed link (#token=…) signs in, leaves no token in the address, and a new account lands on the home', async ({
  page,
}) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await fake<string>(page, 'lastLink');
  expect(link).toMatch(/^\/auth\/verify#token=[0-9a-f]+$/);
  await openSignInLink(page, link);
  // No Whombat yet: how to add the first, with the code field right there.
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  expect(page.url()).not.toContain('token');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel('Code from its screen')).toBeVisible();
  // No organization naming, no waitlist, no plans: the old addresses show the home or the account.
  await page.goto('/signup');
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await page.goto('/appliances');
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await expect(page).toHaveURL(/\/whombats$/);
  await page.goto('/billing');
  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible();
});

test('an account with an organization from before Link lands on the home; its old list moved to /whombats', async ({
  page,
}) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await fake(page, 'nearby', []);
  await fake(page, 'existingOrg');
  await openSignInLink(page, await fake<string>(page, 'lastLink'));
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/appliances');
  await expect(page).toHaveURL(/\/whombats$/);
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
});

test('opening a sign-in link uses nothing until Sign in is tapped (mail scanners open links too)', async ({
  page,
}) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.goto(await fake<string>(page, 'lastLink'));
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(page.url()).not.toContain('token');
  expect(await fake<number>(page, 'verifyCalls')).toBe(0);
});

test('a used or broken link says so instead of looping back to sign-in, with a way to ask again; no token is the sign-in page', async ({
  page,
}) => {
  await page.goto('/auth/verify');
  await expect(page.getByRole('heading', { name: 'Sign in to Whombat' })).toBeVisible();
  await openSignInLink(page, '/auth/verify#token=x');
  await expect(page.getByText('That sign-in link doesn’t work any more.')).toBeVisible();
  await page.getByRole('button', { name: 'Ask for a new link' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
});

test('first run in one page: verify → the home, and the claim finds the Whombat on this network', async ({
  page,
}) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await fake<string>(page, 'lastLink');
  await fake(page, 'existingOrg');
  // The link opens in this tab (as an email client would), then the home.
  await openSignInLink(page, link);
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  // No Whombats yet and one on this network: the page shows how to add one and doesn't look on the network by itself
  // any more (Manage your Whombats replaced the organization's list and its look nearby).
  await page.goto('/appliances');
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await expect(page).toHaveURL(/\/whombats$/);
  // The older letters claim is still there, and finds it.
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
});

test('first run with several Whombats on this network: the claim starts with picking one', async ({
  page,
}) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await fake(page, 'nearby', ['fresh', 'contested']);
  await fake(page, 'existingOrg');
  await openSignInLink(page, await fake<string>(page, 'lastLink'));
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found 2 Whombats on your network' })).toBeVisible();
});

test('a Whombat on the release before Link says “open …/claim”: sign in and claim', async ({ page }) => {
  await page.goto('/claim');
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  const link = await fake<string>(page, 'lastLink');
  expect(decodeURIComponent(link)).toContain('next=/claim');
  await fake(page, 'existingOrg');
  await openSignInLink(page, link);
  await expect(page).toHaveURL(/\/claim$/);
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
});

test('the one-use token is sent once, even under StrictMode', async ({ page }) => {
  await page.getByLabel('Email').fill('mara@burrowhq.example');
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await fake<string>(page, 'lastLink');
  await openSignInLink(page, link);
  await expect(page.getByRole('heading', { name: 'Add your Whombat' })).toBeVisible();
  expect(await fake<number>(page, 'verifyCalls')).toBe(1);
});
