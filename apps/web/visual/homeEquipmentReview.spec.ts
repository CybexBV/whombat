/**
 * The owner's equipment review on Energy (Home API 2.37), drawn by the harness (`/visual/homeEquipmentReview.html`:
 * invented equipment on the client's made-up Home box, with no Victron, charger, ventilation or Home box behind it) in
 * light and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size: where each
 * device stands, the charger's review with nothing chosen for the owner and what to fix, its preview with the serial
 * masked and Confirm shut until every part is ticked, a fresh Home box where all three wait, pins that no longer hold,
 * and the roles, route and older Home box where nothing is shown or asked.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, the keyboard goes to a panel's title and back, and no call is made where none may be. Every state is also
 * saved to `tmp/visual/home-equipment-review/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeEquipmentReviewWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-equipment-review');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'owner' | 'fresh' | 'invalid' | 'admin' | 'relay' | 'older';
const CARD = '[data-home-equipment]';
/** What the owner reads off the made-up car charger. */
const CHARGER = { profile: 'victron-evcs-32a-v2', model: '49187', serial: 'HQ2231XYZ7Q', firmware: '1.27' };

const locale = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');
const words = (lang: Lang) => homeEquipmentReviewWords(locale(lang));

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeEquipmentReview.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`[data-home-equipment-area="${area}"]`).waitFor();
  if (area === 'owner' || area === 'fresh' || area === 'invalid')
    await page.locator(`${CARD} [data-home-equipment-device]`).first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

const calls = (page: Page) => page.evaluate(() => window.__homeCalls);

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
          // The disabled Confirm button still names the action the owner is reviewing.
          if (el.closest(':disabled, [aria-disabled="true"]') && !el.matches('[data-home-equipment-confirm]'))
            continue;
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

/** Opens the charger's review and fills it in as the unit shows it, both writes allowed. */
async function fillCharger(page: Page, lang: Lang) {
  const w = words(lang);
  await page
    .getByRole('button', { name: fillWords(w.act.reviewOf, { device: w.devices.carCharger }) })
    .click();
  const panel = page.locator('[data-home-equipment-panel="form"]');
  await expect(panel.locator('h4')).toBeFocused();
  await panel.locator(`[data-home-equipment-profile="${CHARGER.profile}"] input`).check();
  await panel.getByLabel(w.form.model, { exact: true }).fill(CHARGER.model);
  await panel.getByLabel(w.form.serial, { exact: true }).fill(CHARGER.serial);
  await panel.getByLabel(w.form.firmware, { exact: true }).fill(CHARGER.firmware);
  for (const word of ['charging', 'current'])
    await panel.locator(`[data-home-equipment-write="${word}"] [data-home-equipment-mark="allow"]`).check();
  return panel;
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`the equipment review fits and reads (${theme}, ${lang})`, async ({ page }) => {
      const w = words(lang);
      for (const width of WIDTHS) {
        const where = `owner at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'owner', theme, lang, width);
        await expect(page.locator(`${CARD} [data-home-equipment-device]`)).toHaveCount(3);
        await expect(page.locator('[data-home-equipment-review]')).toHaveCount(1);
        expectClean(await inspect(page, CARD, width < 720), where);
        await shot(page, `owner-${width}-${theme}-${lang}`);

        // Nothing is chosen for the owner, and Preview names what is missing. Nothing is sent.
        const review = page.getByRole('button', {
          name: fillWords(w.act.reviewOf, { device: w.devices.carCharger }),
        });
        await review.click();
        const form = page.locator('[data-home-equipment-panel="form"]');
        await expect(form.locator('h4')).toBeFocused();
        await expect(form.locator('input:checked')).toHaveCount(0);
        await form.locator('[data-home-equipment-preview]').click();
        await expect(form.locator('[data-home-equipment-fix]')).toBeVisible();
        await settle(page, 150);
        expectClean(await inspect(page, CARD, width < 720), `${where}, form`);
        await shot(page, `form-${width}-${theme}-${lang}`);
        await form.getByRole('button', { name: w.act.cancel, exact: true }).click();
        await expect(review).toBeFocused();

        // The preview: the serial masked, every write's bounds, Confirm shut until each part is ticked.
        await fillCharger(page, lang);
        await page.locator('[data-home-equipment-preview]').click();
        const preview = page.locator('[data-home-equipment-panel="preview"]');
        await expect(preview.locator('h4')).toBeFocused();
        await expect(preview).not.toContainText(CHARGER.serial);
        await expect(preview.locator('[data-home-equipment-allowed]')).toHaveCount(2);
        await expect(preview.locator('[data-home-equipment-confirm]')).toBeDisabled();
        await settle(page, 150);
        expectClean(await inspect(page, CARD, width < 720), `${where}, preview`);
        await shot(page, `preview-${width}-${theme}-${lang}`);
        expect(await calls(page)).toContain('equipment.review');
      }
    });
  }
}

test('Confirm opens only after every part is ticked, and the charger is pinned', async ({ page }) => {
  await openHarness(page, 'owner', 'light', 'en', 1440);
  await fillCharger(page, 'en');
  await page.locator('[data-home-equipment-preview]').click();
  const preview = page.locator('[data-home-equipment-panel="preview"]');
  const confirm = preview.locator('[data-home-equipment-confirm]');
  await preview.locator('[data-home-equipment-tick="write:charging"]').check();
  await expect(confirm).toBeDisabled();
  await preview.locator('[data-home-equipment-tick="write:current"]').check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.locator('[data-home-equipment-device="car-charger"]')).toHaveAttribute(
    'data-home-equipment-status',
    'pinned',
  );
  const said = page.locator('[data-home-equipment-said="saved"]');
  await expect(said).toBeFocused();
  await expect(said).toHaveAttribute('role', 'status');
  await shot(page, 'saved');
});

test('a fresh Home box and pins that no longer hold read plainly', async ({ page }) => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openHarness(page, 'fresh', theme, 'nl', width);
      await expect(page.locator('[data-home-equipment-review]')).toHaveCount(3);
      // The ventilation's profile asks only the model: the others may be said to show none.
      await page
        .getByRole('button', {
          name: fillWords(words('nl').act.reviewOf, { device: words('nl').devices.ventilation }),
        })
        .click();
      await page
        .locator('[data-home-equipment-panel="form"] [data-home-equipment-profile] input')
        .first()
        .check();
      await expect(page.locator('[data-home-equipment-none]')).toHaveCount(2);
      expectClean(await inspect(page, CARD, width < 720), `fresh at ${width}, ${theme}`);
      await shot(page, `fresh-${width}-${theme}`);

      await openHarness(page, 'invalid', theme, 'nl', width);
      await expect(page.locator('[data-home-equipment-review]')).toHaveCount(0);
      await expect(page.locator('[data-home-equipment-status="invalid"]')).toHaveCount(2);
      expectClean(await inspect(page, CARD, width < 720), `invalid at ${width}, ${theme}`);
      await shot(page, `invalid-${width}-${theme}`);
    }
  }
});

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'owner', theme, 'nl', 390, true);
    expectClean(await inspect(page, CARD, true), `owner, large text, ${theme}`);
    await shot(page, `owner-large-${theme}`);
    await fillCharger(page, 'nl');
    expectClean(await inspect(page, CARD, true), `form, large text, ${theme}`);
    await page.locator('[data-home-equipment-preview]').click();
    await page.locator('[data-home-equipment-panel="preview"]').waitFor();
    expectClean(await inspect(page, CARD, true), `preview, large text, ${theme}`);
    const profile = page.locator('[data-home-equipment-identity="profile"]');
    expect(await profile.evaluate((el) => el.clientWidth)).toBeGreaterThan(260);
    await shot(page, `preview-large-${theme}`);
  }
});

test('an admin, the owner away from home and a 2.36 Home box see nothing and ask nothing', async ({
  page,
}) => {
  for (const area of ['admin', 'relay', 'older'] as const) {
    for (const width of WIDTHS) {
      await openHarness(page, area, 'dark', 'en', width);
      await settle(page, 300);
      await expect(page.locator(CARD)).toHaveCount(0);
      expect(await calls(page)).toEqual([]);
      await shot(page, `${area}-${width}`);
    }
  }
});
