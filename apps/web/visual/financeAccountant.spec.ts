/**
 * The accountant's documents have no separate mock (docs/design-handoff/finance follows for the look). Check the
 * list, one file's page, the files held in no business, a ZIP's review and their To do rows fit the page in both
 * themes, with the fixture's seeded documents (`whombat:fixture-finance-accountant`), dividend tax set beside the bank
 * among them.
 */
import { expect, openApp, settle, THEMES, test } from './support/harness';

const REPORTS = '/finance/reports?admin=fad_fxholding&report=from_accountant';

for (const theme of THEMES) {
  test(`Finance shows the accountant's documents (${theme})`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('whombat:fixture-finance', 'seeded');
      localStorage.setItem('whombat:fixture-finance-accountant', '1');
      localStorage.setItem(
        'whombat:finance:accountant-zips:burrow-hq',
        JSON.stringify([{ id: 'fab_fxportal', name: 'portaal-export-2026.zip' }]),
      );
    });
    const fits = async (selector: string) => {
      const node = page.locator(selector).first();
      await expect(node).toBeVisible({ timeout: 20000 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0);
    };
    // The page scrolls inside the app: a shot shows the part `at` brings into view, else the top.
    const shot = async (name: string, at?: string) => {
      await page.evaluate(() => {
        for (const node of document.querySelectorAll('*')) if (node.scrollTop) node.scrollTop = 0;
      });
      if (at) await page.locator(at).first().scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: `../../tmp/visual/finance-accountant-${name}-${theme}.png` });
    };

    await openApp(page, { path: REPORTS, theme });
    await fits('[data-accountant-findings]');
    await expect(page.locator('[data-accountant-zip-waits]')).toBeVisible();
    await expect(page.locator('[data-accountant-held]')).toBeVisible();
    await page.locator('[data-accountant-toggle="fag_fxvatq1"]').click();
    await page.locator('[data-accountant-finding^="vat_differs"] [data-finding-details]').click();
    await shot('list');
    await shot('findings', '[data-finding-rows]');
    await shot('years', '[data-accountant-files="fag_fxvatq1"]');

    await page.locator('[data-accountant-open="faf_fxvatq1"]').click();
    await fits('[data-accountant-facts]');
    await expect(page.locator('[data-inferred]').first()).toBeVisible();
    await shot('file');

    // Dividend tax beside the bank: no payment found, and one paid short, whose payment opens on the Bank tab.
    await page.goto(REPORTS);
    await fits('[data-accountant-finding^="dividend_tax_unpaid"]');
    await page
      .locator('[data-accountant-finding^="dividend_tax_paid_differs"] [data-finding-details]')
      .click();
    await expect(page.locator('[data-finding-row="div.tax"]')).toBeVisible();
    await shot('dividend', '[data-accountant-finding^="dividend_tax_unpaid"]');
    await page.goto(`${REPORTS}&file=faf_fxdiv2`);
    await fits('[data-finding-payment]');
    await expect(page.locator('[data-accountant-finding] [data-finding-file]')).toHaveCount(0);
    await shot('dividend-file');
    await page.locator('[data-finding-payment]').click();
    await fits('[data-finance-bank] table');
    await shot('dividend-payment');

    // The files in no business: each opens its own page or is removed from the list, a person's own papers too.
    await page.goto(REPORTS);
    await page.locator('[data-accountant-held] button').click();
    await fits('[data-accountant-held-file="faf_fxheld3"]');
    await shot('held');
    await page.locator('[data-accountant-held-remove="faf_fxheld3"]').click();
    await expect(page.locator('[data-accountant-held-dialog]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
    await shot('held-remove');
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.locator('[data-accountant-held-dialog]')).toBeVisible();
    await expect(page.locator('[data-accountant-held-file="faf_fxheld3"]')).toHaveCount(0);
    await page.locator('[data-accountant-held-open="faf_fxheld1"]').click();
    await fits('[data-accountant-file-page="faf_fxheld1"]');
    await expect(page.locator('[data-accountant-held-dialog]')).toHaveCount(0);
    await shot('held-file');

    await page.goto(`${REPORTS}&batch=fab_fxportal`);
    await fits('[data-batch-folder]');
    await page.locator('[data-batch-files="Voorbeeld Holding BV/"]').click();
    await page.locator('[data-batch-files="Prive/"]').click();
    // A file kept already counts as already here, not left out, and neither it nor a skipped one can be ticked.
    await expect(page.locator('[data-batch-counts]')).toHaveAttribute('data-batch-counts', '6/1/6');
    await expect(page.locator('[data-batch-entry$="-Q1.xbrl"] input')).toBeDisabled();
    await expect(page.locator('[data-batch-entry$=".DS_Store"] input')).toBeDisabled();
    await shot('batch');
    await shot('batch-files', '[data-batch-private]');

    await page.goto('/finance/todo');
    await fits('[data-todo-action="accountant_apply"]');
    await shot('todo', '[data-todo-action="accountant_apply"]');
    const paidRow = page.locator('[data-todo-row*=":dividend_tax_paid_differs:"]');
    await fits('[data-todo-row*=":dividend_tax_paid_differs:"]');
    await paidRow.scrollIntoViewIfNeeded();
    await paidRow.locator('[data-todo-more]').click();
    await expect(page.getByRole('menuitem', { name: 'Show the payment' })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: `../../tmp/visual/finance-accountant-todo-dividend-${theme}.png` });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(REPORTS);
    await fits('[data-accountant-findings]');
    await shot('list-390');
  });
}
