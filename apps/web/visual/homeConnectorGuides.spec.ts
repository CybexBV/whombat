/** Manual setup in an empty fixture home. The box simulates the bridge button and the KNX wall switch. */
import type { Locator, TestInfo } from '@playwright/test';
import {
  connectorDirectoryWords,
  homeBoxPath,
  hueGuideWords,
  knxFeedbackText,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { FROZEN_NOW } from '@whombat/visual-tools';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const home = homeBoxPath(FAKE_HOME_BOX.key);
const downstairs = {
  name: 'Hue Bridge downstairs',
  address: '10.100.20.81',
  lamps: ['Hall lamp', 'Floor lamp'],
} as const;
const upstairs = {
  name: 'Hue Bridge upstairs',
  address: '10.100.20.82',
  lamps: ['Bedside lamp', 'Desk light'],
} as const;

const button = (root: Locator, name: string) => root.getByRole('button', { name, exact: true });
const heading = (root: Locator, name: string) => root.getByRole('heading', { name, exact: true });

async function shot(info: TestInfo, name: string, focus: Locator) {
  const page = focus.page();
  await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await settle(page, 0);
  await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
  const fits = await page.locator('[data-home-connectors]').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth;
  });
  expect(fits, `${name} fits the screen`).toBe(true);
}

for (const lang of ['en', 'nl'] as const) {
  for (const theme of THEMES) {
    for (const width of [1440, 390]) guides(lang, theme, width);
  }
}

function guides(lang: 'en' | 'nl', theme: Theme, width: number) {
  const directory = connectorDirectoryWords(lang);
  const phone = width === 390;
  test.describe(`Home Connectors (${lang}, ${theme}, ${width})`, () => {
    test.beforeEach(async ({ page }, info) => {
      await page.addInitScript((lightsOnly) => {
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-connectors', 'empty');
        // A box from 2.53 sets up any KNX device (homeKnxDevices.spec.ts). An older one keeps this screen.
        if (lightsOnly) localStorage.setItem('whombat:fixture-home-api', '2.52');
      }, info.title.startsWith('map KNX lights'));
      await openApp(page, {
        path: `${home}/connectors?lang=${lang}`,
        theme,
        width,
        height: phone ? 844 : 900,
      });
      const root = page.locator('[data-home-connectors]');
      await expect(root.locator('[data-home-connector-family="hue"]')).toBeVisible();
      await expect(heading(root, directory.connected)).toHaveCount(0);
    });

    test('choose a Hue Bridge, pair it and place its lights', async ({ page }, info) => {
      const w = hueGuideWords(lang);
      const root = page.locator('[data-home-connectors]');
      const search = root.getByRole('searchbox');
      const meter = root.locator('[data-home-connector-family="p1"]');
      await expect(meter).toBeVisible();
      await search.fill(lang === 'nl' ? 'lampen' : 'lights');
      await expect(meter).toHaveCount(0);
      await root.locator('[data-home-connector-family="hue"]').click();
      const detail = root.locator('[data-home-connector-detail="hue"]');
      await expect(detail).toContainText(directory.requirement.hue_bridge);
      await expect(detail).toContainText(directory.requirement.link_button);
      await shot(info, 'hue-requirements', detail.getByText(directory.requirement.hue_bridge));
      await root.locator('[data-home-connector-back]').click();

      // Exercise both rows so always choosing the first bridge cannot pass.
      const chosen = phone ? upstairs : downstairs;
      const other = phone ? downstairs : upstairs;
      await search.fill('Hue');
      const found = root.locator('[data-home-connector-list="found"] [data-home-connector-found]');
      const row = found.filter({ hasText: chosen.name });
      await expect(row).toContainText(chosen.address);
      await expect(found.filter({ hasText: other.name })).toContainText(other.address);
      await shot(info, 'hue-bridges', row);
      await row.locator('[data-home-connector-action="hue"]').click();
      const guide = page.locator('[data-home-hue]');
      const check = button(guide, `${w.start} · ${chosen.name} · ${chosen.address}`);
      await expect(check).toBeVisible();
      await expect(guide).not.toContainText(other.name);
      await expect(button(guide, w.approve)).toHaveCount(0);
      await check.click();
      await expect(heading(guide, w.confirm)).toBeVisible();
      await expect(guide).toContainText(chosen.name);
      await expect(guide).toContainText(chosen.address);
      await expect(guide).toContainText(lang === 'nl' ? 'bewaart' : 'saves');
      await expect(heading(guide, w.review)).toHaveCount(0);
      await shot(info, 'hue-approval', guide);
      await button(guide, w.approve).click();
      await expect(guide).toContainText(lang === 'nl' ? 'Druk op de knop' : 'Press the link button');
      await expect(guide).toContainText(chosen.address);
      await expect(guide.getByRole('timer')).toContainText(
        lang === 'nl' ? /Nog \d+ seconden/ : /\d+ seconds left/,
      );
      await shot(info, 'hue-button', guide);

      // The fixture reports the press on the first automatic check.
      await expect(heading(guide, w.connected)).toBeVisible();
      await expect(guide).toContainText(chosen.name);
      await expect(heading(guide, w.review)).toBeVisible();
      await expect(guide.getByRole('timer')).toHaveCount(0);
      await expect(guide.locator('fieldset')).toHaveCount(2);
      await expect(button(guide, w.skip)).toBeEnabled();
      await expect(button(guide, w.finish)).toBeDisabled();
      await shot(info, 'hue-connected', heading(guide, w.review));
      const placements = [
        { original: chosen.lamps[0], name: 'Island pendant', room: 'kitchen', label: 'Kitchen' },
        { original: chosen.lamps[1], name: 'Reading light', room: 'study', label: 'Study' },
      ];
      for (const lamp of placements) {
        const fields = guide.getByRole('group', { name: lamp.original, exact: true });
        const name = fields.getByRole('textbox', { name: w.name });
        const room = fields.getByRole('combobox', { name: w.room });
        await expect(name).toHaveValue(lamp.original);
        await expect(room).toHaveValue('');
        await name.fill(lamp.name);
        await room.selectOption(lamp.room);
      }
      // A second window can take focus while this tab and the unsaved review stay visible.
      await page.evaluate(() => {
        if (document.hidden) throw new Error('Expected a visible placement review');
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
      await expect(button(guide, w.finish)).toBeEnabled();
      // A phone browser hides the tab while the person checks which lamp is which in the Hue app.
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.evaluate(() => {
        Reflect.deleteProperty(document, 'hidden');
        Reflect.deleteProperty(document, 'visibilityState');
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(button(guide, w.finish)).toBeEnabled();
      await shot(info, 'hue-placements', button(guide, w.finish));
      await button(guide, w.finish).click();
      await expect(heading(guide, w.done)).toBeVisible();

      // Read the saved placements in Devices. A page reload would discard this fixture home.
      await page.locator(phone ? 'a[data-household-settings]' : '[data-nav="settings"]').click();
      await page.locator('[data-setting="rooms"]').click();
      await page.locator(`[data-home-box-settings] dd a[href^="${home}/devices"]`).click();
      for (const lamp of placements) {
        const device = page.getByRole(phone ? 'link' : 'row').filter({ hasText: lamp.name });
        await expect(device).toBeVisible();
        await expect(device).toContainText(lamp.label);
      }
    });

    test('map KNX lights, check independent feedback and allow control for one', async ({ page }, info) => {
      const w = knxSetupWords(lang);
      const root = page.locator('[data-home-connectors]');
      await root.getByRole('searchbox').fill('KNX');
      await expect(root.locator('[data-home-connector-family="hue"]')).toHaveCount(0);
      const found = root.locator('[data-home-connector-list="found"] [data-home-connector-found]');
      await found
        .filter({ hasText: 'KNX/IP Interface' })
        .locator('[data-home-connector-action="knx"]')
        .click();
      const setup = page.locator('[data-home-knx]');
      const gateway = setup.locator('[aria-current="true"]');
      await expect(gateway).toContainText('10.100.20.2');
      await expect(setup).toContainText(w.tunnel.not_set);
      await expect(button(setup, w.manual)).toHaveCount(0);
      await gateway.getByRole('button', { name: w.reviewInterface }).click();
      await expect(heading(setup, w.reviewInterface)).toBeVisible();
      await expect(setup).toContainText('10.100.20.2');
      await shot(info, 'knx-interface', setup);
      await button(setup, w.saveInterface).click();
      await expect(setup).toContainText(w.tunnel.connected);
      await expect(setup).toContainText(w.mapped(0));
      await button(setup, w.manual).click();

      const first = setup.getByRole('group', { name: `${w.light} 1`, exact: true });
      await first.getByRole('textbox', { name: w.name }).fill('Desk light');
      await first.getByRole('combobox', { name: w.room }).selectOption('study');
      await first.getByRole('combobox', { name: w.dpt }).selectOption('1.001');
      await first.getByRole('textbox', { name: w.feedback }).fill('7/1/10');
      const command = first.getByRole('textbox', { name: w.command });
      await command.fill('7/1/10');
      await button(setup, w.reviewAdd).click();
      await expect(first.getByRole('alert')).toContainText(w.issue.same_address);
      await expect(button(setup, w.confirmAdd(1))).toHaveCount(0);
      await command.fill('7/1/11');
      await button(setup, w.addRow).click();
      const second = setup.getByRole('group', { name: `${w.light} 2`, exact: true });
      await second.getByRole('textbox', { name: w.name }).fill('Wall light');
      await second.getByRole('combobox', { name: w.room }).selectOption('kitchen');
      await second.getByRole('combobox', { name: w.dpt }).selectOption('5.001');
      await second.getByRole('textbox', { name: w.feedback }).fill('7/1/12');
      await expect(second.getByRole('textbox', { name: w.command })).toHaveValue('');
      await shot(info, 'knx-addresses', first);
      await button(setup, w.reviewAdd).click();
      await expect(heading(setup, w.reviewAdd)).toBeVisible();
      await expect(setup).toContainText(w.noCommand);
      await expect(setup).toContainText(w.brightness);
      await expect(setup).toContainText('7/1/12');
      await shot(info, 'knx-review', setup);
      await button(setup, w.confirmAdd(2)).click();

      const desk = setup.getByRole('article', { name: 'Desk light' });
      const wall = setup.getByRole('article', { name: 'Wall light' });
      await expect(setup).toContainText(w.mapped(2));
      await expect(wall).toContainText(w.control.read_only);
      await expect(desk).toContainText(w.control.waiting);
      const feedback = button(desk, w.refreshFeedback);
      const reading = desk.getByRole('status');
      const review = button(desk, w.reviewEnable);
      const enable = button(setup, w.confirmEnable);
      await feedback.click();
      await expect(reading).toHaveText(`${w.reading} · ${knxFeedbackText({ kind: 'on', on: false }, lang)}`);
      await expect(review).toHaveCount(0);
      await expect(enable).toHaveCount(0);

      // A status read after one second delivers the fixture's wall change, independently of any command.
      await page.clock.setFixedTime(FROZEN_NOW.getTime() + 1_100);
      await feedback.click();
      const on = knxFeedbackText({ kind: 'on', on: true }, lang);
      await expect(reading).toHaveText(`${w.reading} · ${on}`);
      await expect(desk).toContainText(w.control.verified);
      await expect(button(wall, w.reviewEnable)).toHaveCount(0);
      await expect(enable).toHaveCount(0);
      await shot(info, 'knx-feedback', desk);

      await review.click();
      await expect(heading(setup, w.reviewEnable)).toBeVisible();
      for (const fact of ['Desk light', 'Study', w.switch, '7/1/10', '7/1/11', `${w.reading} · ${on}`])
        await expect(setup).toContainText(fact);
      await expect(setup).not.toContainText('Wall light');
      await shot(info, 'knx-approval', setup);
      await button(setup, w.cancel).click();
      await expect(desk).toContainText(w.control.verified);
      await review.click();
      await enable.click();
      await expect(desk).toContainText(w.control.enabled);
      await expect(wall).toContainText(w.control.read_only);
      await expect(button(setup, w.reviewEnable)).toHaveCount(0);
      await shot(info, 'knx-enabled', desk);
    });
  });
}
