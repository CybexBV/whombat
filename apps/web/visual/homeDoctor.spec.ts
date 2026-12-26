/** The owner's check on the real Rooms page, including a home where no device is offline. */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeBoxPath, homeDoctorWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const rooms = `${homeBoxPath(FAKE_HOME_BOX.key)}/rooms`;

async function open(page: Page, theme: Theme, width: number, lang: string, health: 'fine' | 'attention') {
  await page.addInitScript((preset) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-health', preset);
  }, health);
  await openApp(page, { path: `${rooms}?lang=${lang}`, theme, width, height: width < 720 ? 1550 : 900 });
  const doctor = page.locator('[data-home-doctor]');
  const toggle = doctor.getByRole('button', { name: /Home Doctor/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  return doctor;
}

for (const theme of THEMES) {
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`Home Doctor shows the impact and recovery check (${theme} ${width})`, async ({ page }) => {
      const w = homeDoctorWords(lang);
      const doctor = await open(page, theme, width, lang, 'attention');
      const incident = doctor.locator('[data-home-doctor-state="open"]');
      await incident.getByRole('button').click();
      for (const heading of [w.evidence, w.impact, w.steps, w.verify])
        await expect(incident.getByRole('heading', { name: heading })).toBeVisible();
      await settle(page);
      const fits = await doctor.evaluate((root) => {
        const bounds = root.getBoundingClientRect();
        return (
          bounds.left >= 0 &&
          bounds.right <= innerWidth &&
          root.scrollWidth <= root.clientWidth &&
          [...root.querySelectorAll('button')].every(
            (button) =>
              button.getBoundingClientRect().height >= (innerWidth < 720 ? 48 : 44) &&
              button.scrollWidth <= button.clientWidth,
          )
        );
      });
      expect(fits).toBe(true);
      await doctor.screenshot({ path: resolve(OUT, 'home-doctor', `${theme}-${width}.png`) });
      await expect(doctor.getByRole('button', { name: w.refresh })).toHaveCount(1);
      await incident.getByRole('button', { name: w.refresh }).click();
      await expect(incident.getByRole('status')).toContainText(w.unchanged);
      await expect(incident.getByRole('heading', { name: w.verify })).toBeVisible();
    });
  }
}

test('Home Doctor is available with no device warnings', async ({ page }) => {
  const doctor = await open(page, 'light', 320, 'en', 'fine');
  await expect(page.locator('[data-home-health-card]')).toHaveCount(0);
  await expect(doctor.getByRole('status')).toContainText(homeDoctorWords('en').none);
});
