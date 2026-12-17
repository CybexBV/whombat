/**
 * The owner's online accounts in Settings and the maintenance review, a tab of What still needs Home Assistant (Home
 * API 2.35), drawn by the harness (`/visual/homeOnlineMaintenance.html`: Birch Row, an invented home over a stand-in
 * Home box, with no provider, account or Home Assistant behind it) in light and dark, English and Dutch, at 390 (a
 * phone) and 1440 (a desktop), and at twice the text size: the accounts with the plain word that the Home box can't
 * sign in yet, the Add and Revoke sheets, the review's totals and jobs with a job's steps open, and the routes, roles
 * and older Home box where nothing is shown or asked.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, focus goes to a sheet's title and back to the button that opened it, and no call is made where none may be.
 * Every state is also saved to `tmp/visual/home-online-maintenance/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeMaintenanceReviewWords, homeOnlineWords } from '@whombat/client/home-box-app';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-online-maintenance');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area =
  | 'online'
  | 'online-relay'
  | 'online-offline'
  | 'maintenance'
  | 'maintenance-admin'
  | 'maintenance-relay'
  | 'older';
const ONLINE = '[data-household-card="online-accounts"]';
const ADD = '[data-household-sheet="online-add"]';
const REVOKE = '[data-household-sheet="online-revoke"]';
const REVIEW = '[data-home-maintenance="review"]';
const KITCHEN = 'Birch Row kitchen';
const PRUNE = 'Prune old history every night';
const BACKUP = 'Back up at night and reload the automations afterwards';

const locale = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');
const onlineWords = (lang: Lang) => homeOnlineWords(locale(lang));
const reviewWords = (lang: Lang) => homeMaintenanceReviewWords(locale(lang));

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeOnlineMaintenance.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`[data-home-online-area="${area}"]`).waitFor();
  if (area === 'online') await page.locator(`${ONLINE} [data-online-account]`).first().waitFor();
  else if (area.startsWith('maintenance'))
    await page.locator(`${REVIEW} [data-home-maintenance-row]`).first().waitFor();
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

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`the owner's online accounts fit and read (${theme}, ${lang})`, async ({ page }) => {
      const w = onlineWords(lang);
      for (const width of WIDTHS) {
        const where = `online at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'online', theme, lang, width);
        await expect(page.locator(`${ONLINE} [data-online-account]`)).toHaveCount(3);
        // Plainly: this Home box can't sign in to an account yet.
        await expect(page.locator('[data-household-notice="online-sign-in"]')).toContainText(w.signIn.title);
        await expect(page.getByRole('switch', { name: w.box.label })).toBeChecked();
        // A revoked account can only be forgotten; an active one renewed or revoked.
        await expect(
          page.getByRole('button', { name: fillWords(w.act.of, { action: w.act.revoke, label: KITCHEN }) }),
        ).toBeEnabled();
        await expect(page.locator('[data-online-account] img')).toHaveCount(0);
        await expect(page.locator('[data-online-fresh="true"]')).toHaveCount(1);
        await expect(page.locator('[data-online-failure]')).toHaveCount(1);
        expectClean(await inspect(page, ONLINE, width < 720), where);
        await shot(page, `online-${width}-${theme}-${lang}`);

        // Add: nothing picked for the owner, and pressing Add names what is missing. Nothing is sent.
        const add = page.getByRole('button', { name: w.act.add, exact: true });
        await add.click();
        const sheet = page.locator(ADD);
        await expect(sheet.locator('h2')).toBeFocused();
        await expect(sheet.locator('input:checked')).toHaveCount(0);
        await sheet.getByRole('button', { name: w.form.add, exact: true }).click();
        for (const what of ['label', 'scopes', 'days', 'budget'] as const)
          await expect(sheet).toContainText(w.form.choose[what]);
        await settle(page, 150);
        expectClean(await inspect(page, ADD, width < 720), `${where}, Add`);
        await shot(page, `online-add-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(add).toBeFocused();

        // Revoke asks first.
        await page
          .getByRole('button', { name: fillWords(w.act.of, { action: w.act.revoke, label: KITCHEN }) })
          .click();
        const revoke = page.locator(REVOKE);
        await expect(revoke.locator('h2')).toBeFocused();
        await settle(page, 150);
        expectClean(await inspect(page, REVOKE, width < 720), `${where}, Revoke`);
        await shot(page, `online-revoke-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(revoke).toHaveCount(0);
        expect(await calls(page)).not.toContain('online.set');
      }
    });

    test(`the maintenance review fits and reads (${theme}, ${lang})`, async ({ page }) => {
      const w = reviewWords(lang);
      for (const width of WIDTHS) {
        const where = `maintenance at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'maintenance', theme, lang, width);
        await expect(page.locator(`${REVIEW} [data-home-maintenance-row]`)).toHaveCount(4);
        await expect(page.locator('[data-home-maintenance-skipped]')).toHaveCount(1);
        // What stays with Home Assistant has nothing to confirm; a confirmed job can be withdrawn.
        await expect(
          page.getByRole('button', { name: fillWords(w.act.of, { action: w.act.confirm, name: PRUNE }) }),
        ).toBeEnabled();
        await expect(
          page.getByRole('button', { name: fillWords(w.act.of, { action: w.act.withdraw, name: BACKUP }) }),
        ).toBeEnabled();
        await expect(
          page.locator('[data-home-maintenance-row="lp_birchcleanupfile"] [data-home-maintenance-confirm]'),
        ).toHaveCount(0);
        const backup = page.locator('[data-home-maintenance-row="lo_birchbackupnight"]');
        await backup
          .getByRole('button', { name: fillWords(w.act.of, { action: w.act.details, name: BACKUP }) })
          .click();
        await expect(backup.locator('[data-home-maintenance-steps]')).toContainText(w.reasons.own_backups);
        await settle(page, 150);
        expectClean(await inspect(page, REVIEW, width < 720), where);
        await shot(page, `maintenance-${width}-${theme}-${lang}`);
      }
    });
  }
}

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'online', theme, 'nl', 390, true);
    expectClean(await inspect(page, ONLINE, true), `online, large text, ${theme}`);
    await shot(page, `online-large-${theme}`);
    await openHarness(page, 'maintenance', theme, 'nl', 390, true);
    expectClean(await inspect(page, REVIEW, true), `maintenance, large text, ${theme}`);
    await shot(page, `maintenance-large-${theme}`);
  }
});

test('away from home nothing is asked, an admin confirms nothing, and 2.34 shows neither', async ({
  page,
}) => {
  const ow = onlineWords('en');
  const rw = reviewWords('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'online-relay', 'light', 'en', width);
    await expect(page.locator('[data-household-notice="online-away-route"]')).toContainText(ow.access.route);
    await expect(page.locator('[data-online-account]')).toHaveCount(0);
    expect(await calls(page)).not.toContain('online');
    expectClean(await inspect(page, ONLINE, width < 720), `online through a Whombat at ${width}`);
    await shot(page, `online-relay-${width}`);

    await openHarness(page, 'online-offline', 'dark', 'en', width);
    await expect(page.locator('[data-household-notice="online-away-offline"]')).toContainText(
      ow.access.offline,
    );
    expect(await calls(page)).toEqual([]);
    await shot(page, `online-offline-${width}`);

    await openHarness(page, 'maintenance-admin', 'light', 'en', width);
    await expect(page.locator('[data-home-maintenance-why="admin"]')).toHaveText(rw.access.admin);
    await expect(page.locator('[data-home-maintenance-confirm]')).toHaveCount(0);
    expectClean(await inspect(page, REVIEW, width < 720), `maintenance as an admin at ${width}`);
    await shot(page, `maintenance-admin-${width}`);

    await openHarness(page, 'maintenance-relay', 'dark', 'en', width);
    await expect(page.locator('[data-home-maintenance-why="route"]')).toHaveText(rw.access.route);
    await expect(page.locator('[data-home-maintenance-confirm]')).toHaveCount(0);
    await shot(page, `maintenance-relay-${width}`);

    await openHarness(page, 'older', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(ONLINE)).toHaveCount(0);
    await expect(page.locator('[data-home-maintenance]')).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
    await shot(page, `older-${width}`);
  }
});
