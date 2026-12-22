/**
 * Buttons and switching a room off, on the made-up Home box with a keypad and a remote (Home API 2.54): a button's page
 * starts a new automation with that button, “Push the button now” hears the remote, the step says what goes off, its
 * dialog changes that, and the saved automation is on the button's page. Then the room's own way to the same dialog.
 * Light and dark, English at 1440 and Dutch at 390.
 *
 * There is no baseline: nothing may be wider than its page, and the pictures go to `tmp/visual/home-buttons/`, for
 * reviewers. A Home box at 2.53 shows none of it.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeRuleEditorWords } from '@whombat/client/home-box';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-buttons');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const SCREENS = [
  [1440, 'en'],
  [390, 'nl'],
] as const;

test.describe.configure({ mode: 'parallel', timeout: 90_000 });

async function open(page: Page, path: string, theme: Theme, width: number, lang: 'en' | 'nl', api?: string) {
  await page.addInitScript((minor) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-buttons', 'on');
    if (minor) localStorage.setItem('whombat:fixture-home-api', minor);
  }, api);
  await openApp(page, { path: `${BASE}/${path}?lang=${lang}`, theme, width });
}

const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const theme of THEMES)
  for (const [width, lang] of SCREENS) {
    const w = homeRuleEditorWords(lang);
    const shot = async (page: Page, name: string, full = false) => {
      await settle(page);
      expect(await fits(page), `${name} fits the page`).toBe(true);
      await page.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}.png`, fullPage: full });
    };

    test(`From a button to an automation that switches its room off, ${width} ${theme}`, async ({ page }) => {
      await open(page, 'devices/study-remote', theme, width, lang);
      const card = page.locator('[data-home-button-card]');
      await expect(card).toBeVisible({ timeout: 45_000 });
      await shot(page, '1-button-page', true);
      await card.locator('[data-home-button-make]').first().click();

      const editor = page.locator('[data-home-rule-editor]');
      await expect(editor.locator('[data-home-rule-button]')).toHaveValue('study-remote.button-1|');
      await editor.locator('[data-home-rule-press]').selectOption('long');
      await editor.locator('[data-home-rule-button-find]').click();
      const find = page.locator('[data-home-button-find]');
      await expect(find.locator('[data-home-button-heard]')).toBeVisible();
      await shot(page, '2-push-the-button');
      await find.locator('[data-home-button-use]').click();
      await expect(find).toHaveCount(0);
      await expect(editor.locator('[data-home-rule-press]')).toHaveValue('short');

      await editor.locator('[data-home-rule-name]').fill('Study off');
      await editor
        .locator('[data-home-rule-editor-card="do"]')
        .getByLabel(w.rule.kind)
        .selectOption('room_off');
      await editor.locator('[data-home-rule-room]').selectOption('study');
      await editor.locator('[data-home-rule-room-what]').selectOption('lights_and_devices');
      await editor.locator('[data-home-rule-room-choose]').click();
      const off = page.locator('[data-home-room-off-dialog]');
      const screens = off.locator('[data-home-room-off="study-screens"]').getByRole('switch');
      await expect(screens).not.toBeChecked();
      await screens.click();
      await expect(screens).toBeChecked();
      await expect(off.locator('[data-home-room-off="study-router"]').getByRole('switch')).toBeDisabled();
      await shot(page, '3-what-goes-off');
      await off.getByRole('button', { name: w.room.close }).click();
      await expect(editor.locator('[data-home-rule-room-now]')).toContainText('Screens');
      await shot(page, '4-editor', true);

      const save = editor.locator('[data-home-rule-save]');
      await expect(save).toBeEnabled();
      await save.click();
      await expect(page).not.toHaveURL(/automations\/new/);
      await shot(page, '5-saved', true);
    });

    test(`A keypad’s page, a scene key and the room’s own way in, ${width} ${theme}`, async ({ page }) => {
      await open(page, 'devices/kitchen-keypad', theme, width, lang);
      await expect(page.locator('[data-home-button]')).toHaveCount(3, { timeout: 45_000 });
      await shot(page, '6-keypad-page', true);
      await page.locator('[data-home-button="kitchen-keypad.key-3"] [data-home-button-make]').click();
      const editor = page.locator('[data-home-rule-editor]');
      await editor.getByLabel(w.button.sceneNumber).fill('2');
      await expect(editor).toContainText('Film');
      await editor.locator('[data-home-rule-button]').selectOption('kitchen-keypad.key-2|');
      await expect(editor.locator('[data-home-rule-button-switches]')).toBeVisible();
      await shot(page, '7-keypad-editor');

      await page.goto(`${BASE}/rooms/study?lang=${lang}`);
      await page.locator('[data-home-room-off-open]').click();
      await expect(page.locator('[data-home-room-off]').first()).toBeVisible();
      await shot(page, '8-room');
    });
  }

test('A Home box at 2.53 shows none of it', async ({ page }) => {
  await open(page, 'automations/new', 'light', 1440, 'en', '2.53');
  const kinds = page.locator('[data-home-rule-editor-card="when"] select').first();
  await expect(kinds).toBeVisible({ timeout: 45_000 });
  await expect(kinds.locator('option[value="button"]')).toHaveCount(0);
  await expect(page.locator('[data-home-rule-editor-card="do"] option[value="room_off"]')).toHaveCount(0);
});
