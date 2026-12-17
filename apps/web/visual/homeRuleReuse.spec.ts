import { expect, openApp, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  test(`Copy an automation into the kitchen ${theme}`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await openApp(page, { path: `/homebox/${box}/automations/hr_wakeuplightaaaaa`, theme });
    const panel = page.locator('[data-home-rule-reuse]');
    const part = (name: string) => panel.locator(`[data-home-rule-reuse-${name}]`);
    await part('open').click();
    await part('room').selectOption('kitchen');
    await expect(part('review')).toBeDisabled();
    await expect(panel.getByRole('radio').first()).toBeDisabled();
    await panel.getByRole('radio', { name: 'Dining table light' }).check();
    for (const phase of ['select', 'review']) {
      await expect(panel).toHaveAttribute('data-home-rule-reuse', phase);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await panel.screenshot({ path: info.outputPath(`${phase}-${width}.png`) });
      }
      if (phase === 'select') await part('review').click();
    }
    await expect(part('lines')).toContainText('06:45');
    await part('save').click();
    await expect(part('saved')).toBeVisible();
    // Read back from the Home box: the copy in the kitchen controls the chosen light, not the original or the other.
    await expect(part('check')).toHaveAttribute('data-home-rule-reuse-check', 'confirmed');
    await expect(part('check')).toContainText('Kitchen');
    await expect(part('check')).toContainText('Dining table light');
    await expect(part('check')).not.toContainText('Bedside lamp');
    await expect(part('check')).not.toContainText('Ceiling light');
    await expect(part('differs')).toHaveCount(0);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await panel.screenshot({ path: info.outputPath(`saved-${width}.png`) });
    }
    await part('undo').click();
    await expect(part('undone')).toBeVisible();
  });
}
