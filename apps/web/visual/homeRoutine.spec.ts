import { homeRuleEditorWords } from '@whombat/client/home-box';
import { expect, openApp, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  test('Home lighting routine review ' + theme, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await openApp(page, { path: '/homebox/' + box + '/automations/new', theme });
    const w = homeRuleEditorWords('en').request;
    const card = page.locator('[data-home-routine]');
    await card.getByLabel(w.label).fill(w.example.replace('hall', 'kitchen'));
    await card.getByRole('button', { name: w.preview }).click();
    await expect(card.getByText(w.guests)).toBeVisible();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const field = card.getByLabel(w.label);
      await expect(field).toBeVisible();
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await field.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
        await page.locator('[data-home-rule-name]').evaluate((el) => getComputedStyle(el).backgroundColor),
      );
    }
    await card.getByRole('button', { name: w.use }).click();
    await expect(page.locator('[data-home-rule-save]')).toBeEnabled();
  });
}
