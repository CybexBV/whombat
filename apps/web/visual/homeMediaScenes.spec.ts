/**
 * Scenes that play on players and screens (Home API 2.40), drawn by the harness (`/visual/homeMediaScenes.html`: the
 * whole web app over the made-up Home box with Film night and Morning radio, invented players and people) in light and
 * dark, English and Dutch, at 320 and 390 (phones) and 1440 (a desktop), and at twice the text size.
 *
 * - The question a press asks first is a real modal dialog: focus starts on Cancel, Tab stays inside it, Escape cancels
 *   and sends nothing, and focus goes back to the button that asked. The step that asks is marked with words. On a
 *   phone each answer is at least 44px to touch.
 * - Without these steps sends the scene without a yes; the line says which players didn't go and each step follows
 *   with its outcome, also in a room's dusk header, under the favourites and on a dashboard.
 * - The editor shows the steps in order with their notes and the review, at every width. Its title and its buttons
 *   stay inside the dialog's padding while what is between scrolls, also at twice the text size; on a short screen the
 *   whole editor scrolls instead, from the title to Delete. A value's picker draws its chosen words whole.
 * - The scenes card keeps Edit scenes and New scene inside it at every width and at twice the text size.
 * - A Home box at 2.39 shows no mark and never asks.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, text keeps WCAG AA contrast in both themes, and the words grow with the reader's
 * text size. Every state is also saved to `tmp/visual/home-media-scenes/` (the workspace's root) to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { homeMediaSceneWords } from '@whombat/client/home-box';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { enlargeText, expectTextGrows } from './support/largeText';

const SHOTS = resolve(OUT, 'home-media-scenes');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [320, 390, 1440] as const;
type Area = 'home' | 'granted' | 'study' | 'dashboard' | 'member' | 'older';

/** What this change draws, for the checks: the marks, the question, the outcomes, the notes and the editor's steps. */
const OURS =
  '[data-home-scenes], [data-home-favourites], [data-home-scene-ask], [data-home-scene-editor], [data-dash-scene]';

interface Opened {
  film: string;
  radio: string;
}

async function openHarness(
  page: Page,
  area: Area,
  theme: Theme,
  lang: Lang,
  width: number,
  height = width < 600 ? 844 : 900,
): Promise<Opened> {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeMediaScenes.html?area=${area}&theme=${theme}&lang=${lang}`);
  const root = page.locator(`#root[data-home-media-scenes-area="${area}"]`);
  const failed = page.locator('#root[data-home-media-scenes-failed]');
  await root.or(failed).waitFor({ state: 'attached' });
  if (await failed.count()) {
    throw new Error(
      `the harness didn't start: ${await failed.getAttribute('data-home-media-scenes-failed')}`,
    );
  }
  const film = (await root.getAttribute('data-home-media-scenes-film')) ?? '';
  const radio = (await root.getAttribute('data-home-media-scenes-radio')) ?? '';
  return { film, radio };
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

/** A scene's button once the scenes are read: with its mark at 2.40 (`marked`), without below. */
function sceneButton(page: Page, scope: string, scene: string, marked = true): Locator {
  return page.locator(`${scope} [data-home-scene="${scene}"]${marked ? '[aria-describedby]' : ''}`).first();
}

const askBox = (page: Page) => page.locator('[data-home-scene-ask]');
const answerOf = (page: Page, a: 'yes' | 'without' | 'cancel') =>
  page.locator(`[data-home-scene-ask-answer="${a}"]`);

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
        // Screen-reader-only words aren't drawn.
        if (getComputedStyle(el).clipPath === 'inset(50%)') continue;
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

/** Every answer of the question at least 44px each way, as a phone's touch target. */
async function expectTouchTargets(page: Page, where: string) {
  const sizes = await page
    .locator('[data-home-scene-ask-answer]')
    .evaluateAll((els) =>
      els.map((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height]),
    );
  expect(sizes, `${where}: three answers`).toHaveLength(3);
  for (const [w, h] of sizes) {
    expect.soft(w ?? 0, `${where}: an answer is 44px wide`).toBeGreaterThanOrEqual(44);
    expect.soft(h ?? 0, `${where}: an answer is 44px tall`).toBeGreaterThanOrEqual(44);
  }
}

/**
 * The scenes card's buttons that reach past its edge or, in its head, into the head's padding: Edit scenes and New
 * scene go under each other before they leave the card.
 */
async function cardOverhang(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((scope) => {
    const card = document.querySelector<HTMLElement>(scope);
    if (!card) return [`nothing matches ${scope}`];
    const px = (v: string) => Number.parseFloat(v) || 0;
    const c = card.getBoundingClientRect();
    const cs = getComputedStyle(card);
    const out: string[] = [];
    for (const el of card.querySelectorAll<HTMLElement>('button')) {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      // The card's row it is drawn in (its head or its body), whose padding keeps it off the card's edge.
      let row = el;
      while (row.parentElement && row.parentElement !== card) row = row.parentElement;
      const rr = row.getBoundingClientRect();
      const rs = getComputedStyle(row);
      const left = Math.max(c.left + px(cs.borderLeftWidth), rr.left + px(rs.paddingLeft));
      const right = Math.min(c.right - px(cs.borderRightWidth), rr.right - px(rs.paddingRight));
      if (r.left < left - 1 || r.right > right + 1) {
        const label = ((el.textContent ?? '').trim() || (el.getAttribute('aria-label') ?? '')).replace(
          /\s+/g,
          ' ',
        );
        out.push(
          `button “${label.slice(0, 40)}” at ${Math.round(r.left)}–${Math.round(r.right)}px, its row ${Math.round(left)}–${Math.round(right)}px`,
        );
      }
    }
    return out;
  }, scope);
}

async function expectCardHolds(page: Page, scope: string, where: string) {
  expect.soft(await cardOverhang(page, scope), `${where}: the scenes card holds its buttons`).toEqual([]);
}

/**
 * Choices inside `scope` whose chosen words are cut off. A picker drawn whole (`data-home-flow-whole`) must draw the
 * chosen option's words whole inside its box, with the select lying over them; any other select must be at least as
 * wide as the browser draws it holding the chosen option alone.
 */
async function cutChoices(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((scope) => {
    const words = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
    const cut: string[] = [];
    for (const el of document.querySelectorAll<HTMLSelectElement>(`:is(${scope}) select`)) {
      const option = el.selectedOptions[0];
      const s = el.getBoundingClientRect();
      if (!option || s.width <= 1 || s.height <= 1) continue;
      const chosen = words(option.text);
      const what = `select “${el.getAttribute('aria-label') ?? ''}” on “${chosen}”`;
      const box = el.parentElement;
      const drawn = box?.matches('[data-home-flow-whole]')
        ? box.querySelector<HTMLElement>(':scope > [data-home-flow-whole-words]')
        : null;
      if (box && drawn) {
        const [b, d] = [box, drawn].map((n) => n.getBoundingClientRect()) as [DOMRect, DOMRect];
        if (words(drawn.textContent) !== chosen) cut.push(`${what} draws “${words(drawn.textContent)}”`);
        else if (
          drawn.scrollWidth > drawn.clientWidth + 1 ||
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
      for (const [i, o] of [...probe.options].entries()) if (i !== el.selectedIndex) o.remove();
      for (const group of probe.querySelectorAll('optgroup'))
        if (!group.querySelector('option')) group.remove();
      probe.removeAttribute('id');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText =
        'position:absolute;left:0;top:0;visibility:hidden;width:max-content;min-width:0;max-width:none;flex:none';
      el.after(probe);
      const need = probe.getBoundingClientRect().width;
      probe.remove();
      if (s.width + 0.5 < need)
        cut.push(`${what}: ${Math.round(s.width)}px of the ${Math.round(need)}px its words need`);
    }
    return cut;
  }, scope);
}

/**
 * Where the open scene editor sits in its dialog. `above`, `below`, `left` and `right` are the room between the
 * dialog's padding and the title or the buttons (Save, Cancel, Delete): below -1 they are flush with, or past, the
 * dialog's edge. `scrolls` says the dialog scrolls as a whole, `bodyScrolls` that what is between does on its own.
 * At `end` the dialog is first scrolled as far down as it goes.
 */
interface EditorFrame {
  scrolls: boolean;
  bodyScrolls: boolean;
  above: number;
  below: number;
  left: number;
  right: number;
  onScreen: boolean;
}

async function editorFrame(page: Page, at: 'top' | 'end' = 'top'): Promise<EditorFrame> {
  const frame = await page.evaluate((at) => {
    const editor = document.querySelector<HTMLElement>('[data-home-scene-editor]');
    const dialog = editor?.closest<HTMLElement>('[role="dialog"]');
    const head = editor?.querySelector<HTMLElement>('[data-home-scene-editor-head]');
    const body = editor?.querySelector<HTMLElement>('[data-home-scene-editor-body]');
    const buttons = [
      ...(editor?.querySelectorAll<HTMLElement>('[data-home-scene-editor-acts] button') ?? []),
    ];
    if (!dialog || !head || !body || !buttons.length) return null;
    dialog.scrollTo({ top: at === 'end' ? dialog.scrollHeight : 0, behavior: 'instant' });
    const px = (v: string) => Number.parseFloat(v) || 0;
    const m = dialog.getBoundingClientRect();
    const cs = getComputedStyle(dialog);
    const h = head.getBoundingClientRect();
    const acts = buttons.map((b) => b.getBoundingClientRect());
    return {
      scrolls: dialog.scrollHeight > dialog.clientHeight + 1,
      bodyScrolls: body.scrollHeight > body.clientHeight + 1,
      above: h.top - (m.top + px(cs.paddingTop)),
      below: m.bottom - px(cs.paddingBottom) - Math.max(...acts.map((r) => r.bottom)),
      left: Math.min(h.left, ...acts.map((r) => r.left)) - (m.left + px(cs.paddingLeft)),
      right: m.right - px(cs.paddingRight) - Math.max(h.right, ...acts.map((r) => r.right)),
      onScreen:
        m.top >= -0.5 && m.left >= -0.5 && m.bottom <= innerHeight + 0.5 && m.right <= innerWidth + 0.5,
    };
  }, at);
  expect(frame, 'the scene editor is open with its title, body and buttons').not.toBeNull();
  return frame as EditorFrame;
}

/** The dialog stays put: its title and buttons inside its padding, on the screen, and only what is between scrolls. */
async function expectEditorStays(page: Page, where: string) {
  const f = await editorFrame(page);
  expect
    .soft(f.scrolls, `${where}: the dialog doesn't scroll as a whole, its title and buttons stay`)
    .toBe(false);
  expect.soft(f.onScreen, `${where}: the dialog is on the screen`).toBe(true);
  expect.soft(f.above, `${where}: the title keeps the dialog's padding above it`).toBeGreaterThanOrEqual(-1);
  expect
    .soft(f.below, `${where}: the buttons keep the dialog's padding below them`)
    .toBeGreaterThanOrEqual(-1);
  expect
    .soft(f.left, `${where}: the title and buttons keep the padding at the left`)
    .toBeGreaterThanOrEqual(-1);
  expect
    .soft(f.right, `${where}: the title and buttons keep the padding at the right`)
    .toBeGreaterThanOrEqual(-1);
}

async function expectWholeChoices(page: Page, scope: string, where: string) {
  expect
    .soft(await cutChoices(page, scope), `${where}: every choice shows its chosen words whole`)
    .toEqual([]);
}

/** The page has no sideways scroll. */
async function expectNoSidewaysScroll(page: Page, where: string) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect.soft(over, `${where}: no sideways scroll`).toBeLessThanOrEqual(1);
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    for (const width of WIDTHS) {
      const at = `${width}-${theme}-${lang}`;

      test(`a scene's press asks first in a real dialog, and Without says how each step went (${at})`, async ({
        page,
      }) => {
        const { film } = await openHarness(page, 'home', theme, lang, width);
        const button = sceneButton(page, '[data-home-scenes="home"]', film);
        await button.waitFor();
        await page.locator('[data-home-favourites="shown"] [data-home-scene-media]').first().waitFor();
        await settle(page);
        expectClean(await inspect(page, OURS), `home ${at}`);
        await expectNoSidewaysScroll(page, `home ${at}`);
        await expectCardHolds(page, '[data-home-scenes="home"]', `home ${at}`);
        await shot(page, `home-${at}`);

        // The question: focus on Cancel, Tab stays inside, Escape sends nothing and gives focus back.
        await button.click();
        const box = askBox(page);
        await expect(box).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(1);
        await expect(answerOf(page, 'cancel')).toBeFocused();
        // The step that asks says so in words, not by colour alone.
        await expect(box.locator('[data-home-scene-ask-step][data-asks="true"]')).toContainText(
          homeMediaSceneWords(lang === 'nl' ? 'nl-NL' : 'en').button.asks,
        );
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press('Tab');
          expect(await box.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        }
        await settle(page);
        expectClean(await inspect(page, '[data-home-scene-ask]'), `question ${at}`);
        if (width < 600) await expectTouchTargets(page, `question ${at}`);
        await shot(page, `ask-${at}`);
        await page.keyboard.press('Escape');
        await expect(box).toHaveCount(0);
        await expect(button).toBeFocused();

        // Without these steps: nothing is granted yet, so the line and each step say none went.
        await button.click();
        await answerOf(page, 'without').click();
        const outcomes = page.locator('[data-home-scenes="home"] [data-home-scene-outcomes]');
        await expect(outcomes).toBeVisible();
        await expect(outcomes.locator('[data-home-scene-outcome]')).toHaveCount(3);
        await settle(page);
        expectClean(await inspect(page, '[data-home-scenes="home"]'), `outcomes ${at}`);
        await expectNoSidewaysScroll(page, `outcomes ${at}`);
        await shot(page, `partly-${at}`);
      });

      test(`a favourite asks first and says which steps didn't go instead of Applied (${at})`, async ({
        page,
      }) => {
        const { film } = await openHarness(page, 'home', theme, lang, width);
        await sceneButton(page, '[data-home-scenes="home"]', film).waitFor();
        const tile = page
          .locator('[data-home-favourites="shown"] button[data-home-favourite][aria-describedby]')
          .first();
        await tile.waitFor();
        await tile.click();
        await expect(answerOf(page, 'cancel')).toBeFocused();
        await answerOf(page, 'without').click();
        const note = page.locator(
          '[data-home-favourites="shown"] [data-home-scene-partly] [data-home-scene-outcomes]',
        );
        await expect(note).toBeVisible();
        await settle(page);
        expectClean(await inspect(page, '[data-home-favourites="shown"]'), `favourites ${at}`);
        await expectNoSidewaysScroll(page, `favourites ${at}`);
        await shot(page, `favourites-${at}`);
      });

      test(`the scene editor shows the player steps in order with their notes and review (${at})`, async ({
        page,
      }) => {
        const { film } = await openHarness(page, 'home', theme, lang, width);
        await sceneButton(page, '[data-home-scenes="home"]', film).waitFor();
        await page.locator('[data-home-scenes="home"] [data-home-scenes-edit]').click();
        await page.locator(`[data-home-scene-open="${film}"]`).click();
        const editor = page.locator(`[data-home-scene-editor="${film}"]`);
        await expect(editor.locator('[data-home-scene-media-step]')).toHaveCount(3);
        await expect(editor.locator('[data-home-scene-media-waits]')).toBeVisible();
        await settle(page);
        expectClean(await inspect(page, '[data-home-scene-editor]'), `editor ${at}`);
        await expectEditorStays(page, `editor ${at}`);
        await expectWholeChoices(page, '[data-home-scene-sets]', `editor ${at}`);
        if (width < 600) {
          const small = await editor
            .locator('[data-home-scene-media-step] button')
            .evaluateAll(
              (els) =>
                els
                  .map((el) => el.getBoundingClientRect())
                  .filter((r) => r.width > 0 && (r.width < 44 || r.height < 44)).length,
            );
          expect.soft(small, `editor ${at}: step buttons are 44px to touch`).toBe(0);
        }
        await shot(page, `editor-${at}`);
        const review = editor.locator('[data-home-scene-media-review]');
        await review.click();
        await expect(review).toHaveAttribute('aria-expanded', 'true');
        await expect(editor.locator('[data-home-media-review]')).toBeVisible();
        await settle(page);
        expectClean(await inspect(page, '[data-home-scene-editor]'), `editor review ${at}`);
        await expectEditorStays(page, `editor review ${at}`);
        await shot(page, `editor-review-${at}`);
      });
    }

    test(`a room's dusk header and a dashboard say each step's outcome (${theme}, ${lang})`, async ({
      page,
    }) => {
      for (const width of [390, 1440]) {
        const { radio } = await openHarness(page, 'study', theme, lang, width);
        const button = page.locator(`[data-home-scene="${radio}"]`).first();
        await button.waitFor();
        await settle(page);
        await button.click();
        // Morning radio's steps ask nobody: it goes at once, and nothing granted means none went.
        const outcomes = page.locator('[data-home-scene-outcomes]').first();
        await expect(outcomes).toBeVisible();
        await settle(page);
        expectClean(await inspect(page, '[data-home-scenes]'), `study ${width} ${theme} ${lang}`);
        await expectNoSidewaysScroll(page, `study ${width} ${theme} ${lang}`);
        await shot(page, `study-${width}-${theme}-${lang}`);

        const { film } = await openHarness(page, 'dashboard', theme, lang, width);
        const dash = page.locator(`[data-dash-scene="${film}"][aria-describedby]`);
        await dash.waitFor();
        await dash.click();
        await expect(answerOf(page, 'cancel')).toBeFocused();
        await answerOf(page, 'without').click();
        await expect(page.locator('[data-home-scene-outcomes]').first()).toBeVisible();
        await settle(page);
        expectClean(await inspect(page, OURS), `dashboard ${width} ${theme} ${lang}`);
        await expectNoSidewaysScroll(page, `dashboard ${width} ${theme} ${lang}`);
        await shot(page, `dashboard-${width}-${theme}-${lang}`);
      }
    });
  }
}

test('the question, the outcomes and the editor grow with the reader’s text size', async ({ page }) => {
  const { film } = await openHarness(page, 'home', 'light', 'en', 390);
  const button = sceneButton(page, '[data-home-scenes="home"]', film);
  await button.waitFor();
  await settle(page);
  await button.click();
  await expect(askBox(page)).toBeVisible();
  const sizes = await expectTextGrows(
    page,
    {
      title: '[data-home-scene-ask] h2',
      step: '[data-home-scene-ask-step]',
      answer: '[data-home-scene-ask-answer="yes"]',
    },
    'question at 390',
  );
  expectClean(await inspect(page, '[data-home-scene-ask]'), 'question, twice the text size');
  await shot(page, 'ask-large-390');
  expect(sizes.length).toBe(3);

  const editorPage = await openHarness(page, 'home', 'light', 'en', 390);
  await sceneButton(page, '[data-home-scenes="home"]', editorPage.film).waitFor();
  await page.locator('[data-home-scenes="home"] [data-home-scenes-edit]').click();
  await page.locator(`[data-home-scene-open="${editorPage.film}"]`).click();
  await page.locator('[data-home-scene-media-step]').first().waitFor();
  await settle(page);
  await expectTextGrows(
    page,
    {
      title: '[data-home-scene-media="edit"] h3',
      step: '[data-home-scene-media-step] b',
      choice: '[data-home-scene-sets] [data-home-flow-whole-words]',
    },
    'editor at 390',
  );
  expectClean(await inspect(page, '[data-home-scene-editor]'), 'editor, twice the text size');
  // The title and Delete keep the dialog's padding: what is between gives up the height they grew by.
  await expectEditorStays(page, 'editor, twice the text size');
  await expectWholeChoices(page, '[data-home-scene-editor]', 'editor, twice the text size');
  await shot(page, 'editor-large-390');

  // The card behind it, at the same size: Edit scenes and New scene stay inside it.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-home-scene-editor]')).toHaveCount(0);
  const card = page.locator('[data-home-scenes="home"]');
  await card.scrollIntoViewIfNeeded();
  await settle(page);
  expectClean(await inspect(page, '[data-home-scenes="home"]'), 'card, twice the text size');
  await expectCardHolds(page, '[data-home-scenes="home"]', 'card at 390, twice the text size');
  await expectNoSidewaysScroll(page, 'card at 390, twice the text size');
  await shot(page, 'card-large-390');
});

test('at twice the text size a narrow phone shows the scenes card buttons and the editor’s choices in full', async ({
  page,
}) => {
  const { film } = await openHarness(page, 'home', 'light', 'nl', 320);
  await sceneButton(page, '[data-home-scenes="home"]', film).waitFor();
  await enlargeText(page);
  const card = page.locator('[data-home-scenes="home"]');
  await card.scrollIntoViewIfNeeded();
  await settle(page);
  expectClean(await inspect(page, '[data-home-scenes="home"]'), 'card at 320, twice the text size');
  await expectCardHolds(page, '[data-home-scenes="home"]', 'card at 320, twice the text size');
  await expectNoSidewaysScroll(page, 'card at 320, twice the text size');
  await shot(page, 'card-large-320-nl');
  // The floor below the scenes can clip All off even when the document itself has no horizontal scroll.
  const floor = page.locator(
    'section[aria-labelledby="home-floor-ground-floor"] [data-home-lights-off] button',
  );
  await floor.scrollIntoViewIfNeeded();
  await expect(floor).toBeInViewport({ ratio: 1 });
  await shot(page, 'floor-large-320-nl');
  await card.locator('[data-home-scenes-edit]').click();
  await page.locator(`[data-home-scene-open="${film}"]`).click();
  await page.locator('[data-home-scene-media-step]').first().waitFor();
  await settle(page);
  await expectWholeChoices(page, '[data-home-scene-editor]', 'Dutch editor at 320, twice the text size');
  const clipped = await page
    .locator('[data-home-scene-media-step] b')
    .evaluateAll((titles) =>
      titles.filter((title) => title.scrollWidth > title.clientWidth + 1).map((title) => title.textContent),
    );
  expect(clipped, 'step titles stay clear of Move and Remove').toEqual([]);
  const title = page.locator('[data-home-scene-media-step] b').first();
  await title.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await settle(page);
  await shot(page, 'editor-step-large-320-nl');
  expectClean(await inspect(page, '[data-home-scene-editor]'), 'Dutch editor at 320, twice the text size');
  await page
    .locator('[data-home-scene-media-action]')
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await settle(page);
  await shot(page, 'editor-large-320-nl');

  // While a draft is incomplete, hovering over Save must leave its label readable.
  await page.locator('[data-home-scene-name]').fill('');
  const save = page.locator('[data-home-scene-save]');
  await expect(save).toBeDisabled();
  await save.hover();
  await settle(page);
  expectClean(await inspect(page, '[data-home-scene-save]'), 'disabled Save under the pointer');
  await shot(page, 'editor-disabled-320-nl');
});

for (const width of [320, 390]) {
  for (const lang of LANGS) {
    test(`all player fields show their choices at twice the text size (${width}, ${lang})`, async ({
      page,
    }) => {
      const { film } = await openHarness(page, 'home', 'light', lang, width);
      await sceneButton(page, '[data-home-scenes="home"]', film).waitFor();
      await page.locator('[data-home-scenes="home"] [data-home-scenes-edit]').click();
      await page.locator(`[data-home-scene-open="${film}"]`).click();
      await expect(page.locator('[data-home-scene-save]')).toBeEnabled();
      await enlargeText(page);
      const scope = '[data-home-scene-editor]';
      const where = `editor at ${width}, ${lang}, twice the text size`;
      await expectEditorStays(page, where);
      await expectWholeChoices(page, scope, where);
      expectClean(await inspect(page, scope), where);
      const fields = page.locator(
        '[data-home-scene-sets] [data-home-flow-whole], [data-home-scene-media-fields]',
      );
      let i = 0;
      for (const field of await fields.all()) {
        await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await settle(page);
        await page.screenshot({
          path: resolve(SHOTS, `field-${width}-${lang}-${i++}.png`),
          animations: 'disabled',
        });
      }
    });
  }
}

test('on a short screen the whole editor scrolls, from its title to Delete', async ({ page }) => {
  for (const [width, large] of [
    [390, false],
    [390, true],
    [1440, false],
  ] as const) {
    const where = `${width}×460${large ? ', twice the text size' : ''}`;
    const name = `editor-short-${width}${large ? '-large' : ''}`;
    const { film } = await openHarness(page, 'home', 'light', 'en', width, 460);
    await sceneButton(page, '[data-home-scenes="home"]', film).waitFor();
    await page.locator('[data-home-scenes="home"] [data-home-scenes-edit]').click();
    await page.locator(`[data-home-scene-open="${film}"]`).click();
    await page.locator('[data-home-scene-media-step]').first().waitFor();
    if (large) await enlargeText(page);
    else await settle(page);
    // The draft's review adds rows asynchronously. Measure the final scroll range, including those rows.
    await page.locator('[data-home-scene-editor] [data-home-operation-rows]').first().waitFor();
    await expect(page.locator('[data-home-scene-save]')).toBeEnabled();
    const rows = page.locator('[data-home-scene-editor] [data-home-operation-rows]').first();
    expect(await rows.evaluate((el) => el.scrollHeight - el.clientHeight), where).toBeLessThanOrEqual(1);
    const top = await editorFrame(page, 'top');
    expect.soft(top.bodyScrolls, `${where}: what is between doesn't scroll on its own`).toBe(false);
    expect.soft(top.scrolls, `${where}: the dialog scrolls as a whole`).toBe(true);
    expect.soft(top.onScreen, `${where}: the dialog is on the screen`).toBe(true);
    expect
      .soft(top.above, `${where}: at the top, the title keeps the dialog's padding`)
      .toBeGreaterThanOrEqual(-1);
    expect.soft(top.left, `${where}: the title keeps the padding at the left`).toBeGreaterThanOrEqual(-1);
    expect.soft(top.right, `${where}: the title keeps the padding at the right`).toBeGreaterThanOrEqual(-1);
    await shot(page, `${name}-top`);
    const end = await editorFrame(page, 'end');
    expect
      .soft(end.below, `${where}: at the end, Delete keeps the dialog's padding`)
      .toBeGreaterThanOrEqual(-1);
    expectClean(await inspect(page, '[data-home-scene-editor]'), `editor ${where}`);
    await expect(page.locator('[data-home-scene-delete]')).toBeInViewport({ ratio: 1 });
    await shot(page, `${name}-end`);
  }
});

test('once granted, a yes sends every step and the line says it is set', async ({ page }) => {
  const { film } = await openHarness(page, 'granted', 'dark', 'en', 1440);
  const button = sceneButton(page, '[data-home-scenes="home"]', film);
  await button.waitFor();
  await button.click();
  await answerOf(page, 'yes').click();
  await expect(page.locator('[data-home-scenes="home"] [data-home-scene-line] p')).toBeVisible();
  await expect(page.locator('[data-home-scenes="home"] [data-home-scene-outcomes]')).toHaveCount(0);
  await shot(page, 'granted-yes-1440-dark-en');
});

test('a member presses and answers the same question, and changes no steps', async ({ page }) => {
  const { film } = await openHarness(page, 'member', 'light', 'nl', 390);
  const button = sceneButton(page, '[data-home-scenes="home"]', film);
  await button.waitFor();
  await expect(page.locator('[data-home-scenes="home"] [data-home-scenes-edit]')).toHaveCount(0);
  await button.click();
  // Whether a step asks a member is the Home box's to say for them: either it asks, or the press goes and says how.
  const asked = askBox(page).or(page.locator('[data-home-scenes="home"] [data-home-scene-line] p')).first();
  await expect(asked).toBeVisible();
  await settle(page);
  await shot(page, 'member-press-390-light-nl');
  if (await askBox(page).count()) {
    await expect(answerOf(page, 'cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(askBox(page)).toHaveCount(0);
  }
});

test('a Home box at 2.39 shows no mark and never asks', async ({ page }) => {
  const { film } = await openHarness(page, 'older', 'light', 'en', 390);
  const button = sceneButton(page, '[data-home-scenes="home"]', film, false);
  await button.waitFor();
  await settle(page);
  await expect(page.locator('[data-home-scene-media]')).toHaveCount(0);
  await button.click();
  await expect(page.locator('[data-home-scenes="home"] [data-home-scene-line] p')).toBeVisible();
  await expect(askBox(page)).toHaveCount(0);
  await shot(page, 'older-390-light-en');
});
