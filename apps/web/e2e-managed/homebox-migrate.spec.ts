/**
 * Moving a Whombat Home box from Home Assistant (`docs/design-handoff/home-migrate/`), in the hosted app against the
 * fake world: the Home box runs in the page, answers at its own address and keeps the move, and Mara's Whombat reaches
 * the made-up Home Assistant (Linden Lane). The move opens on the address and token and asks her Whombat nothing until
 * she picks a Home Assistant through it. The journey runs the apps' own code from Add a box through Connect, Bring in
 * and Take over; a reload at each stage opens the move where the Home box says it stands; then she hands a room back
 * and, after being asked once, everything.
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

/** The page of the move that shows now. */
const step = (page: Page, name: string) => page.locator(`[data-home-migrate-step="${name}"]`);

test('the owner moves from Home Assistant: Connect once asked, Bring in, Take over, reloads, Hand back', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await oneWhombat(page, 'fresh');

  const key =
    await test.step('Add a box claims it with its Link code and letters; its move opens', async () => {
      const key = await claimHomeByLink(page);
      await page.goto(`/homebox/${key}/migrate`);
      return key;
    });

  await test.step('Connect opens on the address and token, with no Home Assistant looked for yet', async () => {
    const connect = step(page, 'connect');
    await expect(connect).toBeVisible({ timeout: 30_000 });
    await expect(connect.locator('[data-home-migrate-ha-url]')).toBeVisible();
    await expect(connect.locator('[data-home-migrate-ha-token]')).toBeVisible();
    await expect(page.locator('[data-home-migrate-ha-state]')).toHaveCount(0);
    expect(await moveState(page)).toBe('not_started');
  });

  await test.step('picked through her Whombat: Linden Lane works, chosen by itself; Continue hands over a token', async () => {
    await page.locator('[data-home-migrate-from-whombats]').click();
    const works = page.locator('[data-home-migrate-ha-state="works"]');
    await expect(works).toHaveCount(1, { timeout: 30_000 });
    await expect(works).toContainText('Linden Lane');
    // The address and token stay one press away.
    await expect(page.locator('[data-home-migrate-manual]').first()).toBeVisible();
    const go = page.locator('[data-home-migrate-primary="connect"]');
    await expect(go).toBeEnabled({ timeout: 20_000 });
    await go.click();
    await expect(step(page, 'bring_in')).toBeVisible({ timeout: 30_000 });
    expect(await moveState(page)).toBe('setting_up');
    expect(
      (await homeBox<{ homeAssistant: { url: string } | null }>(page, 'migration'))?.homeAssistant,
    ).not.toBeNull();
  });

  await test.step('a reload on Bring in opens Bring in again, read again from the Home box', async () => {
    await page.reload();
    await expect(step(page, 'bring_in')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-home-migrate-card="devices"]')).toBeVisible({ timeout: 30_000 });
    expect(await moveState(page)).toBe('setting_up');
  });

  await test.step('Bring in shows what comes in; its button brings the home in and pauses control', async () => {
    const bringIn = step(page, 'bring_in');
    await expect(bringIn.locator('[data-home-migrate-card="devices"]')).toBeVisible({ timeout: 30_000 });
    await expect(bringIn.locator('[data-home-migrate-card="left-out"]')).toBeVisible();
    // Nothing comes in by reading it.
    expect(await moveState(page)).toBe('setting_up');
    const bring = page.locator('[data-home-migrate-primary="bring-in"]');
    await expect(bring).toContainText(/Bring in \d+ devices?/);
    await expect(bring).toBeEnabled({ timeout: 20_000 });
    await bring.click();
    const broughtIn = step(page, 'brought_in');
    await expect(broughtIn).toBeVisible({ timeout: 30_000 });
    await expect(
      broughtIn.locator('[data-home-migrate-guess] [data-home-migrate-change]').first(),
    ).toBeVisible({
      timeout: 20_000,
    });
    // Until Take over, Home only reads.
    await expect.poll(() => moveState(page), { timeout: 20_000 }).toBe('shadow');
    await page.locator('[data-home-migrate-primary="brought-in"]').click();
    await expect(step(page, 'take_over')).toBeVisible({ timeout: 30_000 });
  });

  await test.step('paused, Rooms says Home only reads; its card and a reload open Take over', async () => {
    await page.goto(`/homebox/${key}`);
    const card = page.locator('[data-home-migrate-card="reads"]');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.locator('[data-home-migrate-card-open]').click();
    await expect(step(page, 'take_over')).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await expect(step(page, 'take_over')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-home-migrate-take="control"]')).toHaveAttribute(
      'data-home-migrate-take-show',
      'ready',
      { timeout: 20_000 },
    );
    expect(await moveState(page)).toBe('shadow');
  });

  await test.step('one button takes over control, each room and the energy manager: Home runs it', async () => {
    await page.locator('[data-home-migrate-primary="take-over"]').click();
    await expect(step(page, 'runs')).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => moveState(page), { timeout: 20_000 }).toBe('done');
    await expect(page.locator('[data-home-migrate-card="rest"]')).toHaveCount(0);
  });

  await test.step('a reload while Home runs it opens the same page, and control stays Home’s', async () => {
    await page.reload();
    await expect(step(page, 'runs')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-home-migrate-hand-back]').first()).toBeVisible({ timeout: 20_000 });
    expect(await moveState(page)).toBe('done');
  });

  await test.step('Hand back one room: it is Home Assistant’s again, with Take over the rest', async () => {
    const back = page.locator('[data-home-migrate-hand-back]').first();
    const room = (await back.getAttribute('data-home-migrate-hand-back')) ?? '';
    expect(room).not.toBe('');
    await back.click();
    await expect(page.locator(`[data-home-migrate-take="${room}"]`)).toHaveAttribute(
      'data-home-migrate-take-show',
      'handed',
      { timeout: 30_000 },
    );
    await expect(page.locator('[data-home-migrate-card="rest"] [data-home-migrate-take-rest]')).toBeVisible();
  });

  await test.step('Hand back everything, asked once: Home only reads again', async () => {
    await page.locator('[data-home-migrate-everything]').click();
    const dialog = page.locator('[data-home-migrate-dialog="hand-back"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-home-migrate-everything-confirm]').click();
    await expect(dialog).toHaveCount(0, { timeout: 30_000 });
    await expect(step(page, 'take_over')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-home-migrate-primary="take-over"]')).toBeEnabled({ timeout: 20_000 });
    await expect.poll(() => moveState(page), { timeout: 20_000 }).toBe('shadow');
  });

  await test.step('Settings says where the move stands and leads back into it', async () => {
    await page.goto(`/homebox/${key}/settings?section=connections`);
    const row = page.locator('[data-home-box-row="migrate"]');
    await expect(row).toBeVisible({ timeout: 30_000 });
    const open = row.locator('[data-home-migrate-row]');
    await expect(open).toHaveAttribute('data-home-migrate-row', 'shadow');
    await open.click();
    await expect(step(page, 'take_over')).toBeVisible({ timeout: 30_000 });
  });
});

test('a member opening the move sees it isn’t theirs', async ({ page }) => {
  test.setTimeout(180_000);
  await oneWhombat(page, 'shared');
  const link = await homeBox<string>(page, 'invite', { name: 'Mara Okafor', role: 'member' });
  await page.goto(`/home/join${new URL(link).hash}`);
  const done = page.locator('[data-add-box="done"]');
  await expect(done).toBeVisible({ timeout: 30_000 });
  // The passkey is offered first; Not now leaves it for later and shows Open.
  await done.getByRole('button', { name: 'Not now' }).click();
  await done.locator('[data-add-box-open]').click();
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'member', { timeout: 20_000 });
  const key = decodeURIComponent(/\/homebox\/([^/?#]+)/.exec(page.url())?.[1] ?? '');
  await page.goto(`/homebox/${key}/migrate`);
  await expect(page.locator('[data-home-migrate="member"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-home-migrate-step]')).toHaveCount(0);
});
