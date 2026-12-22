/**
 * Connecting cameras, players and brokers, a saved connection, Weather and what can start a routine (Home API 2.60) in
 * fixture mode: every step in English and Dutch, light and dark, at a desktop's and a phone's width. Nothing spills
 * over the side, and no login shows. The pictures go to `tmp/visual/home-sources/`.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homePriceValue, homeRuleEditorWords } from '@whombat/client/home-box';
import {
  connectionsWords,
  connectorDirectoryWords,
  eventsSetupWords,
  homeBoxPath,
  weatherWords,
} from '@whombat/client/home-box-app';
import { FAKE_CALENDARS, FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const HOME = homeBoxPath(FAKE_HOME_BOX.key);
const SHOTS = process.env.HOME_SOURCES_SHOTS ?? resolve(OUT, 'home-sources');
type Lang = 'en' | 'nl';

async function open(page: Page, path: string, story: string | null, theme: Theme, lang: Lang, width: number) {
  await page.addInitScript((sources) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    if (sources) localStorage.setItem('whombat:fixture-home-sources', sources);
  }, story);
  const at = `${HOME}${path}${path.includes('?') ? '&' : '?'}lang=${lang}`;
  await openApp(page, { path: at, theme, width, height: width === 390 ? 844 : 900 });
}

for (const lang of ['en', 'nl'] as const)
  for (const theme of THEMES)
    for (const width of [1440, 390]) {
      const w = connectionsWords(lang);
      const d = connectorDirectoryWords(lang);
      const e = eventsSetupWords(lang);
      const weather = weatherWords(lang);
      const name = `${lang}-${theme}-${width}`;
      const shot = async (page: Page, step: string, selector: string) => {
        const el = page.locator(selector).first();
        await el.waitFor();
        // The page scrolls inside itself: a window as tall as the card shows all of it.
        const tall = await el.evaluate((x) => Math.ceil(x.getBoundingClientRect().height) + 700);
        await page.setViewportSize({ width, height: Math.max(tall, 900) });
        await settle(page, 60);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(wide, `${step} fits`).toBeLessThanOrEqual(0);
        const spill = await el.evaluate(
          (root) =>
            [...root.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1)
              .length,
        );
        expect(spill, `${step} keeps inside`).toBe(0);
        await el.screenshot({ path: resolve(SHOTS, `${step}-${name}.png`), animations: 'disabled' });
      };
      const press = (page: Page, label: string) =>
        page.getByRole('button', { name: label, exact: true }).last().click();
      const family = async (page: Page, title: string) => {
        await press(page, d.inventory.addConnector);
        await page.getByRole('searchbox').fill(title);
        await page.locator('[data-home-connector-list="browse"] button', { hasText: title }).first().click();
        await press(page, w.add);
      };
      const GUIDE = '[data-home-connection-guide]';

      test.describe(`Home sources (${name})`, () => {
        test('cameras, step by step', async ({ page }) => {
          await open(page, '/connectors', null, theme, lang, width);
          await family(page, 'UniFi Protect');
          await page.locator('[data-home-connection-found]').waitFor();
          await shot(page, '1-where', GUIDE);
          await page.getByLabel(w.where.address).fill('192.168.4.2');
          await press(page, w.where.look);
          await press(page, w.identity.show);
          await shot(page, '2-identity', GUIDE);
          await press(page, w.identity.yes);
          await page.getByLabel(w.login.apiKey, { exact: true }).fill('not the right key');
          await press(page, w.login.send);
          await page.getByLabel(w.login.apiKey, { exact: true }).fill('made-up-key-for-examples');
          await shot(page, '3-sign-in', GUIDE);
          expect(await page.locator('body').innerText()).not.toContain('made-up-key');
          await press(page, w.login.send);
          await page.locator('[data-home-connection-item] input').first().check();
          await page.locator('[data-home-connection-item] button[aria-expanded]').first().click();
          await shot(page, '4-choose', GUIDE);
          await press(page, w.check.review);
          await page
            .getByRole('button', { name: w.save, exact: true })
            .and(page.locator(':enabled'))
            .waitFor();
          await shot(page, '5-check', GUIDE);
          await press(page, w.save);
          await page.locator(`${GUIDE}[data-step="done"]`).waitFor();
          await shot(page, '6-done', GUIDE);
          await press(page, w.next.access);
          await page.locator('[data-household-sheet="camera-grant"] input:checked').waitFor();
          await shot(page, '6b-access', '[data-household-sheet="camera-grant"]');
        });

        test('a broker without encryption, and a receiver', async ({ page }) => {
          await open(page, '/connectors', null, theme, lang, width);
          await family(page, 'MQTT');
          await page.getByLabel(w.where.address).fill('192.168.4.5');
          await page.locator('[data-home-tick="tls"] input').uncheck();
          await shot(page, '7-broker-where', GUIDE);
          await press(page, w.where.look);
          await page.getByLabel(w.login.username).fill('home');
          await page.getByLabel(w.login.password, { exact: true }).fill('made-up-password');
          await press(page, w.login.send);
          await press(page, w.check.review);
          await page.locator('[data-home-tick="understood"] input').check();
          await page
            .getByRole('button', { name: w.save, exact: true })
            .and(page.locator(':enabled'))
            .waitFor();
          await shot(page, '8-broker-check', GUIDE);
        });

        test('a receiver’s options', async ({ page }) => {
          await open(page, '/connectors', null, theme, lang, width);
          await family(page, 'AV receiver');
          await page.getByLabel(w.where.address).fill('192.168.4.31');
          await press(page, w.where.look);
          await page.locator('[data-home-connection-item] input').first().check();
          await page.locator('[data-home-connection-item] button[aria-expanded]').first().click();
          await shot(page, '9-players', GUIDE);
        });

        test('saved connections', async ({ page }) => {
          await open(page, '/connectors', 'seeded', theme, lang, width);
          await press(page, d.inventory.addConnector);
          await page.getByRole('button', { name: d.category.media, exact: true }).click();
          await shot(page, '10-directory', '[data-home-connectors]');
          await page
            .locator('[data-home-connector-row="connection"]', { hasText: 'Holiday' })
            .getByRole('button')
            .last()
            .click();
          await shot(page, '11-changed', '[data-home-connection]');
          await press(page, w.page.check);
          await page.locator('[data-home-identity="old"]').waitFor();
          await shot(page, '11b-changed-look', GUIDE);
          await press(page, w.identity.no);
          await page.locator('[data-home-connector-back]').click();
          await page
            .locator('[data-home-connector-row="connection"]', { hasText: 'Holiday' })
            .getByRole('button')
            .last()
            .click();
          await press(page, w.page.remove);
          await page.locator('[data-home-connection-preview]').waitFor();
          await shot(page, '12-remove', '[data-home-connection]');
        });

        test('after a restore', async ({ page }) => {
          await open(page, '/connectors', 'held', theme, lang, width);
          await shot(page, '13-held', '[data-home-connections-held]');
        });

        test('weather', async ({ page }) => {
          await open(page, '/settings?section=weather', 'seeded', theme, lang, width);
          await page.getByLabel(weather.kWp).first().fill('8.4');
          await page
            .getByRole('button', { name: weather.save, exact: true })
            .and(page.locator(':enabled'))
            .waitFor();
          await shot(page, '14-weather', '[data-home-weather]');
        });

        test('who says someone is home', async ({ page }) => {
          await open(page, '/people', 'seeded', theme, lang, width);
          const part = page.locator('[data-home-presence-setup]').last();
          await part.waitFor();
          await shot(page, '18-people', '[data-home-everyone]');
          await part.getByRole('button').first().click();
          await part.getByLabel(e.name, { exact: true }).fill('Hall keypad');
          await shot(page, '19-people-form', '[data-home-everyone]');
          await part.getByRole('button', { name: e.check, exact: true }).click();
          await part.getByRole('button', { name: e.save, exact: true }).click();
          await page.locator('[data-home-event-once]').waitFor();
          await shot(page, '20-people-key', '[data-home-everyone]');
          await part.getByRole('button', { name: e.copied, exact: true }).click();
          await shot(page, '21-people-pending', '[data-home-everyone]');
        });

        test('a price in an automation', async ({ page }) => {
          await open(page, '/automations/new', 'seeded', theme, lang, width);
          await page.getByRole('button', { name: homeRuleEditorWords(lang).rule.addIf, exact: true }).click();
          await page
            .locator('select')
            .filter({ has: page.locator(`option[value="${homePriceValue('import')}"]`) })
            .last()
            .selectOption(homePriceValue('import'));
          await page.locator('[data-home-rule-price]').fill(lang === 'nl' ? '0,18' : '0.18');
          await shot(page, '22-price', '[data-home-rule-editor]');
        });

        test('who gets a calendar’s login', async ({ page }) => {
          await open(page, '/automations', null, theme, lang, width);
          const setup = page.locator('[data-home-events-setup]');
          await setup.getByRole('button', { name: e.add, exact: true }).click();
          await page.locator('[data-home-option="calendar"]').click();
          await page.locator('[data-home-option="server"]').click();
          await page.getByLabel(e.name, { exact: true }).fill('Holidays');
          await page.getByLabel(e.path).fill('/holidays.ics');
          await page.getByLabel(w.login.username).fill('home');
          const ask = async (address: string) => {
            await page.getByLabel(w.where.address).fill(address);
            await page.getByLabel(w.login.password, { exact: true }).fill('made-up-password');
            await press(page, e.check);
            await page.locator('[data-home-events-answers]').waitFor();
          };
          await ask(FAKE_CALENDARS.server);
          await shot(page, '23-calendar-who', '[data-home-events-setup]');
          await page.getByLabel(w.login.password, { exact: true }).fill('not this one');
          await press(page, e.who.agree);
          await page.locator('[data-home-events-answers="login_refused"]').waitFor();
          await shot(page, '23b-calendar-refused', '[data-home-events-setup]');
          await press(page, w.identity.no);
          await ask(FAKE_CALENDARS.plain);
          await shot(page, '24-calendar-plain', '[data-home-events-setup]');
          await press(page, w.identity.no);
          await ask(FAKE_CALENDARS.changes);
          await press(page, e.who.agree);
          await page.locator('[data-home-events-answers="changed"]').waitFor();
          await shot(page, '25-calendar-changed', '[data-home-events-setup]');
          expect(await page.locator('body').innerText()).not.toContain('made-up-password');
        });

        test('what can start a routine', async ({ page }) => {
          await open(page, '/automations', 'seeded', theme, lang, width);
          await shot(page, '15-events', '[data-home-events-setup]');
          await page
            .locator('[data-home-events-setup]')
            .getByRole('button', { name: e.add, exact: true })
            .click();
          await page.locator('[data-home-option="webhook"]').click();
          await page.getByLabel(e.name, { exact: true }).fill('Doorbell chime');
          await shot(page, '16-webhook', '[data-home-events-setup]');
          await press(page, e.check);
          await page.locator('[data-home-events-preview]').waitFor();
          await press(page, e.save);
          await page.locator('[data-home-event-once]').waitFor();
          await shot(page, '17-once', '[data-home-event-once]');
        });
      });
    }
