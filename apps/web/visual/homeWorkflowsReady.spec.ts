/**
 * Climate by room (Home API 2.57) and watering by place (2.58), drawn by the harness (`/visual/homeWorkflows.html`, its
 * `ready-` areas, over the apps' own made-up Home box) in light and dark, English and Dutch, at 360 (a small phone) and
 * 1440: the rooms, a changeover under way and one that can't go on, who controls each valve with a conflict, the checks
 * with a walkthrough at a step to watch and one to answer, what stands before real use, the garden with each program's
 * next start, a member's page, setup with a value being chosen, and Home's card.
 *
 * There are no baselines: these check what a picture can't promise by itself (`homeWorkflowsLook.ts`), and that stopping
 * all watering is in view on a phone without scrolling. Every state is also saved to `tmp/visual/home-workflows/`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeWorkflowReadyWords, homeWorkflowsWords } from '@whombat/client/home-box-app';
import { expectClean, inspect } from './homeWorkflowsLook';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-workflows');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [360, 1440] as const;
const AREA = '[data-home-workflows-area]';
const SHEET = '[data-household-sheet]';
const SETUP = '[data-household-card="workflows-setup"]';
const tag = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');

async function open(page: Page, area: string, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 780 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeWorkflows.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page
    .locator(
      area === 'ready-card' ? '[data-household-row^="workflows:"]' : '[data-climate-room], [data-water-zone]',
    )
    .first()
    .waitFor();
  await settle(page, 150);
}

async function look(page: Page, scope: string, name: string, theme: Theme, lang: Lang, width: number) {
  await settle(page, 100);
  expectClean(await inspect(page, scope, width < 720), `${name} at ${width}, ${theme}, ${lang}`);
  await page.screenshot({
    path: resolve(SHOTS, `${name}-${width}-${theme}-${lang}.png`),
    fullPage: true,
    animations: 'disabled',
  });
}

for (const [theme, lang, width] of THEMES.flatMap((t) =>
  LANGS.flatMap((l) => WIDTHS.map((n) => [t, l, n] as const)),
)) {
  const w = homeWorkflowsWords(tag(lang));
  const r = homeWorkflowReadyWords(tag(lang));

  test(`rooms, a changeover and the details fit and read (${theme}, ${lang}, ${width})`, async ({ page }) => {
    await open(page, 'ready-climate', theme, lang, width);
    await expect(page.locator('[data-household-notice="rehearsal"]')).toContainText(r.banner.climate);
    await expect(page.locator('[data-climate-room]')).toHaveCount(3);
    await expect(page.locator('[data-household-notice="live-release"]')).toContainText(r.live.release);
    await look(page, AREA, 'ready-climate', theme, lang, width);

    await page.locator('[data-climate-room="study"] button').click();
    await expect(page.locator(`${SHEET} h2`)).toBeFocused();
    await look(page, SHEET, 'ready-room', theme, lang, width);
    await page.keyboard.press('Escape');

    await page.locator('[data-climate-circuit] button').first().click();
    await page.locator(`${SHEET} input`).nth(1).check();
    await look(page, SHEET, 'ready-choose', theme, lang, width);
    await page.locator(SHEET).getByRole('button', { name: r.circuits.send, exact: true }).click();
    await expect(page.locator('[data-climate-circuit] [aria-current="step"]')).toHaveCount(1);
    await look(page, AREA, 'ready-changing', theme, lang, width);

    // A floor that can't go on, and a valve two really move.
    await open(page, 'ready-held', theme, lang, width);
    await expect(page.locator('[data-climate-circuit]')).toContainText(r.circuits.waits.mode_unknown);
    await page.locator('[data-workflows-details] button').click();
    await expect(page.locator('[data-household-card="climate-owners"]')).toContainText(r.owners.conflict);
    await page.locator('[data-household-card="climate-compare"] [data-household-row]').first().waitFor();
    await look(page, AREA, 'ready-held', theme, lang, width);
  });

  test(`the garden, a member's page and real use fit and read (${theme}, ${lang}, ${width})`, async ({
    page,
  }) => {
    for (const area of ['ready-water', 'ready-member', 'ready-live'] as const) {
      await open(page, area, theme, lang, width);
      const stop = page.getByRole('button', { name: w.control.action.stopAll, exact: true });
      await expect(stop).toBeEnabled();
      await expect(stop).toBeInViewport({ ratio: 1 });
      await look(page, AREA, area, theme, lang, width);
    }
    await expect(page.locator('[data-household-notice="rehearsal"]')).toContainText(r.banner.real.water);
    await open(page, 'ready-card', theme, lang, width);
    await expect(page.locator('[data-household-row="workflows:climate"]')).toContainText(
      r.card.heating(3, { count: '3' }),
    );
    await look(page, AREA, 'ready-card', theme, lang, width);
  });

  test(`a check, step by step, fits and reads (${theme}, ${lang}, ${width})`, async ({ page }) => {
    await open(page, 'ready-climate', theme, lang, width);
    await page.locator('[data-check-item="equipment:living-valve"]').click();
    await page.locator('[data-household-row^="check:valve_moves|equipment:living-valve"] button').click();
    await page.locator('[data-check-step="closed_first"]').waitFor();
    await look(page, SHEET, 'ready-check-watch', theme, lang, width);
    await page.locator('[data-check-step="right_room"]').waitFor({ timeout: 20_000 });
    await look(page, SHEET, 'ready-check-answer', theme, lang, width);
    await page.locator(SHEET).getByRole('button', { name: r.checks.leave, exact: true }).click();
    await expect(page.locator(SHEET)).toHaveCount(0);

    await page.locator('[data-check-item="equipment:heat-pump"]').click();
    await page.locator('[data-household-row^="check:own_protection"] button').click();
    await page.locator(SHEET).getByRole('button', { name: r.checks.yes, exact: true }).click();
    await page.locator('[data-check-step="high_limit_set"]').waitFor();
    await look(page, SHEET, 'ready-check-measure', theme, lang, width);
  });

  test(`setup from what Home found, with a valve being chosen, fits and reads (${theme}, ${lang}, ${width})`, async ({
    page,
  }) => {
    for (const [area, section, item] of [
      ['ready-climate', 'zone', lang === 'nl' ? 'Woonkamer' : 'Living room'],
      ['ready-water', 'zone', lang === 'nl' ? 'Gazon' : 'Lawn'],
    ] as const) {
      await open(page, area, theme, lang, width);
      const card = page.locator(SETUP);
      await card.getByRole('button', { name: w.show, exact: true }).click();
      await card.getByRole('button', { name: r.setup.found, exact: true }).click();
      const edit = card
        .locator(`[data-workflows-section="${section}"]`)
        .getByRole('button', { name: fillWords(w.setup.editOf, { item }), exact: true });
      await expect(edit).toBeEnabled();
      await look(page, SETUP, `${area}-draft`, theme, lang, width);
      await edit.click();
      await page.locator(`${SHEET} [data-pick] button`).first().click();
      await page.locator(`${SHEET} [data-pick] label`).first().waitFor();
      await page.locator(`${SHEET} [data-fine] > summary`).first().click();
      await look(page, SHEET, `${area}-pick`, theme, lang, width);
    }
  });
}
