/**
 * The burrow name opens the organization's other Whombats (whombat-switcher.md AP-3080…AP-3083): with one Whombat it
 * is the name alone; with two, its menu lists both, the open one ticked, and choosing the other opens it in place.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { pushFromCode } from '@whombat/client/managed/boot';
import { notificationClick } from './notification';
import {
  agreeToTerms,
  type Console,
  cards,
  claimFresh,
  consoles,
  fake,
  fresh,
  signIn,
  skipToApp,
} from './support';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');

/** The spare box, found on this network by the claim; ends in its app. */
async function claimSpare(page: Page) {
  await fake(page, 'nearby', ['spare']);
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  const screen = (await consoles(page)).spare as Console;
  await page.getByLabel('Enter the 4 letters from its screen').fill(screen.letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  // No kit step (BX-01): straight into the Whombat.
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  return (await cards(page)).spare.device;
}

test.beforeEach(async ({ page }) => {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
});

test('the burrow name switches between the organization’s Whombats', async ({ page }) => {
  const hq = await claimFresh(page);
  // One Whombat: the name, no menu.
  await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeVisible({ timeout: 20_000 });
  await expect(switcher(page)).toHaveCount(0);

  const spare = await claimSpare(page);
  await expect(switcher(page)).toBeVisible({ timeout: 20_000 });
  await switcher(page).click();
  await expect(switcher(page)).toHaveAttribute('aria-expanded', 'true');
  const here = page.locator(`[data-whombat="${spare}"]`);
  const other = page.locator(`[data-whombat="${hq.device}"]`);
  await expect(here).toHaveAttribute('aria-current', 'true');
  await expect(here).toContainText('This Whombat');
  await expect(other).toContainText('Burrow HQ');
  await expect(page.getByRole('button', { name: 'All Whombats' })).toBeVisible();

  // Esc closes it; choosing the other Whombat opens it in place.
  await page.keyboard.press('Escape');
  await expect(switcher(page)).toHaveAttribute('aria-expanded', 'false');
  await switcher(page).click();
  await other.click();
  await expect(page).not.toHaveURL(/\/(appliances|whombats)/);
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${hq.device}"]`)).toHaveAttribute('aria-current', 'true', {
    timeout: 20_000,
  });

  // All Whombats: the list.
  await page.getByRole('button', { name: 'All Whombats' }).click();
  await expect(page.getByRole('heading', { name: 'Your Whombats' })).toBeVisible();
  await expect(page).toHaveURL(/\/whombats$/);

  // You name the spare there (AP-3086); the menu shows that name from then on.
  await page
    .locator(`[data-whombat="${spare}"]`)
    .getByRole('button', { name: /^More for / })
    .click();
  await page.getByRole('button', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: /^Name for / });
  await field.fill('Spare room');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Your Whombats' })).toContainText('Spare room');
  await page.getByRole('button', { name: 'Open Burrow HQ' }).click();
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${spare}"]`)).toContainText('Spare room');
});

async function choose(page: Page, device: string) {
  await switcher(page).click();
  await page.locator(`[data-whombat="${device}"]`).click();
}

async function scrollTo(list: Locator, top: number) {
  // The composer can show its draft before the messages have loaded.
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(top);
  await list.evaluate((element, offset) => {
    element.scrollTop = offset;
  }, top);
  await expect(list).toHaveJSProperty('scrollTop', top);
}

async function openDrafts(page: Page) {
  const hq = await claimFresh(page);
  const composer = page.getByRole('textbox', { name: 'Comment on PR #482' });
  await page.goto('/pr/482');
  await composer.fill('Draft in the office');
  const spare = await claimSpare(page);
  await page.goto('/pr/482');
  await expect(composer).toHaveValue('');
  await composer.fill('Draft in the spare room');
  const list = page.locator('[data-conversation-scroll]');
  await scrollTo(list, 42);
  return { hq, spare, composer, list };
}

async function openPrAlert(page: Page, device: string) {
  const endpoint = 'https://push.example.com/test';
  await page.evaluate(
    (address) => localStorage.setItem('whombat:push', JSON.stringify({ address })),
    endpoint,
  );
  const ref = await fake<string>(page, 'pushRef', device, { type: 'pr', number: 482 });
  await notificationClick(page, `/?push=message&ref=${ref}&from=${pushFromCode(endpoint, device)}`);
}

test('the name menu resumes each Whombat’s draft and reading position on the same PR', async ({ page }) => {
  const { hq, spare, composer, list } = await openDrafts(page);
  await choose(page, hq.device);
  await expect(composer).toHaveValue('Draft in the office');
  await scrollTo(list, 214);
  await choose(page, spare);
  await expect(composer).toHaveValue('Draft in the spare room');
  await expect(list).toHaveJSProperty('scrollTop', 42);
  await choose(page, hq.device);
  await expect(composer).toHaveValue('Draft in the office');
  await expect(list).toHaveJSProperty('scrollTop', 214);

  // An alert for that same PR should still open at the latest reply.
  await openPrAlert(page, spare);
  await expect(composer).toHaveValue('Draft in the spare room');
  await expect(list.locator('[data-message-row]').first()).toBeVisible();
  await expect
    .poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(2);
});

test('switching back restores the Chat list and the open thread beside it', async ({ page }) => {
  const hq = await claimFresh(page);
  const spare = await claimSpare(page);
  // A wide, short window lets both columns scroll independently.
  await page.setViewportSize({ width: 1440, height: 420 });
  const path = '/chat?thread=msg_chat-pve-memory';
  await page.goto(path);
  const list = page.locator('[data-inbox-scroll]');
  const thread = page.locator('[data-thread-scroll]');
  await expect(thread.locator('[data-message-id="msg_chat-pve-1"]')).toBeVisible();
  await scrollTo(list, 42);
  await scrollTo(thread, 84);
  await choose(page, hq.device);
  await expect(page).toHaveURL('/chat');
  await choose(page, spare);
  await expect(page).toHaveURL(path);
  await expect(list).toHaveJSProperty('scrollTop', 42);
  await expect(thread).toHaveJSProperty('scrollTop', 84);
});

test('a live notification for a different Whombat keeps both drafts and the reading position on Back', async ({
  page,
}) => {
  const { hq, spare, composer, list } = await openDrafts(page);
  await openPrAlert(page, hq.device);
  await expect(composer).toHaveValue('Draft in the office');
  await expect(page).toHaveURL('/pr/482');
  await page.goBack();
  await expect(composer).toHaveValue('Draft in the spare room');
  await expect(list).toHaveJSProperty('scrollTop', 42);
  await expect.poll(() => page.evaluate(() => history.state.whombatSelection?.device)).toBe(spare);

  // The name menu resumes each box's own screen, including after a fresh page load.
  await page.goto('/settings?tab=security');
  await expect(page.getByText('This browser', { exact: false }).first()).toBeVisible();
  await choose(page, hq.device);
  await expect(composer).toHaveValue('Draft in the office');
  await choose(page, spare);
  await expect(page).toHaveURL('/settings?tab=security');
});
