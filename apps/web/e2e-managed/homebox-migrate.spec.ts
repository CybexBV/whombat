/**
 * Moving a Whombat Home box from Home Assistant (docs/decisions/home.md), in the hosted app against the fake world: the
 * Home box runs in the page and keeps the move, and Mara's Whombat reaches the made-up Home Assistant (Linden Lane), so
 * the journey runs the apps' own code from Add a box through the four steps, Shadow, Take over and Hand back.
 */
import { expect, type Page, test } from '@playwright/test';
import { claimFresh, fake, fresh, homeBox, signIn } from './support';

const switcher = (page: Page) => page.locator('[data-whombat-switcher]');

/** Mara signed in with one Whombat, the Home box of `scenario` on its network, on All Whombats. */
async function oneWhombat(page: Page, scenario: 'fresh' | 'shared'): Promise<void> {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await homeBox(page, 'scenario', scenario);
  await page.goto('/all');
  await expect(page.locator('[data-all-whombats-sidebar]')).toBeVisible({ timeout: 30_000 });
}

/** Name menu → Add a box → A Whombat Home, the letters on its screen through her one Whombat, then Join. */
async function joinHome(page: Page) {
  await switcher(page).click();
  await page.getByRole('button', { name: 'Add a box' }).click();
  await page.locator('[data-add-box-choice="home"]').click();
  await expect(page.locator('[data-add-box="home"]')).toBeVisible();
  await expect(page.locator('[data-add-box-found]')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-add-box-letters]').fill((await homeBox<string>(page, 'letters')) ?? '');
  await page.locator('[data-add-box-name]').fill('Mara Okafor');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
}

/** The Home box's key, from its pages' address. */
function keyOf(page: Page): string {
  return decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
}

/** Where the move stands, as the fake Home box keeps it. */
async function moveState(page: Page): Promise<string | undefined> {
  return (await homeBox<{ state: string } | null>(page, 'migration'))?.state;
}

test('the owner moves from Home Assistant: four steps, Shadow, Take over a room, Hand back everything', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await oneWhombat(page, 'fresh');

  await test.step('Add a box says her Whombat reaches a Home Assistant, and Open goes into the move', async () => {
    await joinHome(page);
    const done = page.locator('[data-add-box="done"]');
    await expect(done).toContainText('You’re the owner of Linden Lane.', { timeout: 20_000 });
    await expect(done.locator('[data-add-box-ha]')).toContainText('Linden Lane', { timeout: 20_000 });
    // An owner is offered the Home box's own Link first; Not now leaves it off and shows Open.
    const notNow = done.getByRole('button', { name: 'Not now' });
    await expect(done.locator('[data-add-box-open]').or(notNow)).toBeVisible({ timeout: 20_000 });
    if (await notNow.isVisible()) await notNow.click();
    await done.locator('[data-add-box-open]').click();
    await expect(page).toHaveURL(/\/homebox\/12D3KooW[^/]+\/migrate/, { timeout: 20_000 });
  });
  const key = keyOf(page);

  await test.step('step 1: Linden Lane works through her Whombat, picked by itself; Continue hands over a token', async () => {
    const pick = page.locator('[data-home-migrate-step="home_assistant"]');
    await expect(pick).toBeVisible({ timeout: 20_000 });
    const works = pick.locator('[data-home-migrate-ha-state="works"]');
    await expect(works).toHaveCount(1, { timeout: 20_000 });
    await expect(works).toContainText('Linden Lane');
    await expect(works).toHaveAttribute('aria-checked', 'true');
    await page.locator('[data-home-migrate-continue]').click();
    await expect(page.locator('[data-home-migrate-step="bring_in"]')).toBeVisible({ timeout: 20_000 });
    expect(await moveState(page)).toBe('setting_up');
  });

  await test.step('step 2: Bring in reads at once, and its button brings the home in', async () => {
    const step = page.locator('[data-home-migrate-step="bring_in"]');
    await expect(step.locator('[data-home-migrate-group="devices"]')).toBeVisible({ timeout: 20_000 });
    await expect(step.locator('[data-home-migrate-group="left"]')).toBeVisible();
    const bring = step.locator('[data-home-migrate-continue]');
    await expect(bring).toContainText(/Bring in \d+ devices/);
    await bring.click();
    await expect(page.locator('[data-home-migrate-step="rooms"]')).toBeVisible({ timeout: 20_000 });
  });

  await test.step('step 3: one guess answered Right, then Continue', async () => {
    const step = page.locator('[data-home-migrate-step="rooms"]');
    const guess = step
      .locator('[data-home-migrate-guess]')
      .filter({ has: page.locator('[data-home-migrate-right]') });
    await expect(guess.first()).toBeVisible({ timeout: 20_000 });
    const item = (await guess.first().getAttribute('data-home-migrate-guess')) ?? '';
    const answered = step.locator(`[data-home-migrate-guess="${item}"]`);
    await answered.locator('[data-home-migrate-right]').click();
    await expect(answered.locator('[data-home-migrate-right]')).toHaveCount(0, { timeout: 20_000 });
    await expect(answered).toContainText('Checked');
    await step.locator('[data-home-migrate-continue]').click();
    await expect(page.locator('[data-home-migrate-step="choose"]')).toBeVisible({ timeout: 20_000 });
  });

  await test.step('step 4: Start Shadow, and Home listens', async () => {
    await page.locator('[data-home-migrate-start-shadow]').click();
    const shadow = page.locator('[data-home-migrate-screen="shadow"]');
    await expect(shadow).toBeVisible({ timeout: 20_000 });
    await expect(shadow.locator('[data-home-migrate-day="today"]')).toBeVisible({ timeout: 20_000 });
    await expect(shadow.locator('[data-home-migrate-ready]')).toHaveCount(0);
    expect(await moveState(page)).toBe('shadow');
  });

  await test.step('after seven good days Home offers to take over', async () => {
    await homeBox(page, 'goodDays', 7);
    const ready = page.locator('[data-home-migrate-ready]');
    await expect(ready).toBeVisible({ timeout: 20_000 });
    // The week is read again on the next load: the good days the fake added at once show there.
    await page.reload();
    await expect(page.locator('[data-home-migrate-day="good"]')).toHaveCount(7, { timeout: 30_000 });
    await ready.locator('[data-home-migrate-take]').click();
    await expect(page.locator('[data-home-migrate-screen="take_over"]')).toBeVisible({ timeout: 20_000 });
  });

  await test.step('Take over: control first, then one room, which she hands back', async () => {
    const control = page.locator('[data-home-migrate-stage="control"]');
    const rooms = page.locator('[data-home-migrate-stage="rooms"]');
    await expect(control).toHaveAttribute('data-home-migrate-stage-state', 'now');
    await expect(rooms).toHaveAttribute('data-home-migrate-stage-state', 'wait');
    await control.locator('[data-home-migrate-take="control"]').click();
    await expect(control).toHaveAttribute('data-home-migrate-stage-state', 'done', { timeout: 20_000 });
    await expect(rooms).toHaveAttribute('data-home-migrate-stage-state', 'now');
    expect(await moveState(page)).toBe('taking_over');

    const bathroom = rooms.locator('[data-home-migrate-group="bathroom"]');
    await expect(bathroom).toHaveAttribute('data-home-migrate-group-state', 'ready');
    await bathroom.locator('[data-home-migrate-take-group="bathroom"]').click();
    await expect(bathroom).toHaveAttribute('data-home-migrate-group-state', 'taken', { timeout: 20_000 });
    await bathroom.locator('[data-home-migrate-hand-back-group="bathroom"]').click();
    await expect(bathroom).toHaveAttribute('data-home-migrate-group-state', 'ready', { timeout: 20_000 });
  });

  await test.step('Hand back everything, asked first, and Home listens again', async () => {
    await page.locator('[data-home-migrate-everything]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-home-migrate-everything-yes]').click();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator('[data-home-migrate-screen="shadow"]')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => moveState(page)).toBe('shadow');
  });

  await test.step('Settings and Home say where the move stands, and lead back into it', async () => {
    await page.goto(`/homebox/${key}/settings`);
    const row = page.locator('[data-home-box-row="migrate"]');
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-home-box-row="home-assistant"]')).toContainText('Linden Lane');
    await expect(row.locator('[data-home-migrate-row]')).toHaveAttribute('data-home-migrate-row', 'shadow');
    await page.goto(`/homebox/${key}`);
    const card = page.locator('[data-home-migrate-card="shadow"]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.locator('[data-home-migrate-card-open]').click();
    await expect(page.locator('[data-home-migrate-screen="shadow"]')).toBeVisible({ timeout: 20_000 });
  });
});

test('a member opening the move sees it isn’t theirs', async ({ page }) => {
  test.setTimeout(180_000);
  await oneWhombat(page, 'shared');
  await joinHome(page);
  const waiting = page.locator('[data-add-box="waiting"]');
  await expect(waiting).toBeVisible({ timeout: 20_000 });
  // A member's Add a box offers no move.
  await expect(waiting.locator('[data-add-box-ha]')).toHaveCount(0);
  await waiting.getByRole('button', { name: 'Close' }).click();
  await switcher(page).click();
  const key =
    (await page
      .locator(':has(> [data-whombat-switcher]) [data-homebox][data-reach="waiting"]')
      .getAttribute('data-homebox', { timeout: 20_000 })) ?? '';
  await page.keyboard.press('Escape');
  await homeBox(page, 'ownerAnswers', 'member');
  await switcher(page).click();
  const row = page.locator(`:has(> [data-whombat-switcher]) [data-homebox="${key}"]`);
  await expect(row).toHaveAttribute('data-reach', 'whombat', { timeout: 20_000 });
  await row.click();
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'member', { timeout: 20_000 });
  await page.goto(`/homebox/${key}/migrate`);
  await expect(page.locator('[data-home-migrate="not-yours"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-home-migrate-step]')).toHaveCount(0);
});
