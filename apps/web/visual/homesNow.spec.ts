/**
 * Your homes from Whombat, in fixture mode with the made-up Home box (Linden Lane, `whombat:fixture-homeboxes`): the
 * sidebar's Your homes under the places, and the Inbox's card of each home as its own session says now, with its
 * readings, rooms and the doors into Home's pages. Light and dark, English and Dutch, at 1440 and 390.
 *
 * There is no mock for this card and no baseline: these check what a picture can't promise by itself. The card and
 * the sidebar's homes show only with a home, every door is an address of the home's own page that carries no reading,
 * nothing is wider than the screen, no door's words or icon are squeezed, every control is a 44px target on a phone
 * and text keeps WCAG AA contrast. With
 * `HOMES_NOW_SHOTS=<folder>` each state is also saved there as a picture, for reviewers.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOMES_NOW_SHOTS ? resolve(process.env.HOMES_NOW_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const WIDTHS = [1440, 390] as const;
const LANGS = ['en', 'nl'] as const;

async function open(page: Page, theme: Theme, width: number, lang: 'en' | 'nl', homes: boolean) {
  await page.addInitScript((on) => {
    if (on) {
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-box-health', 'attention');
    }
  }, homes);
  await openApp(page, { path: `/inbox${lang === 'nl' ? '?lang=nl' : ''}`, theme, width });
  await settle(page);
}

/** Parts past the screen's right edge, controls under 44px on a phone, and text under AA contrast, in `scope`. */
async function inspect(page: Page, scope: string, phone: boolean) {
  return page.evaluate(
    ({ scope, phone }) => {
      const root = document.querySelector<HTMLElement>(scope);
      if (!root) return { wide: ['no card'], spilled: [], small: [], faint: [] };
      const width = document.documentElement.clientWidth;
      const name = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const wide: string[] = [];
      const spilled: string[] = [];
      const small: string[] = [];
      const faint: string[] = [];
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > width + 0.5) wide.push(name(el));
      }
      for (const el of root.querySelectorAll<HTMLElement>('a[data-home-door], a[data-home-room]')) {
        if (el.scrollWidth > el.clientWidth + 1) spilled.push(name(el));
        const icon = el.querySelector('svg')?.getBoundingClientRect();
        if (icon && icon.width < 15) spilled.push(`${name(el)} icon ${icon.width}`);
      }
      if (phone) {
        for (const el of root.querySelectorAll<HTMLElement>('a[data-home-door], a[data-home-room]')) {
          const r = el.getBoundingClientRect();
          if (r.height < 44) small.push(`${name(el)} ${r.height}`);
        }
      }
      const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r = 0, g = 0, b = 0]: number[]) => {
        const c = [r, g, b].map((v) => {
          const x = v / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
      };
      const behind = (el: HTMLElement | null): number[] => {
        for (let at = el; at; at = at.parentElement) {
          const [r, g, b, a = 1] = rgb(getComputedStyle(at).backgroundColor);
          if (a > 0.5 && r !== undefined) return [r, g ?? 0, b ?? 0];
        }
        return [255, 255, 255];
      };
      for (const el of root.querySelectorAll<HTMLElement>('h2, h3, p, a, span, dt, dd')) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
        const fg = lum(rgb(getComputedStyle(el).color));
        const bg = lum(behind(el));
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (ratio < 4.5) faint.push(`${name(el)} ${ratio.toFixed(2)}`);
      }
      return { wide, spilled, small, faint };
    },
    { scope, phone },
  );
}

test.describe('your homes from Whombat', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      for (const lang of LANGS) {
        test(`the Inbox's card and the sidebar · ${theme} · ${width} · ${lang}`, async ({ page }) => {
          await open(page, theme, width, lang, true);
          const card = page.locator('[data-your-homes]');
          await expect(card).toBeVisible();
          const home = card.locator('[data-your-home]').first();
          await expect(home).toHaveAttribute('data-state', 'read');
          await expect(home.locator('[data-home-tile]').first()).toBeVisible();
          const box = await home.getAttribute('data-your-home');
          const doors = await home
            .locator('a[data-home-door]')
            .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
          expect(doors).toEqual(
            ['/rooms', '/energy', '/devices', '/automations/new', '/assistant'].map(
              (p) => `/homebox/${box}${p}`,
            ),
          );
          const found = await inspect(page, '[data-your-homes]', width < 720);
          expect(found).toEqual({ wide: [], spilled: [], small: [], faint: [] });
          if (SHOTS) {
            await card.scrollIntoViewIfNeeded();
            await page.screenshot({
              path: resolve(
                SHOTS,
                `dashboard-inbox-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
              ),
              fullPage: false,
              animations: 'disabled',
            });
            await card.screenshot({
              path: resolve(
                SHOTS,
                `dashboard-card-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
              ),
              animations: 'disabled',
            });
          }
          if (width >= 1024) {
            const homes = page.locator('aside [data-all-homeboxes]');
            await expect(homes).toBeVisible();
            await expect(homes.locator('[data-homebox]')).toHaveCount(1);
            if (SHOTS)
              await page
                .locator('aside')
                .first()
                .screenshot({
                  path: resolve(SHOTS, `dashboard-sidebar-${theme}-${lang}.png`),
                  animations: 'disabled',
                });
          }
        });
      }
    }
  }

  test('nothing of Home for a person without a home', async ({ page }) => {
    await open(page, 'light', 1440, 'en', false);
    await expect(page.locator('[data-screen="inbox"]')).toBeVisible();
    await expect(page.locator('[data-your-homes]')).toHaveCount(0);
    await expect(page.locator('[data-all-homeboxes]')).toHaveCount(0);
  });

  test('a door opens the home’s own page', async ({ page }) => {
    await open(page, 'light', 1440, 'en', true);
    const home = page.locator('[data-your-home]').first();
    await expect(home).toHaveAttribute('data-state', 'read');
    await home.locator('a[data-home-door="energy"]').click();
    await expect(page).toHaveURL(/\/homebox\/[^/]+\/energy$/);
  });
});
