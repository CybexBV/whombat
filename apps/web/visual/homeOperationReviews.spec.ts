/**
 * What an automation or scene sends (Home API 2.28) in fixture mode, light and dark, English and Dutch, at 1440×900
 * and at a phone's width. The owner switches an automation on from the Automations tab and first sees every step it
 * sends, with every automation that switches on with it; Switch on names what was seen, and Escape sends nothing. An
 * automation's page shows its approval in a card measured against the automations reference's cards
 * (docs/design-handoff/home-automations, which has no screen of its own for reviews); the editor shows what its draft
 * sends above Save; Automations says what Bring in left with Home Assistant. The switch, the sheet and its buttons
 * work from the keyboard alone, and nothing is wider than the window. Each screen is also written to
 * `tmp/visual/home-operations/` to look at.
 *
 * It needs the fixture world's Home box to answer `rules.operations` for its owner as a Home box at 2.28 does: reviews of
 * its automations, scenes and drafts, and the gaps the last Bring in kept.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { homeOperationWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows, type TextPicks } from './support/largeText';

const MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-automations/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const BASE = `/homebox/${BOX}`;
const SHOTS = resolve(OUT, 'home-operations');
const SHEET = '[data-home-operation-sheet]';
const PHONE = 390;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const wordsOf = (lang: Lang) => homeOperationWords(lang === 'nl' ? 'nl-NL' : 'en');

type Prop =
  | 'width'
  | 'height'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'letter-spacing'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'column-gap';
type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];
const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];

async function read(page: Page, selector: string, props: readonly Prop[]) {
  const found = page.locator(selector).first();
  await found.waitFor({ state: 'attached', timeout: 10_000 });
  return found.evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const out: Record<string, string | number> = {};
    for (const p of props) {
      if (p === 'width') out[p] = r.width;
      else if (p === 'height') out[p] = r.height;
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

async function compare(mock: Page, app: Page, probes: readonly Probe[]) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      const w = want[p];
      const g = got[p];
      if (typeof w === 'number' && typeof g === 'number')
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the reference's ${w}`).toBeLessThanOrEqual(0.5);
      else expect.soft(g, `${label}: ${p}`).toBe(w);
    }
  }
}

async function openMock(page: Page, theme: Theme) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MOCK).href}?screen=automation&rule=sun&theme=${theme}&shot=1`);
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture app as the shared Home box's owner, at `path`. */
async function openOwner(page: Page, path: string, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
  });
  await openApp(page, { path: `${BASE}${path}?lang=${lang}`, theme, width });
}

async function shot(page: Page, name: string, at?: string) {
  if (at) {
    await page
      .locator(at)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 100);
  }
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing under `root` is wider than the window. */
async function fitsWidth(page: Page, root: string, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, root);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

/** Tab until `selector` has the focus, as a keyboard alone would reach it. */
async function tabTo(page: Page, selector: string) {
  for (let i = 0; i < 40; i++) {
    if (await page.locator(selector).evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`the keyboard never reached ${selector}`);
}

/** The first automation that is off, and its switch by the automation's id (it stays that switch once on). */
async function anOffSwitch(page: Page) {
  const first = page.locator('[data-home-rule-switch][aria-checked="false"]').first();
  await first.waitFor();
  const rule = (await first.getAttribute('data-home-rule-switch')) ?? '';
  return { sw: page.locator(`[data-home-rule-switch="${rule}"]`), rule };
}

/** Opens the review of a switch on from the keyboard, and waits until every step was read. */
async function openReview(page: Page) {
  const { sw, rule } = await anOffSwitch(page);
  await tabTo(page, `[data-home-rule-switch="${rule}"]`);
  await page.keyboard.press('Space');
  const sheet = page.locator(`${SHEET}[data-home-operation-sheet="${rule}"]`);
  await sheet.waitFor();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.locator('[data-home-operation-switch]:enabled').waitFor();
  return { sw, rule, sheet };
}

test.skip(!existsSync(MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`switching an automation on shows what it sends first (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      await openOwner(page, '/automations', theme, lang);
      const { sw, sheet } = await openReview(page);
      // Every step in order, what Home would accept, and nothing sent yet.
      expect(await sheet.locator('[data-home-operation-rows] > li').count()).toBeGreaterThan(0);
      await expect(sheet.locator('[data-home-operation-summary]').first()).toBeVisible();
      await expect(sw).toHaveAttribute('aria-checked', 'false');
      // The keyboard stays in the sheet.
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
      await fitsWidth(page, SHEET, 'the review');
      await settle(page);
      await shot(page, `switch-${theme}-${lang}`);

      // Escape sends nothing.
      await page.keyboard.press('Escape');
      await expect(page.locator(SHEET)).toHaveCount(0);
      await expect(sw).toHaveAttribute('aria-checked', 'false');

      // Switch on, from the keyboard, names what was seen and switches it on.
      await openReview(page);
      await tabTo(page, '[data-home-operation-switch]');
      const label = (await page.locator('[data-home-operation-switch]').textContent()) ?? '';
      expect([w.sheet.switchOn, w.sheet.switchOnAll(2), w.sheet.switchOnAll(3)]).toContain(label);
      await page.keyboard.press('Enter');
      await expect(page.locator(SHEET)).toHaveCount(0, { timeout: 10_000 });
      await expect(sw).toHaveAttribute('aria-checked', 'true', { timeout: 10_000 });
    });

    test(`an automation’s page and its editor say what it sends (${theme}, ${lang})`, async ({
      page,
      context,
    }) => {
      await openOwner(page, '/automations', theme, lang);
      // A flow has its own editor. Follow a rule that offers the ordinary step editor.
      const edit = page.locator('[data-home-rule-on="false"] [data-home-rule-edit]').first();
      await expect(edit).toBeVisible();
      const rule = await edit.getAttribute('data-home-rule-edit');
      if (!rule) throw new Error('Missing rule on the edit link');
      const reference = await context.newPage();
      await openMock(reference, theme);
      await openOwner(page, `/automations/${encodeURIComponent(rule)}`, theme, lang);
      const card = page.locator('[data-home-rule-operations]');
      await card.waitFor();
      await card.locator('[data-home-operation-summary]').waitFor();
      await compare(reference, page, [
        ['card', 'section.card', '[data-home-rule-operations]', SURFACE],
        ['card head', '.card .ch', '[data-home-rule-operations] > div:first-child', [...PAD, 'column-gap']],
        [
          'its glyph',
          '.card .ch .ic:not(.warn)',
          '[data-home-rule-operations] > div:first-child > span:first-child',
          [...BOX_SIZE, ...SURFACE, 'color'],
        ],
        ['its title', '.card .ch h3', '[data-home-rule-operations] h3', [...TYPE, 'letter-spacing']],
      ]);
      const open = card.locator('[data-home-rule-operations-open]');
      await open.focus();
      await page.keyboard.press('Enter');
      await expect(open).toHaveAttribute('aria-expanded', 'true');
      await card.locator('[data-home-operation-rows] > li').first().waitFor();
      await shot(page, `rule-${theme}-${lang}`, '[data-home-rule-operations]');

      await openOwner(page, `/automations/${encodeURIComponent(rule)}/edit`, theme, lang);
      const draft = page.locator('[data-home-draft-operations="ready"]');
      await draft.waitFor({ timeout: 15_000 });
      await expect(page.locator('[data-home-rule-save]')).toBeEnabled();
      await shot(page, `editor-${theme}-${lang}`, '[data-home-draft-operations]');
    });

    test(`Automations says what Bring in left with Home Assistant (${theme}, ${lang})`, async ({ page }) => {
      await openOwner(page, '/automations', theme, lang);
      await page.getByRole('button', { name: wordsOf(lang).gaps.title }).click();
      const gaps = page.locator('[data-home-import-gaps]');
      await gaps.waitFor();
      await expect(gaps).not.toHaveAttribute('data-home-import-gaps', 'failed');
      await fitsWidth(page, '[data-home-import-gaps]', 'the gaps');
      await shot(page, `gaps-${theme}-${lang}`, '[data-home-import-gaps]');
    });
  }

  test(`the review at a phone’s width (${theme})`, async ({ page }) => {
    await openOwner(page, '/automations', theme, 'en', PHONE);
    const { sheet } = await openReview(page);
    await fitsWidth(page, SHEET, 'the review on a phone');
    const go = sheet.locator('[data-home-operation-switch]');
    const box = await go.boundingBox();
    // A finger's room.
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await settle(page);
    await shot(page, `switch-phone-${theme}`);
  });
}

/**
 * The switch-on review on a phone at twice the text size: its lead, each step with its number and place, and the
 * sheet's large buttons must grow with the reader's text and stay on the screen.
 */
const SHEET_GROWS = {
  'the lead': `${SHEET} > div:first-child > p`,
  "a step's number": `${SHEET} [data-home-operation-rows] li > span:first-child`,
  'a step': `${SHEET} [data-home-operation-rows] li b`,
  "a step's words under it": `${SHEET} [data-home-operation-rows] li small`,
  Cancel: '[data-home-operation-cancel]',
  'Switch on': '[data-home-operation-switch]',
} satisfies TextPicks;

for (const theme of THEMES) {
  test(`the review grows with the reader’s text size on a phone (${theme})`, async ({ page }) => {
    const where = `review, large text, ${theme}`;
    await openOwner(page, '/automations', theme, 'nl', PHONE);
    await openReview(page);
    const sizes = await expectTextGrows(page, SHEET_GROWS, where);
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(resolve(SHOTS, `large-text-sizes-${theme}.txt`), `${sizes.join('\n')}\n`);
    await fitsWidth(page, SHEET, where);
    await shot(page, `switch-phone-grown-${theme}`);
    const numbers = page.locator(SHEET_GROWS["a step's number"]);
    await expect(numbers.filter({ hasText: /^10$/ })).toBeVisible();
    const splitOrClipped = await numbers.evaluateAll((steps) =>
      steps.flatMap((step) => {
        const digits = document.createRange();
        digits.selectNodeContents(step);
        const box = step.getBoundingClientRect();
        const text = digits.getBoundingClientRect();
        return digits.getClientRects().length === 1 &&
          text.left >= box.left - 0.5 &&
          text.right <= box.right + 0.5
          ? []
          : [step.textContent];
      }),
    );
    expect(splitOrClipped, where).toEqual([]);
    const cancel = page.locator('[data-home-operation-cancel]');
    await cancel.scrollIntoViewIfNeeded();
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-home-operation-switch]')).toBeInViewport({ ratio: 1 });
    await shot(page, `switch-phone-grown-actions-${theme}`);
    await cancel.click();
    await expect(page.locator(SHEET)).toHaveCount(0);
  });
}
