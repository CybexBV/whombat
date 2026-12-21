/** A named check-in on the dashboard needs neither a device position nor an external map. */
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`people and a private check-in at ${width} in ${theme}`, async ({ page }, info) => {
      const maps: string[] = [];
      page.on('request', (r) => {
        if (new URL(r.url()).hostname.endsWith('openstreetmap.org')) maps.push(r.method());
      });
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => {
        localStorage.setItem('whombat:theme', t);
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-dashboards', 'family');
      }, theme);
      await page.goto(`/homebox/${box}`);
      await page.locator('[data-dash]').waitFor();
      const rows = page.locator('[data-dash-person]');
      await expect(rows).toHaveCount(2);
      const mine = rows.filter({ hasText: 'Mara' });
      await mine.click();
      await page.locator('[data-dash-share]').click();
      const send = page.locator('[data-dash-send]');
      await page.locator('[data-dash-place]').fill('Library');
      await page.locator('[data-dash-eta]').fill('20');
      await expect(send).toBeDisabled();
      await page.locator('[data-dash-recipient]').first().check();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`share-${theme}-${width}.png`) });
      await send.click();
      await expect(mine).toContainText('Library');
      await mine.scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`people-${theme}-${width}.png`) });
      expect(await rows.evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1))).toBe(
        true,
      );
      await mine.click();
      await expect(page.getByRole('dialog')).toContainText('Library');
      await settle(page);
      await page.screenshot({ path: info.outputPath(`detail-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await mine.click();
      await page.locator('[data-dash-share]').click();
      await page.locator('[data-dash-stop]').click();
      await expect(mine).not.toContainText('Library');
      const settings = page.locator('[data-dash-settings]');
      await settings.click();
      const live = page.locator('[data-dash-live]');
      await expect(live).toContainText('Only you');
      await live.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('OpenStreetMap');
      const recipient = dialog.getByRole('checkbox').first();
      await expect(recipient).not.toBeChecked();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`live-${theme}-${width}.png`) });
      await recipient.check();
      await dialog.getByRole('button', { name: 'Share live location' }).click();
      await settings.click();
      await expect(live).toContainText('Shared with');
      await live.click();
      await dialog.getByRole('button', { name: 'Make private' }).click();
      await settings.click();
      await expect(live).toContainText('Only you');
      await page.keyboard.press('Escape');
      await mine.click();
      expect(maps).toEqual([]);
      // The family fixture contains a synthetic pin. CI never contacts a map provider.
      if (!process.env.WHOMBAT_VISUAL_TILES)
        await page.route('https://tile.openstreetmap.org/**', (route) =>
          route.fulfill({
            contentType: 'image/svg+xml',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><path fill="linen" d="M0 0h256v256H0z"/><path stroke="white" stroke-width="8" d="M0 120L256 136M142 0L114 256"/></svg>',
          }),
        );
      await page.getByRole('button', { name: 'Show map' }).click();
      const map = page.getByRole('region', { name: 'Live map' });
      await expect(map.getByRole('link', { name: /OpenStreetMap/ })).toBeVisible();
      await expect
        .poll(() =>
          map
            .locator('img')
            .evaluateAll(
              (imgs) => imgs.length > 0 && imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0),
            ),
        )
        .toBe(true);
      await map.scrollIntoViewIfNeeded();
      await settle(page);
      await map.screenshot({ path: info.outputPath(`map-${theme}-${width}.png`) });
      expect(await map.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await map.getByRole('button', { name: 'Hide map' }).click();
      await expect(map).toHaveCount(0);
    });
  }
}
