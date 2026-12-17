/**
 * Players and screens on Home and an automation's player and screen review (Home API 2.35), drawn by the harness
 * (`/visual/homeMedia.html`: Larkspur Lane, an invented home, over a stand-in Home box) in light and dark, English and
 * Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size: the players card under Around the house, a
 * speaker's sheet with its volume, radio and playing together, a projector set to “Ask me” asking before it sends, a
 * projection screen's moves, an automation's review with its grant lengths (none chosen), through a Whombat (granting
 * waits for the home network; a step that blocks; a grant that ended), the session away and a Home box at 2.34.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, the players card is drawn as Around the house is, and focus goes to the sheet's title, to an “Ask me”
 * question's yes, and back to the row that opened the sheet. Every state is also saved to `tmp/visual/home-media/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { homeMediaWords } from '@whombat/client/home-box';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows, type TextPicks } from './support/largeText';

const SHOTS = resolve(OUT, 'home-media');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'home' | 'relay' | 'offline' | 'older' | 'rule' | 'ruleRelay';
const CARD = '[data-household-card="media"]';
const AROUND = '[data-household-card="around"]';
const SHEET = '[data-household-sheet="media-player"]';
const REVIEW = '[data-home-media-review]';

const wordsOf = (lang: Lang) => homeMediaWords(lang === 'nl' ? 'nl-NL' : 'en');

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeMedia.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`[data-home-media-area="${area}"]`).waitFor();
  if (area === 'rule' || area === 'ruleRelay')
    await page.locator(`${REVIEW} [data-home-media-step]`).first().waitFor();
  else if (area !== 'older' && area !== 'offline')
    await page.locator(`${CARD} [data-household-row^="media:"]`).first().waitFor();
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

type Prop =
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius';
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

async function styleOf(found: Locator, props: readonly Prop[]) {
  return found.first().evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props) out[p] = cs.getPropertyValue(p);
    return out;
  }, props);
}

/** The players card drawn as Around the house above it: the same computed styles, side by side. */
async function expectDrawnAsAround(page: Page, where: string) {
  const pairs: [string, Locator, Locator, readonly Prop[]][] = [
    ['card', page.locator(CARD), page.locator(AROUND), SURFACE],
    ['title', page.locator(`${CARD} h2`), page.locator(`${AROUND} h2`), TYPE],
    [
      'row title',
      page.locator(`${CARD} [data-household-row] strong`),
      page.locator(`${AROUND} [data-household-row] strong`),
      TYPE,
    ],
  ];
  for (const [label, mine, theirs, props] of pairs) {
    const [got, want] = [await styleOf(mine, props), await styleOf(theirs, props)];
    expect.soft(got, `${where}: the players ${label} drawn as Around the house`).toEqual(want);
  }
}

const row = (page: Page, name: string) =>
  page.locator(`${CARD} [data-household-row^="media:"]`).filter({ hasText: name });

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`players on Home fit, read and match the card above (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `home at ${width}, ${theme}, ${lang}`;
        const phone = width < 720;
        await openHarness(page, 'home', theme, lang, width);
        await expect(page.locator(`${CARD} [data-household-row^="media:"]`)).toHaveCount(6);
        await expect(page.locator(`${CARD} [data-household-row^="media-group:"]`)).toHaveCount(1);
        expectClean(await inspect(page, CARD, phone), where);
        await expectDrawnAsAround(page, where);
        await shot(page, `home-${width}-${theme}-${lang}`);

        // A speaker: focus on the sheet's title, its volume under its ceiling, its stations, playing together.
        const speaker = row(page, 'Lounge speaker');
        await speaker.click();
        const sheet = page.locator(SHEET);
        await expect(sheet.locator('h2')).toBeFocused();
        const join = sheet.locator('[data-media-join]');
        await expect(join).toHaveCount(1);
        await expect(join.getByRole('checkbox', { name: 'Lounge radio' })).toBeVisible();
        await expect(join.getByRole('checkbox')).toHaveCount(1);
        await expect(join).not.toContainText('Kitchen radio');
        await expect(sheet.getByRole('button', { name: new RegExp(w.control.on) })).toHaveCount(0);
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, a speaker`);
        await shot(page, `speaker-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(speaker).toBeFocused();

        // A projector set to “Ask me”: the question takes the focus at its yes, and Cancel sends nothing.
        await row(page, 'Cinema projector').click();
        await sheet.getByRole('button', { name: new RegExp(w.control.on) }).click();
        const ask = sheet.locator('[data-household-notice="media-ask"]');
        await expect(ask).toBeVisible();
        await expect(ask.getByRole('button', { name: w.control.askYes })).toBeFocused();
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, asking first`);
        await shot(page, `ask-${width}-${theme}-${lang}`);
        await ask.getByRole('button', { name: w.control.askNo }).click();
        await expect(ask).toHaveCount(0);
        await page.keyboard.press('Escape');

        // A projection screen and a player that isn't connected.
        await row(page, 'Cinema screen').click();
        await expect(sheet.getByRole('button', { name: new RegExp(w.control.deploy) })).toBeEnabled();
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, a screen`);
        await shot(page, `screen-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await row(page, 'Porch speaker').click();
        await expect(sheet).toContainText(w.control.offlineOne);
        await expect(sheet.getByRole('button', { name: new RegExp(w.control.mute) }).first()).toBeDisabled();
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, not connected`);
        await shot(page, `offline-one-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
      }
    });

    test(`an automation's players and screens fit and read (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `review at ${width}, ${theme}, ${lang}`;
        const phone = width < 720;
        await openHarness(page, 'rule', theme, lang, width);
        const card = page.locator(REVIEW);
        await expect(card.locator('[data-home-media-step]')).toHaveCount(3);
        await expect(card.locator('input[type="radio"]:checked')).toHaveCount(0);
        await expect(card.getByRole('button', { name: w.review.grantAgain })).toBeDisabled();
        expectClean(await inspect(page, REVIEW, phone), where);
        await shot(page, `rule-${width}-${theme}-${lang}`);
        await card.getByRole('button', { name: w.review.revoke }).click();
        await expect(card.locator('[data-home-media-revoke-ask]')).toBeVisible();
        await settle(page, 150);
        expectClean(await inspect(page, REVIEW, phone), `${where}, revoking`);
        await shot(page, `revoke-${width}-${theme}-${lang}`);

        await openHarness(page, 'ruleRelay', theme, lang, width);
        await expect(card.locator('[data-home-media-blocks]')).toBeVisible();
        await expect(card.locator('[data-home-media-grant="expired"]')).toBeVisible();
        await expect(card.locator('input[type="radio"]')).toHaveCount(0);
        expectClean(await inspect(page, REVIEW, phone), `${where}, through a Whombat`);
        await shot(page, `rule-relay-${width}-${theme}-${lang}`);
      }
    });
  }
}

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'home', theme, 'nl', 390, true);
    expectClean(await inspect(page, CARD, true), `home, large text, ${theme}`);
    await shot(page, `home-large-${theme}`);
    await row(page, 'Lounge speaker').click();
    await settle(page, 150);
    expectClean(await inspect(page, SHEET, true), `speaker, large text, ${theme}`);
    await shot(page, `speaker-large-${theme}`);
    await openHarness(page, 'rule', theme, 'nl', 390, true);
    expectClean(await inspect(page, REVIEW, true), `review, large text, ${theme}`);
    await shot(page, `rule-large-${theme}`);
  }
});

/**
 * An automation's player review at twice the text size: its card head, steps, grant and form are drawn by Home's shared
 * card, note and button pieces, which must grow with the reader's text as the players' own words do.
 */
const REVIEW_GROWS: TextPicks = {
  "the card's title": `${REVIEW} h3`,
  'the line under it': `${REVIEW} h3 + small`,
  'Read again': '[data-home-media-again]',
  "a step's place": `${REVIEW} [data-home-media-step] > span:first-child`,
  "a step's action": `${REVIEW} [data-home-media-step] > span:nth-child(2)`,
  'what the steps reach': `${REVIEW} [data-home-media-steps] + p`,
  "the grant's state": '[data-home-media-grant] > span',
  'how long': '[data-home-media-days] legend',
  'a length': '[data-home-media-days] label > span',
  'the grant note': '[data-home-media-days] p',
  Grant: '[data-home-media-grant-send]',
  Revoke: '[data-home-media-revoke]',
};

for (const lang of LANGS) {
  test(`an automation's players review grows with the reader's text size and still fits a phone (${lang})`, async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const where = `review, large text, ${theme}, ${lang}`;
      await openHarness(page, 'rule', theme, lang, 390);
      const sizes = await expectTextGrows(page, REVIEW_GROWS, where);
      writeFileSync(resolve(SHOTS, `rule-large-text-sizes-${theme}-${lang}.txt`), `${sizes.join('\n')}\n`);
      expectClean(await inspect(page, REVIEW, true), where);
      await shot(page, `rule-grown-${theme}-${lang}`);
    }
  });
}

test('through a Whombat it still sends once, away nothing is asked, and 2.34 shows no players', async ({
  page,
}) => {
  for (const width of WIDTHS) {
    await openHarness(page, 'relay', 'light', 'en', width);
    await expect(page.locator(`${CARD} [data-household-row^="media:"]`)).toHaveCount(6);
    expectClean(await inspect(page, CARD, width < 720), `relay at ${width}`);
    await shot(page, `relay-${width}`);

    await openHarness(page, 'offline', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(CARD)).toHaveCount(0);
    await shot(page, `offline-${width}`);

    await openHarness(page, 'older', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(CARD)).toHaveCount(0);
    await expect(page.locator(AROUND)).toHaveCount(1);
    await shot(page, `older-${width}`);
  }
});
