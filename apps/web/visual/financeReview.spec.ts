/** The Finance review has no separate mock. Check the real cards fit both sizes and both themes. */
import { expect, openApp, settle, THEMES, test } from './support/harness';

for (const theme of THEMES) {
  test(`Finance review shows every ready booking (${theme})`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-finance', 'seeded'));
    // The fixture's first purchase only joins the ready drafts after its arrival date is known.
    await openApp(page, { path: '/finance/documents/fds_fxacme', theme });
    const form = page.locator('[data-dossier-arrival-form]');
    await expect(form).toBeVisible({ timeout: 20000 });
    await form.locator('input[type=date]').fill('2026-09-10');
    await form.locator('button[type=submit]').click();
    await expect(form).toHaveCount(0);
    await page.locator('[data-finance-tab="todo"]').click();
    await page.locator('[data-todo-review-link]').click();
    await expect(page.locator('[data-finance-review]')).toBeVisible();
    await expect(page.locator('[data-book-all-open]')).toBeVisible();
    await page.locator('[data-book-all-open]').click();
    const rows = page.locator('[data-book-row]');
    expect(await rows.count()).toBeGreaterThan(1);
    await rows.last().getByRole('checkbox').uncheck();
    await expect(page.locator('[data-left-out]')).toHaveCount(1);
    await settle(page);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const card = page.locator('[data-review-card="book_all"]');
      await expect(card).toBeVisible();
      expect(await card.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `../../tmp/visual/finance-review-${theme}-${width}.png` });
    }
  });
}
