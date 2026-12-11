/**
 * Moving a Whombat Home box from Home Assistant (docs/decisions/home.md), in the hosted app against the fake world: the
 * Home box runs in the page, answers at its own address and keeps the move, and Mara's Whombat reaches the made-up Home
 * Assistant (Linden Lane), so the journey runs the apps' own code from Add a box through the four steps, Shadow, Take
 * over and Hand back.
 */
import { expect, type Page, test } from '@playwright/test';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

/** Mara signed in with one Whombat, and the Home box of `scenario` in place (its record loads on the reload). */
async function oneWhombat(page: Page, scenario: 'fresh' | 'shared'): Promise<void> {
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await homeBox(page, 'scenario', scenario);
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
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

  const key =
    await test.step('Add a box claims it with its Link code and letters; its move opens', async () => {
      const key = await claimHomeByLink(page);
      await page.goto(`/homebox/${key}/migrate`);
      return key;
    });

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
  const link = await homeBox<string>(page, 'invite', { name: 'Mara Okafor', role: 'member' });
  await page.goto(`/home/join${new URL(link).hash}`);
  const done = page.locator('[data-add-box="done"]');
  await expect(done).toBeVisible({ timeout: 30_000 });
  // A member's Add a box offers no move.
  await expect(done.locator('[data-add-box-ha]')).toHaveCount(0);
  // The passkey is offered first; Not now leaves it for later and shows Open.
  await done.getByRole('button', { name: 'Not now' }).click();
  await done.locator('[data-add-box-open]').click();
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'member', { timeout: 20_000 });
  const key = decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
  await page.goto(`/homebox/${key}/migrate`);
  await expect(page.locator('[data-home-migrate="not-yours"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-home-migrate-step]')).toHaveCount(0);
});
