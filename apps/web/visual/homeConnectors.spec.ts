import { connectorDirectoryWords, homeBoxPath, homeDeviceSetupWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, openApp, settle, THEMES, test } from './support/harness';

const path = homeBoxPath(FAKE_HOME_BOX.key);

for (const theme of THEMES) {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`Home Connectors · ${theme} · ${width} × ${height}`, async ({ page }, info) => {
      await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
      await openApp(page, { path: `${path}/settings`, theme, width, height });
      const link = page.locator('[data-setting="connectors"]');
      await expect(link).toBeVisible({ timeout: 20_000 });
      await link.click();
      const directory = page.locator('[data-home-connectors]');
      const search = directory.getByRole('searchbox');
      const back = directory.locator('[data-home-connector-back]');
      async function capture(name: string) {
        await settle(page);
        expect(new URL(page.url()).pathname).toBe(`${path}/connectors`);
        expect(new URL(page.url()).search).toBe('');
        expect(
          await directory.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({ path: info.outputPath(`${name}-${theme}-${width}.png`) });
      }
      const labels = connectorDirectoryWords('en').inventory;
      const inventory = directory.locator('[data-connector-inventory]');
      await expect(inventory.locator('[data-connector-group="shelly"]')).toHaveCount(1);
      await capture('installed');
      await inventory.locator('[data-connector-group="shelly"]').click();
      await inventory.getByRole('button', { name: labels.settings }).waitFor();
      await capture('devices');
      await inventory.locator('[data-connector-device]').first().click();
      await expect(inventory.getByRole('button', { name: labels.details })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await capture('device');
      await inventory.getByRole('button', { name: labels.details }).click();
      await capture('technical');
      await back.click();
      await back.click();
      await inventory.getByRole('button', { name: labels.addConnector }).click();
      await expect(directory.locator('[data-home-connector-list="connected"]')).toBeVisible();
      await expect(directory.locator('[data-home-connector-list="browse"]')).toBeVisible();
      await capture('directory');

      // Alias search narrows the available rows without choosing either bridge.
      await search.fill('Phillips Hue');
      const found = directory.locator('[data-home-connector-found]');
      await expect(found.filter({ hasText: 'Hue Bridge downstairs' })).toHaveCount(1);
      await expect(found.filter({ hasText: 'Hue Bridge upstairs' })).toHaveCount(1);
      await capture('search');
      await directory.locator('[data-home-connector-family="hue"]').click();
      const hue = directory.locator('[data-home-connector-detail="hue"]');
      await expect(hue).toBeVisible();
      await capture('hue');
      await hue
        .locator('[data-home-connector-found]')
        .filter({ hasText: 'Hue Bridge downstairs' })
        .locator('[data-home-connector-action="hue"]')
        .click();
      const guide = directory.locator('[data-home-hue]');
      await expect(guide).toContainText('Hue Bridge downstairs');
      await expect(guide).not.toContainText('Hue Bridge upstairs');
      await capture('bridge');
      await back.click();
      await expect(hue).toBeVisible();
      await back.click();
      await expect(search).toHaveValue('Phillips Hue');

      await search.fill('KNX');
      await directory.locator('[data-home-connector-family="knx"]').click();
      const knx = directory.locator('[data-home-connector-detail="knx"]');
      await expect(knx).toBeVisible();
      await capture('knx');
      await knx.locator('header [data-home-connector-action="knx"]').click();
      await expect(directory.locator('[data-home-knx] button').first()).toBeVisible();
      await capture('interface');
    });
  }
}

for (const lang of ['en', 'nl'] as const) {
  test(`Connectors on a box without guided setup · ${lang}`, async ({ page }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem('whombat:fixture-homeboxes', 'admin');
      localStorage.setItem('whombat:fixture-home-connectors', 'legacy');
    });
    await openApp(page, {
      path: `${path}/connectors?lang=${lang}`,
      theme: lang === 'nl' ? 'dark' : 'light',
      width: 390,
      height: 844,
    });
    const directory = page.locator('[data-home-connectors]');
    await expect(directory.getByText(connectorDirectoryWords(lang).older)).toBeVisible({ timeout: 20_000 });
    await settle(page);
    await page.screenshot({ path: info.outputPath(`older-${lang}.png`) });
    await directory.locator('[data-home-connector-shortcut="hue"]').click();
    await expect(page.getByRole('dialog')).toContainText(homeDeviceSetupWords(lang).hue.title);
    await expect(page.getByRole('dialog').getByLabel(homeDeviceSetupWords(lang).hue.address)).toBeEditable();
    await expect(directory.locator('[data-home-connector-form="hue"]')).toHaveCount(0);
  });
}
