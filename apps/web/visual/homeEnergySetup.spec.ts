/**
 * What Home does with the energy, on the made-up Home box: the card on the Energy tab and the page that sets it up, in
 * every story, light and dark, English at 1440 and Dutch at 390.
 *
 * There is no baseline: these check what a picture can't promise by itself. Nothing is wider than its card, no word is
 * cut off, text keeps WCAG AA contrast, every control on a phone is a 44px target, and a home that only gets advice
 * has nothing in the colour of one that is steered. The pictures go to `tmp/visual/home-energy-setup/`.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeBoxPath, homeEnergySetupWords } from '@whombat/client/home-box-app';
import {
  FAKE_ENERGY_SETUP_STORIES,
  FAKE_ENERGY_UNITS,
  FAKE_HOME_BOX,
  fakeEnergySetupSetup,
} from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-energy-setup');
const ENERGY = `${homeBoxPath(FAKE_HOME_BOX.key)}/energy`;
const SETUP = `${ENERGY}/setup`;
const SCREENS = [
  [1440, 'en'],
  [390, 'nl'],
] as const;
const CARD = '[data-home-energy-now]';
const PAGE = '[data-home-energy-setup]';

test.describe.configure({ mode: 'parallel', timeout: 120_000 });

async function open(
  page: Page,
  path: string,
  story: string,
  {
    theme = 'light',
    width = 1440,
    lang = 'en',
    who = 'owner',
  }: { theme?: Theme; width?: number; lang?: string; who?: string } = {},
) {
  await page.addInitScript(
    ([told = '', person = '']) => {
      localStorage.setItem('whombat:fixture-homeboxes', person);
      // A later story of the same test is set by hand, before its reload.
      if (!sessionStorage.getItem('story')) localStorage.setItem('whombat:fixture-home-energy-setup', told);
    },
    [story, who],
  );
  await openApp(page, { path: `${path}?lang=${lang}`, theme, width });
}

/** The open page is told of another story, as its Home box would. */
async function change(page: Page, story: string) {
  await page.evaluate((setup) => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
      app: { tellEnergySetup: (setup: unknown) => void };
    };
    hub.app.tellEnergySetup(setup);
  }, fakeEnergySetupSetup(story));
  await page.waitForTimeout(250);
}

/** The setup page starts again with another story: how it opens is part of it. */
async function tell(page: Page, story: string, scope: string) {
  await page.evaluate((told) => {
    sessionStorage.setItem('story', told);
    localStorage.setItem('whombat:fixture-home-energy-setup', told);
  }, story);
  await page.reload();
  await expect(page.locator(scope).first()).toBeVisible({ timeout: 45_000 });
  await settle(page);
}

/** What doesn't fit, is too small to press on a phone, or is too faint to read, in `scope`. */
async function inspect(page: Page, scope: string, phone: boolean) {
  return page.evaluate(
    ({ scope, phone }) => {
      const root = document.querySelector<HTMLElement>(scope);
      if (!root) return ['nothing drawn'];
      const found: string[] = [];
      const name = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const edge = root.getBoundingClientRect();
      const words = (el: Element) =>
        [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        if (el.closest('svg') || getComputedStyle(el).clipPath !== 'none') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > edge.right + 0.5 || r.left < edge.left - 0.5) found.push(`outside: ${name(el)}`);
        if (words(el) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline')
          found.push(`cut off: ${name(el)} ${el.scrollWidth} > ${el.clientWidth}`);
      }
      if (phone)
        // The switches and segmented controls are the app's own, with their own hit areas.
        for (const el of root.querySelectorAll<HTMLElement>('button:not([role="switch"]), a, select')) {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && r.height < 44 && el.offsetParent)
            found.push(`small: ${name(el) || el.getAttribute('aria-label')} ${r.height}`);
        }
      const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r = 0, g = 0, b = 0]: number[]) => {
        const c = [r, g, b].map((v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
      };
      const behind = (el: HTMLElement | null): number[] => {
        for (let at = el; at; at = at.parentElement) {
          const colour = getComputedStyle(at).backgroundColor;
          if (!colour.startsWith('rgb')) continue;
          const [r, g, b, a = 1] = rgb(colour);
          if (a > 0.5 && r !== undefined) return [r, g ?? 0, b ?? 0];
        }
        return [255, 255, 255];
      };
      for (const el of root.querySelectorAll<HTMLElement>(
        'h1, h2, h3, h4, p, a, b, small, span, dt, dd, button, label, li',
      )) {
        if (!words(el) || !el.offsetParent || el.closest(':disabled, [aria-busy="true"]')) continue;
        const colour = getComputedStyle(el).color;
        if (!colour.startsWith('rgb')) continue;
        const fg = lum(rgb(colour));
        const bg = lum(behind(el));
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (ratio < 4.5) found.push(`faint: ${name(el)} ${ratio.toFixed(2)}`);
      }
      return [...new Set(found)];
    },
    { scope, phone },
  );
}

for (const theme of THEMES)
  for (const [width, lang] of SCREENS) {
    const phone = width < 720;
    const screen = `${phone ? 'phone' : 'desktop'}-${theme}-${lang}`;
    const at = { theme, width, lang };

    test(`the card in every story · ${screen}`, async ({ page }) => {
      await open(page, ENERGY, 'on', at);
      await expect(page.locator(CARD)).toBeVisible({ timeout: 45_000 });
      await settle(page);
      for (const story of FAKE_ENERGY_SETUP_STORIES) {
        await change(page, story);
        await expect(page.locator(CARD)).toBeVisible();
        expect.soft(await inspect(page, CARD, phone), story).toEqual([]);
        await page.locator(CARD).screenshot({
          path: resolve(SHOTS, `card-${story}-${screen}.png`),
          animations: 'disabled',
        });
      }
    });

    // Each story starts the page again, so they are shared out over three browsers.
    for (const part of [0, 1, 2])
      test(`the page in every story, ${part + 1} of 3 · ${screen}`, async ({ page }) => {
        await open(page, SETUP, 'on', at);
        for (const story of FAKE_ENERGY_SETUP_STORIES.filter((_, i) => i % 3 === part)) {
          await tell(page, story, `${PAGE} h2`);
          await expect(page.locator(PAGE)).toBeVisible();
          expect.soft(await inspect(page, PAGE, phone), story).toEqual([]);
          // The page scrolls inside the frame: make the window as tall as what it holds.
          const tall = await page.evaluate(
            (scope) => (document.querySelector(scope)?.scrollHeight ?? 0) + 160,
            PAGE,
          );
          await page.setViewportSize({ width, height: Math.max(900, tall) });
          await page.screenshot({
            path: resolve(SHOTS, `page-${story}-${screen}.png`),
            animations: 'disabled',
          });
          await page.setViewportSize({ width, height: 900 });
        }
      });
  }

test('a first setup goes part by part, and nothing is filled in by itself', async ({ page }) => {
  const w = homeEnergySetupWords('en');
  await open(page, ENERGY, 'fresh');
  await page.locator('[data-home-energy-setup-open]').click();
  const setup = page.locator(PAGE);
  const next = setup.getByRole('button', { name: w.next, exact: true });
  const charger = setup.locator(`[data-home-energy-unit="${FAKE_ENERGY_UNITS.charger}"]`);
  await setup
    .locator(`[data-home-energy-unit="${FAKE_ENERGY_UNITS.meter}"]`)
    .getByRole('button', { name: new RegExp(`^${w.equipment.use}`) })
    .click();
  await charger.getByRole('button', { name: new RegExp(`^${w.equipment.use}`) }).click();
  const most = charger.getByLabel(w.settings.maxA);
  await expect(most).toHaveValue('');
  await charger.getByRole('button', { name: /Home thinks 16/ }).click();
  await expect(most).toHaveValue('16');
  await charger.getByLabel(w.settings.minA).fill('6');
  await charger.locator('[data-energy-at$=":phases"] label').getByText(w.settings.phase.three).click();
  await charger.locator('[data-energy-at$=":carPhases"] label').getByText(w.settings.phase.three).click();
  await charger.getByRole('button', { name: w.save, exact: true }).click();
  await expect(charger.getByText(w.saved)).toBeVisible();
  await page.screenshot({ path: resolve(SHOTS, 'first-1-equipment.png') });
  await next.click();

  const limits = setup.getByRole('heading', { name: w.steps.limits });
  await expect(limits).toBeFocused();
  await expect(setup.getByLabel(w.limits.fuseA, { exact: true }).first()).toHaveValue('');
  await setup.getByRole('button', { name: '25 A' }).click();
  await setup.locator('[data-energy-at="limits:phases"] label').getByText(w.settings.phase.three).click();
  await setup.getByText(w.limits.contractNone).click();
  await page.screenshot({ path: resolve(SHOTS, 'first-2-limits.png') });
  await next.click();

  await expect(setup.getByRole('heading', { name: w.steps.check })).toBeVisible();
  await setup.getByRole('button', { name: w.check.right }).first().click();
  await expect(setup.getByText(w.check.state.right).first()).toBeVisible();
  await page.screenshot({ path: resolve(SHOTS, 'first-3-check.png') });
  await next.click();

  await setup.locator('[data-home-energy-function="car_sun"]').getByRole('switch').click();
  await page.locator('[data-home-energy-on]').click();
  await expect(page.locator('[data-home-energy-on]')).toHaveAttribute('data-state', 'checked');
  await page.screenshot({ path: resolve(SHOTS, 'first-4-functions.png') });
  await setup.getByRole('button', { name: w.done, exact: true }).click();
  await expect(page.locator('[data-home-energy-glance]')).toBeVisible();
});

test('a home that only gets advice has nothing in the colour of control', async ({ page }) => {
  await open(page, ENERGY, 'rehearsal');
  await expect(page.locator('[data-home-energy-advice]')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('[data-home-energy-live]')).toHaveCount(0);
  await expect(page.locator(`${CARD} [data-energy-tone="ok"]`)).toHaveCount(0);
  await page.locator('[data-home-energy-setup-open]').click();
  await expect(page.locator('[data-home-energy-glance]')).toBeVisible();
  await expect(page.locator('[data-home-energy-glance] [data-energy-tone="ok"]')).toHaveCount(0);
  await expect(page.locator('[data-home-energy-function][data-kind="does"]')).toHaveCount(0);
});

test('the next thing leads to its own field', async ({ page }) => {
  const w = homeEnergySetupWords('en');
  await open(page, SETUP, 'half');
  const next = page.locator('[data-energy-glance="next"] button');
  await expect(next).toBeVisible({ timeout: 45_000 });
  await next.click();
  await expect(page.locator(`[data-energy-at="check:${FAKE_ENERGY_UNITS.meter}"]`)).toBeFocused();
  await page.getByRole('button', { name: w.check.right }).first().click();
  await expect(next).toContainText(w.limits.phases);
  await next.click();
  await expect(page.locator('[data-energy-at="limits:phases"] input').first()).toBeFocused();
});
