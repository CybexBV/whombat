/**
 * Counters, numbers without a unit and what Bring in did, on the Automations tab's helper cards (Home API 2.29), drawn
 * by the harness (`/visual/homeHelpers.html`: Willow Row, an invented home, over a stand-in Home box) in light and dark,
 * English and Dutch, at 390 (a phone) and 1440 (a desktop): an owner's and an admin's tab, a counter counted and set, a
 * new counter's form, “No unit”, the Bring in card filtered, paged and opened with Change, the session away, a Home box
 * at 2.28 and a home Bring in never ran on.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, and the new parts are drawn as the cards around them already are (the Bring in card's head, title and surface
 * as the helpers card's; a counter's buttons and field as Edit and a number's field). Every state is also saved to
 * `tmp/visual/home-helpers/` to look at.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { homeWorkshopHelpersWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows, type TextPicks } from './support/largeText';

const SHOTS = resolve(OUT, 'home-helpers');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'helpers' | 'admin' | 'offline' | 'older' | 'empty';
const PANEL = '[data-home-workshop-helpers]';
const HELPERS = '[data-home-helpers]';
const IMPORTED = '[data-home-imported-helpers]';

const wordsOf = (lang: Lang) => homeWorkshopHelpersWords(lang === 'nl' ? 'nl-NL' : 'en');

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeHelpers.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator(`${HELPERS} [data-home-helper]`).first().waitFor();
  if (area !== 'older') await page.locator(`${IMPORTED} [data-home-imported-summary]`).waitFor();
  await settle(page);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

interface Findings {
  wide: string[];
  spilled: string[];
  small: string[];
  faint: string[];
}

/**
 * What doesn't fit inside `scope`: parts past the screen's right edge, controls whose words spill out, controls
 * smaller than a 44px target (`phone`), and text under WCAG AA contrast against what is drawn behind it.
 */
async function inspect(page: Page, scope: string, phone: boolean): Promise<Findings> {
  return page.evaluate(
    ({ scope, phone }) => {
      const roots = [...document.querySelectorAll<HTMLElement>(scope)];
      // An icon button has no words of its own: its label names it.
      const name = (el: Element) =>
        `${el.tagName.toLowerCase()} “${((el.textContent ?? '').trim() || (el.getAttribute('aria-label') ?? '')).replace(/\s+/g, ' ').slice(0, 48)}”`;
      const hidden = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.width <= 1 || r.height <= 1 || getComputedStyle(el).visibility === 'hidden';
      };
      const all = roots.flatMap((r) => [r, ...r.querySelectorAll<HTMLElement>('*')]);
      const wide = all
        .filter((el) => !el.closest('svg') && !hidden(el))
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5)
        .map(name);
      const controls = all.filter(
        (el) =>
          el.matches('button, a[href], select, input, textarea, [role="switch"], [role="radio"]') &&
          !hidden(el),
      );
      const spilled = controls
        .filter((el) => !el.matches('input, textarea, select'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map(name);
      // A control inside its label is the label's size: a tap anywhere on it works the control.
      const target = (el: Element) => (el.closest('label') ?? el).getBoundingClientRect();
      // Home's on/off switch is drawn 48×30 on a phone in every room and device row; a helper's switch is that one.
      const small = phone
        ? controls
            .filter((el) => !el.matches('[data-home-helper-switch]'))
            .filter((el) => {
              const r = target(el);
              return r.height < 43.5 || r.width < 43.5;
            })
            .map((el) => {
              const r = target(el);
              return `${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`;
            })
        : [];

      // Colours as the page paints them: each through a 1px canvas, so any CSS colour (color-mix too) compares.
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      const paint = (layers: string[]) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const c of layers) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return [r, g, b].map((v) => (v ?? 0) / 255);
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const backdrop = (el: Element) => {
        const chain: string[] = [];
        for (let at: Element | null = el; at; at = at.parentElement) {
          const bg = getComputedStyle(at).backgroundColor;
          if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') chain.unshift(bg);
        }
        return ['#ffffff', ...chain];
      };
      const texts = new Set<HTMLElement>();
      for (const root of roots) {
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || !(n.textContent ?? '').trim()) continue;
          if (el.closest('option, :disabled, [aria-disabled="true"]')) continue;
          if (hidden(el)) continue;
          texts.add(el);
        }
      }
      const faint: string[] = [];
      for (const el of texts) {
        const cs = getComputedStyle(el);
        const back = backdrop(el);
        const bg = paint(back);
        const fg = paint([...back, cs.color]);
        const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
        const ratio = (hi + 0.05) / (lo + 0.05);
        const size = Number.parseFloat(cs.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) faint.push(`${name(el)} ${ratio.toFixed(2)}:1`);
      }
      return { wide, spilled, small, faint };
    },
    { scope, phone },
  );
}

function expectClean(found: Findings, where: string) {
  expect.soft(found.wide, `${where}: nothing wider than the screen`).toEqual([]);
  expect.soft(found.spilled, `${where}: every control holds its words`).toEqual([]);
  expect.soft(found.small, `${where}: every control a 44px target`).toEqual([]);
  expect.soft(found.faint, `${where}: text at WCAG AA contrast`).toEqual([]);
}

type Prop =
  | 'height'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left';
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];

async function styleOf(found: Locator, props: readonly Prop[]) {
  return found.first().evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props)
      out[p] = p === 'height' ? String(el.getBoundingClientRect().height) : cs.getPropertyValue(p);
    return out;
  }, props);
}

/** The new parts drawn as the parts beside them already are: the same computed styles, side by side. */
async function expectDrawnAs(page: Page, where: string) {
  const pairs: [string, Locator, Locator, readonly Prop[]][] = [
    ['Bring in card', page.locator(IMPORTED), page.locator(HELPERS), [...SURFACE, ...PAD]],
    ['Bring in title', page.locator(`${IMPORTED} h3`), page.locator(`${HELPERS} h3`), TYPE],
    ['Bring in intro', page.locator(`${IMPORTED} h3 + small`), page.locator(`${HELPERS} h3 + small`), TYPE],
    [
      'Bring in row name',
      page.locator(`${IMPORTED} [data-home-imported-helper] b`),
      page.locator(`${HELPERS} [data-home-helper] b`),
      TYPE,
    ],
    [
      'a counter’s buttons',
      page.locator('[data-home-helper-count="increment"]'),
      page.locator('[data-home-helper="pump-level"] button[type="submit"]'),
      ['height', ...SURFACE],
    ],
    [
      'a counter’s field',
      page.locator('[data-home-helper-count-to]'),
      page.locator('[data-home-helper="pump-level"] input'),
      ['height', ...SURFACE, 'font-size'],
    ],
  ];
  for (const [label, mine, theirs, props] of pairs) {
    const [got, want] = [await styleOf(mine, props), await styleOf(theirs, props)];
    expect.soft(got, `${where}: ${label} drawn as the card beside it`).toEqual(want);
  }
}

const helper = (page: Page, id: string) => page.locator(`${HELPERS} [data-home-helper="${id}"]`);
const importedRows = (page: Page) => page.locator(`${IMPORTED} [data-home-imported-helper]`);

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`helpers on a 2.29 Home box fit, read and match the tab (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `owner at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'helpers', theme, lang, width);
        // Counters and a number without a unit, listed with the home's other helpers.
        await expect(helper(page, 'guests-tonight').locator('[data-home-helper-counter]')).toHaveCount(1);
        await expect(
          helper(page, 'doorbell-rings').locator('[data-home-helper-count="decrement"]'),
        ).toBeDisabled();
        await expect(helper(page, 'night-mode').locator('[data-home-helper-from-bring-in]')).toHaveCount(1);
        await expect(helper(page, 'guests-tonight').locator('[data-home-helper-from-bring-in]')).toHaveCount(
          0,
        );
        // Bring in: five of eight need a person, those first; six to a page.
        await expect(page.locator(`${IMPORTED} [data-home-imported-attention]`)).toHaveAttribute(
          'data-home-imported-attention',
          '5',
        );
        await expect(importedRows(page)).toHaveCount(6);
        await expect(importedRows(page).first()).toHaveAttribute('data-attention', 'yes');
        await expect(page.locator(`${IMPORTED} [data-home-imported-blocked]`)).toHaveCount(2);
        await expect(page.locator('[data-home-imported-change="night-mode"]')).toHaveCount(1);
        // Screen readers: each counter button says which helper it counts.
        await expect(
          page.getByRole('button', { name: `${w.act.up} Guests tonight`, exact: true }),
        ).toBeEnabled();
        await expect(page.getByRole('region', { name: w.imported.title })).toHaveCount(1);
        expectClean(await inspect(page, PANEL, width < 720), where);
        await expectDrawnAs(page, where);
        await shot(page, `helpers-${width}-${theme}-${lang}`);

        // Count up, then a count past the top is refused beside the field and sent nowhere.
        await page
          .locator('[data-home-helper-counter="guests-tonight"] [data-home-helper-count="increment"]')
          .click();
        await expect(helper(page, 'guests-tonight').locator('[data-home-helper-reading]')).toHaveText('4');
        await page.locator('[data-home-helper-count-to="guests-tonight"]').fill('13');
        await page.locator('[data-home-helper-counter="guests-tonight"] button[type="submit"]').click();
        await expect(helper(page, 'guests-tonight').getByRole('alert')).toContainText('12');
        await settle(page, 100);
        expectClean(await inspect(page, HELPERS, width < 720), `${where}, a count refused`);
        await shot(page, `counted-${width}-${theme}-${lang}`);

        // Only those needing a person, then all again and the next page.
        const only = page.locator('[data-home-imported-attention-only]');
        await only.click();
        await expect(only).toHaveAttribute('aria-pressed', 'true');
        await expect(importedRows(page)).toHaveCount(5);
        await expect(page.locator(`${IMPORTED} [data-home-imported-more]`)).toHaveCount(0);
        await only.click();
        await expect(importedRows(page)).toHaveCount(6);
        await page.locator(`${IMPORTED} [data-home-imported-more]`).click();
        await expect(importedRows(page)).toHaveCount(8);
        await settle(page, 100);
        expectClean(await inspect(page, IMPORTED, width < 720), `${where}, all of Bring in`);
        await shot(page, `imported-${width}-${theme}-${lang}`);

        // Change opens the home's helper in its form.
        await page.locator('[data-home-imported-change="night-mode"]').click();
        await expect(page.locator('[data-home-helper-form="night-mode"]')).toBeVisible();
      }
    });

    test(`a new counter and a number without a unit, in their forms (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `form at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'helpers', theme, lang, width);
        await page.locator('[data-home-helper-new]').click();
        const form = page.locator('[data-home-helper-form="new"]');
        await form.locator('[data-home-helper-kind="counter"]').check({ force: true });
        await form
          .getByLabel(w.form.name, { exact: true })
          .fill(lang === 'nl' ? 'Bezoekers vandaag' : 'Visitors today');
        for (const field of ['min', 'max', 'step', 'initial', 'restore'])
          await expect(form.locator(`[data-home-helper-field="${field}"]`)).toHaveCount(1);
        await form.locator('[data-home-helper-field="step"]').fill('0,5');
        await form.getByRole('button', { name: w.form.save }).click();
        await expect(form.locator('[data-home-helper-problem="whole"]')).toBeVisible();
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-helper-form]', width < 720), `${where}, a counter`);
        await form.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await shot(page, `form-counter-${width}-${theme}-${lang}`);

        await form.locator('[data-home-helper-kind="number"]').check({ force: true });
        const unit = form.locator('[data-home-helper-field="unit"]');
        await expect(unit.locator('option', { hasText: w.form.noUnit })).toHaveCount(1);
        await unit.selectOption({ label: w.form.noUnit });
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-helper-form]', width < 720), `${where}, a number`);
        await shot(page, `form-number-${width}-${theme}-${lang}`);
      }
    });
  }
}

/**
 * A new number's form at twice the text size: Home's shared form pieces (a legend, the kinds to pick, a field's label,
 * a typed value, a list to choose from and Save) and a helper's row must grow with the reader's text and stay on a
 * phone.
 */
const FORM = '[data-home-helper-form="new"]';
const FORM_GROWS: TextPicks = {
  "the form's title": `${FORM} h4`,
  'what kind': `${FORM} fieldset legend`,
  "a kind's name": `${FORM} label:has(> [data-home-helper-kind]) > span`,
  "a kind's line": `${FORM} label:has(> [data-home-helper-kind]) > small`,
  "a field's label": `${FORM} label[for$="-min"]`,
  'a value typed': `${FORM} [data-home-helper-field="min"]`,
  'a unit to choose': `${FORM} [data-home-helper-field="unit"]`,
  Save: `${FORM} button[type="submit"]`,
  "a helper's reading": `${HELPERS} [data-home-helper-reading]`,
};

test("a new number's form grows with the reader's text size and still fits a phone", async ({ page }) => {
  for (const theme of THEMES) {
    for (const lang of LANGS) {
      const where = `form, large text, ${theme}, ${lang}`;
      await openHarness(page, 'helpers', theme, lang, 390);
      await page.locator('[data-home-helper-new]').click();
      const form = page.locator(FORM);
      await form.locator('[data-home-helper-kind="number"]').check({ force: true });
      await expect(form.locator('[data-home-helper-field="unit"]')).toHaveCount(1);
      await settle(page, 100);
      const sizes = await expectTextGrows(page, FORM_GROWS, where);
      writeFileSync(resolve(SHOTS, `large-text-sizes-${theme}-${lang}.txt`), `${sizes.join('\n')}\n`);
      expectClean(await inspect(page, FORM, true), where);
      expectClean(await inspect(page, `${HELPERS} [data-home-helper]`, true), where);
      await form.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      const outcomes = page.locator('[data-home-imported-outcome]');
      expect(await outcomes.count()).toBeGreaterThan(0);
      for (const outcome of await outcomes.all()) {
        expect(
          await outcome.evaluate((el) => {
            if (!el.parentElement) return false;
            const row = el.parentElement.getBoundingClientRect();
            const chip = el.getBoundingClientRect();
            return (
              chip.left >= row.left - 1 && chip.right <= row.right + 1 && el.scrollWidth <= el.clientWidth + 1
            );
          }),
          where,
        ).toBe(true);
      }
      await shot(page, `form-grown-${theme}-${lang}`);
    }
  }
});

test('an admin manages helpers and sees Bring in as the owner does', async ({ page }) => {
  for (const width of WIDTHS) {
    await openHarness(page, 'admin', 'light', 'en', width);
    await expect(page.locator('[data-home-helper-counter="guests-tonight"] button:enabled')).not.toHaveCount(
      0,
    );
    await expect(page.locator('[data-home-imported-change="night-mode"]')).toBeEnabled();
    await expect(page.locator('[data-home-helper-new]')).toBeEnabled();
    expectClean(await inspect(page, PANEL, width < 720), `admin at ${width}`);
    await shot(page, `admin-${width}`);
  }
});

for (const theme of THEMES) {
  test(`while the session is away nothing can be sent or read again (${theme})`, async ({ page }) => {
    const w = wordsOf('en');
    for (const width of WIDTHS) {
      await openHarness(page, 'offline', theme, 'en', width);
      await expect(page.locator('[data-home-helpers-offline]')).toContainText(w.offline);
      await expect(page.locator(`${PANEL} [data-home-helper-count]:enabled`)).toHaveCount(0);
      await expect(page.locator('[data-home-helper-new]')).toBeDisabled();
      await expect(page.locator('[data-home-imported-change]:enabled')).toHaveCount(0);
      await expect(page.locator('[data-home-imported-attention-only]')).toBeDisabled();
      await expect(page.locator('[data-home-imported-more]')).toBeDisabled();
      // What Home said last stays.
      await expect(importedRows(page)).toHaveCount(6);
      expectClean(await inspect(page, PANEL, width < 720), `offline at ${width}, ${theme}`);
      await shot(page, `offline-${width}-${theme}`);
    }
  });
}

test('a Home box at 2.28 shows the workshop as it was, and an untouched home says Bring in never ran', async ({
  page,
}) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'older', 'dark', 'en', width);
    await expect(page.locator(IMPORTED)).toHaveCount(0);
    await expect(page.locator('[data-home-helper-counter]')).toHaveCount(0);
    await expect(helper(page, 'night-mode')).toHaveCount(1);
    await page.locator('[data-home-helper-new]').click();
    await expect(page.locator('[data-home-helper-kind="counter"]')).toHaveCount(0);
    await shot(page, `older-${width}`);

    await openHarness(page, 'empty', 'light', 'en', width);
    await expect(page.locator(`${IMPORTED} [data-home-imported-empty]`)).toHaveText(w.imported.empty);
    expectClean(await inspect(page, IMPORTED, width < 720), `empty at ${width}`);
    await shot(page, `empty-${width}`);
  }
});
