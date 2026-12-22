/** Who's home, who is almost home and what you share, without a device position or an external map. */
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`people at home, almost home and your sharing at ${width} in ${theme}`, async ({ page }, info) => {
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
      const teo = rows.filter({ hasText: 'Teo' });
      // Since when is for the label and the details; the card itself stays short.
      await expect(mine).toHaveAttribute('aria-label', /Home since/);
      await expect(mine).not.toContainText('since');
      // The made-up Teo left School and is past halfway.
      await expect(teo).toContainText('Almost home');
      await expect(teo.locator('[data-dash-way]')).toBeVisible();
      await mine.scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`people-${theme}-${width}.png`) });
      // Two people leave the first screen to the rooms, on a phone and on a wide page.
      const card = page.locator('section', { has: mine }).last();
      expect((await card.boundingBox())?.height).toBeLessThanOrEqual(190);
      expect(await rows.evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1))).toBe(
        true,
      );
      await teo.click();
      await expect(page.getByRole('dialog')).toContainText('Left School at');
      await settle(page);
      await page.screenshot({ path: info.outputPath(`detail-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      const settings = page.locator('[data-dash-settings]');
      await settings.click();
      await expect(page.getByRole('radio', { name: /The place I’m at/ })).toBeChecked();
      const almost = page.getByRole('switch', { name: 'When I’m almost home' });
      await expect(almost).toBeChecked();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`share-${theme}-${width}.png`) });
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
      // Your own row shows the pin without opening the sharing controls.
      await mine.click();
      await expect(dialog.getByText('Live location', { exact: true })).toBeVisible();
      await expect(live).toHaveAttribute('aria-expanded', 'false');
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
      await expect(map).toContainText('Live location');
      await expect(map).toContainText('Accurate to about');
      await expect(dialog.getByRole('button', { name: 'Open map' })).toHaveCount(0);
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
