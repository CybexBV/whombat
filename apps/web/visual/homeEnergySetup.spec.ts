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
        // Past its own card is as wrong as past the page.
        const card = el.closest('section')?.getBoundingClientRect();
        if (card && r.right > card.right + 0.5) found.push(`past its card: ${name(el)}`);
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

/** Every sentence that a home which only gets advice says differently: none of them may stand on its pages. */
const promises = (words: object, over: object): string[] =>
  Object.entries(over).flatMap(([key, value]) => {
    const said = (words as Record<string, unknown>)[key];
    return typeof said === 'string' ? [said] : said ? promises(said, value as object) : [];
  });

/** The whole page in one picture: it scrolls inside its frame. */
async function whole(page: Page, name: string, width: number) {
  const tall = await page.evaluate((scope) => (document.querySelector(scope)?.scrollHeight ?? 0) + 160, PAGE);
  await page.setViewportSize({ width, height: Math.max(900, tall) });
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), animations: 'disabled' });
  await page.setViewportSize({ width, height: 900 });
}

for (const theme of THEMES)
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
    [390, 'en'],
    [1440, 'nl'],
  ] as const) {
    const phone = width < 720;
    const screen = `${phone ? 'phone' : 'desktop'}-${theme}-${lang}`;

    test(`a new owner with a Victron charger and a Shelly heater goes through the setup · ${screen}`, async ({
      page,
    }) => {
      const w = homeEnergySetupWords(lang);
      const never = [
        ...promises(w, w.advice),
        ...Object.values(w.functions).map((f) => f.sub),
        w.functionState.does,
        w.functionState.always,
        w.settings.shedSub,
        w.settings.ownSub,
        w.on,
        w.charger.setUp,
      ];
      /** A picture of the step, after looking that it says nothing Home doesn't do and offers no try. */
      const step = async (name: string, scope = PAGE) => {
        await page.waitForTimeout(250);
        const text = await page.locator(scope).innerText();
        for (const said of never) expect.soft(text, `${name} promises something`).not.toContain(said);
        await expect(page.getByRole('button', { name: w.check.test, exact: true })).toHaveCount(0);
        expect.soft(await inspect(page, scope, phone), name).toEqual([]);
        if (scope === PAGE) {
          expect(text).toContain(w.advice.later);
          await whole(page, `owner-${name}-${screen}`, width);
        } else
          await page
            .locator(scope)
            .screenshot({ path: resolve(SHOTS, `owner-${name}-${screen}.png`), animations: 'disabled' });
      };
      await open(page, ENERGY, 'newowner', { theme, width, lang });
      await expect(page.locator(CARD)).toBeVisible({ timeout: 45_000 });
      await expect(page.locator(CARD)).toContainText(w.advice.later);
      await step('1-card', CARD);
      await page.locator('[data-home-energy-setup-open]').click();

      const setup = page.locator(PAGE);
      const next = setup.getByRole('button', { name: w.next, exact: true });
      const unit = (id: string) => setup.locator(`[data-home-energy-unit="${id}"]`);
      await expect(unit(FAKE_ENERGY_UNITS.charger)).toBeVisible();
      await step('2-found');
      for (const id of [
        FAKE_ENERGY_UNITS.meter,
        FAKE_ENERGY_UNITS.roof,
        FAKE_ENERGY_UNITS.charger,
        FAKE_ENERGY_UNITS.heater,
      ])
        await unit(id)
          .getByRole('button', { name: new RegExp(`^${w.equipment.use}`) })
          .click();
      const charger = unit(FAKE_ENERGY_UNITS.charger);
      const heater = unit(FAKE_ENERGY_UNITS.heater);
      // Nothing is filled in by itself; what Home thinks is one tap.
      await expect(charger.getByLabel(w.settings.maxA)).toHaveValue('');
      const guess = new RegExp(`^${w.equipment.suggestion.split('{')[0]}`);
      for (const of of [unit(FAKE_ENERGY_UNITS.roof), charger, heater])
        while (await of.getByRole('button', { name: guess }).count())
          await of.getByRole('button', { name: guess }).first().click();
      await charger.locator('[data-energy-at$=":carPhases"] label').getByText(w.settings.phase.three).click();
      await heater.getByLabel(w.settings.hoursPerDay).fill('4');
      await heater.getByLabel(w.settings.readyBy).fill('07:00');
      for (const of of [unit(FAKE_ENERGY_UNITS.roof), charger, heater]) {
        await of.getByRole('button', { name: w.save, exact: true }).click();
        await expect(of.getByText(w.saved)).toBeVisible();
      }
      await step('3-equipment');
      await next.click();

      await expect(setup.getByRole('heading', { name: w.steps.limits })).toBeFocused();
      await setup.locator('[data-energy-at="limits:phases"] label').getByText(w.settings.phase.three).click();
      await setup.getByRole('button', { name: '25 A' }).click();
      await setup.getByText(w.limits.contractNone).click();
      await step('4-limits');
      await next.click();

      await expect(setup.getByRole('heading', { name: w.steps.check })).toBeVisible();
      await step('5-check');
      const right = setup.getByRole('button', { name: w.check.right });
      for (let asked = 0; asked < 6; asked += 1) {
        await right.waitFor({ timeout: 2_000 }).catch(() => {});
        if (!(await right.count())) break;
        await right.first().click();
        await page.waitForTimeout(400);
      }
      await expect(setup.getByText(w.check.all)).toBeVisible();
      await next.click();

      for (const name of ['car_sun', 'car_cheap', 'water_sun', 'negative_price'])
        await setup.locator(`[data-home-energy-function="${name}"]`).getByRole('switch').click();
      await step('6-functions');
      await page.locator('[data-home-energy-on]').click();
      // What it was for: the advice, right there.
      await expect(page.locator('[data-energy-glance="preview"]')).toContainText(w.now.would.car.active);
      await expect(page.locator('[data-energy-glance="next"]')).toContainText(w.glance.complete);
      await setup.getByRole('button', { name: w.done, exact: true }).click();
      await step('7-done');
      await page.getByRole('link', { name: w.back }).click();
      await expect(page.locator('[data-home-energy-advice]')).toBeVisible();
      await expect(page.locator(`${CARD} [data-energy-tone="ok"]`)).toHaveCount(0);
      await step('8-card-after', CARD);
    });

    test(`the owner says that they switched it off · ${screen}`, async ({ page }) => {
      const w = homeEnergySetupWords(lang);
      await open(page, ENERGY, 'notstopping stillOn left', { theme, width, lang });
      const stop = page.locator('[data-home-energy-stop="car-charger"]');
      await expect(stop).toBeVisible({ timeout: 45_000 });
      await stop.getByRole('button').click();
      const dialog = page.getByRole('dialog');
      expect.soft(await inspect(page, '[role="dialog"]', phone)).toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `stop-ask-${screen}.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: w.now.switchedOff.button }).click();
      await expect(stop).toContainText(w.now.switchedOff.stillOn.replace('{name} ', ''));
      expect.soft(await inspect(page, CARD, phone)).toEqual([]);
      await page
        .locator(CARD)
        .screenshot({ path: resolve(SHOTS, `stop-still-on-${screen}.png`), animations: 'disabled' });
    });
  }

for (const theme of THEMES)
  for (const [width, lang] of SCREENS) {
    const phone = width < 720;
    const screen = `${phone ? 'phone' : 'desktop'}-${theme}-${lang}`;
    test(`something may still be on: off, and turning it off · ${screen}`, async ({ page }) => {
      const w = homeEnergySetupWords(lang);
      const at = { theme, width, lang };
      await open(page, ENERGY, 'notstopping off', at);
      await expect(page.locator(`${CARD} [data-home-energy-stop]`)).toBeVisible({ timeout: 45_000 });
      expect.soft(await inspect(page, CARD, phone), 'card').toEqual([]);
      await page
        .locator(CARD)
        .screenshot({ path: resolve(SHOTS, `stop-off-card-${screen}.png`), animations: 'disabled' });
      await page.locator('[data-home-energy-setup-open]').click();
      await expect(page.locator('[data-home-energy-problems] [data-home-energy-stop]')).toBeVisible();
      await settle(page);
      expect.soft(await inspect(page, PAGE, phone), 'page').toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `stop-off-page-${screen}.png`), animations: 'disabled' });
      await tell(page, 'notstopping', '[data-home-energy-problems]');
      await page.locator('[data-home-energy-on]').click();
      await page.getByRole('dialog').getByRole('button', { name: w.turnOffNow }).click();
      await expect(page.locator('[data-home-energy-glance] [role="alert"]')).toContainText('Car charger');
      expect.soft(await inspect(page, PAGE, phone), 'busy').toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `stop-busy-${screen}.png`), animations: 'disabled' });
    });
  }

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
