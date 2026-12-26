/**
 * The account's own page beside its boxes (docs/decisions/multi-box.md): Manage your boxes lists it after a
 * Whombat and a home, and Open leaves for its address in the same tab.
 *
 * `OWN_PAGES_SHOTS=<dir>` also writes review screenshots, light and dark, on a desktop and a phone.
 */
import { expect, test } from '@playwright/test';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

const SHOTS = process.env.OWN_PAGES_SHOTS ?? '';
const ADDRESS = 'https://workshop.app.whombat.com';

test('an own page stands with the boxes and opens at its address in this tab', async ({ page, context }) => {
  test.setTimeout(180_000);
  await context.route(`${ADDRESS}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Workshop</title><h1>Workshop</h1>' }),
  );
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  await claimFresh(page);
  await homeBox(page, 'scenario', 'fresh');
  await page.reload();
  await claimHomeByLink(page);
  await fake(page, 'ownPages', [{ name: 'Workshop', address: ADDRESS, reachable: true }]);

  await page.goto('/whombats');
  const own = page.getByRole('region', { name: 'Also yours' });
  await expect(own).toContainText('Online', { timeout: 30_000 });
  if (SHOTS)
    for (const [size, viewport] of [
      ['desktop', { width: 1440, height: 900 }],
      ['phone', { width: 390, height: 844 }],
    ] as const)
      for (const theme of ['light', 'dark'] as const) {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.reload();
        await expect(own).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('[data-homebox][data-seen="open"]')).toBeVisible({ timeout: 30_000 });
        await page.screenshot({
          path: `${SHOTS}/list-${size}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }

  // The longest name there can be, in one word: it breaks and leaves Open in reach.
  const long = 'W'.repeat(40);
  await fake(page, 'ownPages', [{ name: long, address: ADDRESS, reachable: true }]);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await page.reload();
    const name = own.getByText(long, { exact: true });
    const open = own.getByRole('link', { name: `Open ${long}` });
    await expect(name).toBeVisible({ timeout: 30_000 });
    const card = await own.getByRole('listitem').boundingBox();
    const box = await name.boundingBox();
    const button = await open.boundingBox();
    if (!card || !box || !button) throw new Error('not drawn');
    const inside = box.x + box.width <= card.x + card.width;
    const apart = box.y + box.height <= button.y || box.x + box.width <= button.x;
    // What the text itself takes, also where it would run out of its box.
    const spill = await name.evaluate((el) => el.scrollWidth - el.clientWidth);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect({ width, inside, apart, spill, sideways }).toEqual({
      width,
      inside: true,
      apart: true,
      spill: 0,
      sideways: 0,
    });
    if (SHOTS) await own.screenshot({ path: `${SHOTS}/long-name-${width}.png`, animations: 'disabled' });
  }

  // Back in view, the list says what control says now, without a reload.
  await fake(page, 'ownPages', [{ name: 'Workshop', address: ADDRESS, reachable: true }]);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await own.getByRole('link', { name: 'Open Workshop' }).click();
  await expect(page).toHaveURL(`${ADDRESS}/`);
  await expect(page.getByRole('heading', { name: 'Workshop' })).toBeVisible();
  expect(context.pages()).toHaveLength(1);
});
