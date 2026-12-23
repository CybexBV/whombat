/**
 * What is connected, “Add a device” and a connector's page in each of its states, in fixture mode: English and Dutch,
 * light and dark, on a desktop, a small window and a phone. Every picture is checked: nothing spills, every target fits a
 * finger, every word can be read. The pictures go to `tmp/visual/home-connectors/`.
 */
import { resolve } from 'node:path';
import { connectorDirectoryWords, connectorHelpWords, connectorStory } from '@whombat/client/home-box-app';
import { card, connector, expectNext, fillAddress, openHome, picture, type View } from './support/connect';
import { expect, OUT, test } from './support/harness';

const VIEWS: readonly View[] = [
  { lang: 'en', theme: 'light', width: 1440 },
  { lang: 'nl', theme: 'dark', width: 1040 },
  { lang: 'nl', theme: 'light', width: 390 },
  { lang: 'en', theme: 'dark', width: 390 },
];

for (const view of VIEWS) {
  const { lang, theme, width } = view;
  const name = `${lang}-${theme}-${width}`;
  const at = (step: string) => resolve(OUT, 'home-connectors', `${step}-${name}.png`);

  test.describe(`Home connectors (${name})`, () => {
    test('what is connected, one kind, one device, and back', async ({ page }) => {
      const w = connectorDirectoryWords(lang).inventory;
      await openHome(page, '/connectors', view);
      const kind = page.locator('[data-connector-group="shelly"]');
      await expect(kind).toBeVisible({ timeout: 40_000 });
      await picture(page, at('1-connected'), view);
      await kind.click();
      await page.locator('[data-connector-device]').first().waitFor();
      await picture(page, at('2-kind'), view);
      await page.locator('[data-connector-device]').first().click();
      const details = page.getByRole('button', { name: w.details });
      await expect(details).toHaveAttribute('aria-expanded', 'false');
      await picture(page, at('3-device'), view);
      await details.click();
      await picture(page, at('4-technical'), view);
      // The browser's own way back is the page's: device, kind, everything.
      await page.goBack();
      await expect(page.locator('[data-connector-device]').first()).toBeVisible();
      await page.goBack();
      await expect(kind).toBeVisible();
    });

    test('Add a device: what Home found, all of a kind at once, and a search', async ({ page }) => {
      await openHome(page, '/connectors?add=true', view, { connectors: 'busy' });
      const add = page.locator('[data-connect-add]');
      await expect(add.locator('[data-connect-tile]').first()).toBeVisible({ timeout: 40_000 });
      await picture(page, at('5-add'), view);
      await add.locator('[data-home-connector-action="together"]').first().click();
      await expect(add.locator('[data-connect-result="added"]').first()).toBeVisible();
      await expect(
        add.locator('[data-connect-result="adding"], [data-connect-result="waiting"]'),
      ).toHaveCount(0);
      await picture(page, at('6-added'), view);
      await add.getByRole('searchbox').fill('phillips hue');
      await expect(add.locator('[data-connect-tile]')).toHaveCount(1);
      await picture(page, at('7-search'), view);
      await add.locator('[data-connect-tile="c-philips-hue"]').click();
      await expect(page.locator('[data-connector="c-philips-hue"]')).toBeVisible();
      await page.goBack();
      await expect(add).toBeVisible();
    });

    for (const [is, id, stories] of [
      ['missing', 'c-unifi-protect', {}],
      ['maybe', 'c-unifi-protect', { connectors: 'busy' }],
      ['found', 'c-philips-hue', {}],
      ['known', 'c-unifi-protect', { bring: 'choose' }],
      ['connected', 'c-shelly', {}],
      ['start', 'c-frigate', {}],
    ] as const)
      test(`a connector’s page: ${is}`, async ({ page }) => {
        await openHome(page, connector(id), view, stories);
        await expectNext(page, is);
        await picture(page, at(`8-${is}`), view);
      });

    test('help beside the step, and an address that can’t be right', async ({ page }) => {
      const w = connectorHelpWords(lang);
      const [first] = connectorStory('c-unifi-protect', lang)?.questions.page ?? [];
      if (!first) throw new Error('A connector without questions');
      await openHome(page, connector('c-unifi-protect'), view, { bring: 'choose' });
      await expect(card(page)).toBeVisible({ timeout: 40_000 });
      const before = page.url();
      await page.getByRole('button', { name: first.ask, exact: true }).click();
      const help = page.locator('[data-connect-help]');
      await expect(help).toHaveAttribute('data-connect-help', width < 640 ? 'sheet' : 'beside');
      await expect(help).toContainText(first.answer.slice(0, 40));
      await help.locator('[data-connect-question]').fill('Does it need a special cable?');
      await picture(page, at('9-help'), view);
      await help.getByRole('button', { name: w.send }).click();
      await expect(help.getByRole('link', { name: w.chat })).toHaveAttribute('target', '_blank');
      await expect(help.locator('[data-tone="busy"]')).toHaveCount(0);
      await picture(page, at('10-answer'), view);
      // It never leads away, and the way back is the question.
      expect(page.url()).toBe(before);
      await page.keyboard.press('Escape');
      await expect(help).toHaveCount(0);
    });

    test('nobody there, then a name', async ({ page }) => {
      await openHome(page, connector('c-unifi-protect'), view);
      await expectNext(page, 'missing');
      await fillAddress(page, 'unvr.local');
      await expect(page.locator('[data-connect-address] input').first()).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await picture(page, at('11-a-name'), view);
      await fillAddress(page, '192.168.4.99');
      await expect(page.locator('[data-connect-note="guide-problem"]')).toBeVisible();
      await picture(page, at('12-nobody'), view);
    });
  });
}

for (const lang of ['en', 'nl'] as const) {
  const view: View = { lang, theme: lang === 'nl' ? 'dark' : 'light', width: 390 };
  test(`Connectors on a box without guided setup · ${lang}`, async ({ page }) => {
    await openHome(page, '/connectors', view, { homeboxes: 'admin', connectors: 'legacy' });
    await expect(page.getByText(connectorDirectoryWords(lang).older)).toBeVisible({ timeout: 40_000 });
    await picture(page, resolve(OUT, 'home-connectors', `13-older-${lang}.png`), view);
    await page.locator('[data-home-connector-shortcut="hue"]').click();
    await expect(
      page.locator('[data-connect-address] input, [data-home-hue-pair] input').first(),
    ).toBeEditable();
    await picture(page, resolve(OUT, 'home-connectors', `14-older-hue-${lang}.png`), view);
  });
}
