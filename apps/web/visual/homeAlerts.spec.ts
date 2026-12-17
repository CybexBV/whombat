/**
 * Incident alerts as their recipient sees them (Home API 2.30) in fixture mode, light and dark, English and Dutch (in a
 * Dutch browser), at 1440×900 and at a phone's width: the window alert opened by its push's ref, with its answers and
 * when they close, answered once; then the person's own quiet hours and their yes or no to the presence inputs the owner
 * linked to them, in the Home box's Settings. The design references have no screen of their own for these, so the
 * screens are written to `tmp/visual/home-alerts/` to look at, and checked for width, 44px targets on the phone, focus
 * rings and names. Once answered, the alert offers no answers, and what became of the answer still names it as it
 * showed, in the page's language, never by its id. On a phone the household's tabs stay at the bottom of the window,
 * however short the page. The answers also work from the keyboard alone.
 *
 * The demo owner already shares presence. Enable quiet hours in that session and review each input separately.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeAlertsWords } from '@whombat/client/home-box-app';
import { expect, HEIGHT, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const SHOTS = resolve(OUT, 'home-alerts');
const PHONE = 390;

const CHECK_WINDOW = 'I’ll check';
const ALERT = `/homebox/${BOX}/alerts/R3Ar5nL9iNPp8YhRj8fC_2`;
const SETTINGS = `/homebox/${BOX}/settings`;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const wordsOf = (lang: Lang) => homeAlertsWords(lang === 'nl' ? 'nl-NL' : 'en');
/** The browser's own language for each run, so its time fields read as a Dutch browser's do. */
const BROWSER: Record<Lang, string> = { en: 'en-GB', nl: 'nl-NL' };

async function open(page: Page, path: string, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
  });
  await openApp(page, { path: `${path}?lang=${lang}`, theme, width });
}

async function openSettings(page: Page, theme: Theme, lang: Lang, width = 1440) {
  const w = wordsOf(lang);
  await open(page, `/homebox/${BOX}/rooms`, theme, lang, width);
  const share = page.locator('[data-presence-share] [role="switch"]');
  await share.waitFor();
  await expect(share).toBeChecked();
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, SETTINGS);
  const quiet = page.locator('[data-home-notify-setting="quiet"]');
  await quiet.waitFor();
  await expect(quiet).not.toBeChecked();
  await quiet.click();
  await expect(quiet).toBeChecked();
  const from = page.locator('[data-home-quiet-from]');
  await from.fill('22:30');
  await from.blur();
  await expect(from).toBeEnabled();
  const pending = page.locator('[data-household-row="presence-input-pending"]');
  await expect(pending).toHaveCount(2);
  await pending
    .getByRole('button', { name: fillWords(w.inputs.allowLabel, { name: 'Front door keypad' }), exact: true })
    .click();
  await expect(page.locator('[data-household-row="presence-input-given"]')).toHaveCount(1);
}

async function openAlert(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await open(page, ALERT, theme, lang, width);
  await page.locator('[data-home-alert]').waitFor();
  await expect(page.locator('[data-home-alert]')).toHaveAttribute('data-home-alert-status', 'open');
  await page.locator('[data-home-alert-answers]').waitFor();
  await settle(page);
}

async function shot(page: Page, name: string, at?: string) {
  if (at) {
    await page
      .locator(at)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 100);
  }
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing inside `root` is wider than the window. */
async function fitsWidth(page: Page, root: string, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, root);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

/** Every button inside `root` is at least a 44px target. */
async function bigTargets(page: Page, root: string) {
  const small = await page.evaluate((root) => {
    return [...document.querySelectorAll(`${root} button`)]
      .map((el) => ({ name: el.textContent?.trim() ?? '', r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.height < 44 || r.width < 44))
      .map(({ name, r }) => `${name} ${Math.round(r.width)}×${Math.round(r.height)}`);
  }, root);
  expect(small, `buttons smaller than 44px in ${root}`).toEqual([]);
}

/**
 * On a phone the household's tabs sit at the bottom of the window however short the page is, and nothing of `root`
 * hides under them.
 */
async function tabsAtBottom(page: Page, root?: string) {
  const tabs = await page.locator('[data-household-tabs]').boundingBox();
  expect(tabs, 'the household’s tabs').not.toBeNull();
  const top = tabs?.y ?? 0;
  const bottom = top + (tabs?.height ?? 0);
  const height = page.viewportSize()?.height ?? HEIGHT;
  expect(Math.abs(bottom - height), `tabs end at ${bottom} of ${height}`).toBeLessThanOrEqual(1);
  if (!root) return;
  const shown = await page.locator(root).boundingBox();
  expect((shown?.y ?? 0) + (shown?.height ?? 0), `${root} under the tabs`).toBeLessThanOrEqual(top + 1);
}

/**
 * Once answered the Home box offers no answers any more, and what became of the answer still names it as it showed:
 * the rule's own words, or acknowledge in the page's language. Never an answer's id.
 */
async function answeredWith(page: Page, label: string) {
  const alert = page.locator('[data-home-alert]');
  await expect(alert).not.toHaveAttribute('data-home-alert-status', 'open');
  await expect(page.locator('[data-home-alert-answers]')).toHaveCount(0);
  await expect(page.locator('[data-household-notice="alert-reply-answered"]')).toContainText(label);
  await expect(alert).not.toContainText(/checking|acknowledge/i);
}

/** The window alert answered with one of its answers, once: the answers go and what became of it shows. */
async function answerWindowAlert(
  page: Page,
  w: ReturnType<typeof wordsOf>,
  name: string,
  answer: string = CHECK_WINDOW,
) {
  const answers = page.getByRole('group', { name: w.alert.answers });
  await expect(answers).toBeVisible();
  await expect(answers.getByRole('button')).toHaveText([w.alert.acknowledge, CHECK_WINDOW]);
  await answers.getByRole('button', { name: answer, exact: true }).click();
  await answeredWith(page, answer);
  await shot(page, `${name}-answered`, '[data-household-notice="alert-reply-answered"]');
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test.describe(`in a ${BROWSER[lang]} browser`, () => {
      test.use({ locale: BROWSER[lang] });

      test(`an incident alert opened and answered (${theme}, ${lang})`, async ({ page }) => {
        const w = wordsOf(lang);
        await openAlert(page, theme, lang);
        await expect(page.locator('[data-household-card="alert"]')).toContainText(w.alert.urgent);
        await expect(page.locator('[data-household-row="alert-status"]')).toContainText(w.alert.status.open);
        await shot(page, `alert-${theme}-${lang}`);
        await answerWindowAlert(page, w, `alert-${theme}-${lang}`);
        await fitsWidth(page, '[data-home-alert]', 'the alert');
      });

      test(`an incident alert at a phone's width (${theme}, ${lang})`, async ({ page }) => {
        const w = wordsOf(lang);
        await openAlert(page, theme, lang, PHONE);
        await fitsWidth(page, '[data-home-alert]', 'the alert');
        await bigTargets(page, '[data-home-alert-answers]');
        await tabsAtBottom(page, '[data-home-alert]');
        await shot(page, `alert-phone-${theme}-${lang}`);
        // Acknowledged here, and the window checked on the wide screen and from the keyboard: both answers named.
        await answerWindowAlert(page, w, `alert-phone-${theme}-${lang}`, w.alert.acknowledge);
        await fitsWidth(page, '[data-home-alert]', 'an answered alert');
        await tabsAtBottom(page, '[data-home-alert]');
      });

      test(`quiet hours and presence inputs in Settings (${theme}, ${lang})`, async ({ page }) => {
        const w = wordsOf(lang);
        await openSettings(page, theme, lang);
        const quiet = page.locator('[data-home-notify-row="quiet"]');
        await quiet.waitFor();
        await expect(page.locator('[data-home-notify-setting="quiet"]')).toBeChecked();
        await expect(page.getByLabel(w.quiet.from, { exact: true })).toHaveValue('22:30');
        await expect(page.getByLabel(w.quiet.to, { exact: true })).toHaveValue('07:00');
        await shot(page, `quiet-${theme}-${lang}`, '[data-home-notify-row="quiet"]');
        const inputs = page.locator('[data-household-card="presence-inputs"]');
        await expect(inputs.locator('[data-household-row="presence-input-given"]')).toHaveCount(1);
        const pending = inputs.locator('[data-household-row="presence-input-pending"]');
        await expect(pending).toHaveCount(1);
        await shot(page, `inputs-${theme}-${lang}`, '[data-household-card="presence-inputs"]');
        // The tracker the owner linked has no name: its buttons still say what they do to which input.
        const deny = fillWords(w.inputs.denyLabel, { name: w.inputs.unnamed });
        await pending.getByRole('button', { name: deny, exact: true }).click();
        await expect(inputs.locator('[data-household-row="presence-input-revoked"]')).toHaveCount(1);
        await shot(page, `inputs-revoked-${theme}-${lang}`, '[data-household-card="presence-inputs"]');
      });

      test(`Settings at a phone's width (${theme}, ${lang})`, async ({ page }) => {
        await openSettings(page, theme, lang, PHONE);
        await page.locator('[data-household-card="presence-inputs"]').waitFor();
        await settle(page);
        await fitsWidth(page, '[data-household-card="presence-inputs"]', 'presence inputs');
        await fitsWidth(page, '[data-home-notify-row="quiet-window"]', 'quiet hours');
        await bigTargets(page, '[data-household-card="presence-inputs"]');
        const pending = page.locator('[data-household-row="presence-input-pending"]');
        const detail = await pending.locator('small').boundingBox();
        const allow = await pending.getByRole('button').first().boundingBox();
        expect(detail?.width).toBeGreaterThan(200);
        expect(allow?.y).toBeGreaterThanOrEqual((detail?.y ?? 0) + (detail?.height ?? 0));
        await tabsAtBottom(page);
        await shot(page, `inputs-phone-${theme}-${lang}`, '[data-household-card="presence-inputs"]');
        await shot(page, `quiet-phone-${theme}-${lang}`, '[data-home-notify-row="quiet-window"]');
      });
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

for (const view of KEYBOARD) {
  test.describe(`in a ${BROWSER[view.lang]} browser`, () => {
    test.use({ locale: BROWSER[view.lang] });

    test(`an alert answered from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({
      page,
    }) => {
      const w = wordsOf(view.lang);
      await openAlert(page, view.theme, view.lang, view.width);
      const answers = page.getByRole('group', { name: w.alert.answers });
      await answers.getByRole('button', { name: w.alert.acknowledge }).focus();
      await page.keyboard.press('Tab');
      const checkWindow = answers.getByRole('button', { name: CHECK_WINDOW });
      await expect(checkWindow).toBeFocused();
      const ring = await checkWindow.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
      });
      expect(ring.style).not.toBe('none');
      expect(ring.width).toBeGreaterThanOrEqual(2);
      await page.keyboard.press('Enter');
      await answeredWith(page, CHECK_WINDOW);
      await expect(page.locator('[data-household-said]')).toContainText(CHECK_WINDOW);
      if (view.width === PHONE) await tabsAtBottom(page, '[data-home-alert]');
      await shot(page, `alert-keys-${view.width}-${view.theme}-${view.lang}`);
    });
  });
}
