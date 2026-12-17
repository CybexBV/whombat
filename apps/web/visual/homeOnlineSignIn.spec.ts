/**
 * Signing an online account in from Settings (Home API 2.41), drawn by the harness (`/visual/homeOnlineSignIn.html`:
 * Birch Row, an invented home over the stand-in Home box and provider, with no real provider, account or address
 * behind it) in light and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size:
 * the accounts with Sign in where the Home box offers it, the sheet before a code, the code with the provider's page,
 * a check that is still waiting, a provider that is busy, a cancel, a new session, and the places where the Home box
 * can't sign in (away from home, not set up).
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, focus goes to the sheet's title and back to the button that opened it, the page opens only in a new tab the
 * owner asks for (never by itself, and never with the code in its address), nothing is checked unless the owner
 * presses Check now, and no call is made where none may be. The provider's real address is never reached: the spec
 * stops any request to it. Every state is saved to `tmp/visual/home-online-sign-in/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeOnlineSignInWords, homeOnlineWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_CONNECT_PAGE } from '@whombat/client/home-box-app/fake';
import { expect, OUT, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows, type TextPicks } from './support/largeText';

const SHOTS = resolve(OUT, 'home-online-sign-in');
mkdirSync(SHOTS, { recursive: true });

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const WIDTHS = [390, 1440] as const;
type Area = 'offered' | 'away' | 'missing';
const ONLINE = '[data-household-card="online-accounts"]';
const SHEET = '[data-household-sheet="online-sign-in"]';
const KITCHEN = 'Birch Row kitchen';
const UTILITY = 'Utility room, the washer and dryer by the back door';
/** 19:15 in Amsterdam on an invented winter evening. */
const START = new Date('2026-12-17T19:15:00+01:00');
const HOST = 'api.home-connect.com';

const locale = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');
const onlineWords = (lang: Lang) => homeOnlineWords(locale(lang));
const signInWords = (lang: Lang) => homeOnlineSignInWords(locale(lang));

/** The words a person reads in the code step, which must grow with the text setting. */
const CODE_GROWS: TextPicks = {
  'sheet title': `${SHEET} h2`,
  'step title': `${SHEET} [data-online-sign-in-code] li span`,
  page: `${SHEET} [data-online-sign-in-page]`,
  code: `${SHEET} [data-online-sign-in-user-code]`,
  button: `${SHEET} button`,
};

/** Requests that reached for the provider's real page, kept per page; the spec fails if there are any. */
const reached = new WeakMap<Page, string[]>();

async function openHarness(page: Page, area: Area, theme: Theme, lang: Lang, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  if (!reached.has(page)) {
    const tries: string[] = [];
    reached.set(page, tries);
    await page.context().route(`https://${HOST}/**`, (route) => {
      tries.push(route.request().url());
      return route.abort();
    });
    // The time flows from START and the spec moves it on where the Home box makes the owner wait.
    await page.clock.install({ time: START });
    // A page that opened a window by itself would show here.
    await page.addInitScript(() => {
      (window as unknown as { __opened: string[] }).__opened = [];
      window.open = (url?: string | URL) => {
        (window as unknown as { __opened: string[] }).__opened.push(String(url ?? ''));
        return null;
      };
    });
  }
  await page.goto(`/visual/homeOnlineSignIn.html?area=${area}&theme=${theme}&lang=${lang}`);
  await page.locator(`[data-home-online-area="${area}"]`).waitFor();
  await page.locator(`${ONLINE} [data-online-account]`).first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

const calls = (page: Page) => page.evaluate(() => window.__homeCalls);
const signInCalls = async (page: Page) => (await calls(page)).filter((c) => c === 'online.signIn').length;
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

function expectNothingReached(page: Page) {
  expect(reached.get(page) ?? [], 'the provider’s real page is never reached').toEqual([]);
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
        (el) => el.matches('button, a[href], select, input, textarea, [role="switch"]') && !hidden(el),
      );
      const spilled = controls
        .filter((el) => !el.matches('input, textarea, select'))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map(name);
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

const signInButton = (page: Page, lang: Lang, label = KITCHEN, again = false) => {
  const w = onlineWords(lang);
  const s = signInWords(lang);
  return page.getByRole('button', {
    name: fillWords(w.act.of, { action: again ? s.act.signInAgain : s.act.signIn, label }),
  });
};

/** Opens the kitchen's sign-in and asks for a code; the sheet shows it. */
async function showCode(page: Page, lang: Lang) {
  const s = signInWords(lang);
  await signInButton(page, lang).click();
  const sheet = page.locator(SHEET);
  await expect(sheet.locator('h2')).toBeFocused();
  await sheet.getByRole('button', { name: s.act.start, exact: true }).click();
  await sheet.locator('[data-online-sign-in-code]').waitFor();
  return sheet;
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    for (const width of WIDTHS) {
      test(`signing in shows the page and the code, and checks only when asked (${width}, ${theme}, ${lang})`, async ({
        page,
      }) => {
        const s = signInWords(lang);
        const where = `sign-in at ${width}, ${theme}, ${lang}`;
        const phone = width < 720;
        await openHarness(page, 'offered', theme, lang, width);
        // Sign in for the account waiting for one, Sign in again for one signed in; consent that ended is renewed first.
        await expect(signInButton(page, lang)).toBeEnabled();
        await expect(signInButton(page, lang, UTILITY, true)).toBeEnabled();
        await expect(page.locator('[data-online-sign-in-blocked="expired"]')).toHaveText(s.blocked.expired);
        await expect(page.locator('[data-household-notice^="online-sign-in"]')).toHaveCount(0);
        expect(await signInCalls(page)).toBe(0);
        expectClean(await inspect(page, ONLINE, phone), `${where}, accounts`);
        await shot(page, `accounts-${width}-${theme}-${lang}`);

        // The sheet before a code: what it asks for, and nothing sent yet.
        await signInButton(page, lang).click();
        const sheet = page.locator(SHEET);
        await expect(sheet.locator('h2')).toBeFocused();
        await expect(sheet.locator('[data-online-sign-in-start]')).toBeVisible();
        await settle(page, 150);
        expect(await signInCalls(page)).toBe(0);
        expectClean(await inspect(page, SHEET, phone), `${where}, before a code`);
        await shot(page, `start-${width}-${theme}-${lang}`);

        // The code: the page as words and a link the owner opens in a new tab; the code spelled out for a reader.
        await sheet.getByRole('button', { name: s.act.start, exact: true }).click();
        await sheet.locator('[data-online-sign-in-code]').waitFor();
        await expect(sheet.locator('[data-online-sign-in-page]')).toHaveText(FAKE_HOME_CONNECT_PAGE);
        const link = sheet.getByRole('link', { name: fillWords(s.act.open, { host: HOST }) });
        await expect(link).toHaveAttribute('href', FAKE_HOME_CONNECT_PAGE);
        await expect(link).toHaveAttribute('target', '_blank');
        await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        const code = sheet.locator('[data-online-sign-in-user-code]');
        await expect(code).toHaveAttribute('aria-hidden', 'true');
        const userCode = (await code.textContent()) ?? '';
        expect(userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
        expect(await link.getAttribute('href')).not.toContain(userCode);
        await expect(sheet).toContainText(`${[...userCode.slice(0, 4)].join(' ')},`);
        const check = sheet.getByRole('button', { name: s.act.check, exact: true });
        await expect(check).toBeDisabled();
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, the code`);
        await shot(page, `code-${width}-${theme}-${lang}`);

        // Time passing asks nothing; once the Home box allows, the owner checks, and it is still waiting.
        await page.clock.fastForward('00:06');
        await expect(check).toBeEnabled();
        expect(await signInCalls(page)).toBe(1);
        await check.click();
        await expect(sheet.locator('[data-household-notice="online-sign-in-pending"]')).toBeVisible();
        await expect(sheet.locator('[data-online-sign-in-check-in]')).toBeVisible();
        await settle(page, 150);
        expectClean(await inspect(page, SHEET, phone), `${where}, still waiting`);
        await shot(page, `pending-${width}-${theme}-${lang}`);

        // The owner says yes at the provider; the next check signs in, the sheet closes and the accounts read again.
        expect(await page.evaluate(() => window.__homeSignIn.approve())).toBe(true);
        await page.clock.fastForward('00:06');
        await check.click();
        await expect(sheet).toHaveCount(0);
        await expect(page.locator('[data-household-notice="online-sign-in-outcome"]')).toBeVisible();
        await expect(signInButton(page, lang, KITCHEN, true)).toBeVisible();
        expect(await signInCalls(page)).toBe(3);
        expect(await opened(page)).toEqual([]);
        expectNothingReached(page);
        expectClean(await inspect(page, ONLINE, phone), `${where}, signed in`);
        await shot(page, `signed-in-${width}-${theme}-${lang}`);
      });
    }
  }
}

test('closing the sheet with a code cancels it once and gives focus back', async ({ page }) => {
  for (const width of WIDTHS) {
    await openHarness(page, 'offered', 'light', 'en', width);
    const s = signInWords('en');
    const sheet = await showCode(page, 'en');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(signInButton(page, 'en')).toBeFocused();
    await expect.poll(() => signInCalls(page)).toBe(2);
    await expect(page.locator('[data-household-notice="online-sign-in-outcome"]')).toContainText(
      s.status.cancelled,
    );
    await settle(page, 300);
    expect(await signInCalls(page)).toBe(2);
    await shot(page, `cancelled-${width}`);

    // Cancel sign-in in the sheet does the same.
    await showCode(page, 'en');
    await page.locator(SHEET).getByRole('button', { name: s.act.cancel, exact: true }).click();
    await expect(page.locator(SHEET)).toHaveCount(0);
    await expect.poll(() => signInCalls(page)).toBe(4);
    expectNothingReached(page);
  }
});

test('a new session puts the code away and asks nothing', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'offered', theme, 'en', 390);
    const sheet = await showCode(page, 'en');
    await page.evaluate(() => window.__homeSignIn.newSession());
    await expect(sheet.locator('[data-online-sign-in-user-code]')).toHaveCount(0);
    await expect(sheet.locator('[data-household-notice="online-sign-in-session"]')).toBeVisible();
    await settle(page, 300);
    expect(await signInCalls(page)).toBe(1);
    expectClean(await inspect(page, SHEET, true), `new session, ${theme}`);
    await shot(page, `session-${theme}`);
  }
});

test('a busy provider and a no at its page say so, and nothing is asked again by itself', async ({
  page,
}) => {
  const s = signInWords('en');
  for (const theme of THEMES) {
    await openHarness(page, 'offered', theme, 'en', 390);
    await page.evaluate(() => window.__homeSignIn.fail('authorize', 'rate_limited'));
    await signInButton(page, 'en').click();
    const sheet = page.locator(SHEET);
    await sheet.getByRole('button', { name: s.act.start, exact: true }).click();
    const failed = sheet.locator('[data-household-notice="online-sign-in-failed"]');
    await expect(failed).toHaveAttribute('role', 'alert');
    await settle(page, 300);
    expect(await signInCalls(page)).toBe(1);
    expectClean(await inspect(page, SHEET, true), `busy provider, ${theme}`);
    await shot(page, `failed-${theme}`);

    // A new code waits for the time the provider gave, then a no at the provider's page.
    const again = sheet.getByRole('button', { name: s.act.startAgain, exact: true });
    await expect(again).toBeDisabled();
    await page.clock.fastForward('01:01');
    await again.click();
    await sheet.locator('[data-online-sign-in-code]').waitFor();
    expect(await page.evaluate(() => window.__homeSignIn.deny())).toBe(true);
    await page.clock.fastForward('00:06');
    await sheet.getByRole('button', { name: s.act.check, exact: true }).click();
    await expect(sheet.locator('[data-household-notice="online-sign-in-ended"]')).toHaveAttribute(
      'role',
      'alert',
    );
    await expect(sheet.locator('[data-online-sign-in-user-code]')).toHaveCount(0);
    await settle(page, 150);
    expectClean(await inspect(page, SHEET, true), `denied, ${theme}`);
    await shot(page, `denied-${theme}`);
    await page.clock.fastForward('01:00');
    expect(await signInCalls(page)).toBe(3);
    expectNothingReached(page);
  }
});

test('at twice the text size the code and the accounts still fit on a phone', async ({ page }) => {
  for (const theme of THEMES) {
    await openHarness(page, 'offered', theme, 'nl', 390);
    await showCode(page, 'nl');
    const sizes = await expectTextGrows(page, CODE_GROWS, `the code, large text, ${theme}`);
    expect(sizes.length).toBe(Object.keys(CODE_GROWS).length);
    expectClean(await inspect(page, SHEET, true), `the code, large text, ${theme}`);
    await shot(page, `code-large-${theme}`);
    await page.keyboard.press('Escape');
    await expect(page.locator(SHEET)).toHaveCount(0);
    expectClean(await inspect(page, ONLINE, true), `accounts, large text, ${theme}`);
    await shot(page, `accounts-large-${theme}`);
  }
});

test('away from home and without sign-in set up, the accounts say so and offer no Sign in', async ({
  page,
}) => {
  for (const lang of LANGS) {
    const s = signInWords(lang);
    for (const width of WIDTHS) {
      for (const [area, theme] of [
        ['away', 'light'],
        ['missing', 'dark'],
      ] as const) {
        await openHarness(page, area, theme, lang, width);
        await expect(page.locator(`[data-household-notice="online-sign-in-${area}"]`)).toContainText(
          s.notice[area].title,
        );
        await expect(signInButton(page, lang)).toHaveCount(0);
        await expect(page.locator('[data-online-sign-in-blocked]')).toHaveCount(0);
        await settle(page, 150);
        expect(await signInCalls(page)).toBe(0);
        expectClean(await inspect(page, ONLINE, width < 720), `${area} at ${width}, ${lang}`);
        await shot(page, `${area}-${width}-${lang}`);
      }
    }
  }
});
