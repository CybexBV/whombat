/**
 * Flows and reusable scripts on Automations (Home API 2.36), drawn by the harness (`/visual/homeFlows.html`: an invented
 * home over the stand-in Home box of flows) in light and dark, English and Dutch, at 390 (a phone) and 1440 (a
 * desktop): the Flows and Scripts cards, a flow's editor with its nested steps, the review of an edit with what changed
 * and every effect before Save switched off, the saved receipt with undo, an unfinished flow saying what to fix, a
 * saved flow tried, a script's editor with its inputs, the session away (read only), a Home box at 2.35 and a member.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, and the editor works from the keyboard. Every state is also saved to `tmp/visual/home-flows/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeFlowsWords } from '@whombat/client/home-box-app';
import { FAKE_FLOW_REFS } from '@whombat/client/home-box-app/fake';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-flows');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'flows' | 'admin' | 'offline' | 'older' | 'member';
const FLOWS = '[data-home-flows]';
const SCRIPTS = '[data-home-flow-scripts]';
const BOTH = `${FLOWS}, ${SCRIPTS}`;

const wordsOf = (lang: Lang) => homeFlowsWords(lang === 'nl' ? 'nl-NL' : 'en');

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeFlows.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator(`[data-home-flows-area="${area}"]`).waitFor();
  if (area !== 'older' && area !== 'member') {
    await page.locator(`${FLOWS} [data-home-flow]`).first().waitFor();
    await page.locator(`${SCRIPTS} [data-home-flow-script]`).first().waitFor();
  }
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

const flowRow = (page: Page, rule: string) => page.locator(`${FLOWS} [data-home-flow="${rule}"]`);
const scriptRow = (page: Page, script: string) =>
  page.locator(`${SCRIPTS} [data-home-flow-script="${script}"]`);

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`flows and scripts fit and read, and an edit is reviewed before it is saved off (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const phone = width < 720;
        const where = `owner at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'flows', theme, lang, width);
        await expect(page.locator(`${FLOWS} [data-home-flow]`)).toHaveCount(2);
        await expect(page.locator(`${SCRIPTS} [data-home-flow-script]`)).toHaveCount(2);
        await expect(page.getByRole('heading', { name: w.card.title, exact: true })).toHaveCount(1);
        await expect(page.getByRole('heading', { name: w.scripts.title, exact: true })).toHaveCount(1);
        expectClean(await inspect(page, BOTH, phone), where);
        await shot(page, `cards-${width}-${theme}-${lang}`);

        // The editor, with the flow's choices, waits, repeats and side-by-side calls, three levels at most.
        await flowRow(page, FAKE_FLOW_REFS.evening).locator('[data-home-flow-edit-open]').click();
        const panel = page.locator('[data-home-workshop-flow]');
        await panel.locator('[data-home-flow-phase="edit"]').waitFor();
        await expect(panel.locator('[data-home-flow-step="parallel"]')).toHaveCount(1);
        await expect(panel.locator('[data-home-flow-step="repeat"]')).toHaveCount(1);
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-workshop-flow]', phone), `${where}, the editor`);
        await shot(page, `editor-${width}-${theme}-${lang}`);

        await panel
          .locator('[data-home-flow-name]')
          .fill(lang === 'nl' ? 'Avondlicht, later' : 'Evening lights, later');
        await panel.locator('[data-home-flow-check]').click();
        await panel.locator('[data-home-flow-phase="review"]').waitFor();
        await expect(panel.locator('[data-home-flow-change="changed"]')).toHaveCount(1);
        const save = panel.locator('[data-home-flow-save]');
        // Save waits for every effect Home reviewed.
        await expect(save).toBeEnabled();
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-workshop-flow]', phone), `${where}, the review`);
        await shot(page, `review-${width}-${theme}-${lang}`);

        await panel.locator('[data-home-flow-try]').click();
        await panel.locator('[data-home-flow-dry-run]').waitFor();
        await save.click();
        await panel.locator('[data-home-flow-saved="saved"]').waitFor();
        await expect(panel.getByRole('status').first()).toContainText(w.saved.flow);
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-workshop-flow]', phone), `${where}, saved`);
        await shot(page, `saved-${width}-${theme}-${lang}`);
        await panel.locator('[data-home-flow-undo]').click();
        await panel.locator('[data-home-flow-saved="undone"]').waitFor();
      }
    });

    test(`an unfinished flow, a try-out and a script's editor (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const phone = width < 720;
        const where = `at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'flows', theme, lang, width);

        // From the keyboard: New flow, then Check, and what to fix is said at once.
        await page.locator('[data-home-flow-new]').focus();
        await page.keyboard.press('Enter');
        const panel = page.locator('[data-home-workshop-flow]');
        await panel.locator('[data-home-flow-check]').focus();
        await page.keyboard.press('Enter');
        await expect(panel.locator('[data-home-flow-problems]')).toBeVisible();
        await expect(panel.locator('[data-home-flow-problems]')).toContainText(w.form.name);
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-workshop-flow]', phone), `${where}, a new flow`);
        await shot(page, `new-${width}-${theme}-${lang}`);
        await panel.getByRole('button', { name: w.editor.cancel, exact: true }).click();

        await flowRow(page, FAKE_FLOW_REFS.bath).locator('[data-home-flow-try-open]').click();
        await page.locator('[data-home-flow-try-saved="ready"] [data-home-flow-dry-run]').waitFor();
        await expect(page.locator('[data-home-flow-dry-step]').first()).toBeVisible();
        await settle(page, 100);
        expectClean(await inspect(page, FLOWS, phone), `${where}, a try-out`);
        await shot(page, `try-${width}-${theme}-${lang}`);

        await scriptRow(page, FAKE_FLOW_REFS.light).locator('[data-home-flow-script-edit]').click();
        const script = page.locator('[data-home-workshop-script]');
        await script.locator('[data-home-script-phase="edit"]').waitFor();
        await expect(script.locator('[data-home-flow-param]')).not.toHaveCount(0);
        await expect(script.locator('[data-home-script-used-by]')).toBeVisible();
        // While saved flows use it, how it takes runs stays.
        await expect(script.locator('[data-home-flow-runs] input:enabled')).toHaveCount(0);
        await settle(page, 100);
        expectClean(await inspect(page, '[data-home-workshop-script]', phone), `${where}, a script`);
        await shot(page, `script-${width}-${theme}-${lang}`);
      }
    });
  }
}

test('an admin makes and changes flows as the owner does', async ({ page }) => {
  for (const width of WIDTHS) {
    await openHarness(page, 'admin', 'light', 'en', width);
    await expect(page.locator('[data-home-flow-new]')).toBeEnabled();
    await expect(page.locator('[data-home-flow-edit-open]')).toHaveCount(2);
    expectClean(await inspect(page, BOTH, width < 720), `admin at ${width}`);
  }
});

for (const theme of THEMES) {
  test(`while the session is away flows are read and nothing is changed (${theme})`, async ({ page }) => {
    const w = wordsOf('en');
    for (const width of WIDTHS) {
      await openHarness(page, 'offline', theme, 'en', width);
      await expect(page.locator(FLOWS)).toContainText(w.card.readOnly);
      await expect(page.locator('[data-home-flow-new], [data-home-flow-edit-open]')).toHaveCount(0);
      await expect(page.locator('[data-home-flow-script-new], [data-home-flow-script-remove]')).toHaveCount(
        0,
      );
      await expect(page.locator('[data-home-flow-try-open]')).toHaveCount(2);
      expectClean(await inspect(page, BOTH, width < 720), `offline at ${width}, ${theme}`);
      await shot(page, `offline-${width}-${theme}`);
    }
  });
}

test('a Home box at 2.35 and a member see no flows', async ({ page }) => {
  for (const area of ['older', 'member'] as const) {
    await openHarness(page, area, 'light', 'en', 390);
    await expect(page.locator(BOTH)).toHaveCount(0);
  }
});

test('flows and nested steps fit a phone at twice the text size', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'flows', theme, 'nl', 390);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await settle(page);
    expectClean(await inspect(page, BOTH, true), `cards, large text, ${theme}`);
    await shot(page, `cards-large-${theme}`);
    await flowRow(page, FAKE_FLOW_REFS.evening).locator('[data-home-flow-edit-open]').click();
    await page.locator('[data-home-workshop-flow] [data-home-flow-phase="edit"]').waitFor();
    await settle(page);
    expectClean(await inspect(page, '[data-home-workshop-flow]', true), `steps, large text, ${theme}`);
    await shot(page, `editor-large-${theme}`);
  }
});
