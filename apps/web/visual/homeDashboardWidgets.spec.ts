/** Create a personal dashboard from the real fixture devices and walk the four pages. */
import { homeBoxWords } from '@whombat/client/home-box';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const tabs = {
  overview: ['favourites', 'open_now', 'compare', 'health', 'holds'],
  // The living room's own lamp, beside its thermostat; it has no humidity and no player, so no card for those.
  living: ['colour_light'],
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
        if (key === 'living')
          await expect(dash.locator('[data-dash-widget="colour_light"]')).toContainText('Reading lamp');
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
      await contact.locator('[data-dash-size]').click();
      await contact.locator('[data-dash-show-when] select').selectOption('contact');
      await expect(contact.locator('[data-dash-show-when]')).toHaveAttribute(
        'data-dash-show-when',
        'contact',
      );
      await page.locator('[data-dash-done]').click();
      await expect(dash.locator('[data-dash-widget="open_now"]')).toBeVisible();
      await page.locator('[data-dash-edit]').click();
      await contact.locator('[data-dash-size]').click();
      await expect(contact.locator('[data-dash-show-when] select')).toHaveValue('contact');
      expect(errors).toEqual([]);
    });
  }
}

test('a dashboard and its favourite warn when the light gives no feedback', async ({ page }, info) => {
  const words = homeBoxWords('en').control;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-held', 'unconfirmed');
  });
  const base = `/homebox/${box}`;
  await page.goto(`${base}/dashboards/${FAKE_DASHBOARD_IDS.family}?page=kitchen`);
  const light = page.locator('[data-dash-light="kitchen-ceiling.on"]').getByRole('switch');
  await expect(light).toHaveAttribute('aria-checked', 'true');
  await light.click();
  await expect(page.getByText(words.notConfirmedNote.other, { exact: true })).toBeVisible();
  await expect(light).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: info.outputPath('uncertain-dashboard.png') });
  await page.goto(`${base}/dashboards`);
  await page.locator('[data-dash-layout]').click();
  const tile = page.locator('button[data-dash-favourite="value:kitchen-ceiling.on"]');
  await tile.click();
  await expect(tile).toContainText(words.notConfirmed);
  await expect(tile).toHaveAccessibleName(new RegExp(words.notConfirmed));
  await expect(tile.locator('[aria-live="polite"]')).toBeVisible();
  await settle(page);
  await page.screenshot({ path: info.outputPath('uncertain-favourite.png') });
});

const everyday = {
  overview: ['tile', 'tile', 'tile', 'tile', 'alerts', 'power_filter'],
  household: ['calendar', 'list', 'timers'],
  insights: ['statistics', 'distribution', 'timeline'],
};
for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`everyday dashboard at ${width} in ${theme}`, async ({ page }, info) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewportSize({ width, height: width === 1440 ? 1050 : 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => {
        localStorage.setItem('whombat:theme', t);
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-dashboards', 'family');
      }, theme);
      await page.goto(`/homebox/${box}/dashboards`);
      await page.locator('[data-dash-everyday]').click();
      const dash = page.locator('[data-dash]');
      for (const [key, widgets] of Object.entries(everyday)) {
        await page.locator(`[data-dash-tab="${key}"]`).click();
        await expect(dash).toHaveAttribute('data-dash-page', key);
        await expect(dash.locator('[data-dash-widget="clock"]')).toBeVisible();
        const cards = dash.locator('[data-dash-grid] [data-dash-widget]:not([data-dash-widget=clock])');
        await settle(page);
        await page.screenshot({ path: info.outputPath(`everyday-${key}-${theme}-${width}.png`) });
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
        await cards.last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`everyday-${key}-end-${theme}-${width}.png`) });
        const dialog = page.getByRole('dialog');
        if (key === 'overview') {
          const power = dash.locator('[data-dash-widget=power_filter]');
          await power.getByRole('button', { name: /Filter:/ }).click();
          await dialog.getByRole('combobox').selectOption('all');
          await dialog.locator('[type=submit]').click();
          await expect(power.getByRole('button', { name: /All devices/ })).toBeVisible();
        }
        if (key === 'household') {
          await expect(dash.locator('[data-dash-day]')).toHaveCount(7);
          const running = dash.locator('[data-dash-timer=running]');
          await expect(running.first()).toBeVisible();
          const timer = running.first();
          await timer.locator('button').first().click();
          await expect(dash.locator('[data-dash-timer]').first()).toHaveAttribute(
            'data-dash-timer',
            'paused',
          );
          await dash.locator('[data-dash-timer]').first().locator('button').first().click();
          await expect(running.first()).toBeVisible();
          const itemId = await dash
            .locator('[data-dash-item][aria-pressed=false]')
            .first()
            .getAttribute('data-dash-item');
          const item = dash.locator(`[data-dash-item="${itemId}"]`);
          await item.click();
          await expect(item).toHaveAttribute('aria-pressed', 'true');
          await item.click();
          await expect(item).toHaveAttribute('aria-pressed', 'false');
          const list = dash.locator('[data-dash-widget=list]');
          await list.getByRole('button', { name: 'Clear completed' }).click();
          await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
          await expect(list.locator('[data-dash-item][aria-pressed=true]')).toHaveCount(0);
          const calendar = dash.locator('[data-dash-widget=calendar]');
          await calendar.getByRole('button', { name: /Add an event/ }).click();
          await dialog.getByRole('textbox').first().fill('Game night');
          await dialog.locator('[type=submit]').click();
          const event = calendar.getByRole('button', { name: /Game night/ });
          await event.click();
          await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
          await expect(event).toHaveCount(0);
        }
      }
      await page.locator('[data-dash-edit]').click();
      const tabs = page.locator('[data-dash-arrange-tabs]');
      await tabs.getByRole('button', { name: 'Overview' }).click();
      const tiles = page.locator('[data-dash-edit-section=tile]');
      await expect(tiles).toHaveCount(4);
      await settle(page);
      await page.screenshot({ path: info.outputPath(`everyday-arrange-${theme}-${width}.png`) });
      const rows = await tiles.evaluateAll(
        (els) => new Set(els.map((e) => e.getBoundingClientRect().top)).size,
      );
      expect(rows).toEqual(width === 1440 ? 1 : 2);
      await tabs.getByRole('button', { name: 'Insights' }).click();
      const stat = page.locator('[data-dash-edit-section=statistics]');
      await stat.locator('[data-dash-size=wide]').click();
      await settle(page);
      await page.screenshot({ path: info.outputPath(`everyday-edit-${theme}-${width}.png`) });
      await stat.locator('[data-dash-layout]').getByRole('button', { name: 'Full', exact: true }).click();
      await page.locator('[data-dash-done]').click();
      await expect(dash.locator('[data-kind=statistics]')).toHaveAttribute('data-span', 'full');
      expect(errors).toEqual([]);
    });
  }
}
