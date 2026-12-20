/**
 * A home's assistant page (`/homebox/<key>/assistant`), in fixture mode with the made-up Home box: the page itself, the
 * optional step after claiming (`?setup=true`) and its row in the home's Settings, where a question starts there (with
 * one of the person's Whombats ready, with Ask off, and for a member, who gets only why and the way back), and the
 * rights' switches at rest and disabled while a change goes to the Home box. Light and dark, English and Dutch, at 1440
 * and 390.
 *
 * There is no mock for this page and no baseline: these check what a picture can't promise by itself. Nothing is wider
 * than the screen, every button and switch is a 44px target on a phone, and text keeps WCAG AA contrast. With
 * `HOME_ASSISTANT_SHOTS=<folder>` each state is also saved there as a picture, for reviewers.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { DEFAULT_PREFERENCES } from '@whombat/core';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOME_ASSISTANT_SHOTS ? resolve(process.env.HOME_ASSISTANT_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const WIDTHS = [1440, 390] as const;
const LANGS = ['en', 'nl'] as const;

const STATES = {
  page: { path: `/homebox/${BOX}/assistant`, scope: '[data-home-assistant-page]' },
  setup: { path: `/homebox/${BOX}/assistant?setup=true`, scope: '[data-home-assistant-page]' },
  settings: { path: `/homebox/${BOX}/settings?section=assistant`, scope: '[data-home-box-row="assistant"]' },
} as const;

async function open(
  page: Page,
  path: string,
  theme: Theme,
  width: number,
  lang: 'en' | 'nl',
  person: 'owner' | 'member' = 'owner',
) {
  await page.addInitScript((who) => localStorage.setItem('whombat:fixture-homeboxes', who), person);
  const join = path.includes('?') ? '&' : '?';
  await openApp(page, { path: lang === 'nl' ? `${path}${join}lang=nl` : path, theme, width });
  await settle(page);
}

/** One of the person's Whombats, ready: the app's session with it answers `me` and names the assistant of its Chat. */
async function giveWhombat(page: Page) {
  await page.evaluate((preferences) => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
      assistantSources?: () => unknown[];
      refresh: () => void;
    };
    const at = '2026-12-19T10:00:00.000Z';
    const info = {
      channel: 'app',
      account: { id: 'acc_mara', name: 'Mara', principals: [] },
      appliance: { id: `12D3KooW${'Desk'.repeat(11)}`, name: null },
      endpointId: 'ep_browser',
      authzGeneration: 1,
      protocol: { major: 2, minor: 140 },
    };
    const session = {
      state: () => ({ status: 'open', info }),
      async call(ep: { id: string }) {
        if (ep.id === 'me.get')
          return {
            status: 200,
            body: {
              account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
              preferences,
              memberships: [
                {
                  burrowId: 'bur_home',
                  burrowSlug: 'home',
                  burrowName: 'Home',
                  role: 'owner',
                  principalId: 'prn_mara',
                },
              ],
            },
          };
        if (ep.id === 'chats.list')
          return {
            status: 200,
            body: {
              chats: [
                {
                  id: 'cnv_chat',
                  title: 'Dusty',
                  default: true,
                  homeAssistantId: 'prn_dusty',
                  room: 'chat',
                  unread: 0,
                  lastAt: null,
                },
              ],
            },
          };
        throw new Error(ep.id);
      },
    };
    hub.assistantSources = () => [{ device: 'dev_office', name: 'Office', owner: true, session }];
    hub.refresh();
  }, DEFAULT_PREFERENCES);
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

  /*
   * Where a question starts. Fixture mode holds none of the person's Whombats, so the page's hub is handed one that
   * answers as the app's session with it would (`me`, its private Chat), the way the page's unit tests do.
   */
  const ASK = {
    rows: { person: 'owner', off: false },
    off: { person: 'owner', off: true },
    role: { person: 'member', off: false },
  } as const;
  for (const [state, { person, off }] of Object.entries(ASK)) {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        for (const lang of LANGS) {
          test(`ask · ${state} · ${theme} · ${width} · ${lang}`, async ({ page }) => {
            await open(page, STATES.page.path, theme, width, lang, person);
            await giveWhombat(page);
            if (off) {
              await expect(page.locator('[data-home-assistant-now]')).toHaveAttribute(
                'data-home-assistant-now',
                'manual',
              );
              await page.locator('[data-home-assistant-way="off"] button').click();
            }
            const ask = page.locator('[data-home-assistant-ask]');
            await expect(ask).toHaveAttribute('data-home-assistant-ask', state);
            if (state === 'rows') {
              // Each example fits what its page shares: a day's totals in Energy, the charger's readings and history.
              await expect(page.locator('[data-home-assistant-ask-row="energy"]')).not.toContainText(
                /charg|laad|laden/i,
              );
              await expect(page.locator('[data-home-assistant-ask-row="device"]')).toContainText(
                lang === 'nl' ? 'laadpaal' : 'charger',
              );
              // Each row's way on is there: the two pages by their plain address, and the routine's own Ask.
              await expect(
                page.locator('[data-home-assistant-ask-row="routine"] [data-home-ask]'),
              ).toBeVisible();
              for (const [to, rest] of [
                ['energy', 'energy'],
                ['device', 'devices'],
              ])
                await expect(page.locator(`[data-home-assistant-ask-open="${to}"]`)).toHaveAttribute(
                  'href',
                  `/homebox/${BOX}/${rest}`,
                );
            } else
              await expect(page.locator('[data-home-assistant-ask-open], [data-home-ask]')).toHaveCount(0);
            if (state === 'role') {
              // A member gets why and the way back to the home: nothing to pick, connect, allow or choose.
              await expect(page.locator('[data-home-assistant-role]')).toBeVisible();
              await expect(page.locator('[data-home-assistant-leave]')).toHaveAttribute(
                'href',
                `/homebox/${BOX}`,
              );
              await expect(
                page.locator(
                  [
                    '[data-home-assistant-section="whombats"]',
                    '[data-home-assistant-whombat]',
                    '[data-home-assistant-look]',
                    '[data-home-assistant-rights]',
                    '[data-home-assistant-ways]',
                    '[data-home-assistant-now]',
                    '[data-home-assistant-host]',
                    '[data-home-assistant-page] [role="switch"]',
                  ].join(', '),
                ),
              ).toHaveCount(0);
            }
            await settle(page);
            const found = await inspect(page, STATES.page.scope, width < 720);
            expect(found).toEqual({ wide: [], small: [], faint: [] });
            if (SHOTS) {
              await ask.scrollIntoViewIfNeeded();
              await page.screenshot({
                path: resolve(
                  SHOTS,
                  `ask-entry-${state}-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
                ),
                animations: 'disabled',
              });
            }
          });
        }
      }
    }
  }

  test('a member’s Settings has no Assistant row', async ({ page }) => {
    await open(page, STATES.settings.path, 'light', 1440, 'en', 'member');
    await expect(page.locator('[data-setting="web"]')).toBeVisible();
    await expect(page.locator('[data-setting="assistant"]')).toHaveCount(0);
    await expect(page.locator('[data-home-box-row="assistant"], [data-home-assistant-open]')).toHaveCount(0);
  });

  for (const [theme, width, lang] of [
    ['light', 1440, 'en'],
    ['dark', 1440, 'nl'],
    ['light', 390, 'nl'],
    ['dark', 390, 'en'],
  ] as const) {
    test(`uncertain installation · ${theme} · ${width} · ${lang}`, async ({ page }) => {
      await open(page, STATES.page.path, theme, width, lang);
      const host = page.locator('[data-home-assistant-host]');
      await expect(host.locator('[data-assistant-host-state="available"]')).toBeVisible();
      await page.evaluate(() => {
        type Call = (name: string, input: unknown) => Promise<Record<string, unknown>>;
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: { session: { call: Call } } };
        const session = hub.app.session;
        const real = session.call.bind(session);
        session.call = async (name, input) => {
          const result = await real(name, input);
          return name === 'assistant.host' ? { ...result, state: 'attention', offers: [] } : result;
        };
      });
      const check = host.getByRole('button', { name: lang === 'en' ? 'Check again' : 'Opnieuw controleren' });
      await check.click();
      await expect(host.locator('[data-assistant-host-state="attention"]')).toContainText(
        /Whombat[ -]support/,
      );
      await expect(host.getByRole('button')).toHaveCount(1);
      await expect(check).toBeEnabled();
      await host.scrollIntoViewIfNeeded();
      await settle(page);
      expect(await inspect(page, '[data-home-assistant-host]', width < 720)).toEqual({
        wide: [],
        small: [],
        faint: [],
      });
      if (SHOTS)
        await page.screenshot({
          path: resolve(SHOTS, `attention-${width}-${theme}-${lang}.png`),
          animations: 'disabled',
        });
    });
  }

  /*
   * The rights' switches, at rest and while a change is on its way to the Home box: the made-up Home box holds its
   * answer until the test lets it go, and every switch shows disabled meanwhile.
   */
  for (const [theme, width, lang] of [
    ['light', 1440, 'en'],
    ['dark', 1440, 'nl'],
    ['light', 390, 'nl'],
    ['dark', 390, 'en'],
  ] as const) {
    test(`rights · ${theme} · ${width} · ${lang}`, async ({ page }) => {
      const at = `${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}`;
      await open(page, STATES.page.path, theme, width, lang);
      await giveWhombat(page);
      await page.locator('[data-home-assistant-whombat="dev_office"] button').click();
      const rights = page.locator('[data-home-assistant-rights]');
      const switches = rights.locator('[role="switch"]');
      await expect(switches).toHaveCount(3);
      for (const one of await switches.all()) await expect(one).toBeEnabled();
      await rights.scrollIntoViewIfNeeded();
      await settle(page);
      expect(await inspect(page, STATES.page.scope, width < 720)).toEqual({ wide: [], small: [], faint: [] });
      if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `rights-${at}.png`), animations: 'disabled' });

      await page.evaluate(() => {
        type Call = (name: string, input: unknown) => Promise<unknown>;
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: { session: { call: Call } } };
        const session = hub.app.session;
        const real = session.call.bind(session);
        let release = () => {};
        const gate = new Promise<void>((done) => {
          release = done;
        });
        (window as unknown as { letChoiceGo?: () => void }).letChoiceGo = () => {
          session.call = real;
          release();
        };
        session.call = async (name, input) => {
          if (name === 'assistant.choice' && (input as { action?: string }).action === 'set') await gate;
          return real(name, input);
        };
      });
      const control = page.locator('[data-home-assistant-right="control"] [role="switch"]');
      await control.click();
      for (const one of await switches.all()) await expect(one).toBeDisabled();
      await expect(page.locator('[data-home-assistant-right][data-disabled]')).toHaveCount(3);
      // Disabled is immediate. Even reduced motion can take a frame to reach the final opacity.
      for (const one of await switches.all()) await expect(one).toHaveCSS('opacity', '0.5');
      await expect(page.locator('[data-home-assistant-right="control"]')).toHaveCSS('cursor', 'default');
      await settle(page, 100);
      if (SHOTS)
        await page.screenshot({ path: resolve(SHOTS, `rights-busy-${at}.png`), animations: 'disabled' });

      await page.evaluate(() => (window as unknown as { letChoiceGo?: () => void }).letChoiceGo?.());
      await expect(control).toHaveAttribute('aria-checked', 'true');
      for (const one of await switches.all()) await expect(one).toBeEnabled();
      await expect(page.locator('[data-home-assistant-right][data-disabled]')).toHaveCount(0);
    });
  }

  test('a routine starts in Home’s own form, which shows what goes before anything does', async ({
    page,
  }) => {
    for (const [theme, width, lang] of [
      ['light', 1440, 'en'],
      ['dark', 390, 'nl'],
    ] as const) {
      await open(page, STATES.page.path, theme, width, lang);
      await giveWhombat(page);
      await page.locator('[data-home-assistant-ask-row="routine"] [data-home-ask]').click();
      const form = page.locator('[data-home-question]');
      await expect(form).toBeVisible();
      await settle(page);
      if (SHOTS)
        await page.screenshot({
          path: resolve(
            SHOTS,
            `ask-entry-routine-form-${width < 720 ? 'phone' : 'desktop'}-${theme}-${lang}.png`,
          ),
          animations: 'disabled',
        });
    }
  });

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
