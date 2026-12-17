/**
 * A group's commands on the Automations tab (Home API 2.29) in fixture mode, light and dark, English and Dutch, at
 * 1440×900 and at a phone's width: the living room's lights opened in the groups card, switched on through a preview
 * that lists each member and what it reads now, run once and read back member by member; the garden's lights made into
 * two ordinary steps and taken to a new automation, which says where they came from. On a phone nothing is wider than
 * the window and every control is a 44px target. Previewing, leaving a preview with Escape (the keyboard goes back to
 * Preview) and running also work from the keyboard alone. The design references have no screen for a group's
 * commands; they use the groups card's own rows, previews and buttons, which `homeGroups.spec.ts` measures. Each screen
 * is also written to `tmp/visual/home-group-actions/` to look at.
 *
 * It needs the fixture world's Home box to answer `groups.actions` for the shared Home box's owner on its own Link, from
 * the contract's example home (`GROUP_ACTION_EXAMPLES` in `@whombat/home-api`): the living room's three lights
 * switched on (all three confirmed by the fixture home), the garden's two lights as steps, at the revision the groups
 * card read and with a preview that holds for two minutes.
 */
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { homeGroupActionsWords, homeGroupsWords } from '@whombat/client/home-box-app';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const AUTOMATIONS = `/homebox/${BOX}/automations`;
const SHOTS = resolve(OUT, 'home-group-actions');
const CARD = '[data-home-groups]';
const PHONE = 390;

/** The example home's own groups. */
const REF = { livingLights: 'hg_livinglightsaaaa', gardenLights: 'hg_gardenlightsaaaa' } as const;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const tagOf = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');

/** The fixture app's Automations tab as the shared Home box's owner, showing the owner's own groups. */
async function openGroups(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  await openApp(page, { path: `${AUTOMATIONS}?lang=${lang}`, theme, width });
  const card = page.locator(CARD);
  await card.waitFor({ timeout: 15_000 });
  await page.locator(`${CARD} [data-home-groups-list] [data-home-group]`).first().waitFor();
  const local = homeGroupsWords(tagOf(lang)).show.local;
  await page.locator(`${CARD} label`, { has: page.getByRole('radio', { name: local }) }).click();
  await expect(page.locator(`${CARD} [data-home-groups-list="local"]`)).toBeVisible();
  await settle(page, 100);
}

/** A group opened in place, with its commands. */
async function open(page: Page, group: string) {
  const head = page.locator(`[data-home-group-open="${group}"]`);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  const actions = page.locator(`[data-home-group-actions="${group}"]`);
  await expect(actions).toBeVisible();
  return actions;
}

async function shot(page: Page, name: string, at: string) {
  await page
    .locator(at)
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await settle(page, 100);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing in the card is wider than the window. */
async function fitsWidth(page: Page, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, CARD);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

/** Every button, link, field and choice in a group's commands is at least 44px tall: a phone's touch target. */
async function targets(page: Page, root: string, where: string) {
  const small = await page.evaluate((root) => {
    const pick = (el: Element) =>
      (el.tagName === 'INPUT' && el.closest('label') ? el.closest('label') : el) as Element;
    return [...document.querySelectorAll(`${root} button, ${root} a, ${root} input, ${root} select`)]
      .map(pick)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height < 43.5;
      })
      .map(
        (el) =>
          `${el.tagName.toLowerCase()} “${(el.textContent ?? '').trim().slice(0, 30)}” ${el.getBoundingClientRect().height}`,
      )
      .slice(0, 6);
  }, root);
  expect(small, `targets under 44px (${where})`).toEqual([]);
}

const command = (page: Page) => page.locator(`${CARD} [data-home-group-command]`);

/** The living room's lights switched on: previewed member by member, run once, each member's outcome. */
async function switchOn(page: Page, actions: Locator, name: (n: string) => Promise<void>) {
  await name('chooser');
  await actions.locator('[data-home-group-action-preview]').click();
  await expect(command(page)).toHaveAttribute('data-home-group-command', 'preview');
  await expect(command(page).locator('h4')).toBeFocused();
  await expect(page.locator('[data-home-group-action-write]')).toHaveCount(3);
  await expect(page.locator('[data-home-group-action-holds]')).toBeVisible();
  await name('preview');
  await page.locator('[data-home-group-action-run]').click();
  await expect(command(page)).toHaveAttribute('data-home-group-command', 'ran');
  await expect(page.locator('[data-home-group-action-outcome]')).toHaveCount(3);
  // The shared box has a KNX reading lamp. Its power switch reports back, unlike the group-only example.
  await expect(page.locator('[data-home-group-action-outcome="living-reading-lamp.on"]')).toHaveAttribute(
    'data-result',
    'confirmed',
  );
  await expect(page.locator('[data-home-group-action-outcome][data-result="confirmed"]')).toHaveCount(3);
  await name('ran');
  await page.locator('[data-home-group-action-done]').click();
  await expect(command(page)).toHaveCount(0);
  await expect(actions.locator('[data-home-group-action-preview]')).toBeFocused();
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`a group's commands (${theme}, ${lang})`, async ({ page }) => {
      const w = homeGroupActionsWords(tagOf(lang));
      await openGroups(page, theme, lang);
      const living = await open(page, REF.livingLights);
      await expect(living.getByRole('heading', { name: w.control.title })).toBeVisible();
      await switchOn(page, living, (n) =>
        shot(page, `actions-${n}-${theme}-${lang}`, `[data-home-group="${REF.livingLights}"]`),
      );

      // The garden's lights as steps for a new automation, which opens with them.
      const garden = await open(page, REF.gardenLights);
      await garden.locator('[data-home-group-action-steps]').click();
      await expect(page.locator('[data-home-group-steps="expansion"]')).toBeVisible();
      await expect(page.locator('[data-home-group-step]')).toHaveCount(2);
      await shot(page, `actions-steps-${theme}-${lang}`, '[data-home-group-steps]');
      await page.locator('[data-home-group-steps-start]').click();
      await expect(page).toHaveURL(new RegExp(`${AUTOMATIONS}/new`));
      await expect(page.locator(`[data-home-rule-from-group="${REF.gardenLights}"]`)).toBeVisible();
      await shot(page, `actions-editor-${theme}-${lang}`, '[data-home-rule-from-group]');
    });

    test(`a group's commands at a phone's width (${theme}, ${lang})`, async ({ page }) => {
      await openGroups(page, theme, lang, PHONE);
      const living = await open(page, REF.livingLights);
      const root = `[data-home-group-actions="${REF.livingLights}"]`;
      await fitsWidth(page, 'the chooser');
      await targets(page, root, 'the chooser');
      await shot(page, `actions-phone-${theme}-${lang}`, root);
      await living.locator('[data-home-group-action-preview]').click();
      await expect(command(page)).toHaveAttribute('data-home-group-command', 'preview');
      await fitsWidth(page, 'a preview');
      await targets(page, root, 'a preview');
      await shot(page, `actions-phone-preview-${theme}-${lang}`, '[data-home-group-command]');
      await page.locator('[data-home-group-action-run]').click();
      await expect(command(page)).toHaveAttribute('data-home-group-command', 'ran');
      await fitsWidth(page, 'how it went');
      await targets(page, root, 'how it went');
      await shot(page, `actions-phone-ran-${theme}-${lang}`, '[data-home-group-command]');
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

for (const view of KEYBOARD) {
  test(`a group's commands from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({
    page,
  }) => {
    await openGroups(page, view.theme, view.lang, view.width);
    const focused = (el: Locator) => el.evaluate((node) => node === document.activeElement);
    // Enter opens the group; Tab reaches Preview, with a visible ring.
    const head = page.locator(`[data-home-group-open="${REF.livingLights}"]`);
    await head.focus();
    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    const living = page.locator(`[data-home-group-actions="${REF.livingLights}"]`);
    await expect(living).toBeVisible();
    const preview = living.locator('[data-home-group-action-preview]');
    for (let i = 0; i < 40 && !(await focused(preview)); i++) await page.keyboard.press('Tab');
    await expect(preview).toBeFocused();
    const ring = await preview.evaluate((node) => {
      const cs = getComputedStyle(node);
      return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(2);

    // Enter previews and the heading takes the keyboard; Escape leaves and gives it back to Preview.
    await page.keyboard.press('Enter');
    await expect(command(page)).toHaveAttribute('data-home-group-command', 'preview');
    await expect(command(page).locator('h4')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(command(page)).toHaveCount(0);
    await expect(preview).toBeFocused();

    // Again, then Tab to Run and Enter sends it once.
    await page.keyboard.press('Enter');
    await expect(command(page).locator('h4')).toBeFocused();
    const run = page.locator('[data-home-group-action-run]');
    for (let i = 0; i < 12 && !(await focused(run)); i++) await page.keyboard.press('Tab');
    await expect(run).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(command(page)).toHaveAttribute('data-home-group-command', 'ran');
    await shot(
      page,
      `actions-keys-ran-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-group-command]',
    );
  });
}
