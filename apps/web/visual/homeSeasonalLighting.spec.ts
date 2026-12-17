import { homeRuleEditorWords } from '@whombat/client/home-box';
import { expect, openApp, THEMES, test } from './support/harness';

/**
 * A season and a whole day in the automation editor (Home API 2.32): the months fit a desk and a phone in both themes
 * without sideways scrolling, each month is a toggle a keyboard reaches with the focus ring it gets, a whole day hides
 * its times, and the automation can be saved. The fixture world doesn't list what its lights take, so a fade and a
 * lowest level aren't offered here; the editor's tests cover those.
 */
const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const SEASON = ['October', 'November', 'December', 'January', 'February'];

for (const theme of THEMES) {
  test(`Home seasonal lighting in the rule editor ${theme}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await openApp(page, { path: `/homebox/${box}/automations/new`, theme });
    const w = homeRuleEditorWords('en');
    const editor = page.locator('[data-home-rule-editor]');
    await editor.locator('[data-home-rule-name]').fill('Landing at night');
    // A message as the step, so the automation is whole without a device of the fixture world.
    await editor.locator('[data-home-rule-part="set"] select').first().selectOption('notify');
    await editor.getByPlaceholder(w.people.titlePlaceholder, { exact: true }).fill('Landing light');
    await editor.getByPlaceholder(w.people.saysPlaceholder, { exact: true }).fill('It’s the dark months.');
    const onlyIf = editor.locator('[data-home-rule-editor-card="onlyIf"]');
    await onlyIf.getByRole('button', { name: w.rule.addIf }).click();
    await onlyIf.locator('[data-home-rule-part="value"] select').first().selectOption('time');
    const range = onlyIf.locator('[data-home-rule-part="time"]');
    await expect(range.getByLabel(w.part.from, { exact: true })).toBeVisible();
    await range.locator('[data-home-rule-whole-day]').check();
    await expect(range.getByLabel(w.part.from, { exact: true })).toHaveCount(0);
    const months = range.locator('[data-home-rule-months]');
    for (const month of SEASON) {
      const toggle = months.getByRole('button', { name: month, exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    }
    await expect(months.getByRole('button', { name: 'March', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await months.scrollIntoViewIfNeeded();
      await expect(months).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await range.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      // Each month keeps the day toggles' look: the same height as Monday's.
      const day = await range
        .getByRole('button', { name: 'Monday', exact: true })
        .evaluate((el) => el.getBoundingClientRect().height);
      const month = await months
        .getByRole('button', { name: 'March', exact: true })
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(month).toBe(day);
      await page.screenshot({ path: `../../tmp/visual/home-seasonal-lighting/${theme}-${width}.png` });
    }
    // A keyboard reaches a month, and the browser shows it the focus ring a keyboard gets.
    const march = months.getByRole('button', { name: 'March', exact: true });
    await march.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await march.evaluate((el) => el === document.activeElement && el.matches(':focus-visible'))).toBe(
      true,
    );
    await expect(editor.locator('[data-home-rule-save]')).toBeEnabled();
  });
}
