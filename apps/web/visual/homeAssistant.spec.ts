/**
 * A home's assistant page (`/homebox/<key>/assistant`), in fixture mode with the made-up Home box: the page itself, the
 * optional step after claiming (`?setup=true`) and its row in the home's Settings. Light and dark, English and Dutch, at
 * 1440 and 390.
 *
 * There is no mock for this page and no baseline: these check what a picture can't promise by itself. Nothing is wider
 * than the screen, every button and switch is a 44px target on a phone, and text keeps WCAG AA contrast. With
 * `HOME_ASSISTANT_SHOTS=<folder>` each state is also saved there as a picture, for reviewers.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOME_ASSISTANT_SHOTS ? resolve(process.env.HOME_ASSISTANT_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const WIDTHS = [1440, 390] as const;
const LANGS = ['en', 'nl'] as const;

const STATES = {
  page: { path: `/homebox/${BOX}/assistant`, scope: '[data-home-assistant-page]' },
  setup: { path: `/homebox/${BOX}/assistant?setup=true`, scope: '[data-home-assistant-page]' },
  settings: { path: `/homebox/${BOX}/settings`, scope: '[data-home-box-row="assistant"]' },
} as const;

async function open(page: Page, path: string, theme: Theme, width: number, lang: 'en' | 'nl') {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  const join = path.includes('?') ? '&' : '?';
  await openApp(page, { path: lang === 'nl' ? `${path}${join}lang=nl` : path, theme, width });
  await settle(page);
}

/** Parts past the screen's right edge, controls under 44px on a phone, and text under AA contrast, in `scope`. */
async function inspect(page: Page, scope: string, phone: boolean) {
  return page.evaluate(
    ({ scope, phone }) => {
      const root = document.querySelector<HTMLElement>(scope);
      if (!root) return { wide: ['nothing drawn'], small: [], faint: [] };
      const width = document.documentElement.clientWidth;
      const name = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const wide: string[] = [];
      const small: string[] = [];
      const faint: string[] = [];
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > width + 0.5) wide.push(name(el));
      }
      if (phone) {
        for (const el of root.querySelectorAll<HTMLElement>('button, a, [role="switch"]')) {
          // A switch's whole row is its target.
          const target = el.getAttribute('role') === 'switch' ? (el.closest('label') ?? el) : el;
          const r = target.getBoundingClientRect();
          if (r.height > 0 && r.height < 44) small.push(`${name(target) || el.tagName} ${r.height}`);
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
      for (const el of root.querySelectorAll<HTMLElement>('h1, h2, p, a, span, dt, dd, button, label')) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) continue;
        if ((el as HTMLButtonElement).disabled) continue;
        const fg = lum(rgb(getComputedStyle(el).color));
        const bg = lum(behind(el));
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        if (ratio < 4.5) faint.push(`${name(el)} ${ratio.toFixed(2)}`);
      }
      return { wide, small, faint };
    },
    { scope, phone },
  );
}

test.describe('a home’s assistant page', () => {
  for (const [state, { path, scope }] of Object.entries(STATES)) {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        for (const lang of LANGS) {
          test(`${state} · ${theme} · ${width} · ${lang}`, async ({ page }) => {
            await open(page, path, theme, width, lang);
            const part = page.locator(scope).first();
            await expect(part).toBeVisible();
            if (state !== 'settings')
              await expect(page.locator('[data-home-assistant-now]')).not.toHaveAttribute(
                'data-home-assistant-now',
                'waiting',
              );
            else
              await expect(part.locator('[data-home-assistant-choice]')).not.toHaveAttribute(
                'data-home-assistant-choice',
                'waiting',
              );
            await settle(page);
            const found = await inspect(page, scope, width < 720);
            expect(found).toEqual({ wide: [], small: [], faint: [] });
            if (SHOTS) {
              const shot = resolve(
                SHOTS,
                `setup-${state}-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
              );
              if (state === 'settings') {
                await part.scrollIntoViewIfNeeded();
                await page.screenshot({ path: shot, animations: 'disabled' });
              } else await page.screenshot({ path: shot, fullPage: true, animations: 'disabled' });
            }
            if (state === 'setup') {
              // The step's way on is reachable above a phone's tabs, scrolled to.
              const skip = page.locator('[data-home-assistant-skip]');
              await skip.scrollIntoViewIfNeeded();
              await settle(page, 100);
              const onTop = await skip.evaluate((el) => {
                const r = el.getBoundingClientRect();
                const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return !!hit && el.contains(hit);
              });
              expect(onTop, 'Skip is covered').toBe(true);
              if (SHOTS)
                await page.screenshot({
                  path: resolve(
                    SHOTS,
                    `setup-setup-end-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
                  ),
                  animations: 'disabled',
                });
            }
          });
        }
      }
    }
  }

  test('the setup step’s Skip opens the home', async ({ page }) => {
    await open(page, STATES.setup.path, 'light', 1440, 'en');
    await expect(page.locator('[data-home-assistant-now]')).toHaveAttribute(
      'data-home-assistant-now',
      'manual',
    );
    await page.locator('[data-home-assistant-skip]').click();
    await expect(page).toHaveURL(new RegExp(`/homebox/${BOX}$`));
  });
});
