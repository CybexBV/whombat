/**
 * An automation's lighting check and Bring in's lights on movement (Home API 2.32), drawn by the harness
 * (`/visual/homeLightingRepair.html`: Birch Lane, an invented home, over a stand-in Home box) in light and dark,
 * English and Dutch, at 390 (a phone), 1440 (a desktop) and 320 (the page at 400 % zoom): an owner checks the hall
 * light, picks the stairs sensor with the keyboard, reads the repair's review and saves it; a comparison; Bring in's
 * rows open their automation; an automation that isn't a routine, the session away, a member, a Home box at 2.31 and a
 * home Bring in never read a light in.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, the keyboard reaches every step and the repair's review starts at its heading. Every state is also saved to
 * `tmp/visual/home-lighting-repair/` to look at.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeLightingWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows, type TextPicks } from './support/largeText';

const SHOTS = resolve(OUT, 'home-lighting-repair');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'routine' | 'admin' | 'notLighting' | 'offline' | 'member' | 'older' | 'empty';
const CARD = '[data-home-lighting]';
const IMPORTS = '[data-home-lighting-imports]';
const HALL = 'hr_birchhallnightaa';
const OLD = 'hall-motion.presence';
const NEW = 'stairs-motion.presence';

const wordsOf = (lang: Lang) => homeLightingWords(lang === 'nl' ? 'nl-NL' : 'en');

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeLightingRepair.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator(`[data-home-lighting-area="${area}"]`).waitFor();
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
        (el) => el.matches('button, a[href], select, input, textarea, [role="radio"]') && !hidden(el),
      );
      const spilled = controls
        .filter((el) => !el.matches('input, textarea, select'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map(name);
      // A control inside its label is the label's size: a tap anywhere on it works the control.
      const target = (el: Element) => (el.closest('label') ?? el).getBoundingClientRect();
      const small = phone
        ? controls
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

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`an owner repairs the hall light with the keyboard and saves it (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `routine at ${width}, ${theme}, ${lang}`;
        const phone = width < 720;
        await openHarness(page, 'routine', theme, lang, width);
        const card = page.locator(CARD);
        await expect(card).toHaveAttribute('data-home-lighting', 'routine');
        await expect(card.locator('[data-home-lighting-fact]')).not.toHaveCount(0);
        await expect(card.locator('[data-home-lighting-problem="stale"]')).toHaveCount(1);
        // The lamp's floor waits for its driver: it says so, with nothing to pick.
        const later = card.locator('[data-home-lighting-problem="option"][data-home-lighting-route="D1"]');
        await expect(later).toHaveCount(1);
        await expect(later.locator('input')).toHaveCount(0);
        // Nothing is picked for the person, so there is nothing to check yet.
        const keep = card.getByRole('radio', { name: w.fix.keep });
        await expect(keep).toBeChecked();
        await expect(card.locator('[data-home-lighting-check]')).toBeDisabled();
        await expect(page.getByRole('region', { name: w.card.title })).toHaveCount(1);
        expectClean(await inspect(page, CARD, phone), where);
        await shot(page, `routine-${width}-${theme}-${lang}`);

        // The keyboard picks the stairs sensor and checks the repair.
        await keep.focus();
        await page.keyboard.press('ArrowDown');
        await expect(card.locator(`[data-home-lighting-candidate="${NEW}"] input`)).toBeChecked();
        await page.keyboard.press('Tab');
        await expect(card.locator('[data-home-lighting-check]')).toBeFocused();
        await page.keyboard.press('Enter');

        // The repair starts at its heading, says what it replaces and that the automation stays on.
        await expect(card).toHaveAttribute('data-home-lighting', 'draft');
        const repair = card.locator('[data-home-lighting-repair]');
        await expect(repair.getByRole('heading', { name: w.repair.title })).toBeFocused();
        await expect(repair.locator(`[data-home-lighting-replaced="${OLD}>${NEW}"]`)).toHaveCount(1);
        await expect(repair.locator('[data-home-lighting-switch="on"]')).toHaveCount(1);
        const save = repair.locator('[data-home-lighting-save]');
        await expect(save).toBeEnabled();
        await expect(repair.locator('[data-home-operation-rows]')).toContainText('Hall lamp');
        await settle(page, 100);
        expectClean(await inspect(page, CARD, phone), `${where}, the repair`);
        await shot(page, `repair-${width}-${theme}-${lang}`);

        await save.focus();
        await page.keyboard.press('Enter');
        await expect(card.locator('[data-home-lighting-saved="on"]')).toBeVisible();
        await expect(card.locator('[data-home-lighting-ok]')).toBeVisible();
        await settle(page, 100);
        expectClean(await inspect(page, CARD, phone), `${where}, saved`);
        await shot(page, `saved-${width}-${theme}-${lang}`);
      }
    });

    test(`another routine compared, and Bring in's lights opened (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `compare at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'routine', theme, lang, width);
        await page.locator('[data-home-lighting-other]').selectOption('hr_birchporchlighta');
        await page.locator('[data-home-lighting-compare-go]').click();
        await expect(page.locator('[data-home-lighting-compare="differs"]')).toHaveCount(1);
        await expect(page.locator('[data-home-lighting-compare-result]')).toBeVisible();
        await page.locator('[data-home-lighting-other]').selectOption('hr_birchshedbuttona');
        await page.locator('[data-home-lighting-compare-go]').click();
        await expect(page.locator('[data-home-lighting-compare="not_lighting"]')).toHaveCount(1);
        await settle(page, 100);
        expectClean(await inspect(page, CARD, width < 720), where);

        const imports = page.locator(IMPORTS);
        await expect(imports).toHaveAttribute('data-home-lighting-imports', 'ready');
        await expect(imports.locator('[data-home-lighting-import]')).toHaveCount(3);
        await expect(imports.locator('[data-home-lighting-count]')).toHaveCount(3);
        await expect(imports.locator('[data-home-lighting-import="stays"]')).toContainText(
          w.imports.outcome.stays,
        );
        expectClean(await inspect(page, IMPORTS, width < 720), `Bring in at ${width}, ${theme}, ${lang}`);
        await shot(page, `imports-${width}-${theme}-${lang}`);
        await imports.locator(`[data-home-lighting-import-open="${HALL}"]`).click();
        await expect(page.locator(`[data-home-lighting-opened="${HALL}"]`)).toHaveCount(1);
      }
    });
  }
}

test('the page at 400 % zoom (320 wide) keeps every part on the screen', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'routine', theme, 'nl', 320);
    await expect(page.locator(CARD)).toHaveAttribute('data-home-lighting', 'routine');
    expectClean(await inspect(page, `${CARD}, ${IMPORTS}`, true), `320, ${theme}`);
    await shot(page, `zoom-${theme}`);
  }
});

/**
 * The lighting check at twice the text size: Home's shared card head, its facts and problems, the choice of a sensor,
 * the routine to compare with and the buttons must grow with the reader's text and stay on a phone.
 */
const ROUTINE_GROWS: TextPicks = {
  "the card's title": `${CARD} h3`,
  'the line under it': `${CARD} h3 + small`,
  "a fact's name": `${CARD} [data-home-lighting-fact] dt`,
  'a fact': `${CARD} [data-home-lighting-fact] dd`,
  "a problem's place": `${CARD} [data-home-lighting-problem] small`,
  "a problem's title": `${CARD} [data-home-lighting-problem] b`,
  "a problem's reason": `${CARD} [data-home-lighting-problem] > p`,
  'what to choose': `${CARD} [data-home-lighting-choose] legend`,
  'a sensor to choose': `${CARD} [data-home-lighting-choose] label > span`,
  Check: '[data-home-lighting-check]',
  'what to compare with': 'label:has(> [data-home-lighting-other]) > span',
  'the routine to compare': '[data-home-lighting-other]',
  Compare: '[data-home-lighting-compare-go]',
};

test("the lighting check grows with the reader's text size and still fits a phone", async ({ page }) => {
  for (const theme of THEMES) {
    for (const lang of LANGS) {
      const where = `routine, large text, ${theme}, ${lang}`;
      await openHarness(page, 'routine', theme, lang, 390);
      await expect(page.locator(CARD)).toHaveAttribute('data-home-lighting', 'routine');
      const sizes = await expectTextGrows(page, ROUTINE_GROWS, where);
      writeFileSync(resolve(SHOTS, `large-text-sizes-${theme}-${lang}.txt`), `${sizes.join('\n')}\n`);
      expectClean(await inspect(page, CARD, true), where);
      await shot(page, `routine-grown-${theme}-${lang}`);
    }
  }
});

test('an admin checks and repairs as an owner does', async ({ page }) => {
  await openHarness(page, 'admin', 'light', 'en', 1440);
  await expect(page.locator(CARD)).toHaveAttribute('data-home-lighting', 'routine');
  await expect(page.locator(IMPORTS)).toHaveCount(1);
});

test('an automation Home reads no routine in lists why, with nothing to repair', async ({ page }) => {
  for (const width of WIDTHS) {
    await openHarness(page, 'notLighting', 'dark', 'en', width);
    const card = page.locator(CARD);
    await expect(card).toHaveAttribute('data-home-lighting', 'not_lighting');
    await expect(card.locator('[data-home-lighting-gap]')).toHaveCount(2);
    await expect(card.locator('[data-home-lighting-check]')).toHaveCount(0);
    expectClean(await inspect(page, CARD, width < 720), `not a routine at ${width}`);
    await shot(page, `not-lighting-${width}`);
  }
});

test('while the session is away nothing is read or sent', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'offline', theme, 'en', 390);
    await expect(page.locator('[data-home-lighting-failure="offline"]')).toHaveAttribute('role', 'alert');
    await expect(page.locator('[data-home-lighting-imports-failure="offline"]')).toHaveCount(1);
    await expect(page.locator('[data-home-lighting-check], [data-home-lighting-save]')).toHaveCount(0);
    expectClean(await inspect(page, `${CARD}, ${IMPORTS}`, true), `offline, ${theme}`);
    await shot(page, `offline-${theme}`);
  }
});

test('a member and a Home box at 2.31 see none of it, and an untouched home says Bring in read no lights', async ({
  page,
}) => {
  const w = wordsOf('en');
  for (const area of ['member', 'older'] as const) {
    await openHarness(page, area, 'light', 'en', 1440);
    await expect(page.locator(CARD)).toHaveCount(0);
    await expect(page.locator(IMPORTS)).toHaveCount(0);
  }
  await openHarness(page, 'empty', 'light', 'en', 390);
  await expect(page.locator(IMPORTS)).toHaveAttribute('data-home-lighting-imports', 'none');
  await expect(page.locator(IMPORTS)).toContainText(w.imports.none);
});
