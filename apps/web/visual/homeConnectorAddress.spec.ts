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
  connectorPageWords,
} from '@whombat/client/home-box-app';
import { FAKE_ADDRESSES as A } from '@whombat/client/home-box-app/fake';
import { fillAddress, openHome, picture, type View } from './support/connect';
import { expect, OUT, THEMES, test } from './support/harness';

const SHOTS = process.env.HOME_ADDRESS_SHOTS ?? resolve(OUT, 'home-address');

for (const lang of ['en', 'nl'] as const)
  for (const theme of THEMES)
    for (const width of [1440, 390]) {
      const w = connectorAddressWords(lang);
      const d = connectorDirectoryWords(lang);
      const m = connectorManageWords(lang);
      const p = connectorPageWords(lang);
      const name = `${lang}-${theme}-${width}`;
      const view: View = { lang, theme, width };
      const shot = (page: Page, step: string) =>
        picture(page, resolve(SHOTS, `${step}-${name}.png`), view, page.locator('[data-home-connectors]'));
      const press = (page: Page, label: string) =>
        page.getByRole('button', { name: label, exact: true }).last().click();
      /** From the first page to the connector: what a person types is its name. */
      const family = async (page: Page, id: string, title: string) => {
        await press(page, p.add.title);
        await page.getByRole('searchbox').fill(title);
        await page.locator(`[data-connect-tile="${id}"]`).click();
        await page.locator('[data-connect-address]').waitFor();
      };
      const look = async (page: Page, address: string, unit?: string) => {
        if (unit) await page.getByLabel(w.where.unit).fill(unit);
        await fillAddress(page, address);
      };
      /** Another connector in the same home, without a reload that would forget what was added. */
      const another = async (page: Page, id: string, title: string) => {
        for (let i = 0; i < 2; i += 1) await page.locator('[data-home-connector-back]').click();
        // What was searched for is still there.
        await page.getByRole('searchbox').fill(title);
        await page.locator(`[data-connect-tile="${id}"]`).click();
        await page.locator('[data-connect-address]').waitFor();
      };
      const problem = '[data-household-notice="address-problem"]';

      test.describe(`Home by address (${name})`, () => {
        test('a heat pump, step by step', async ({ page }) => {
          await openHome(page, '/connectors', view, { connectors: 'address' });
          await family(page, 'c-nibe-s-series', 'NIBE S-series');
          await shot(page, '1-connector');
          await look(page, A.nobody);
          await page.locator(problem).waitFor();
          await shot(page, '2-nobody');
          await look(page, A.heatPump);
          const busy = page.locator('[data-home-address-busy]');
          await busy.waitFor();
          await busy.screenshot({ path: resolve(SHOTS, `3-looking-${name}.png`), animations: 'disabled' });
          await page.getByRole('button', { name: w.found.yesAdd }).waitFor();
          await shot(page, '4-is-this-yours');
          await press(page, w.found.yesAdd);
          await page.locator('[data-connect-card="done"]').waitFor();
          await shot(page, '5-added');
          await press(page, p.done.button);
          // Its page, through Connectors: the address with its technical details.
          const back = page.locator('[data-home-connector-back]');
          await back.click();
          await back.click();
          await page.locator('[data-connector-group="nibe"]').click();
          await page.locator('[data-connector-device]').first().click();
          await press(page, d.inventory.details);
          await page.getByRole('button', { name: w.change, exact: true }).waitFor();
          await shot(page, '6-details');
          await press(page, w.change);
          await look(page, A.heatPumpMoved);
          await page.getByText(w.found.same).waitFor();
          await shot(page, '7-same-device');
          await press(page, w.found.yesMove);
          await page.locator('[data-connect-card="done"]').waitFor();
          await shot(page, '8-moved');
        });

        test('an inverter and a gateway', async ({ page }) => {
          await openHome(page, '/connectors', view, { connectors: 'address' });
          await family(page, 'c-solaredge', 'SolarEdge');
          await look(page, A.inverter);
          await page.getByRole('button', { name: w.found.yesAdd }).waitFor();
          await shot(page, '9-named');
          await press(page, w.found.yesAdd);
          await press(page, p.done.button);
          await press(page, p.button.another);
          await look(page, A.inverterMoved);
          await page.locator(problem).waitFor();
          await shot(page, '10-already-added');
          await another(page, 'c-nibe-modbus-40', 'MODBUS 40');
          // Several can sit behind one gateway: Home tries the usual number first.
          await look(page, A.heatPumpGateway);
          await press(page, w.found.no);
          await page.getByLabel(w.where.unit).waitFor();
          await shot(page, '11-gateway');
          await look(page, A.heatPumpGateway, '2');
          await page.getByText(w.found.noReadings).waitFor();
          await shot(page, '12-no-readings');
        });

        test('blinds with a key, and a stop', async ({ page }) => {
          await openHome(page, '/connectors', view, { connectors: 'address' });
          await family(page, 'c-motion-blinds', 'Motion Blinds');
          await shot(page, '13-fixed-port');
          await look(page, A.blinds);
          await press(page, w.found.yesAdd);
          const key = page.locator('[data-home-connector-manage="step"] input');
          await key.fill('12ab-34cd-56ef78');
          await expect(key).toHaveAttribute('type', 'password');
          await shot(page, '14-key');
          await press(page, m.add);
          await page.locator('[data-home-connector-manage="added"]').waitFor();
          await shot(page, '15-blinds-added');
          await press(page, p.done.button);
          await press(page, p.button.another);
          await look(page, A.full);
          await page.locator('[data-step="stopped"]').waitFor();
          await shot(page, '16-stopped');
        });

        test('Link first', async ({ page }) => {
          await openHome(page, '/connectors', view);
          await press(page, p.add.title);
          await page.locator('[data-connect-tile="c-orcon"]').click();
          await page.getByText(w.note.link).waitFor();
          await shot(page, '17-link-first');
        });
      });
    }
