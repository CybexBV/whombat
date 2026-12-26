/** The owner's real connector card with the fixture home's simulated Matter plug. */
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, openApp, settle, test } from './support/harness';

for (const [width, lang, theme] of [
  [1440, 'en', 'light'],
  [390, 'nl', 'dark'],
] as const) {
  test(`Finish setup ${lang}`, async ({ page }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-home-speech', 'local');
    });
    await openApp(page, {
      path: `${homeBoxPath(FAKE_HOME_BOX.key)}/discover?lang=${lang}`,
      theme,
      width,
      height: 900,
    });
    await page.locator('[data-home-add="matter"]').click();
    const field = page.locator('[data-home-matter-code]');
    await field.fill('33333333333');
    await field.press('Enter');
    const panel = page.locator('[data-home-matter="done"] [data-home-device-guide]');
    const replace = panel.getByRole('button', { name: lang === 'nl' ? /vervangen/ : /Replace/ });
    await expect(replace).toBeVisible();
    await panel.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 0);
    await page.screenshot({ path: info.outputPath('setup.png'), animations: 'disabled' });
    expect(
      await panel.evaluate((el) =>
        [el, ...el.querySelectorAll('button')].every((node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1 &&
            (innerWidth > 600 || rect.height >= 44)
          );
        }),
      ),
    ).toBe(true);
    await replace.click();
    const back = panel.getByRole('button', { name: lang === 'nl' ? 'Annuleren' : 'Cancel' });
    await expect(back).toBeVisible();
    await back.click();
    await expect(replace).toBeVisible();
  });
}
