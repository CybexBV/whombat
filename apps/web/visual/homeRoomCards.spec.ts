/** Ordinary rooms, outside the room-first pilot. Check both card layouts with the fixture Home box. */
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

for (const theme of THEMES) {
  for (const width of [1440, 390, 320]) {
    test.describe(`room cards at ${width} in ${theme}`, () => {
      test.use({ locale: width === 320 ? 'nl-NL' : 'en-GB' });
      test('keeps the thermostat, blinds and lights usable', async ({ page }, info) => {
        await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript((t) => {
          localStorage.setItem('whombat:theme', t);
          localStorage.setItem('whombat:fixture-homeboxes', 'owner');
          localStorage.setItem('whombat:fixture-home-household', 'ready');
        }, theme);
        await page.goto(`/homebox/${box}`);
        await page.locator('[data-dash-room="kitchen"] a').click();
        await expect(page.locator('[data-room-header] h1')).toHaveText('Kitchen');
        const thermostat = page.locator('[data-room-card="thermostat"]');
        const blinds = page.locator('[data-room-card="blinds"]');
        await expect(thermostat.locator('[data-room-dial]')).toBeVisible();
        await expect(blinds.locator('[data-room-window]')).toBeVisible();
        await expect(blinds.locator('[data-home-control="stop"]')).toBeEnabled();
        await expect(blinds.locator('[data-home-control="move"]')).toHaveCount(2);
        await expect(page.locator('[data-room-card="lights"]').getByRole('switch').first()).toBeVisible();
        await settle(page);
        await page.screenshot({ path: info.outputPath(`room-${theme}-${width}.png`) });
        if (width < 600) {
          await blinds.scrollIntoViewIfNeeded();
          await page.screenshot({ path: info.outputPath(`room-controls-${theme}-${width}.png`) });
        }
        for (const target of await page
          .locator(
            '[data-room-card] [data-home-control="stepper"] button,[data-room-card] [data-home-control="slider"],[data-room-card] [data-home-control="move"],[data-room-card] [data-home-control="stop"]',
          )
          .all()) {
          expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
        const columns = await page
          .locator('[data-room-card]')
          .evaluateAll(
            ([first, second]) => first?.getBoundingClientRect().top === second?.getBoundingClientRect().top,
          );
        expect(columns).toBe(width === 1440);
        const overflow = () =>
          page
            .locator('[data-room-header],[data-room-card]')
            .evaluateAll((els) =>
              els
                .filter(
                  (el) =>
                    el.scrollWidth > el.clientWidth + 1 ||
                    el.getBoundingClientRect().right > window.innerWidth + 1,
                )
                .map((el) => el.getAttribute('data-room-card') ?? 'header'),
            );
        expect(await overflow()).toEqual([]);
        await page.locator('[data-room-arrange-start]').click();
        await blinds.locator('[data-room-arrange="pin"]').click();
        await expect(page.locator('[data-room-card]').first()).toHaveAttribute('data-room-card', 'blinds');
        expect(await overflow()).toEqual([]);
      });
    });
  }
}

test('a saved room page keeps its sections with the same dial and window', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-dashboards', 'family');
  });
  await page.goto(`/homebox/${box}`);
  await page.locator('[data-dash-room="kitchen"] a').click();
  await expect(page.locator('[data-dash-page="kitchen"]')).toBeVisible();
  await expect(page.locator('[data-room-window]')).toBeVisible();
  await expect(page.locator('[data-room-dial]')).toBeVisible();
  await expect(page.locator('[data-dash-blind]').getByRole('slider')).toBeEnabled();
  await page.locator('[data-room-dial]').scrollIntoViewIfNeeded();
  await settle(page);
  await page.screenshot({ path: info.outputPath('room-family.png') });
});
