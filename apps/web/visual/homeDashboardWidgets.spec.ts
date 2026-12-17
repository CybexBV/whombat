/** Create a personal dashboard from the real fixture devices and walk the four pages. */
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const tabs = {
  overview: ['favourites', 'open_now', 'compare', 'health'],
  living: ['media', 'air', 'colour_light', 'holds'],
  outside: ['weather', 'camera', 'garden', 'alarm'],
  insights: ['activity', 'usage'],
};
for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`widget layout at ${width} in ${theme}`, async ({ page }, info) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => {
        localStorage.setItem('whombat:theme', t);
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-dashboards', 'family');
      }, theme);
      await page.goto(`/homebox/${box}/dashboards`);
      await page.locator('[data-dash-layout]').click();
      const dash = page.locator('[data-dash]');
      for (const [key, widgets] of Object.entries(tabs)) {
        await page.locator(`[data-dash-tab="${key}"]`).click();
        await expect(dash).toHaveAttribute('data-dash-page', key);
        if (key === 'overview')
          await expect(dash.locator('[data-dash-widget="compare"] [role="group"] svg').first()).toBeVisible();
        if (key === 'living') await expect(dash.locator('[data-dash-widget="air"]')).toContainText('49%');
        await settle(page);
        await page.screenshot({ path: info.outputPath(`${key}-${theme}-${width}.png`) });
        const cards = dash.locator('[data-dash-widget]');
        await expect
          .poll(() => cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-dash-widget'))))
          .toEqual(widgets);
        expect(
          await cards.evaluateAll((els) =>
            els
              .filter((e) => e.scrollWidth - e.clientWidth > 1)
              .map((e) => e.getAttribute('data-dash-widget')),
          ),
        ).toEqual([]);
        expect(await dash.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
        await expect(dash.locator('[data-camera-picture]')).toHaveCount(0);
        await cards.last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`${key}-end-${theme}-${width}.png`) });
      }
      await page.locator('[data-dash-tab="overview"]').click();
      await page.locator('[data-dash-edit]').click();
      const contact = page.locator('[data-dash-edit-section="open_now"]');
      await contact.locator('[data-widget-preview] > button[aria-expanded]').click();
      await contact.locator('[data-dash-show-when] select').selectOption('contact');
      await expect(contact.locator('[data-dash-show-when]')).toHaveAttribute(
        'data-dash-show-when',
        'contact',
      );
      await page.locator('[data-dash-done]').click();
      await expect(dash.locator('[data-dash-widget="open_now"]')).toBeVisible();
      await page.locator('[data-dash-edit]').click();
      await contact.locator('[data-widget-preview] > button[aria-expanded]').click();
      await expect(contact.locator('[data-dash-show-when] select')).toHaveValue('contact');
      expect(errors).toEqual([]);
    });
  }
}
