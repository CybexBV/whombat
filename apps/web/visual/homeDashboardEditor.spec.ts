/** The gallery, editing surface and unsaved page use the same cards as the saved dashboard. */
import { homeDashboardWords } from '@whombat/client/home-box-app';
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`preview a dashboard without switching devices at ${width} in ${theme}`, async ({ page }, info) => {
      const w = homeDashboardWords('en');
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => {
        localStorage.setItem('whombat:theme', t);
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-dashboards', 'family');
      }, theme);
      await page.goto(`/homebox/${box}`);
      await page.locator('[data-dash-edit]').click();
      const editor = page.locator('[data-dash-editor]');
      await editor.getByRole('button', { name: 'Kitchen', exact: true }).click();
      const lights = editor.locator('[data-dash-edit-section="lights"]');
      await expect(lights.locator('[inert] [data-dash-light]').first()).toBeVisible();
      await expect(lights.getByRole('switch')).toHaveCount(0);
      await expect(editor.locator('[data-dash-edit-section="climate"] [data-room-dial]')).toBeVisible();
      const overflow = () => editor.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(await overflow()).toBeLessThanOrEqual(1);
      await settle(page);
      await page.screenshot({ path: info.outputPath(`editor-${theme}-${width}.png`) });
      if (width === 1440) {
        const widgets = editor.locator('[data-dash-edit-section]');
        await widgets.first().locator('[draggable]').first().dragTo(widgets.nth(1));
        await expect(widgets.first()).toHaveAttribute('data-dash-edit-section', 'scenes');
        await editor.getByRole('button', { name: w.edit.undo }).click();
        await expect(widgets.first()).toHaveAttribute('data-dash-edit-section', 'readings');
      }
      await lights.locator('[data-widget-preview] > button[aria-expanded]').click();
      await expect(lights.getByRole('switch', { name: w.edit.allRow })).toBeVisible();
      await lights.getByRole('switch', { name: w.edit.allRow }).click();
      await editor.getByRole('button', { name: w.edit.undo }).click();
      await editor.locator('[data-dash-add-section]').click();
      const gallery = editor.locator('[data-dash-kinds]');
      await gallery.getByRole('searchbox').fill(w.kinds.lights.name);
      await expect(gallery.locator('[inert] [data-dash-light]').first()).toBeVisible();
      expect(await overflow()).toBeLessThanOrEqual(1);
      await gallery.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`gallery-${theme}-${width}.png`) });
      await gallery.locator('[data-dash-kind="lights"]').click();
      const picker = editor.locator('[data-dash-picker="lights"]');
      await picker.getByRole('checkbox').first().click();
      await expect(picker.locator('[inert] [data-dash-light]')).toHaveCount(1);
      await picker.locator('[data-dash-pick-add]').click();
      await expect(lights).toHaveCount(2);
      await editor.getByRole('button', { name: w.edit.preview, exact: true }).click();
      await expect(page.locator('[data-dash-preview][inert] [data-room-dial]')).toBeVisible();
      await expect(page.locator('[data-dash-preview]').getByRole('switch')).toHaveCount(0);
      await page.getByRole('button', { name: w.edit.backToEdit, exact: true }).click();
      await expect(lights).toHaveCount(2);
    });
  }
}
