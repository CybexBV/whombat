import { homeRuleEditorWords } from '@whombat/client/home-box';
import { expect, openApp, THEMES, test } from './support/harness';

/**
 * An automation's message made an alert (Home API 2.30) in the editor: its parts fit a desk and a phone in both themes
 * without sideways scrolling, quiet hours give way only to an urgent alert, and a start on its answer offers the
 * alert's own answers.
 */
const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
for (const theme of THEMES) {
  test(`Home incident alert in the rule editor ${theme}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await openApp(page, { path: `/homebox/${box}/automations/new`, theme });
    const w = homeRuleEditorWords('en');
    const editor = page.locator('[data-home-rule-editor]');
    await editor.locator('[data-home-rule-name]').fill('Greenhouse frost');
    await editor.locator('[data-home-rule-part="set"] select').first().selectOption('notify');
    await editor.getByPlaceholder(w.people.titlePlaceholder, { exact: true }).fill('Greenhouse near frost');
    await editor.getByPlaceholder(w.people.saysPlaceholder, { exact: true }).fill('It reads below 2 °C.');
    await editor.locator('[data-home-rule-alert]').check();
    const part = editor.locator('[data-home-rule-alert-part]');
    await expect(part).toBeVisible();
    const quiet = part.getByLabel(w.alert.quiet, { exact: true });
    await expect(quiet.locator('option[value="break_through"]')).toBeDisabled();
    await editor.getByRole('checkbox', { name: w.people.urgent }).check();
    await quiet.selectOption('break_through');
    await part.locator('[data-home-rule-alert-add-answer]').click();
    await part.getByLabel(w.alert.answerLabel, { exact: true }).fill('Turn the heater on');
    await editor.locator('[data-home-rule-part="time"] select').first().selectOption('alert_answer');
    const action = editor.locator('[data-home-rule-answer-action]');
    await expect(action.locator('option')).toHaveText([w.alert.acknowledge, 'Turn the heater on']);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await part.scrollIntoViewIfNeeded();
      await expect(part).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await part.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      // The alert's answer field keeps the editor's own look, as every other field does.
      expect(
        await part
          .getByLabel(w.alert.answerLabel, { exact: true })
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe(
        await editor.locator('[data-home-rule-name]').evaluate((el) => getComputedStyle(el).backgroundColor),
      );
    }
    // A keyboard reaches the alert's switch, and the browser shows it the focus ring a keyboard gets.
    const toggle = editor.locator('[data-home-rule-alert]');
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await toggle.evaluate((el) => el === document.activeElement && el.matches(':focus-visible'))).toBe(
      true,
    );
    await expect(editor.locator('[data-home-rule-save]')).toBeEnabled();
  });
}
