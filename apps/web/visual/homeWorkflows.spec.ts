/**
 * Climate, water and charging (Home API 2.33), drawn by the harness (`/visual/homeWorkflows.html`: Fern Yard, an
 * invented home, over a stand-in Home box) in light and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop),
 * and at twice the text size: the owner's water with its gaps, queue, run and fault, a control's sheet; a member through
 * a Whombat; a member at home with only the zone controls given to them, among every zone by its saved name; climate;
 * charging with its controls for members and payment requests; the owner's setup draft, one item's
 * form and the dry run; a zone whose own feedback is a flow switch, its form at 2.43 and its row at 2.42 (Home API
 * 2.43); Home's card; the session away and a Home box at 2.32.
 *
 * There are no baselines: these check what a picture can't promise by itself. The page says it rehearses at the top,
 * nothing is wider than the screen, no control's words spill out of it, every control is a 44px target on a phone, text
 * keeps WCAG AA contrast in both themes, focus goes to a sheet's title and back to the button that opened it, and a
 * zone's chosen feedback shows its words whole at twice the text size. Every state is also saved to
 * `tmp/visual/home-workflows/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { fillWords, homeWorkflowsWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-workflows');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area =
  | 'owner'
  | 'member'
  | 'grant'
  | 'climate'
  | 'charging'
  | 'setup'
  | 'card'
  | 'offline'
  | 'older'
  | 'flow'
  | 'older-flow';
const AREA = '[data-home-workflows-area]';
const CONTROL = '[data-household-sheet="workflows-control"]';
const ITEM = '[data-household-sheet="workflows-item"]';
const SETUP = '[data-household-card="workflows-setup"]';
/** Fern Yard's zone whose own feedback is a flow switch in the `flow` areas. */
const LAWN = 'Lawn by the long hedge';

const wordsOf = (lang: Lang) => homeWorkflowsWords(lang === 'nl' ? 'nl-NL' : 'en');

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeWorkflows.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`[data-home-workflows-area="${area}"]`).waitFor();
  if (area === 'card') await page.locator('[data-household-row^="workflows:"]').first().waitFor();
  else if (area !== 'older' && area !== 'offline')
    await page
      .locator('[data-household-card="workflows-summary"] [data-household-row], [data-workflows-gap]')
      .first()
      .waitFor();
  await settle(page);
}

/** The owner's water setup, switched off, with a draft opened from the saved setup and its zones listed. */
async function openDraft(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  const w = wordsOf(lang);
  await openHarness(page, area, theme, lang, width, big);
  const card = page.locator(SETUP);
  await card.getByRole('button', { name: w.show, exact: true }).click();
  await card.getByRole('button', { name: w.setup.start.saved, exact: true }).click();
  await card.locator('[data-workflows-section="zone"]').waitFor();
  return card;
}

async function showMeasurement(field: Locator) {
  await field.evaluate((el) => el.parentElement?.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(field.locator('..')).toBeInViewport({ ratio: 0.95 });
  const actions = field.page().locator(`${ITEM} > :last-child button`);
  await expect(actions).toHaveCount(2);
  for (const action of await actions.all()) await expect(action).toBeInViewport({ ratio: 1 });
}

/**
 * How wide a select must be to show its chosen option's words whole, beside how wide it is. A select's own box always
 * holds its words, cut off or not, so a hidden copy beside it, with only that option and as wide as its content, says
 * what the words need: the same font, padding and arrow.
 */
async function chosenWidth(select: Locator) {
  return select.evaluate((el: HTMLSelectElement) => {
    const words = el.selectedOptions[0]?.text ?? '';
    const copy = el.cloneNode(false) as HTMLSelectElement;
    for (const attr of ['id', 'aria-describedby', 'aria-invalid']) copy.removeAttribute(attr);
    copy.setAttribute('aria-hidden', 'true');
    copy.tabIndex = -1;
    copy.append(new Option(words));
    Object.assign(copy.style, {
      position: 'absolute',
      visibility: 'hidden',
      width: 'max-content',
      minWidth: '0',
      maxWidth: 'none',
    });
    el.after(copy);
    const needs = copy.getBoundingClientRect().width;
    copy.remove();
    return { words, needs, has: el.getBoundingClientRect().width };
  });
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
          if (el.closest(':disabled, [aria-disabled="true"]')) continue;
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

/** The rehearsal stamp at the top, in view without scrolling. */
async function expectRehearsal(page: Page, w: ReturnType<typeof wordsOf>) {
  const stamp = page.locator('[data-workflows-rehearsal]');
  await expect(stamp).toHaveText(w.rehearsal.tag);
  await expect(stamp).toBeInViewport();
  await expect(page.locator('[data-household-notice="rehearsal"]')).toContainText(w.rehearsal.banner);
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`the owner's water fits, reads and says it rehearses (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `owner at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'owner', theme, lang, width);
        await expectRehearsal(page, w);
        await page.locator('[data-workflows-row]').first().waitFor();
        await expect(page.locator('[data-workflows-gap="fault_latched"]')).toHaveCount(1);
        await expect(page.locator('[data-workflows-gap="live_blocked"]')).toHaveCount(1);
        await expect(page.getByRole('button', { name: w.control.action.stopAll, exact: true })).toBeEnabled();
        expectClean(await inspect(page, AREA, width < 720), where);
        await shot(page, `owner-${width}-${theme}-${lang}`);

        // A running control asks how long in its sheet, says it rehearses, and sends nothing until Confirm.
        const run = page.getByRole('button', { name: new RegExp(`^${w.control.action.run} · Veg patch`) });
        await run.click();
        const sheet = page.locator(CONTROL);
        await expect(sheet.locator('h2')).toBeFocused();
        await expect(sheet).toContainText(w.rehearsal.tag);
        await expect(sheet.getByRole('radio').first()).toBeChecked();
        await settle(page, 150);
        expectClean(await inspect(page, CONTROL, width < 720), `${where}, a control`);
        await shot(page, `control-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(run).toBeFocused();
      }
    });

    test(`a member, climate and charging fit and read (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const phone = width < 720;
        await openHarness(page, 'member', theme, lang, width);
        await expectRehearsal(page, w);
        await expect(page.getByRole('button', { name: w.control.action.stopAll, exact: true })).toBeEnabled();
        await expect(page.getByRole('button', { name: new RegExp(`^${w.control.action.run}`) })).toHaveCount(
          0,
        );
        await expect(page.locator(SETUP)).toHaveCount(0);
        expectClean(await inspect(page, AREA, phone), `member at ${width}, ${theme}, ${lang}`);
        await shot(page, `member-${width}-${theme}-${lang}`);

        // A member at home: every zone by its saved name, idle or not, and only the beds' controls given to them.
        await openHarness(page, 'grant', theme, lang, width);
        const zones = page.locator('[data-workflows-zone]');
        await expect(zones).toHaveCount(3);
        await expect(page.locator('[data-workflows-zone="lawn"]')).toContainText('Lawn by the long hedge');
        const beds = page.locator('[data-workflows-zone="beds"]');
        await expect(beds.getByRole('button')).toHaveCount(2);
        await expect(beds).toContainText(w.grants.ops.run);
        for (const id of ['veg-patch', 'lawn'])
          await expect(page.locator(`[data-workflows-zone="${id}"]`).getByRole('button')).toHaveCount(0);
        await expect(page.getByRole('button', { name: w.control.action.stopAll, exact: true })).toBeEnabled();
        await expect(page.locator(SETUP)).toHaveCount(0);
        await expect(page.locator('[data-household-card="workflows-grants"]')).toHaveCount(0);
        expectClean(await inspect(page, AREA, phone), `grant at ${width}, ${theme}, ${lang}`);
        await shot(page, `grant-${width}-${theme}-${lang}`);

        await openHarness(page, 'climate', theme, lang, width);
        await page.locator('[data-household-card="workflows-zones"] [data-workflows-row]').first().waitFor();
        expectClean(await inspect(page, AREA, phone), `climate at ${width}, ${theme}, ${lang}`);
        await shot(page, `climate-${width}-${theme}-${lang}`);

        await openHarness(page, 'charging', theme, lang, width);
        await page.locator('[data-workflows-payment]').first().waitFor();
        await expect(page.locator('[data-household-notice="payments-connection"]')).toContainText(
          w.payments.connection,
        );
        const withheld = page.locator('[data-workflows-payment="withheld"]');
        await expect(withheld.getByRole('button', { name: new RegExp(w.payments.settle) })).toHaveCount(0);
        await expect(page.locator('[data-workflows-person]').first()).toBeVisible();
        expectClean(await inspect(page, AREA, phone), `charging at ${width}, ${theme}, ${lang}`);
        await shot(page, `charging-${width}-${theme}-${lang}`);
      }
    });

    test(`the owner's setup draft, an item's form and the dry run fit and read (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const phone = width < 720;
        const where = `setup at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'setup', theme, lang, width);
        await expect(
          page.getByRole('button', { name: new RegExp(`^${w.gaps.action.review}`) }),
        ).toBeVisible();
        const card = page.locator(SETUP);
        await card.getByRole('button', { name: w.show, exact: true }).click();
        await card.getByRole('button', { name: w.setup.start.saved, exact: true }).click();
        await card.locator('[data-workflows-section="zone"]').waitFor();
        await settle(page, 150);
        expectClean(await inspect(page, SETUP, phone), `${where}, the draft`);
        await shot(page, `draft-${width}-${theme}-${lang}`);

        // A new zone's form: Put in draft with nothing filled in names what is missing and sends nothing.
        const add = card.getByRole('button', {
          name: fillWords(w.setup.addTo, { section: w.setup.sections.zone }),
          exact: true,
        });
        await add.click();
        const sheet = page.locator(ITEM);
        await expect(sheet.locator('h2')).toBeFocused();
        await sheet.getByRole('button', { name: w.setup.form.put, exact: true }).click();
        await expect(sheet.getByRole('alert').first()).toContainText(w.setup.form.problems);
        await expect(sheet.locator('[aria-invalid="true"]').first()).toBeVisible();
        await settle(page, 150);
        expectClean(await inspect(page, ITEM, phone), `${where}, a zone's form`);
        await shot(page, `item-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(add).toBeFocused();

        // The dry run: simulated, changes nothing, and only then Save switched off.
        await card.getByRole('button', { name: w.setup.check.run, exact: true }).click();
        const preview = card.locator('[data-workflows-preview]');
        await preview.waitFor();
        await expect(preview).toContainText(w.rehearsal.simulated);
        await expect(preview.getByRole('button', { name: w.setup.save, exact: true })).toBeEnabled();
        await settle(page, 150);
        expectClean(await inspect(page, SETUP, phone), `${where}, the dry run`);
        await shot(page, `preview-${width}-${theme}-${lang}`);
      }
    });

    test(`a zone's flow switch: its form at 2.43, and its row at 2.42 (${theme}, ${lang})`, async ({
      page,
    }) => {
      const w = wordsOf(lang);
      const flow = w.choiceHint.zoneMeasures.flow;
      const position = w.choiceHint.zoneMeasures.position;
      for (const width of WIDTHS) {
        const phone = width < 720;
        const where = `flow at ${width}, ${theme}, ${lang}`;
        let card = await openDraft(page, 'flow', theme, lang, width);
        const edit = card.getByRole('button', {
          name: fillWords(w.setup.editOf, { item: LAWN }),
          exact: true,
        });

        // The lawn's own feedback is a flow switch: its form says so, chosen, with what that does under it.
        await edit.click();
        const sheet = page.locator(ITEM);
        await expect(sheet.locator('h2')).toBeFocused();
        const measures = sheet.getByRole('combobox', { name: w.field.measures, exact: true });
        await expect(measures).toHaveValue('flow');
        await expect(measures.locator('option:checked')).toHaveText(w.choice.zoneMeasures.flow);
        await expect(measures.locator('option')).toHaveText([
          w.choice.zoneMeasures.position,
          w.choice.zoneMeasures.flow,
        ]);
        await expect(measures).toHaveAccessibleDescription(flow);
        await expect(sheet.getByText(flow, { exact: true })).toBeVisible();
        await showMeasurement(measures);
        await settle(page, 150);
        expectClean(await inspect(page, ITEM, phone), `${where}, the lawn's form`);
        await shot(page, `flow-${width}-${theme}-${lang}`);

        // The valve's position instead: its own words take the flow switch's place.
        await measures.selectOption('position');
        await expect(measures).toHaveValue('position');
        await expect(measures.locator('option:checked')).toHaveText(w.choice.zoneMeasures.position);
        await expect(measures).toHaveAccessibleDescription(position);
        await expect(sheet.getByText(position, { exact: true })).toBeVisible();
        await expect(sheet.getByText(flow, { exact: true })).toHaveCount(0);
        await showMeasurement(measures);
        await settle(page, 150);
        expectClean(await inspect(page, ITEM, phone), `${where}, the lawn's form at the valve's position`);
        await shot(page, `flow-position-${width}-${theme}-${lang}`);

        // Cancel puts nothing in the draft: focus goes back to Edit, and the lawn is still a flow switch.
        await sheet.getByRole('button', { name: w.setup.form.cancel, exact: true }).click();
        await expect(sheet).toHaveCount(0);
        await expect(edit).toBeFocused();
        await edit.click();
        await expect(measures).toHaveValue('flow');
        await expect(measures).toHaveAccessibleDescription(flow);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(edit).toBeFocused();

        // Agreed at 2.42 the lawn can't be said as a flow switch: no form for it, only Remove and why.
        card = await openDraft(page, 'older-flow', theme, lang, width);
        const zones = card.locator('[data-workflows-section="zone"]');
        await expect(zones.getByText(w.setup.newerBox, { exact: true })).toHaveCount(1);
        await expect(zones.getByText(w.setup.newerBox, { exact: true })).toBeVisible();
        await expect(
          card.getByRole('button', { name: fillWords(w.setup.editOf, { item: LAWN }), exact: true }),
        ).toHaveCount(0);
        await expect(
          card.getByRole('button', { name: fillWords(w.setup.removeOf, { item: LAWN }), exact: true }),
        ).toBeEnabled();
        await settle(page, 150);
        expectClean(await inspect(page, SETUP, phone), `${where}, the draft at 2.42`);
        await shot(page, `flow-older-${width}-${theme}-${lang}`);

        // The veg patch's feedback is its valve's position: its form is there, without the choice.
        const veg = card.getByRole('button', {
          name: fillWords(w.setup.editOf, { item: 'Veg patch' }),
          exact: true,
        });
        await veg.click();
        await expect(sheet.locator('h2')).toBeFocused();
        await expect(sheet.getByRole('combobox', { name: w.field.reading, exact: true })).toBeVisible();
        await expect(sheet.getByRole('combobox', { name: w.field.measures, exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(veg).toBeFocused();
      }
    });
  }
}

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  const w = wordsOf('nl');
  for (const theme of THEMES) {
    for (const area of ['owner', 'grant', 'charging'] as const) {
      await openHarness(page, area, theme, 'nl', 390, true);
      expectClean(await inspect(page, AREA, true), `${area}, large text, ${theme}`);
      await shot(page, `${area}-large-${theme}`);
    }
    await openHarness(page, 'setup', theme, 'nl', 390, true);
    const card = page.locator(SETUP);
    await card.getByRole('button', { name: w.show, exact: true }).click();
    await card.getByRole('button', { name: w.setup.start.saved, exact: true }).click();
    await card.locator('[data-workflows-section="zone"]').waitFor();
    await card
      .getByRole('button', {
        name: fillWords(w.setup.addTo, { section: w.setup.sections.zone }),
        exact: true,
      })
      .click();
    await page.locator(`${ITEM} h2`).waitFor();
    await settle(page, 150);
    expectClean(await inspect(page, ITEM, true), `a zone's form, large text, ${theme}`);
    await shot(page, `item-large-${theme}`);

    // A flow switch's long Dutch words wrap inside the form.
    const flow = await openDraft(page, 'flow', theme, 'nl', 390, true);
    await flow.getByRole('button', { name: fillWords(w.setup.editOf, { item: LAWN }), exact: true }).click();
    await page.locator(`${ITEM} h2`).waitFor();
    await expect(page.locator(ITEM).getByText(w.choiceHint.zoneMeasures.flow, { exact: true })).toBeVisible();
    await showMeasurement(page.locator(ITEM).getByRole('combobox', { name: w.field.measures, exact: true }));
    await settle(page, 150);
    expectClean(await inspect(page, ITEM, true), `the lawn's flow switch, large text, ${theme}`);
    await shot(page, `flow-large-${theme}`);
  }
});

test("at twice the text size a zone's chosen feedback shows its words whole on a phone", async ({ page }) => {
  for (const lang of LANGS) {
    const w = wordsOf(lang);
    const card = await openDraft(page, 'flow', 'light', lang, 390, true);
    await card.getByRole('button', { name: fillWords(w.setup.editOf, { item: LAWN }), exact: true }).click();
    const sheet = page.locator(ITEM);
    await expect(sheet.locator('h2')).toBeFocused();
    const measures = sheet.getByRole('combobox', { name: w.field.measures, exact: true });
    await expect(measures).toHaveValue('flow');
    for (const option of ['flow', 'position'] as const) {
      await measures.selectOption(option);
      await expect(measures.locator('option:checked')).toHaveText(w.choice.zoneMeasures[option]);
      await expect(measures).toHaveAccessibleDescription(w.choiceHint.zoneMeasures[option]);
      await showMeasurement(measures);
      await settle(page, 150);
      const { words, needs, has } = await chosenWidth(measures);
      const said = `${lang}, ${option}: “${words}” needs ${Math.ceil(needs)}px of the select's ${Math.floor(has)}px`;
      expect.soft(needs, said).toBeLessThanOrEqual(has + 0.5);
      await shot(page, `measures-large-${option}-${lang}`);
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  }
});

test("Home's card lists the three families; away and at 2.32 nothing is asked", async ({ page }) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'card', 'light', 'en', width);
    await expect(page.locator('[data-household-row^="workflows:"]')).toHaveCount(3);
    await expect(page.locator('[data-household-card="workflows"]')).toContainText(w.rehearsal.tag);
    expectClean(await inspect(page, AREA, width < 720), `card at ${width}`);
    await shot(page, `card-${width}`);

    await openHarness(page, 'offline', 'dark', 'en', width);
    await expect(page.locator('[data-household-notice="offline"]')).toContainText(w.offline);
    await expectRehearsal(page, w);
    await shot(page, `offline-${width}`);

    await openHarness(page, 'older', 'dark', 'en', width);
    await expect(page.locator('[data-household-notice="older"]')).toContainText(w.older);
    await expect(page.locator('[data-workflows-family]')).toHaveCount(0);
    await shot(page, `older-${width}`);
  }
});
