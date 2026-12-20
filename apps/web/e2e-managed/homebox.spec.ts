/**
 * A Whombat Home box in the hosted app (docs/decisions/home.md, multi-box.md): the fake world's Home box runs in the
 * page, speaks Home API 2 and answers at its own address (`@whombat/client/home-box-app/fake-world-box`), so these
 * journeys run the apps' own code: Link's code at /add and the letters, an invite from away, the name menu, All
 * Whombats' Inbox, Manage your boxes and People. Mara has one Whombat besides.
 */
import { expect, type Page, test } from '@playwright/test';
import { pushFromCode } from '@whombat/client/managed/boot';
import { notificationClick } from './notification';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');
/** The name menu's own rows (All Whombats lists the homes too). */
const menuRows = (page: Page) => page.locator(':has(> [data-whombat-switcher]) [data-homebox]');
const row = (page: Page, key: string) => menuRows(page).and(page.locator(`[data-homebox="${key}"]`));
const yourHomes = (page: Page) => page.getByRole('region', { name: 'Your homes' });

/** Mara signed in with one Whombat, and the Home box of `scenario` in place (its record loads on the reload). */
async function signedIn(page: Page, scenario: 'fresh' | 'shared', backupLate = false) {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await homeBox(page, 'scenario', scenario, { backupLate });
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
}

test('a Home notification opens that home in place and never substitutes another one', async ({ page }) => {
  await signedIn(page, 'fresh');
  const box = await claimHomeByLink(page);
  await page.goto('/homebox/homes');
  await expect(page.getByTestId('home-entry-list')).toBeVisible();
  const endpoint = 'https://push.example.com/home';
  const device = 'house';
  await page.evaluate(
    ({ box, endpoint, device }) => {
      localStorage.setItem('whombat:home-push', JSON.stringify({ [box]: { endpoint, device } }));
    },
    { box, endpoint, device },
  );
  const click = (device: string) =>
    `/homebox?push=backup&ref=${'r'.repeat(22)}&from=${pushFromCode(endpoint, device)}`;
  await notificationClick(page, click(device));
  await expect(page).toHaveURL(`/homebox/${box}/settings`, { timeout: 20_000 });
  await page.goBack();
  await expect(page).toHaveURL('/homebox/homes');
  await page.goto(click('unknown'));
  await expect(page).toHaveURL('/homebox/homes');
});

test('a new home: added with its Link code, claimed at its own address, listed once, forgotten and removed', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signedIn(page, 'fresh');

  const key =
    await test.step('Add a box takes its Link code, then its letters: she is the owner', async () => {
      const key = await claimHomeByLink(page);
      await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
        timeout: 20_000,
      });
      expect((await homeBox<{ people: { name: string; role: string }[] }>(page, 'state')).people).toEqual([
        expect.objectContaining({ name: 'Mara Okafor', role: 'owner' }),
      ]);
      return key;
    });

  await test.step('the name menu lists it once, with its line, and opens it', async () => {
    await page.goto('/all');
    await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
    await switcher(page).click();
    await expect(row(page, key)).toHaveCount(1);
    await expect(row(page, key)).toContainText('Linden Lane');
    await row(page, key).click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
  });

  await test.step('All Whombats’ Inbox lists who waits to join it, the sidebar counts it, and the row opens People', async () => {
    await page.goto('/all/inbox');
    const inbox = page.locator('[data-all-whombats-sidebar] [data-nav="needsYou"]');
    const counted = async () => Number(/\d+/.exec((await inbox.getAttribute('aria-label')) ?? '')?.[0] ?? 0);
    const joins = page.locator(`[data-home-inbox-row="joins"][data-homebox="${key}"]`);
    await expect(page.locator('[data-screen="inbox"]')).toBeVisible({ timeout: 30_000 });
    // The home has been read once its devices' row shows (the fresh home has devices that need a look).
    await expect(page.locator(`[data-home-inbox-row="devices"][data-homebox="${key}"]`)).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(joins).toHaveCount(0);
    const before = await counted();
    await homeBox(page, 'otherJoins', { name: 'Sanne Visser', kind: 'phone' });
    await expect(joins).toHaveCount(1, { timeout: 30_000 });
    await expect.poll(counted, { timeout: 20_000 }).toBe(before + 1);
    await joins.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/people`), { timeout: 20_000 });
  });

  await test.step('Manage your boxes lists it under Your homes, seen at its own address; Open opens it', async () => {
    await page.goto('/whombats');
    const home = yourHomes(page).locator(`[data-homebox="${key}"]`);
    await expect(home).toHaveCount(1, { timeout: 30_000 });
    await expect(home).toContainText('Linden Lane');
    await expect(home).toHaveAttribute('data-seen', 'open', { timeout: 30_000 });
    await yourHomes(page).getByRole('link', { name: 'Open Linden Lane' }).click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
  });

  await test.step('out of reach, its row says it is away', async () => {
    await page.goto('/whombats');
    const home = yourHomes(page).locator(`[data-homebox="${key}"]`);
    await expect(home).toHaveAttribute('data-seen', 'open', { timeout: 30_000 });
    await homeBox(page, 'reachable', false);
    await page.reload();
    await expect(yourHomes(page).locator(`[data-homebox="${key}"]`)).toHaveAttribute('data-seen', 'away', {
      timeout: 30_000,
    });
    await homeBox(page, 'reachable', true);
  });

  await test.step('Forget on this browser: Link still lists it, the name menu no longer does', async () => {
    await page.goto('/whombats');
    await expect(yourHomes(page)).toContainText('Linden Lane', { timeout: 30_000 });
    await yourHomes(page).getByRole('button', { name: 'More for Linden Lane' }).click();
    await yourHomes(page)
      .getByRole('button', { name: /^Forget on this browser/ })
      .click();
    await yourHomes(page).getByRole('dialog').getByRole('button', { name: 'Forget it' }).click();
    await expect(yourHomes(page)).toContainText('Linden Lane');
    await expect(yourHomes(page).locator(`[data-homebox="${key}"]`)).toHaveCount(0, { timeout: 20_000 });
  });

  await test.step('Remove from Whombat Link, asked first: Your homes is gone', async () => {
    await yourHomes(page).getByRole('button', { name: 'More for Linden Lane' }).click();
    await yourHomes(page)
      .getByRole('button', { name: /^Remove from Whombat Link/ })
      .click();
    await yourHomes(page).getByRole('dialog').getByRole('button', { name: 'Remove it' }).click();
    await expect(yourHomes(page)).toHaveCount(0, { timeout: 20_000 });
  });
});

test('a shared home: her invite lets this browser in at its own address; she sees names and roles only, and leaves', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signedIn(page, 'shared');

  const key =
    await test.step('the invite from her phone, opened here, lets this browser in as a member', async () => {
      const link = await homeBox<string>(page, 'invite', { name: 'Mara Okafor', role: 'member' });
      await page.goto(`/home/join${new URL(link).hash}`);
      const done = page.locator('[data-add-box="done"]');
      await expect(done).toBeVisible({ timeout: 30_000 });
      // The passkey is offered first; Not now leaves it for later and shows Open.
      await done.getByRole('button', { name: 'Not now' }).click();
      await done.locator('[data-add-box-open]').click();
      await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'member', {
        timeout: 20_000,
      });
      return decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
    });

  await test.step('People: everyone’s names and roles, nobody’s ways in, no invites or joins', async () => {
    await page.getByRole('link', { name: /^People/ }).click();
    await expect(page.locator('[data-home-people]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-home-everyone] [data-home-person]')).toHaveCount(3, { timeout: 20_000 });
    await expect(
      page.locator('[data-home-everyone] [data-home-person]').filter({ hasText: 'Ines Rahman' }),
    ).toHaveAttribute('data-home-role', 'owner');
    await expect(page.locator('[data-home-everyone] [data-home-way]')).toHaveCount(0);
    await expect(page.locator('[data-home-people]')).not.toContainText('Office Whombat');
    await expect(page.locator('[data-home-invites]')).toHaveCount(0);
    await expect(page.locator('[data-home-joins]')).toHaveCount(0);
  });

  await test.step('the name menu lists it once', async () => {
    await page.goto('/all');
    await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
    await switcher(page).click();
    await expect(row(page, key)).toHaveCount(1);
    await page.keyboard.press('Escape');
  });

  await test.step('she leaves, asked first: the home lets her go and the menu forgets it', async () => {
    await page.goto(`/homebox/${key}`);
    await page.getByRole('link', { name: /^People/ }).click();
    await page.locator('[data-home-leave]').click();
    await page.locator('[data-home-confirm-go]').click();
    await expect
      .poll(async () =>
        (await homeBox<{ people: { name: string }[] }>(page, 'state')).people.map((p) => p.name),
      )
      .not.toContain('Mara Okafor');
    await page.goto('/all');
    await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
    await switcher(page).click();
    await expect(row(page, key)).toHaveCount(0, { timeout: 20_000 });
  });
});

for (const theme of ['light', 'dark'] as const) {
  test(`Home backup in Manage and Inbox (${theme})`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await signedIn(page, 'fresh', true);
    const key = await claimHomeByLink(page);
    await page.goto('/whombats');
    const home = yourHomes(page).locator(`[data-homebox="${key}"]`);
    await expect(home).toContainText('Backup late', { timeout: 30_000 });
    await expect(home).toContainText('went back');
    await home.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`manage-${theme}.png`) });
    await page.goto('/all/inbox');
    const row = page.locator(`[data-home-inbox-row="backup"][data-homebox="${key}"]`);
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`inbox-${theme}.png`) });
    await row.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}/settings`), { timeout: 20_000 });
    await expect(page.locator('[data-home-box-row="backups"]')).toBeVisible();
  });
}
