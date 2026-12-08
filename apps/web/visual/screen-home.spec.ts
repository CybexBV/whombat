/**
 * Home's controls on a screen, end to end on the simulator (docs/decisions/home.md): the fixture world's kitchen wall
 * (`/use-as-screen?as=kitchenwall`, a Shelly Wall Display XL at 1280 × 752, the 8 × 5 grid) drawn by the web app's
 * screen page against the fake box and its Home box. It switches a light in the living room, another room than the
 * screen's own; moves a living room blind; finds the gate's Open behind the unlock until the PIN is typed; sets the
 * kitchen's Dinner scene from its scene buttons; and sees everything grey while an owner pauses control. Each step is a picture: attached to the test, and written as PNG files
 * when `SCREEN_HOME_SHOTS` names a folder. No baselines: what it checks is what the screen says. The clock runs (the
 * pacing of what a screen sends counts real time), so the pictures' clock shows when they were taken.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './support/harness';

const SHOTS = process.env.SCREEN_HOME_SHOTS;
/** The fixture box's PIN (`deskSeed('pinned')`). */
const PIN = '246810';

/**
 * The kitchen wall's widgets (`fakeKitchenWallLayout`): the kitchen, the living room's blinds and lights, the gate, the
 * kitchen's scenes.
 */
const KITCHEN = '[data-widget="w_wall0"]';
const BLINDS = '[data-widget="w_wall1"]';
const GATE = '[data-widget="w_wall5"]';
const LIGHTS = '[data-widget="w_wall6"]';
const SCENES = '[data-widget="w_wall7"]';

async function openWall(page: Page) {
  await page.setViewportSize({ width: 1280, height: 752 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    localStorage.setItem('whombat:theme', 'dark');
    localStorage.setItem('whombat:fixture-desk', 'screens');
    localStorage.setItem('whombat:fixture-homebox', 'paired');
  });
  await page.goto('/use-as-screen?as=kitchenwall');
  await page.locator(`[data-screen-mode="screen"] ${KITCHEN}`).waitFor();
}

async function shot(page: Page, info: TestInfo, name: string) {
  // The switches' knobs glide; a moment for them to stop.
  await page.waitForTimeout(400);
  const png = await page.screenshot();
  await info.attach(name, { body: png, contentType: 'image/png' });
  if (SHOTS) {
    await mkdir(SHOTS, { recursive: true });
    await writeFile(join(SHOTS, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`), png);
  }
}

test.describe('Home’s controls on the kitchen wall', () => {
  test('the 8 × 5 kitchen page draws its Home widgets with their controls', async ({ page }, info) => {
    await openWall(page);
    const screen = page.locator('[data-screen-mode="screen"] [data-screen]');
    // The kitchen page's eight widgets on the wall's grid.
    await expect(screen.locator('[data-widget^="w_wall"]')).toHaveCount(8);
    await expect(page.locator(KITCHEN).getByRole('switch', { name: 'Ceiling' })).toBeVisible();
    await expect(page.locator(KITCHEN).getByRole('button', { name: 'Raise set point' })).toBeVisible();
    await expect(page.locator(LIGHTS).getByRole('switch')).toHaveCount(4);
    await expect(
      page.locator(BLINDS).getByRole('slider', { name: 'Left blind, how far closed' }),
    ).toBeVisible();
    await expect(page.locator(GATE).getByRole('button', { name: /Unlock to open/ })).toBeVisible();
    await shot(page, info, 'Kitchen wall · Kitchen page');

    // Opened big, the kitchen's dimmers get their sliders beside their switches.
    await page.locator(KITCHEN).getByRole('button', { name: 'Kitchen' }).first().click();
    const big = page.locator(`${KITCHEN}[data-widget]`).last();
    await expect(big.getByRole('slider', { name: 'Ceiling brightness' })).toBeVisible();
    await shot(page, info, 'Kitchen wall · Kitchen opened big');
  });

  test('switches a living room light, moves a living room blind and sets the heating from the kitchen', async ({
    page,
  }, info) => {
    await openWall(page);
    const ceiling = page.locator(LIGHTS).getByRole('switch', { name: 'Ceiling' });
    await expect(ceiling).toHaveAttribute('aria-checked', 'false');
    await ceiling.click();
    // On once the light reports it, as the screen reads it again.
    await expect(ceiling).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[data-home-row="living-room-ceiling"]')).toContainText(/On/);

    // The left blind from 30 % to 70 % closed: dragged and let go, it is sent once.
    const slider = page.locator(BLINDS).getByRole('slider', { name: 'Left blind, how far closed' });
    const box = await slider.boundingBox();
    if (!box) throw new Error('no slider');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.3, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.7, y, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('[data-home-row="living-room-blind-left"]')).toContainText('70 % closed');
    await expect(slider).toHaveAttribute('aria-valuenow', '70');
    // The page didn't turn under the finger.
    await expect(page.locator(BLINDS)).toBeVisible();

    // Two taps on plus go as one: 21.5 °C to 22.5 °C.
    const raise = page.locator(KITCHEN).getByRole('button', { name: 'Raise set point' });
    await raise.click();
    await raise.click();
    await expect(page.locator(KITCHEN)).toContainText('Set to 22.5 °C');
    await shot(page, info, 'Kitchen wall · light switched and blind moved');
  });

  test('sets the kitchen’s Dinner scene from its buttons, locked as it is', async ({ page }, info) => {
    await openWall(page);
    const scenes = page.locator(SCENES);
    await expect(scenes.locator('[data-scene]')).toHaveCount(4);
    const dinner = scenes.getByRole('button', { name: 'Dinner' });
    await dinner.click();
    // A tick for a few seconds, and the kitchen's lights as the scene set them.
    await expect(dinner).toHaveAttribute('data-phase', 'done');
    await expect(page.locator('[data-home-row="kitchen-dining-table"]')).toContainText(/On/);
    await shot(page, info, 'Kitchen wall · Dinner scene set');
    await expect(dinner).not.toHaveAttribute('data-phase', 'done', { timeout: 5000 });

    // Anywhere else opens every scene big, with Back.
    await scenes.getByRole('button', { name: 'Kitchen scenes' }).first().click();
    const big = page.locator(`${SCENES}[data-widget]`).last();
    await expect(big.locator('[data-scene]')).toHaveCount(4);
    await shot(page, info, 'Kitchen wall · scenes opened big');
  });

  test('the gate stays shut until the screen is unlocked', async ({ page }, info) => {
    await openWall(page);
    const gate = page.locator(GATE);
    await expect(gate).toContainText('Closed');
    await gate.getByRole('button', { name: /Unlock to open/ }).click();
    // The PIN pad, and the gate still shut.
    await expect(page.getByRole('dialog', { name: 'Type the PIN to unlock' })).toBeVisible();
    await expect(gate).toContainText('Closed');
    await shot(page, info, 'Kitchen wall · gate asks to unlock');

    const pad = page.getByRole('dialog', { name: 'Type the PIN to unlock' });
    for (const digit of PIN) await pad.getByRole('button', { name: digit, exact: true }).click();
    await pad.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Unlocked' })).toBeVisible();
    const open = gate.getByRole('button', { name: 'Open Gate' });
    await expect(open).toBeVisible();
    await open.click();
    await expect(gate).toContainText('Open');
    await expect(gate.getByRole('button', { name: 'Close Gate' })).toBeVisible();
    await shot(page, info, 'Kitchen wall · gate open after unlocking');
  });

  test('while an owner pauses control, every control is grey and says why', async ({ page }, info) => {
    await openWall(page);
    await page.evaluate(() =>
      (
        window as unknown as { __WHOMBAT_DESK__: { pauseHomebox(p: boolean, by?: string): void } }
      ).__WHOMBAT_DESK__.pauseHomebox(true, 'Mara Okafor'),
    );
    const ceiling = page.locator(LIGHTS).getByRole('switch', { name: 'Ceiling' });
    await expect(ceiling).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator(LIGHTS)).toContainText('Paused');
    await expect(page.locator(SCENES).getByRole('button', { name: 'Dinner' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    // A touch on it sends nothing: it stays off.
    await ceiling.click({ force: true });
    await page.waitForTimeout(800);
    await expect(ceiling).toHaveAttribute('aria-checked', 'false');
    await shot(page, info, 'Kitchen wall · control paused');
  });

  test('the Energy page’s climate has its set point', async ({ page }, info) => {
    await openWall(page);
    await page.getByRole('button', { name: 'Energy', exact: true }).click();
    const climate = page.locator('[data-widget="w_wenergy3"]');
    await expect(climate.getByRole('button', { name: 'Lower set point' })).toBeVisible();
    await shot(page, info, 'Kitchen wall · Energy page');
  });
});
