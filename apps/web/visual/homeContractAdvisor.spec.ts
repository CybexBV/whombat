import { resolve } from 'node:path';
import { contractAdvisorWords, homeBoxPath, homeEnergyWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, test } from './support/harness';

for (const theme of THEMES)
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`private contract comparison · ${width} · ${lang} · ${theme}`, async ({ page }) => {
      const w = contractAdvisorWords(lang);
      await page.addInitScript(() => {
        localStorage.setItem('whombat:fixture-homeboxes', 'owner');
        localStorage.setItem('whombat:fixture-home-household', 'ready');
      });
      await openApp(page, { path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=${lang}`, theme, width });
      await page.getByRole('button', { name: homeEnergyWords(lang).settings.open }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: w.title }).click();
      async function check(step: string) {
        await settle(page);
        expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await dialog.screenshot({
          path: resolve(OUT, 'home-advisor', `${step}-${width}-${theme}-${lang}.png`),
        });
      }
      await check('form');
      for (const [name, price] of [
        ['Linden Power', '0.20'],
        ['Havenstroom', '0.10'],
      ] as const) {
        await dialog.getByRole('button', { name: w.fixed }).first().click();
        await dialog.getByLabel(w.name, { exact: true }).last().fill(name);
        await dialog.getByLabel(w.supply, { exact: true }).last().fill(price);
        await dialog.getByLabel(w.monthly, { exact: true }).last().fill('0');
        await dialog.getByLabel(w.bonus, { exact: true }).last().fill('0');
      }
      await dialog.getByRole('button', { name: w.run }).click();
      await expect(dialog.getByRole('heading', { name: w.result })).toBeFocused();
      await expect(dialog.getByRole('status')).toContainText('Havenstroom');
      await check('result');
    });
  }
