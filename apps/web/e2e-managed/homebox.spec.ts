/**
 * A Whombat Home box in the hosted app (docs/decisions/home.md): the fake world's Home box runs in the page and speaks
 * Home API 2 (`@whombat/client/home-box-app/fake-world-box`), so these journeys run the apps' own code, from Add a box
 * through a Whombat's tunnel to People. Mara has two Whombats; the Home box is on both their home networks.
 */
import { expect, type Page, test } from '@playwright/test';
import {
  agreeToTerms,
  type Console,
  claimFresh,
  consoles,
  fake,
  fresh,
  homeBox,
  signIn,
  skipToApp,
} from './support';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');
/** The name menu's own rows (All Whombats lists the Home boxes too). */
const menuRows = (page: Page) => page.locator(':has(> [data-whombat-switcher]) [data-homebox]');
const row = (page: Page, key: string) => menuRows(page).and(page.locator(`[data-homebox="${key}"]`));

/** Mara signed in with two Whombats in All Whombats, and the Home box of `scenario` on their network. */
async function twoWhombats(page: Page, scenario: 'fresh' | 'shared') {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const hq = (await claimFresh(page)).device;
  await fake(page, 'nearby', ['spare']);
  await page.goto('/appliances/claim');
  await expect(page.getByRole('heading', { name: 'We found a Whombat on your network' })).toBeVisible();
  await page
    .getByLabel('Enter the 4 letters from its screen')
    .fill(((await consoles(page)).spare as Console).letters);
  await agreeToTerms(page);
  await page.getByRole('button', { name: 'Claim it' }).click();
  await skipToApp(page);
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 20_000 });
  const spare = (await fake<Record<string, { device: string }>>(page, 'cards')).spare?.device as string;
  await homeBox(page, 'scenario', scenario);
  // All Whombats: the app over every Whombat, whose name menu adds any box.
  await page.goto('/all');
  await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
  return { hq, spare };
}

/** Name menu → Add a box → A Whombat Home. */
async function addHome(page: Page) {
  await switcher(page).click();
  await page.getByRole('button', { name: 'Add a box' }).click();
  await expect(page.locator('[data-add-box="choose"]')).toBeVisible();
  await page.locator('[data-add-box-choice="home"]').click();
  await expect(page.locator('[data-add-box="home"]')).toBeVisible();
}

/** The letters on the Home box's screen, through `device`, under `name`; then Join. */
async function joinByLetters(page: Page, device: string, name: string) {
  await page.getByLabel('Look through').selectOption(device);
  await expect(page.locator('[data-add-box-found]')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-add-box-letters]').fill((await homeBox<string>(page, 'letters')) ?? '');
  await page.locator('[data-add-box-name]').fill(name);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
}

/** The Home box's key, from its pages' address. */
function keyOf(page: Page): string {
  return decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
}

test('a fresh Home box: claimed through one Whombat, the other linked by invite, listed once', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { hq, spare } = await twoWhombats(page, 'fresh');

  await test.step('claim it by its letters', async () => {
    await addHome(page);
    await joinByLetters(page, hq, 'Mara Okafor');
    const done = page.locator('[data-add-box="done"]');
    await expect(done).toContainText('You’re the owner of Linden Lane.', { timeout: 20_000 });
    // An owner is offered the Home box's own Link first; Not now leaves it off and shows Open.
    const notNow = done.getByRole('button', { name: 'Not now' });
    await expect(done.locator('[data-add-box-open]').or(notNow)).toBeVisible({ timeout: 20_000 });
    if (await notNow.isVisible()) await notNow.click();
    await done.locator('[data-add-box-open]').click();
    await expect(page).toHaveURL(/\/homebox\/12D3KooW/, { timeout: 20_000 });
    await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
      timeout: 20_000,
    });
  });
  const key = keyOf(page);

  await test.step('link the second Whombat with an invite for herself', async () => {
    await page.getByRole('link', { name: /^People/ }).click();
    await expect(page.locator('[data-home-people]')).toBeVisible({ timeout: 20_000 });
    await page.locator('[data-home-invite-make]').click();
    const form = page.locator('[data-home-invite-form]');
    await form.locator('[data-home-invite-for]').selectOption({ label: 'Mara Okafor (you)' });
    // The segmented choice's label sits over its radio.
    await form
      .locator('label')
      .filter({ has: page.getByRole('radio', { name: 'A Whombat' }) })
      .click();
    await expect(form.getByRole('radio', { name: 'A Whombat' })).toBeChecked();
    await form.getByRole('button', { name: 'Make the invite' }).click();
    const link =
      (await page.locator('[data-home-invite-made] [data-home-invite-link]').textContent())?.trim() ?? '';
    expect(link).toContain(`#${key}.`);
    await page.getByRole('button', { name: 'Done' }).click();

    // From All Whombats, where every Whombat of hers is reachable to choose from.
    await page.goto('/all');
    await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
    await addHome(page);
    await page.locator('[data-add-box-invite]').click();
    const invite = page.locator('[data-add-box="invite"]');
    await invite.locator('[data-add-box-invite-link]').fill(link);
    await invite.getByLabel('Look through').selectOption(spare);
    await invite.getByRole('button', { name: 'Use the invite' }).click();
    await expect(invite).toHaveCount(0, { timeout: 20_000 });
    await expect
      .poll(async () => {
        const state = await homeBox<{ people: { ways: { kind: string; device: string | null }[] }[] }>(
          page,
          'state',
        );
        return state.people[0]?.ways.flatMap((w) => (w.kind === 'whombat' ? [w.device] : [])).sort();
      })
      .toEqual([hq, spare].sort());
  });

  await test.step('two Whombats reach it, and it shows once', async () => {
    await page.goto('/all');
    await expect(page.locator('[data-all-homeboxes]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(`[data-all-homeboxes] [data-homebox="${key}"]`)).toHaveCount(1);
    await switcher(page).click();
    await expect(row(page, key)).toHaveCount(1);
    await expect(row(page, key)).toContainText('Linden Lane');
    await row(page, key).click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
  });

  await test.step('Manage your Whombats lists it under Your homes, and Open opens it', async () => {
    await page.goto('/whombats');
    const homes = page.getByRole('region', { name: 'Your homes' });
    await expect(homes.locator(`[data-homebox="${key}"]`)).toHaveCount(1, { timeout: 30_000 });
    await expect(homes).toContainText('Linden Lane');
    await homes.getByRole('button', { name: 'Open Linden Lane' }).click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
    await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
      timeout: 20_000,
    });
  });

  await test.step('someone else joins and the owner says yes', async () => {
    await page.getByRole('link', { name: /^People/ }).click();
    await expect(page.locator('[data-home-people]')).toBeVisible({ timeout: 20_000 });
    const code = await homeBox<string>(page, 'otherJoins', { name: 'Sanne Visser', kind: 'phone' });
    const join = page.locator('[data-home-joins] [data-home-join]').filter({ hasText: 'Sanne Visser' });
    await expect(join).toBeVisible({ timeout: 20_000 });
    await expect(join.locator('[data-home-join-code]')).toContainText(code);
    await expect(page.locator('[data-home-join-count]')).toHaveAttribute('data-home-join-count', '1');
    await join.locator('[data-home-join-approve="member"]').click();
    const sanne = page.locator('[data-home-everyone] [data-home-person]').filter({ hasText: 'Sanne Visser' });
    await expect(sanne).toHaveAttribute('data-home-role', 'member', { timeout: 20_000 });
    // Her way in shows by kind and dates only, never what she called it.
    await expect(sanne.locator('[data-home-way]')).toHaveCount(1);
    await expect(sanne.locator('[data-home-way]')).toHaveAttribute('data-home-way-kind', 'phone');
    await expect(sanne.locator('[data-home-way]')).toContainText('Phone');
    await expect(sanne).not.toContainText('Sanne’s phone');
    await expect(page.locator('[data-home-joins] [data-home-join]')).toHaveCount(0);
  });

  await test.step('out of reach: grey dot, can’t reach it now', async () => {
    await page.goto('/all');
    await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
    await homeBox(page, 'reachable', false);
    await switcher(page).click();
    await expect(row(page, key)).toHaveAttribute('data-reach', 'unreachable', { timeout: 20_000 });
    await expect(row(page, key)).toHaveAttribute('data-dot', 'off');
    await expect(row(page, key)).toContainText('Can’t reach it now');
  });

  await test.step('out of reach, Remove on Manage your Whombats takes it off all the same', async () => {
    await page.goto('/whombats');
    const homes = page.getByRole('region', { name: 'Your homes' });
    await expect(homes.locator(`[data-homebox="${key}"]`)).toHaveAttribute('data-reach', 'unreachable', {
      timeout: 30_000,
    });
    await homes.getByRole('button', { name: 'More for Linden Lane' }).click();
    await homes.getByRole('button', { name: 'Remove', exact: true }).click();
    await homes.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Your homes' })).toHaveCount(0, { timeout: 20_000 });
    // Both Whombats let go of it, not only the page: neither carries it for her any more.
    await expect
      .poll(async () => {
        const state = await homeBox<{ people: { ways: { kind: string }[] }[] }>(page, 'state');
        return state.people[0]?.ways.filter((w) => w.kind === 'whombat').length;
      })
      .toBe(0);
  });
});

test('a shared Home box: Mara joins, waits for Ines’s yes, sees names and roles only, and leaves', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { hq } = await twoWhombats(page, 'shared');
  let key = '';

  await test.step('join by the letters and wait for the owner', async () => {
    await addHome(page);
    await joinByLetters(page, hq, 'Mara Okafor');
    const waiting = page.locator('[data-add-box="waiting"]');
    await expect(waiting).toBeVisible({ timeout: 20_000 });
    await expect(waiting).toContainText('Waiting for the owner’s yes');
    const state = await homeBox<{ joins: { code: string; from: string }[] }>(page, 'state');
    const mine = state.joins.find((j) => j.from === 'app');
    expect(mine).toBeTruthy();
    await expect(waiting.locator('[data-add-box-code]')).toHaveText(mine?.code ?? '');
    await waiting.getByRole('button', { name: 'Close' }).click();
    await expect(waiting).toHaveCount(0);

    await switcher(page).click();
    const waits = menuRows(page).and(page.locator('[data-reach="waiting"]'));
    await expect(waits).toHaveCount(1, { timeout: 20_000 });
    await expect(waits).toContainText('Waiting for the owner’s yes');
    await expect(waits).toHaveAttribute('data-dot', 'none');
    key = (await waits.getAttribute('data-homebox')) ?? '';
    await page.keyboard.press('Escape');
  });

  await test.step('the owner says yes from her phone, and the home opens', async () => {
    await homeBox(page, 'ownerAnswers', 'member');
    await switcher(page).click();
    await expect(row(page, key)).toHaveAttribute('data-reach', 'whombat', { timeout: 20_000 });
    await row(page, key).click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
    await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'member', {
      timeout: 20_000,
    });
  });

  await test.step('People: names and roles, nobody’s Whombats', async () => {
    await page.getByRole('link', { name: /^People/ }).click();
    const people = page.locator('[data-home-people]');
    await expect(people).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-home-everyone] [data-home-person]')).toHaveCount(3, { timeout: 20_000 });
    await expect(
      page.locator('[data-home-everyone] [data-home-person]').filter({ hasText: 'Ines Rahman' }),
    ).toHaveAttribute('data-home-role', 'owner');
    await expect(people).toContainText('Only the owner sees how others get in.');
    await expect(page.locator('[data-home-everyone] [data-home-way]')).toHaveCount(0);
    await expect(people).not.toContainText('Home Whombat');
    await expect(people).not.toContainText('Office Whombat');
    await expect(page.locator('[data-home-invites]')).toHaveCount(0);
    await expect(page.locator('[data-home-joins]')).toHaveCount(0);
  });

  await test.step('leave: asked first, then the home is gone', async () => {
    await page.locator('[data-home-leave]').click();
    await page.locator('[data-home-confirm-go]').click();
    await expect
      .poll(async () => (await homeBox<{ people: unknown[] }>(page, 'state')).people.length)
      .toBe(2);
    await expect(page).not.toHaveURL(new RegExp(`/homebox/${key}`), { timeout: 20_000 });
    await switcher(page).click();
    await expect(row(page, key)).toHaveCount(0, { timeout: 20_000 });
  });
});
