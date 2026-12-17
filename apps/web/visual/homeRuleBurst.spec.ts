/**
 * A rule's burst (Home API 2.37, `RuleRow.burst`), drawn by the harness (`/visual/homeRuleBurst.html`: Willow Court,
 * an invented home, over a stand-in Home box) in light and dark, English and Dutch, at 390 (a phone) and 1440 (a
 * desktop), and at twice the text size: a room's rows say what is over with Edit to fix, the switch of a routine over a
 * limit can't go on by mouse or keyboard and says why, the porch welcome switched on before the update says each run
 * stops and still switches off (after which it can't go back on), the page leads with the card and its steps, a routine
 * that can't be changed here says to make a new one, a member reads who can fix it, and a Home box at 2.36 shows none
 * of it.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, text keeps WCAG AA contrast in both themes, and the words grow with the reader's
 * text size. Every state is also saved to `tmp/visual/home-rule-burst/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeRuleBurstWords } from '@whombat/client/home-box';
import { DOOR, HALL, PATH, PORCH } from './homeRuleBurstWorld';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-rule-burst');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'list' | 'member' | 'page' | 'pageOff' | 'locked' | 'older';
const NOTES = '[data-home-rule-burst], [data-home-rule-burst-card]';

const wordsOf = (lang: Lang) => homeRuleBurstWords(lang === 'nl' ? 'nl-NL' : 'en');
const rowOf = (page: Page, rule: string) => page.locator(`[data-home-rule="${rule}"]`);
const switchOf = (page: Page, rule: string) => page.locator(`[data-home-rule-switch="${rule}"]`);

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeRuleBurst.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator(`[data-home-rule-burst-area="${area}"]`).waitFor();
  await page.locator('[data-home-rule], [data-home-rule-burst-card]').first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

interface Findings {
  wide: string[];
  spilled: string[];
  faint: string[];
}

/**
 * What doesn't fit inside `scope`: parts past the screen's right edge, controls whose words spill out, and text under
 * WCAG AA contrast against what is drawn behind it.
 */
async function inspect(page: Page, scope: string): Promise<Findings> {
  return page.evaluate((scope) => {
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
    const spilled = all
      .filter((el) => el.matches('button, a[href]') && !hidden(el))
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map(name);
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
        if (!el || !(n.textContent ?? '').trim() || hidden(el)) continue;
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
    return { wide, spilled, faint };
  }, scope);
}

function expectClean(found: Findings, where: string) {
  expect.soft(found.wide, `${where}: nothing wider than the screen`).toEqual([]);
  expect.soft(found.spilled, `${where}: every control holds its words`).toEqual([]);
  expect.soft(found.faint, `${where}: text at WCAG AA contrast`).toEqual([]);
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`a room's rows say what is over and hold the switch back from going on (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `rows at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'list', theme, lang, width);
        await expect(page.locator('[data-home-rule-burst]')).toHaveCount(3);
        await expect(rowOf(page, HALL).locator('[data-home-rule-burst]')).toHaveCount(0);
        const porch = rowOf(page, PORCH).locator('[data-home-rule-burst="do"]');
        await expect(porch).toContainText(w.title);
        await expect(porch).toContainText('24');
        await expect(porch).toContainText(w.effect.onDo);
        const path = rowOf(page, PATH).locator('[data-home-rule-burst="until_do"]');
        await expect(path).toHaveAttribute('data-home-rule-burst-device', '');
        await expect(path).toContainText(w.effect.off);
        // Switched on before the update: it may still go off.
        await expect(switchOf(page, PORCH)).toHaveAttribute('aria-checked', 'true');
        await expect(switchOf(page, PORCH)).not.toHaveAttribute('aria-disabled', 'true');
        // Over a limit and off: it can't go on, by mouse or keyboard, and its description says why.
        const held = switchOf(page, PATH);
        await expect(held).toHaveAttribute('aria-disabled', 'true');
        await expect(held).toHaveAccessibleDescription(w.blocked);
        await held.click();
        await held.focus();
        await page.keyboard.press('Space');
        await settle(page, 150);
        await expect(held).toHaveAttribute('aria-checked', 'false');
        // Edit to fix goes to the editor; the front door scene can't be changed here and says what to do instead.
        await expect(path.locator('[data-home-rule-burst-edit]')).toHaveAttribute('href', /\/edit$/);
        const door = rowOf(page, DOOR).locator('[data-home-rule-burst]');
        await expect(door.locator('[data-home-rule-burst-edit]')).toHaveCount(0);
        await expect(door).toContainText(w.repair.replaceOff);
        // A routine within every limit switches as before.
        await expect(switchOf(page, HALL)).not.toHaveAttribute('aria-disabled', 'true');
        expectClean(await inspect(page, NOTES), where);
        await shot(page, `rows-${width}-${theme}-${lang}`);
      }
    });

    test(`the page leads with the card, and a routine switched off can't go back on (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `page at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'page', theme, lang, width);
        const card = page.locator('[data-home-rule-burst-card="do"]');
        await expect(card).toBeVisible();
        await expect(page.getByRole('region', { name: w.title })).toHaveCount(1);
        await expect(card.locator('[data-home-rule-burst-effect="on"]')).toContainText(w.effect.onDo);
        await expect(card.locator('[data-home-rule-burst-steps] li')).toHaveCount(2);
        await expect(card.locator('[data-home-rule-burst-edit]')).toHaveAttribute('href', /\/edit$/);
        expectClean(await inspect(page, NOTES), where);
        await shot(page, `page-on-${width}-${theme}-${lang}`);
        // The keyboard switches it off; the Home box takes that, and from then on the switch is held.
        const sw = switchOf(page, PORCH);
        await sw.focus();
        await page.keyboard.press('Space');
        await expect(sw).toHaveAttribute('aria-checked', 'false');
        await expect(card.locator('[data-home-rule-burst-effect="off"]')).toContainText(w.effect.off);
        await expect(sw).toHaveAttribute('aria-disabled', 'true');
        await expect(sw).toHaveAccessibleDescription(w.blocked);
        await shot(page, `page-off-${width}-${theme}-${lang}`);
      }
    });

    test(`one device's limit in the undo part, and a routine that can't be changed here (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        await openHarness(page, 'pageOff', theme, lang, width);
        const card = page.locator('[data-home-rule-burst-card="until_do"]');
        await expect(card).toHaveAttribute('data-home-rule-burst-device', '');
        await expect(card.locator('[data-home-rule-burst-steps] li')).toHaveCount(2);
        await expect(switchOf(page, PATH)).toHaveAttribute('aria-disabled', 'true');
        const edit = card.locator('[data-home-rule-burst-edit]');
        await edit.focus();
        await expect(edit).toBeFocused();
        expectClean(await inspect(page, NOTES), `undo part at ${width}, ${theme}, ${lang}`);
        await shot(page, `page-undo-${width}-${theme}-${lang}`);

        await openHarness(page, 'locked', theme, lang, width);
        const locked = page.locator('[data-home-rule-burst-card="do"]');
        await expect(locked.locator('[data-home-rule-burst-repair="replace"]')).toHaveText(
          w.repair.replaceOff,
        );
        await expect(locked.locator('[data-home-rule-burst-edit]')).toHaveCount(0);
        expectClean(await inspect(page, NOTES), `can't be changed here at ${width}, ${theme}, ${lang}`);
        await shot(page, `page-locked-${width}-${theme}-${lang}`);
      }
    });
  }
}

test('a member reads who can fix it, and a Home box at 2.36 shows none of it', async ({ page }) => {
  for (const theme of THEMES) {
    const w = wordsOf('en');
    await openHarness(page, 'member', theme, 'en', 390);
    await expect(page.locator('[data-home-rule-burst]')).toHaveCount(3);
    await expect(rowOf(page, PORCH).locator('[data-home-rule-burst]')).toContainText(w.repair.ask);
    await expect(page.locator('[data-home-rule-switch]')).toHaveCount(0);
    await expect(page.locator('[data-home-rule-burst-edit]')).toHaveCount(0);
    expectClean(await inspect(page, NOTES), `member, ${theme}`);
    await shot(page, `member-${theme}`);

    await openHarness(page, 'older', theme, 'en', 390);
    await expect(page.locator('[data-home-rule]')).toHaveCount(4);
    await expect(page.locator(NOTES)).toHaveCount(0);
    await expect(page.locator('[data-home-rule-switch-held]')).toHaveCount(0);
    await shot(page, `older-${theme}`);
  }
});

/** The burst's words a reader reads, each by where it is. */
const GROWS: Record<string, string> = {
  noteTitle: '[data-home-rule-burst] b',
  noteText: '[data-home-rule-burst] span',
  noteEdit: '[data-home-rule-burst] [data-home-rule-burst-edit]',
};
const GROWS_PAGE: Record<string, string> = {
  cardTitle: '[data-home-rule-burst-card] h3',
  cardText: '[data-home-rule-burst-card] p',
  cardStep: '[data-home-rule-burst-card] li',
  cardEdit: '[data-home-rule-burst-card] [data-home-rule-burst-edit]',
};

async function sizes(page: Page, picks: Record<string, string>): Promise<Record<string, number | null>> {
  return page.evaluate((picks) => {
    const out: Record<string, number | null> = {};
    for (const [what, selector] of Object.entries(picks)) {
      const el = [...document.querySelectorAll(selector)].find((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      });
      out[what] = el ? Number.parseFloat(getComputedStyle(el).fontSize) : null;
    }
    return out;
  }, picks);
}

for (const lang of LANGS) {
  test(`the burst's words grow with the reader's text size and still fit a phone (${lang})`, async ({
    page,
  }) => {
    for (const theme of THEMES) {
      for (const [area, picks] of [
        ['list', GROWS],
        ['pageOff', GROWS_PAGE],
      ] as const) {
        const where = `${area}, large text, ${theme}, ${lang}`;
        await openHarness(page, area, theme, lang, 390);
        const before = await sizes(page, picks);
        // As a browser's or phone's text setting does: the root's size, which rem follows and px doesn't.
        await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
        await settle(page);
        const after = await sizes(page, picks);
        const missing = Object.keys(picks).filter((what) => !before[what] || !after[what]);
        const small = Object.keys(picks)
          .filter((what) => {
            const [b, a] = [before[what], after[what]];
            return b && a && a < b * 1.95;
          })
          .map((what) => `${what}: ${before[what]}px → ${after[what]}px`);
        expect.soft(missing, `${where}: every word read is on the page`).toEqual([]);
        expect
          .soft(small, `${where}: twice the text size draws the words at least 1.95 times as big`)
          .toEqual([]);
        expectClean(await inspect(page, NOTES), where);
        await shot(page, `large-${area}-${theme}-${lang}`);
      }
    }
  });
}
