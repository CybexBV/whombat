/** The pages where a person connects a device, as the specs walk them: by what a page is about, not by its words. */
import type { Locator, Page } from '@playwright/test';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { expect, openApp, settle, type Theme } from './harness';
import { expectClean, inspect } from './inspect';

export const HOME = homeBoxPath(FAKE_HOME_BOX.key);
export const PHONE = 390;

export interface View {
  lang: 'en' | 'nl';
  theme: Theme;
  width: number;
}
/** The demo's stories, by the end of their key: `connectors`, `sources`, `bring`, `api`. */
export type Stories = Readonly<Record<string, string>>;

export async function openHome(page: Page, path: string, view: View, stories: Stories = {}) {
  await page.addInitScript((kept) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    for (const [key, story] of Object.entries(kept))
      localStorage.setItem(`whombat:fixture-home-${key}`, story);
  }, stories);
  const { lang, theme, width } = view;
  await openApp(page, {
    path: `${HOME}${path}${path.includes('?') ? '&' : '?'}lang=${lang}`,
    theme,
    width,
    height: width <= PHONE ? 844 : 900,
  });
}

/** A connector's own page. */
export const connector = (id: string) => `/connectors?connector=${id}`;
/** The one card everything about connecting happens in. */
export const card = (page: Page) => page.locator('[data-connect-card]').first();
/** What the page says to do next: `missing`, `found`, `connected` and so on. */
export const expectNext = (page: Page, is: string) =>
  // A cold development server compiles the page on its first visit.
  expect(page.locator(`[data-connect-next="${is}"]`)).toBeVisible({ timeout: 40_000 });
export async function fillAddress(page: Page, address: string) {
  const form = page.locator('[data-connect-address]');
  await form.locator('input').first().fill(address);
  await form.locator('button[type="submit"]').click();
}

/** The page's own parts and what it opens over them. */
const PARTS = '[data-home-connectors], [data-home-assistant-page], [data-connect-help="sheet"]';
/** A picture of the whole page, once nothing spills out of it, every target is big enough and every word can be read. */
export async function picture(page: Page, path: string, view: View, of?: Locator) {
  await settle(page, 60);
  const found = await inspect(page, PARTS, view.width < 640);
  // A switch has no words to spill, only a larger place to tap than it draws.
  const spilled = found.spilled.filter((control) => !control.endsWith('“”'));
  expectClean({ ...found, spilled }, path.split('/').at(-1) ?? path);
  const { width } = view;
  const { height } = page.viewportSize() ?? { height: 900 };
  // The page scrolls inside itself: a window as tall as it is shows all of it.
  const more = await page.evaluate(() =>
    Math.max(
      0,
      ...[...document.querySelectorAll('*')]
        .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight > 300)
        .map((e) => e.scrollHeight - e.clientHeight),
    ),
  );
  if (more) await page.setViewportSize({ width, height: Math.min(height + more, 7000) });
  await settle(page, 60);
  await (of ?? page).screenshot({ path, animations: 'disabled' });
  if (more) await page.setViewportSize({ width, height });
}
