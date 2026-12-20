/**
 * Several Whombats in one app (unified-app.md): All Whombats is the same app with the Chat and Inbox of every Whombat,
 * each row naming its Whombat; the name at the top of the sidebar switches between All Whombats and each Whombat, and
 * beside one Whombat's name a red count says what waits in the others.
 */
import { expect, type Page, test } from '@playwright/test';
import { pushFromCode } from '@whombat/client/managed/boot';
import { notificationClick } from './notification';
import { agreeToTerms, type Console, claimFresh, consoles, fake, fresh, signIn, skipToApp } from './support';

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
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
}

test('All Whombats: one Chat and one Inbox of every Whombat, and the name switches', async ({ page }) => {
  test.setTimeout(120_000);
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = await claimFresh(page);
  await claimSpare(page);
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;

  // All Whombats: the same sidebar and Chat list, every Whombat's threads in it.
  await page.goto('/all');
  const sidebar = page.locator('[data-all-whombats-sidebar]');
  await expect(sidebar).toBeVisible({ timeout: 30_000 });
  await expect(switcher(page)).toContainText('All Whombats');
  await expect(sidebar.locator(`[data-whombat-row="${hq.device}"]`)).toBeVisible();
  await expect(sidebar.locator(`[data-whombat-row="${spare}"]`)).toBeVisible();
  const rows = page.locator('[data-screen="chat"] [data-inbox-row]');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  // Each row says its Whombat.
  await expect(page.locator('[data-screen="chat"] [data-whombat-tag]').first()).toBeVisible();

  // Both owners have a Private entry even before either has a shared channel.
  for (const device of [hq.device, spare]) {
    const group = sidebar.locator(`[data-channel-group="${device}"]`);
    await expect(group.locator('[data-channel="private"]')).toBeVisible();
    await expect(group.locator('[data-channel^="cnv_"]')).toHaveCount(0);
  }

  // A row opens its thread beside the list, on its Whombat.
  await rows.first().click();
  await expect(page.getByRole('complementary', { name: 'Thread' })).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole('complementary', { name: 'Thread' }).locator('[data-whombat-tag]'),
  ).toBeVisible();

  // A new chat asks who answers.
  await page.locator('[data-new-chat-button]').click();
  await expect(page.locator('[data-who-answers]')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-who-answers]').click();
  await page.keyboard.press('Escape');

  // The Inbox of both.
  await sidebar.locator('[data-nav="needsYou"]').click();
  await expect(page).toHaveURL(/\/all\/inbox$/);
  await expect(page.locator('[data-screen="inbox"]')).toBeVisible();

  // The name's menu: All Whombats first and ticked, then each Whombat.
  await switcher(page).click();
  await expect(page.locator('[data-whombat="all"]')).toHaveAttribute('aria-current', 'true');

  // Choosing one opens it: its own app, its name at the top.
  await page.locator(`[data-whombat="${hq.device}"]`).click();
  await expect(page.locator('[data-all-whombats-sidebar]')).toHaveCount(0, { timeout: 20_000 });
  await expect(switcher(page)).toBeVisible({ timeout: 20_000 });
  await switcher(page).click();
  await expect(page.locator(`[data-whombat="${hq.device}"]`)).toHaveAttribute('aria-current', 'true');

  // And back to All Whombats from there.
  await page.locator('[data-whombat="all"]').click();
  await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/all$/);
});

async function openGroupedChannels(page: Page) {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = await claimFresh(page);
  await claimSpare(page);
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;
  await page.evaluate(() => localStorage.setItem('whombat:fixture-channels', 'owner'));
  await page.goto('/all');

  const sidebar = page.locator('[data-all-whombats-sidebar]');
  const group = (device: string) => sidebar.locator(`[data-channel-group="${device}"]`);
  await expect(sidebar.locator('[data-channel="cnv_ch-general"]')).toHaveCount(2, { timeout: 30_000 });
  return { hq, spare, sidebar, group };
}

test('an offline sender keeps its distinguishing label through retry and Back', async ({ page }) => {
  test.setTimeout(120_000);
  const { hq, spare, group } = await openGroupedChannels(page);
  const sender = group(hq.device);
  await expect(sender).toHaveAttribute('aria-label', /^[A-Z2-7]{5} · Burrow HQ$/);
  const label = await sender.getAttribute('aria-label');
  if (!label) throw new Error('Missing sender name');
  const current = group(spare);
  await expect(current).toHaveAttribute('aria-label', /^[A-Z2-7]{5} · Burrow HQ$/);
  await expect(current).not.toHaveAttribute('aria-label', label);
  await current.locator('[data-channel="cnv_ch-general"]').click();
  await expect(page.locator(`[data-screen="channel"][data-box="${spare}"] textarea`)).toBeVisible();
  await current.locator('[aria-expanded]').click();
  const selected = current.locator('[data-channel][aria-current="page"]');
  await expect(selected).toHaveCount(1);

  const endpoint = 'https://push.example.com/test';
  await page.evaluate(
    (address) => localStorage.setItem('whombat:push', JSON.stringify({ address })),
    endpoint,
  );
  const ref = await fake<string>(page, 'pushRef', hq.device, { type: 'pr', number: 482 });
  await fake(page, 'applianceOffline', hq.device, true);
  await notificationClick(page, `/?push=message&ref=${ref}&from=${pushFromCode(endpoint, hq.device)}`);
  const gate = page.getByRole('alert');
  await expect(gate.getByRole('heading')).toHaveText(label, { timeout: 20_000 });
  const retry = gate.getByRole('button', { name: 'Try now' });
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await fake(page, 'applianceOffline', hq.device, false);
  await retry.click();
  await expect(page.getByRole('textbox', { name: 'Comment on PR #482' })).toBeVisible({ timeout: 20_000 });
  await page.goBack();
  await expect(selected).toHaveCount(1, { timeout: 30_000 });
});

async function openReviewAlert(page: Page, sender: string) {
  const endpoint = 'https://push.example.com/test';
  await page.evaluate(
    (address) => localStorage.setItem('whombat:push', JSON.stringify({ address })),
    endpoint,
  );
  const ref = await fake<string>(page, 'pushRef', sender, { type: 'pr', number: 482 });
  await notificationClick(page, `/?push=message&ref=${ref}&from=${pushFromCode(endpoint, sender)}`);
  await expect(page.getByRole('textbox', { name: 'Comment on PR #482' })).toBeVisible();
}

test('two favourite #general channels keep their Whombat, draft and place through an alert', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { hq, spare, sidebar, group } = await openGroupedChannels(page);
  const heading = (device: string) => group(device).locator('[aria-expanded]');
  const favourite = (device: string) => group(device).locator('[data-favourite="cnv_ch-general"]');
  const pinned = sidebar.locator('[data-favourites]');
  await favourite(hq.device).click();
  await expect(favourite(spare)).toHaveAttribute('aria-pressed', 'false');
  await favourite(spare).click();
  await heading(spare).click();
  await expect(heading(spare)).toHaveAccessibleName(/4 unread/);
  await page.reload();
  await expect(pinned.locator('a')).toHaveCount(2, { timeout: 30_000 });
  await expect(heading(spare)).toHaveAttribute('aria-expanded', 'false');
  await expect(favourite(hq.device)).toHaveAttribute('aria-pressed', 'true');
  await expect(group(spare).locator('[data-channel]')).toHaveCount(0);
  for (const device of [hq.device, spare]) {
    const name = await group(device).getAttribute('aria-label');
    if (!name) throw new Error('Missing channel group label');
    expect(name).toMatch(/^[A-Z2-7]{5} · Burrow HQ$/);
    const shortcut = pinned.locator(`a[data-box="${device}"]`);
    await expect(shortcut.locator('[data-whombat-tag]')).toContainText(name);
    await expect(shortcut.locator('[data-whombat-icon="letter"]')).toHaveText('B');
    await expect(heading(device).locator('[data-whombat-icon="letter"]')).toHaveText('B');
  }

  // Renaming one Whombat keeps its folded group and shortcut attached to that same channel.
  await page.goto('/whombats');
  const row = page.locator(`li[data-whombat="${spare}"]`);
  await row.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('button', { name: 'Rename' }).click();
  const nameField = page.getByRole('textbox', { name: /^Name for / });
  await expect(nameField).toHaveValue('Burrow HQ');
  await nameField.fill('Operations');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(nameField).toHaveCount(0);
  await page.goto('/all');
  await expect(heading(spare)).toContainText('Operations', { timeout: 30_000 });
  await expect(heading(spare)).toHaveAttribute('aria-expanded', 'false');
  await expect(heading(hq.device)).toContainText('Burrow HQ');
  await expect(pinned.locator(`a[data-box="${spare}"]`)).toContainText('Operations');

  const pane = page.locator('[data-pane="thread"]');
  const reply = pane.locator('textarea');
  async function openThread(device: string) {
    const link = pinned.locator(`a[data-box="${device}"]`);
    const name = await group(device).getAttribute('aria-label');
    if (!name) throw new Error('Missing channel group label');
    await expect(link.locator('[data-whombat-tag]')).toContainText(name);
    await link.click();
    const room = page.locator(`[data-screen="channel"][data-box="${device}"]`);
    await room.locator('[data-root-id="msg_ch-search"] [data-inbox-row]').click();
    await expect(pane).toHaveAttribute('data-box', device);
    await expect(reply).toHaveAttribute('aria-label', /general/);
    expect(await reply.getAttribute('aria-label')).toContain(name);
    await expect(sidebar).toBeVisible();
    expect(new URL(page.url()).searchParams.get('source')).toBe(device);
  }
  await openThread(hq.device);
  await reply.fill('Office draft');
  await openThread(spare);
  await expect(reply).toHaveValue('');
  await reply.fill('Spare room draft');
  await page.setViewportSize({ width: 1440, height: 540 });
  const list = pane.locator('[data-thread-scroll]');
  // Scroll as a reader would. A bare scrollTop assignment leaves the thread following its end on resize.
  await list.hover();
  await page.mouse.wheel(0, -(await list.evaluate((element) => element.scrollHeight)));
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  await page.mouse.wheel(0, 42);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(42);
  await openReviewAlert(page, hq.device);
  await page.goBack();
  await expect(pane).toHaveAttribute('data-box', spare);
  await expect(reply).toHaveValue('Spare room draft');
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(42);
  await openThread(hq.device);
  await expect(reply).toHaveValue('Office draft');
  await reply.press('Enter');
  await expect(list.getByText('Office draft')).toBeVisible();
  await expect(reply).toHaveValue('');
  await expect(sidebar).toBeVisible();
  await pinned.locator('[data-favourite]').first().click();
  await expect(pinned.locator('a')).toHaveCount(1);
});

test('Private keeps the list, assistant and draft on the chosen Whombat', async ({ page }) => {
  test.setTimeout(120_000);
  const { hq, spare, sidebar, group } = await openGroupedChannels(page);
  const all = sidebar.locator('[data-channel="all-private"]');
  const row = (device: string) => group(device).locator('[data-channel="private"]');
  const star = (device: string) => group(device).locator('[data-favourite="private"]');
  const chats = (device: string) =>
    page.locator(`[data-screen="chat"] [data-box="${device}"] [data-inbox-row]`);
  const composer = (device: string) => page.locator(`[data-new-chat] [data-box="${device}"] textarea`);

  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(chats(hq.device).first()).toBeVisible();
  await expect(chats(spare).first()).toBeVisible();
  await star(spare).click();
  await expect(star(hq.device)).toHaveAttribute('aria-pressed', 'false');
  await group(spare).locator('[aria-expanded]').click();
  await page.reload();
  const shortcut = sidebar.locator(`[data-favourites] a[data-box="${spare}"]`);
  await expect(shortcut).toBeVisible({ timeout: 30_000 });
  await expect(shortcut).toContainText('Private');
  const name = await group(spare).getAttribute('aria-label');
  if (!name) throw new Error('Missing Whombat name');
  await expect(shortcut).toContainText(name);
  await shortcut.click();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await expect(chats(spare).first()).toBeVisible();
  await expect(chats(hq.device)).toHaveCount(0);
  await page.locator('[data-new-chat-button]').click();
  await composer(spare).fill('For the second assistant');
  await row(hq.device).click();
  await expect(chats(hq.device).first()).toBeVisible();
  await expect(chats(spare)).toHaveCount(0);
  await page.locator('[data-new-chat-button]').click();
  await expect(composer(hq.device)).toHaveValue('');
  await composer(hq.device).fill('For the first assistant');
  await shortcut.click();
  await expect(composer(spare)).toHaveValue('For the second assistant');
  await chats(spare).first().click();
  await expect(page.locator('[data-pane="thread"]')).toHaveAttribute('data-box', spare);
  await page.goBack();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await expect(chats(hq.device)).toHaveCount(0);
  await expect(composer(spare)).toHaveValue('For the second assistant');

  // An alert visits a different Whombat. Back still belongs to the selected assistant.
  await openReviewAlert(page, hq.device);
  await page.goBack();
  await expect(shortcut).toHaveAttribute('aria-current', 'page');
  await expect(composer(spare)).toHaveValue('For the second assistant');
  await expect(chats(hq.device)).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Places', exact: true }).click();
  await all.click();
  await expect(chats(hq.device).first()).toBeVisible();
  await expect(chats(spare).first()).toBeVisible();
  await page.locator('[data-new-chat-button]').click();
  await expect(page.locator('[data-who-answers]')).toBeVisible();
});
