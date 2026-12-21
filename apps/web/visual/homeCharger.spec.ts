/**
 * The car charger's card on a dashboard and the modal it opens, on the made-up Home box: every state of the charger
 * and every kind of home (measured, prices only, the market's prices, nothing at all, not steered by Home), light and
 * dark, English at 1440 and Dutch at 390.
 *
 * There is no baseline: these check what a picture can't promise by itself. Nothing is wider than its card, no word is
 * cut off, every control is a 44px target and text keeps WCAG AA contrast. The pictures go to
 * `tmp/visual/home-charger/`, for reviewers.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeBoxPath, homeChargerWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS, FAKE_HOME_BOX, fakeChargerSetup } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-charger');
const PAGE = `${homeBoxPath(FAKE_HOME_BOX.key)}/dashboards/${FAKE_DASHBOARD_IDS.family}?page=charger`;
const SCREENS = [
  [1440, 'en'],
  [390, 'nl'],
] as const;
type Lang = (typeof SCREENS)[number][1];

/** What the charger is doing (`fakeChargerSetup`), by the name of its picture. */
const CARDS = {
  charging: 'charging',
  battery: 'battery',
  waiting: 'waiting',
  sun: 'sun',
  ready: 'ready',
  full: 'full',
  nocar: 'nocar',
  problem: 'problem',
  away: 'away',
  unknown: 'unknown',
  'charging-prices': 'charging home=prices',
  'charging-bare': 'charging home=none',
  'waiting-market': 'waiting home=market',
  'held-off': 'charging wait=held',
  'not-steered': 'waiting blocked=manager_off',
  'own-program': 'charging blocked=own_program',
} as const;

/** The state each card then says it is in. */
const STAGES: Record<keyof typeof CARDS, string> = {
  charging: 'charging',
  battery: 'charging',
  waiting: 'plan',
  sun: 'sun',
  ready: 'ready',
  full: 'full',
  nocar: 'nocar',
  problem: 'problem',
  away: 'away',
  unknown: 'unknown',
  'charging-prices': 'charging',
  'charging-bare': 'charging',
  'waiting-market': 'plan',
  'held-off': 'charging',
  'not-steered': 'ready',
  'own-program': 'charging',
};

/** The modal's tabs worth a picture, by what the charger is doing. */
const MODALS = [
  ['charging', 'charging', 'charge'],
  ['charging', 'charging', 'plan'],
  ['charging', 'charging', 'history'],
  ['waiting', 'waiting', 'plan'],
  ['waiting', 'waiting', 'charge'],
  ['sun', 'sun', 'plan'],
  ['problem', 'problem', 'charge'],
  ['away', 'away', 'history'],
  ['nocar', 'nocar', 'plan'],
  ['market', 'waiting home=market', 'plan'],
  ['advice', 'waiting blocked=manager_off chargers=2', 'plan'],
] as const;

const BARE = [
  ['bare', 'charging home=none', 'charge'],
  ['bare', 'charging home=none', 'plan'],
  ['bare', 'charging home=none', 'history'],
] as const;

test.describe.configure({ mode: 'parallel', timeout: 60_000 });

/** Tomorrow's prices are published by then. */
const EVENING = new Date('2026-09-23T16:30:00Z');

const card = (page: Page) => page.locator('[data-home-charger]');

async function open(
  page: Page,
  story: string,
  theme: Theme,
  width: number,
  lang: Lang,
  at: Date | null = null,
) {
  await page.addInitScript((told) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-dashboards', 'family');
    localStorage.setItem('whombat:fixture-home-charger', told);
  }, story);
  await openApp(page, { path: `${PAGE}&lang=${lang}`, theme, width });
  if (at) {
    await page.clock.setFixedTime(at);
    await page.reload();
  }
  // The dev server makes the page's files on the first visit.
  await expect(card(page)).toBeVisible({ timeout: 45_000 });
  await settle(page);
}

/** The charger starts doing something else, as its Home box would tell the open page. */
async function tell(page: Page, story: string) {
  await page.evaluate((setup) => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
      app: { tellCharger: (setup: unknown) => void };
    };
    hub.app.tellCharger(setup);
  }, fakeChargerSetup(story));
  await still(page);
}

/** What was asked has come back and is drawn. */
async function still(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[aria-busy="true"]').length))
    .toBe(0);
  await page.waitForTimeout(200);
}

/** What doesn't fit, is too small to press, or is too faint to read, in `scope`. */
async function inspect(page: Page, scope: string) {
  return page.evaluate((scope) => {
    const root = document.querySelector<HTMLElement>(scope);
    if (!root) return ['nothing drawn'];
    const found: string[] = [];
    const name = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const edge = root.getBoundingClientRect();
    const words = (el: Element) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      // The drawing says nothing, and a legend for screen readers is one pixel wide on purpose.
      if (el.closest('svg') || getComputedStyle(el).clipPath !== 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > edge.right + 0.5 || r.left < edge.left - 0.5) found.push(`outside: ${name(el)}`);
      if (words(el) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline')
        found.push(`cut off: ${name(el)} ${el.scrollWidth} > ${el.clientWidth}`);
    }
    for (const el of root.querySelectorAll<HTMLElement>('button, a, [role="slider"], [role="radio"]')) {
      const r = (el.closest('label') ?? el).getBoundingClientRect();
      if (r.height > 0 && r.height < 44) found.push(`small: ${name(el) || el.tagName} ${r.height}`);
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
      'h2, h3, p, a, b, small, span, dt, dd, button, label, li',
    )) {
      if (!words(el) || el.closest(':disabled, [aria-busy="true"]')) continue;
      const colour = getComputedStyle(el).color;
      if (!colour.startsWith('rgb')) continue;
      const fg = lum(rgb(colour));
      const bg = lum(behind(el));
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      if (ratio < 4.5) found.push(`faint: ${name(el)} ${ratio.toFixed(2)}`);
    }
    return [...new Set(found)];
  }, scope);
}

for (const theme of THEMES) {
  for (const [width, lang] of SCREENS) {
    const screen = `${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}`;

    test(`every state of the card · ${screen}`, async ({ page }) => {
      await open(page, 'ready', theme, width, lang);
      for (const [name, story] of Object.entries(CARDS)) {
        await tell(page, story);
        await expect(card(page)).toHaveAttribute('data-home-charger', STAGES[name as keyof typeof CARDS]);
        expect.soft(await inspect(page, '[data-home-charger]'), name).toEqual([]);
        await card(page).screenshot({
          path: resolve(SHOTS, `card-${name}-${screen}.png`),
          animations: 'disabled',
        });
      }
    });

    // A home that measures nothing opens on its own: its months never had sources to begin with.
    for (const [title, first, modals] of [
      ['the modal’s tabs', 'ready', MODALS],
      ['a home that measures nothing', 'charging home=none', BARE],
    ] as const)
      test(`${title} · ${screen}`, async ({ page }) => {
        const w = homeChargerWords(lang);
        await open(page, first, theme, width, lang);
        for (const [name, story, tab] of modals) {
          await tell(page, story);
          await page.locator('[data-home-charger] > button').click();
          const dialog = page.getByRole('dialog');
          const label = tab === 'charge' && story.startsWith('problem') ? w.tab.problem : w.tab[tab];
          await dialog.getByRole('tab', { name: label }).click();
          await still(page);
          expect.soft(await inspect(page, '[role="dialog"]'), `${name} ${tab}`).toEqual([]);
          await page.screenshot({
            path: resolve(SHOTS, `modal-${name}-${tab}-${screen}.png`),
            animations: 'disabled',
          });
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
        }
      });
  }
}

for (const [width, lang, theme] of [
  [1440, 'en', 'light'],
  [1440, 'nl', 'dark'],
  [390, 'nl', 'light'],
  [390, 'en', 'dark'],
] as const) {
  const screen = `${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}`;
  test(`tonight's cheapest hours, once tomorrow's prices are out · ${screen}`, async ({ page }) => {
    const w = homeChargerWords(lang);
    await open(page, 'waiting', theme, width, lang, EVENING);
    await card(page).screenshot({ path: resolve(SHOTS, `card-tonight-${screen}.png`) });
    for (const [name, story] of [
      ['tonight', 'waiting'],
      ['tonight-market', 'waiting home=market'],
      ['tonight-advice', 'ready blocked=no_manager'],
    ] as const) {
      await tell(page, story);
      await page.locator('[data-home-charger] > button').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('tab', { name: w.tab.plan }).click();
      await still(page);
      expect.soft(await inspect(page, '[role="dialog"]'), name).toEqual([]);
      const shot = (part: string) =>
        page.screenshot({
          path: resolve(SHOTS, `modal-${name}${part}-${screen}.png`),
          animations: 'disabled',
        });
      await shot('');
      if (width < 720) {
        await dialog.getByRole('status').last().scrollIntoViewIfNeeded();
        await shot('-end');
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  });
}

test('the card opens by keyboard, and Escape closes the modal and goes back to it', async ({ page }) => {
  await open(page, 'charging', 'light', 1440, 'en');
  const whole = page.locator('[data-home-charger] > button');
  await whole.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(whole).toBeFocused();
});

test('nothing moves for someone who asked for less motion', async ({ page }) => {
  // The harness asks for less motion everywhere, so the stills hold still.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, 'charging', 'light', 1440, 'en');
  await expect(page.locator('[data-home-charger]')).toBeVisible();
  const moving = () =>
    page.evaluate(
      () =>
        document
          .getAnimations()
          .filter((a) => (a.effect as KeyframeEffect | null)?.target?.closest('[data-charger-scene]')).length,
    );
  expect(await moving()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(moving).toBe(0);
});
