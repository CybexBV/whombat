/**
 * Flows and reusable scripts on Automations (Home API 2.36), drawn by the harness (`/visual/homeFlows.html`: an invented
 * home over the stand-in Home box of flows) in light and dark, English and Dutch, at 390 (a phone) and 1440 (a
 * desktop): the Flows and Scripts cards, a flow's editor with its nested steps, the review of an edit with what changed
 * and every effect before Save switched off, the saved receipt with undo, an unfinished flow saying what to fix, a
 * saved flow tried, a script's editor with its inputs, the session away (read only), a Home box at 2.35 and a member.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every choice shows its whole words (a select drawn over its own words included), every
 * control is a 44px target on a phone, text keeps WCAG AA contrast in both themes, and the editor works from the
 * keyboard, a choice two levels in too. At twice the text size, as a browser's or phone's setting sets it, the cards' and
 * the editor's words really grow with it and still fit a phone. Every state is also saved to `tmp/visual/home-flows/` to
 * look at.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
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
  cut: string[];
  small: string[];
  faint: string[];
}

/**
 * What doesn't fit inside `scope`: parts past the screen's right edge, controls whose words spill out, choices whose
 * chosen words are cut off, controls smaller than a 44px target (`phone`), and text under WCAG AA contrast against what
 * is drawn behind it.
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

      // A select shows only what fits its box. One drawn over its own words (`data-home-flow-whole`) must draw the chosen
      // option's words whole, inside the box, with the select lying over them to take taps and keys; any other must be
      // at least as wide as the browser draws it holding the chosen option alone.
      const words = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
      const cut: string[] = [];
      for (const el of controls) {
        if (!(el instanceof HTMLSelectElement) || !el.selectedOptions[0]) continue;
        const chosen = words(el.selectedOptions[0].text);
        const what = `select “${el.getAttribute('aria-label') ?? ''}” on “${chosen}”`;
        const box = el.parentElement;
        const drawn = box?.matches('[data-home-flow-whole]')
          ? box.querySelector<HTMLElement>(':scope > [data-home-flow-whole-words]')
          : null;
        if (box && drawn) {
          const [b, s, d] = [box, el, drawn].map((n) => n.getBoundingClientRect()) as [
            DOMRect,
            DOMRect,
            DOMRect,
          ];
          if (words(drawn.textContent) !== chosen) cut.push(`${what} draws “${words(drawn.textContent)}”`);
          else if (
            drawn.scrollWidth > drawn.clientWidth + 1 ||
            drawn.scrollHeight > drawn.clientHeight + 1 ||
            d.left < b.left - 0.5 ||
            d.right > b.right + 0.5 ||
            d.top < b.top - 0.5 ||
            d.bottom > b.bottom + 0.5
          )
            cut.push(`${what}: its drawn words are cut off`);
          else if (
            s.left > d.left + 0.5 ||
            s.right < d.right - 0.5 ||
            s.top > d.top + 0.5 ||
            s.bottom < d.bottom - 0.5
          )
            cut.push(`${what}: the select doesn't lie over its words`);
          continue;
        }
        // The same select holding only the chosen option, in its group if it has one, at the width the browser gives it.
        const probe = el.cloneNode(true) as HTMLSelectElement;
        for (const [i, option] of [...probe.options].entries()) if (i !== el.selectedIndex) option.remove();
        for (const group of probe.querySelectorAll('optgroup'))
          if (!group.querySelector('option')) group.remove();
        probe.removeAttribute('id');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText =
          'position:absolute;left:0;top:0;visibility:hidden;width:max-content;min-width:0;max-width:none;flex:none';
        el.after(probe);
        const need = probe.getBoundingClientRect().width;
        probe.remove();
        const has = el.getBoundingClientRect().width;
        if (has + 0.5 < need)
          cut.push(`${what}: ${Math.round(has)}px of the ${Math.round(need)}px its words need`);
      }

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
      return { wide, spilled, cut, small, faint };
    },
    { scope, phone },
  );
}

function expectClean(found: Findings, where: string) {
  expect.soft(found.wide, `${where}: nothing wider than the screen`).toEqual([]);
  expect.soft(found.spilled, `${where}: every control holds its words`).toEqual([]);
  expect.soft(found.cut, `${where}: every choice shows its whole words`).toEqual([]);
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

/**
 * Words a reader must be able to read at twice the text size: the cards' headings, rows and buttons, and the flow
 * editor's labels and headings down to a script's input two levels in and the words its choices draw. Each is the first
 * visible match.
 */
const GROWS: Record<string, string> = {
  'the Flows heading': '#home-flows-title',
  'the line under it': '#home-flows-title + small',
  "a flow's name": `${FLOWS} [data-home-flow] b`,
  "a flow's calls": `${FLOWS} [data-home-flow] b ~ small`,
  "a flow's state": `${FLOWS} [data-home-flow] b ~ span > span:first-child`,
  'Try now': '[data-home-flow-try-open]',
  'New flow': '[data-home-flow-new]',
  'the Scripts heading': '#home-flow-scripts-title',
  "a script's name": `${SCRIPTS} [data-home-flow-script] b`,
  "a script's Edit": '[data-home-flow-script-edit]',
  "the editor's title": '[data-home-workshop-flow] h3',
  'the Name label': '[data-home-workshop-flow] label:has(> [data-home-flow-name]) > span',
  'the name typed': '[data-home-flow-name]',
  'the Starts heading': '[data-home-flow-when] h4',
  "a start's kind": '[data-home-flow-when] select',
  'how it takes another start': '[data-home-flow-runs] legend',
  'a way to take it': '[data-home-flow-runs] label > span',
  "that way's line": '[data-home-flow-runs] label > small',
  'the Steps heading':
    '[data-home-workshop-flow] div:has(> [data-home-flow-block="do"]) > div:first-child > h4',
  "a step's kind": '[data-home-flow-step="parallel"] select',
  'a side-by-side branch': '[data-home-flow-step="parallel"] fieldset b',
  "a nested step's kind": '[data-home-flow-step="parallel"] [data-home-flow-step] select',
  "a nested script's input":
    '[data-home-flow-step="parallel"] [data-home-flow-step] [data-home-flow-arg] > span',
  Check: '[data-home-flow-check]',
  "a nested step's chosen kind":
    '[data-home-flow-step="parallel"] [data-home-flow-step] [data-home-flow-whole-words]',
  "a nested script's chosen light":
    '[data-home-flow-step="parallel"] [data-home-flow-arg] [data-home-flow-whole-words]',
};

interface Read {
  size: number;
  left: number;
  right: number;
}

/** Each pick's text size and where it sits, or null when nothing visible matches. */
async function reads(page: Page): Promise<Record<string, Read | null>> {
  return page.evaluate((picks) => {
    const out: Record<string, Read | null> = {};
    for (const [what, selector] of Object.entries(picks)) {
      const el = [...document.querySelectorAll(selector)].find((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
      });
      const r = el?.getBoundingClientRect();
      out[what] =
        el && r
          ? { size: Number.parseFloat(getComputedStyle(el).fontSize), left: r.left, right: r.right }
          : null;
    }
    return out;
  }, GROWS);
}

for (const lang of LANGS) {
  test(`the flows' words grow with the reader's text size and still fit a phone (${lang})`, async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const where = `large text, ${theme}, ${lang}`;
      await openHarness(page, 'flows', theme, lang, 390);
      await flowRow(page, FAKE_FLOW_REFS.evening).locator('[data-home-flow-edit-open]').click();
      await page.locator('[data-home-workshop-flow] [data-home-flow-phase="edit"]').waitFor();
      await settle(page, 100);
      const before = await reads(page);
      // As a browser's or phone's text setting does: the root's size, which rem follows and px doesn't.
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      await settle(page);
      const kinds = page.locator(
        '[data-home-rule-part] > div > [data-home-flow-whole]:first-child > [data-home-flow-whole-words]',
      );
      expect(await kinds.count()).toBeGreaterThan(0);
      const split = await kinds.evaluateAll((els) =>
        els.flatMap((el) => {
          const node = el.firstChild;
          if (!node || node.nodeType !== Node.TEXT_NODE) return [];
          const range = document.createRange();
          return [...(node.textContent ?? '').matchAll(/\p{L}+/gu)]
            .filter((match) => {
              const [word] = match;
              const start = match.index;
              range.setStart(node, start);
              range.setEnd(node, start + word.length);
              return range.getClientRects().length > 1;
            })
            .map(([word]) => word);
        }),
      );
      expect(split, where).toEqual([]);
      const after = await reads(page);
      const sizes = Object.keys(GROWS).map(
        (what) => `${what}: ${before[what]?.size}px → ${after[what]?.size}px`,
      );
      writeFileSync(resolve(SHOTS, `large-text-sizes-${theme}-${lang}.txt`), `${sizes.join('\n')}\n`);
      const missing = Object.keys(GROWS).filter((what) => !before[what] || !after[what]);
      const small = Object.keys(GROWS).filter((what) => {
        const [b, a] = [before[what], after[what]];
        return b && a && a.size < b.size * 1.95;
      });
      const outside = Object.keys(GROWS).filter((what) => {
        const a = after[what];
        return a && (a.left < -0.5 || a.right > 390.5);
      });
      expect.soft(missing, `${where}: every word read is on the page`).toEqual([]);
      expect
        .soft(
          small.map((what) => `${what}: ${before[what]?.size}px → ${after[what]?.size}px`),
          `${where}: twice the text size draws the words at least 1.95 times as big`,
        )
        .toEqual([]);
      expect.soft(outside, `${where}: every word read stays on a 390px screen`).toEqual([]);
      // A row's name keeps the width of a few words: its buttons go under it rather than squeeze it a letter a line.
      const squeezed = await page.evaluate(
        (rows) =>
          [...document.querySelectorAll<HTMLElement>(rows)]
            .filter(
              (b) => b.getBoundingClientRect().width < 5 * Number.parseFloat(getComputedStyle(b).fontSize),
            )
            .map((b) => b.textContent ?? ''),
        `${FLOWS} [data-home-flow] > div > div > b, ${SCRIPTS} [data-home-flow-script] > div > div > b`,
      );
      expect.soft(squeezed, `${where}: a row's name keeps the width of a few words`).toEqual([]);
      expectClean(await inspect(page, BOTH, true), where);
      await shot(page, `grown-${theme}-${lang}`);
    }
  });
}

test('a choice two levels in is still a select: the keyboard reaches and changes it, and its words follow', async ({
  page,
}) => {
  const w = wordsOf('en');
  await openHarness(page, 'flows', 'light', 'en', 390);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  await flowRow(page, FAKE_FLOW_REFS.evening).locator('[data-home-flow-edit-open]').click();
  await page.locator('[data-home-workshop-flow] [data-home-flow-phase="edit"]').waitFor();
  await settle(page);

  const call = page.locator('[data-home-flow-step="parallel"] [data-home-flow-step="call"]').first();
  const how = call.locator('select:has(option[value="start"])');
  const box = how.locator('xpath=..');
  const drawn = box.locator('[data-home-flow-whole-words]');
  await expect(drawn).toHaveText(w.step.waitScript);
  // From the script it calls, Tab goes on to how it calls it, with the focus ring drawn on the box it lies over.
  await call.locator(`select:has(option[value="${FAKE_FLOW_REFS.warm}"])`).focus();
  await page.keyboard.press('Tab');
  await expect(how).toBeFocused();
  await expect(box).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('ArrowDown');
  await expect(how).toHaveValue('start');
  await expect(drawn).toHaveText(w.step.startScript);
  await page.keyboard.press('ArrowUp');
  await expect(how).toHaveValue('wait');
  await expect(drawn).toHaveText(w.step.waitScript);

  // The light it fills is the automation editor's picker: its drawn words are read from it after a change.
  const light = call.locator('[data-home-flow-arg="light"] select');
  await light.selectOption('kitchen-island.on');
  const chosen = await light.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.text ?? '');
  expect(chosen).not.toBe('');
  await expect(light.locator('xpath=..').locator('[data-home-flow-whole-words]')).toHaveText(chosen);
  await settle(page);
  expectClean(await inspect(page, '[data-home-workshop-flow]', true), 'a choice changed from the keyboard');
});

test.describe('Dutch browser', () => {
  test.use({ locale: 'nl-NL' });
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
});
