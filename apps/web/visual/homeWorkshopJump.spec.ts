import { homeRulesWords } from '@whombat/client/home-box';
import { homeWorkshopWords } from '@whombat/client/home-box-app';
import { expect, openApp, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  test(`Templates and helpers from beside New automation ${theme}`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await openApp(page, { path: `/homebox/${box}/automations`, theme });
    const jump = page.locator('[data-home-workshop-jump]');
    await expect(jump).toHaveText(homeWorkshopWords('en').templates.jump);
    const tools = page.locator('[data-home-rules-find]').locator('xpath=ancestor::div[1]');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      // The way in sits with New automation and leaves the row inside the page.
      expect(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(jump).toBeInViewport();
      await tools.screenshot({ path: info.outputPath(`tools-${width}.png`) });
      await jump.click();
      const card = page.locator('#home-workshop');
      await expect(card).toBeFocused();
      await expect(card.locator('h3')).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`landed-${width}.png`) });
    }
    // The closing line no longer says an owner needs an assistant to change an automation.
    await expect(page.getByText(homeRulesWords('en').tab.closingEditor)).toBeVisible();
  });
}
