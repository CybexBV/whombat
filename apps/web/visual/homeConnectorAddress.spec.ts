/**
 * Adding a device by its address and moving one (Home API 2.61) in fixture mode: every step in English and Dutch, light
 * and dark, at a desktop's and a phone's width. Nothing spills over the side. The pictures go to
 * `tmp/visual/home-address/`.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import {
  connectorAddressWords,
  connectorDirectoryWords,
  connectorManageWords,
  homeBoxPath,
} from '@whombat/client/home-box-app';
import { FAKE_ADDRESSES as A, FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const HOME = homeBoxPath(FAKE_HOME_BOX.key);
const SHOTS = process.env.HOME_ADDRESS_SHOTS ?? resolve(OUT, 'home-address');

async function open(page: Page, scenario: string | null, theme: Theme, lang: 'en' | 'nl', width: number) {
  await page.addInitScript((story) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    if (story) localStorage.setItem('whombat:fixture-home-connectors', story);
  }, scenario);
  await openApp(page, {
    path: `${HOME}/connectors?lang=${lang}`,
    theme,
    width,
    height: width === 390 ? 844 : 900,
  });
}

for (const lang of ['en', 'nl'] as const)
  for (const theme of THEMES)
    for (const width of [1440, 390]) {
      const w = connectorAddressWords(lang);
      const d = connectorDirectoryWords(lang);
      const m = connectorManageWords(lang);
      const name = `${lang}-${theme}-${width}`;
      const GUIDE = '[data-home-connector-address]';
      const shot = async (page: Page, step: string, selector = GUIDE) => {
        const el = page.locator(selector).first();
        await el.waitFor();
        const tall = await el.evaluate((x) => Math.ceil(x.getBoundingClientRect().height) + 500);
        await page.setViewportSize({ width, height: Math.max(tall, 900) });
        await settle(page, 60);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(wide, `${step} fits`).toBeLessThanOrEqual(0);
        await el.screenshot({ path: resolve(SHOTS, `${step}-${name}.png`), animations: 'disabled' });
      };
      const press = (page: Page, label: string) =>
        page.getByRole('button', { name: label, exact: true }).last().click();
      const family = async (page: Page, title: string) => {
        await press(page, d.inventory.addConnector);
        await page.getByRole('searchbox').fill(title);
        await page.locator('[data-home-connector-list="browse"] button', { hasText: title }).first().click();
      };
      const look = async (page: Page, address: string, unit?: string) => {
        await page.getByLabel(w.where.address).fill(address);
        if (unit) await page.getByLabel(w.where.unit).fill(unit);
        await press(page, w.where.look);
      };

      test.describe(`Home by address (${name})`, () => {
        test('a heat pump, step by step', async ({ page }) => {
          await open(page, 'address', theme, lang, width);
          await family(page, 'NIBE S-series');
          await shot(page, '1-family', '[data-home-connector-detail]');
          await press(page, w.add);
          await shot(page, '2-before');
          await press(page, w.before.next);
          await press(page, w.where.more);
          await shot(page, '3-address');
          await look(page, A.nobody);
          await page.locator('[data-household-notice="address-problem"]').waitFor();
          await shot(page, '4-nobody');
          await look(page, A.heatPump);
          await page.locator('[data-home-address-busy]').waitFor();
          await page
            .locator(GUIDE)
            .screenshot({ path: resolve(SHOTS, `5-looking-${name}.png`), animations: 'disabled' });
          await page.getByRole('button', { name: w.found.yesAdd }).waitFor();
          await shot(page, '6-is-this-yours');
          await press(page, w.found.yesAdd);
          await page.locator('[data-household-notice="address-added"]').waitFor();
          await shot(page, '7-added');
          await press(page, m.done);
          // Its page, through Connectors: the address with its technical details.
          await page.locator('[data-home-connector-back]').click();
          await page.locator('[data-home-connector-back]').click();
          await page.locator('[data-connector-group="nibe"]').click();
          await page.locator('[data-connector-device]').first().click();
          await press(page, d.inventory.details);
          await page.getByRole('button', { name: w.change, exact: true }).waitFor();
          await shot(page, '8-details', '[data-connector-inventory]');
          await press(page, w.change);
          await look(page, A.heatPumpMoved);
          await page.getByText(w.found.same).waitFor();
          await shot(page, '9-same-device');
          await press(page, w.found.yesMove);
          await page.locator('[data-step="done"]').waitFor();
          await shot(page, '10-moved');
        });

        test('an inverter and a gateway', async ({ page }) => {
          await open(page, 'address', theme, lang, width);
          await family(page, 'SolarEdge inverter');
          await press(page, w.add);
          await press(page, w.before.next);
          await look(page, A.inverter);
          await page.getByRole('button', { name: w.found.yesAdd }).waitFor();
          await shot(page, '11-named');
          await press(page, w.found.yesAdd);
          await press(page, m.done);
          await press(page, w.add);
          await press(page, w.before.next);
          await look(page, A.inverterMoved);
          await page.locator('[data-household-notice="address-problem"]').waitFor();
          await shot(page, '12-already-added');
          await page.locator('[data-home-connector-back]').click();
          await page.locator('[data-home-connector-back]').click();
          await page.getByRole('searchbox').fill('MODBUS 40');
          await page
            .locator('[data-home-connector-list="browse"] button', { hasText: 'MODBUS 40' })
            .first()
            .click();
          await press(page, w.add);
          await press(page, w.before.next);
          await shot(page, '13-gateway');
          await look(page, A.heatPumpGateway, '2');
          await page.getByText(w.found.noReadings).waitFor();
          await shot(page, '14-no-readings');
        });

        test('blinds with a key, and a stop', async ({ page }) => {
          await open(page, 'address', theme, lang, width);
          await family(page, 'Motion Blinds');
          await press(page, w.add);
          await press(page, w.before.next);
          await shot(page, '15-fixed-port');
          await look(page, A.blinds);
          await press(page, w.found.yesAdd);
          const key = page.locator('[data-home-connector-manage="step"] input');
          await key.fill('12ab-34cd-56ef78');
          await expect(key).toHaveAttribute('type', 'password');
          await shot(page, '16-key', '[data-home-connector-manage]');
          await press(page, m.add);
          await page.locator('[data-home-connector-manage="added"]').waitFor();
          await shot(page, '17-blinds-added', '[data-home-connector-manage]');
          await press(page, m.done);
          await press(page, w.add);
          await press(page, w.before.next);
          await look(page, A.full);
          await page.locator('[data-step="stopped"]').waitFor();
          await shot(page, '18-stopped');
        });

        test('Link first', async ({ page }) => {
          await open(page, null, theme, lang, width);
          await family(page, 'Orcon ventilation');
          await page.getByText(w.note.link).waitFor();
          await shot(page, '19-link-first', '[data-home-connector-detail]');
        });
      });
    }
