/**
 * Incident alerts as their recipient sees them (Home API 2.30) in fixture mode, light and dark, English and Dutch (in a
 * Dutch browser), at 1440×900 and at a phone's width: the window alert opened by its push's ref, with its answers and
 * when they close, answered once; then the person's own quiet hours and their yes or no to the presence inputs the owner
 * linked to them, in the Home box's Settings. The design references have no screen of their own for these, so the
 * screens are written to `tmp/visual/home-alerts/` to look at, and checked for width, 44px targets on the phone, focus
 * rings and names. Once answered, the alert offers no answers, and what became of the answer still names it as it
 * showed, in the page's language, never by its id, as the one line about it (“You answered: …”, never also that
 * someone answered). An alert is none of the household's places: neither the sidebar nor the tabs mark one current. On
 * a phone the household's tabs stay at the bottom of the window, however short the page. The answers also work from
 * the keyboard alone, and the focus lands on what became of the answer, with a ring.
 *
 * Where it goes wrong, each written to look at: an answer that got no reply and is sent again, one the Home box answered
 * with an error, the Home box out of reach (before and after the alert opened), answers closed, an alert that isn't
 * theirs here, and one that couldn't open until Try again. At twice the text size the alert's words grow and still fit
 * a phone, also with Send again. The made-up Home box fails a call through its session, as the unit tests do.
 *
 * The demo owner already shares presence. Enable quiet hours in that session and review each input separately.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeAlertsWords } from '@whombat/client/home-box-app';
import { FROZEN_NOW } from '@whombat/visual-tools';
import { expect, HEIGHT, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows } from './support/largeText';

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const SHOTS = resolve(OUT, 'home-alerts');
const PHONE = 390;

const CHECK_WINDOW = 'I’ll check';
const ALERT = `/homebox/${BOX}/alerts/R3Ar5nL9iNPp8YhRj8fC_2`;
/** A well-formed ref the made-up Home box never sent this person. */
const OTHER_ALERT = `/homebox/${BOX}/alerts/T8kQw2ZxLmN4pRv6sYb1_9`;
const ROOMS = `/homebox/${BOX}/rooms`;
const SETTINGS = `/homebox/${BOX}/settings`;
/** The window alert's answers close 30 minutes after it was sent, as the page opened. */
const AFTER_CLOSE = new Date(FROZEN_NOW.getTime() + 31 * 60_000);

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
  }, `${SETTINGS}?section=alerts`);
  const quiet = page.locator('[data-home-notify-setting="quiet"]');
  await quiet.waitFor();
  await expect(quiet).not.toBeChecked();
  await quiet.click();
  await expect(quiet).toBeChecked();
  const from = page.locator('[data-home-quiet-from]');
  await from.fill('22:30');
  await from.blur();
  await expect(from).toBeEnabled();
  await goTo(page, `${SETTINGS}?section=privacy`);
  const pending = page.locator('[data-household-row="presence-input-pending"]');
  await expect(pending).toHaveCount(2);
  await pending
    .getByRole('button', { name: fillWords(w.inputs.allowLabel, { name: 'Front door keypad' }), exact: true })
    .click();
  await expect(page.locator('[data-household-row="presence-input-given"]')).toHaveCount(1);
  await goTo(page, `${SETTINGS}?section=alerts`);
}

async function openAlert(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await open(page, ALERT, theme, lang, width);
  await page.locator('[data-home-alert]').waitFor();
  await expect(page.locator('[data-home-alert]')).toHaveAttribute('data-home-alert-status', 'open');
  await page.locator('[data-home-alert-answers]').waitFor();
  await settle(page);
}

/** Goes to `path` inside the open app, as a tapped notification does, without loading the page again. */
async function goTo(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, path);
}

/**
 * Opens Rooms first, so the made-up Home box can be changed (`before`) before the alert's page asks it anything, then
 * goes to the alert.
 */
async function openAlertAfter(
  page: Page,
  view: { theme: Theme; lang: Lang; width: number },
  before: () => Promise<void>,
  path = ALERT,
) {
  await open(page, ROOMS, view.theme, view.lang, view.width);
  // The fake connection is already open while the shell is still mounting. Let Rooms consume the first
  // session and finish its initial reads before the interruption or the alert's first read.
  await page.locator('[data-presence-share] [role="switch"]').waitFor();
  await settle(page);
  await before();
  await goTo(page, path);
  await page.locator('[data-home-alert]').waitFor();
}

type Fault = 'dropped' | 'busy' | 'invalid_input' | 'answered_elsewhere';

/**
 * Interrupt the fixture's next answer or keep its reads busy through remounts. For the race, let the
 * real fixture accept a different answer first so its reply and subsequent reads agree.
 */
async function failNext(page: Page, call: 'notify.alert.open' | 'notify.alert.reply', fault: Fault) {
  await page.evaluate(
    async ({ call, fault }) => {
      type Call = (name: string, input: unknown) => Promise<unknown>;
      const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: { session: { call: Call } } };
      const session = hub.app.session;
      const real: Call = session.call.bind(session);
      const HomeError = (await real('notify.alert.reply', {}).then(
        () => null,
        (error: unknown) => (error as object).constructor,
      )) as (new (error: unknown) => Error) | null;
      if (!HomeError) throw new Error('the made-up Home box took input it should refuse');
      let armed = true;
      if (fault === 'busy') {
        window.addEventListener(
          'fixture:recovered',
          () => {
            armed = false;
          },
          { once: true },
        );
      }
      session.call = async (name, input) => {
        if (!armed || name !== call) return real(name, input);
        // A mount can be discarded and read again. Keep the box busy across those reads until
        // the person retries. A lost or refused answer still affects exactly one write.
        if (fault !== 'busy') armed = false;
        if (fault === 'dropped') throw new Error('session dropped');
        if (fault === 'invalid_input') return real(name, {});
        if (fault === 'answered_elsewhere') {
          await real(name, { ref: (input as { ref: string }).ref, action: 'acknowledge' });
          return real(name, input);
        }
        throw new HomeError({ code: 'busy', until: new Date(Date.now() + 30_000).toISOString() });
      };
    },
    { call, fault },
  );
}

/** Takes the made-up Home box out of reach. */
async function unreachable(page: Page) {
  await page.evaluate(() => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
      app: { setReachable(on: boolean): void };
    };
    hub.app.setReachable(false);
  });
}

/** An alert is none of the household's places: no link in the sidebar or the tabs says it is the current page. */
async function noPlaceCurrent(page: Page) {
  await expect(page.locator('[data-nav][aria-current], [data-household-tab][aria-current]')).toHaveCount(0);
}

/** The focus is on what became of the answer, with a ring when the keyboard led there. */
async function focusOnOutcome(page: Page, ring: boolean) {
  const outcome = page.locator('[data-home-alert-outcome]');
  await expect(outcome).toBeFocused();
  if (!ring) return;
  const drawn = await outcome.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
  });
  expect(drawn.style, 'a ring around what became of the answer').not.toBe('none');
  expect(drawn.width).toBeGreaterThanOrEqual(2);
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
 * the rule's own words, or acknowledge in the page's language. Never an answer's id, and never also that someone
 * answered: the answer given here is the one line about it.
 */
async function answeredWith(page: Page, w: ReturnType<typeof wordsOf>, label: string) {
  const alert = page.locator('[data-home-alert]');
  await expect(alert).not.toHaveAttribute('data-home-alert-status', 'open');
  await expect(page.locator('[data-home-alert-answers]')).toHaveCount(0);
  await expect(page.locator('[data-household-notice="alert-reply-answered"]')).toContainText(label);
  await expect(alert).not.toContainText(/checking|acknowledge/i);
  await expect(alert).not.toContainText(w.alert.status.answered);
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
  await answeredWith(page, w, answer);
  await focusOnOutcome(page, false);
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
        await noPlaceCurrent(page);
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
        await noPlaceCurrent(page);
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
        await goTo(page, `${SETTINGS}?section=privacy`);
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
        await page.locator('[data-home-notify-row="quiet-window"]').waitFor();
        await fitsWidth(page, '[data-home-notify-row="quiet-window"]', 'quiet hours');
        await shot(page, `quiet-phone-${theme}-${lang}`, '[data-home-notify-row="quiet-window"]');
        await goTo(page, `${SETTINGS}?section=privacy`);
        await page.locator('[data-household-card="presence-inputs"]').waitFor();
        await settle(page);
        await fitsWidth(page, '[data-household-card="presence-inputs"]', 'presence inputs');

        await bigTargets(page, '[data-household-card="presence-inputs"]');
        const pending = page.locator('[data-household-row="presence-input-pending"]');
        const detail = await pending.locator('small').boundingBox();
        const allow = await pending.getByRole('button').first().boundingBox();
        expect(detail?.width).toBeGreaterThan(200);
        expect(allow?.y).toBeGreaterThanOrEqual((detail?.y ?? 0) + (detail?.height ?? 0));
        await tabsAtBottom(page);
        await shot(page, `inputs-phone-${theme}-${lang}`, '[data-household-card="presence-inputs"]');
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
      await answeredWith(page, w, CHECK_WINDOW);
      // The pressed button went: the focus is on what became of the answer, heard there.
      await focusOnOutcome(page, true);
      if (view.width === PHONE) await tabsAtBottom(page, '[data-home-alert]');
      await shot(page, `alert-keys-${view.width}-${view.theme}-${view.lang}`);
    });
  });
}

/** The failures on a desktop and a phone, in both languages and themes between them. */
const FAILURES = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
  { width: PHONE, theme: 'light', lang: 'en' },
  { width: 1440, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

const nameOf = (view: (typeof FAILURES)[number]) => `${view.width}-${view.theme}-${view.lang}`;

/** The alert as it shows after a failure: it fits, its buttons are 44px targets on a phone, the tabs stay down. */
async function stillFits(page: Page, view: (typeof FAILURES)[number], where: string) {
  await fitsWidth(page, '[data-home-alert]', where);
  if (view.width !== PHONE) return;
  await bigTargets(page, '[data-home-alert]');
  await tabsAtBottom(page);
}

for (const view of FAILURES) {
  test.describe(`in a ${BROWSER[view.lang]} browser`, () => {
    test.use({ locale: BROWSER[view.lang] });

    test(`an answer that got no reply, sent again (${nameOf(view)})`, async ({ page }) => {
      const w = wordsOf(view.lang);
      await openAlert(page, view.theme, view.lang, view.width);
      await failNext(page, 'notify.alert.reply', 'dropped');
      await page.getByRole('button', { name: w.alert.acknowledge, exact: true }).click();
      const lost = page.locator('[data-household-notice="alert-reply-lost"]');
      await expect(lost).toBeVisible();
      // The answers are still offered and say where the alert stands; the line says to send it again.
      await expect(page.locator('[data-home-alert-answers]')).toBeVisible();
      await expect(page.locator('[data-household-row="alert-status"]')).toContainText(w.alert.status.open);
      await focusOnOutcome(page, false);
      await stillFits(page, view, 'a lost answer');
      await settle(page, 100);
      await shot(page, `alert-lost-${nameOf(view)}`, '[data-home-alert-outcome]');
      await lost.getByRole('button', { name: w.alert.sendAgain }).click();
      await answeredWith(page, w, w.alert.acknowledge);
      await focusOnOutcome(page, false);
      await settle(page, 100);
      await shot(page, `alert-lost-sent-${nameOf(view)}`, '[data-home-alert-outcome]');
    });

    test(`a different answer arrived first (${nameOf(view)})`, async ({ page }) => {
      const w = wordsOf(view.lang);
      await openAlert(page, view.theme, view.lang, view.width);
      await failNext(page, 'notify.alert.reply', 'answered_elsewhere');
      await page.getByRole('button', { name: CHECK_WINDOW, exact: true }).click();
      const refused = page.locator('[data-household-notice="alert-reply-refused"]');
      await expect(refused).toHaveText(w.alert.refused.already_answered);
      await expect(page.locator('[data-household-row="alert-status"]')).toHaveCount(0);
      await expect(page.locator('[data-home-alert-answers]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: w.alert.sendAgain })).toHaveCount(0);
      await focusOnOutcome(page, false);
      await stillFits(page, view, 'another answer won');
      await settle(page, 100);
      await shot(page, `alert-refused-${nameOf(view)}`, '[data-home-alert-outcome]');
    });

    test(`an answer the Home box answered with an error (${nameOf(view)})`, async ({ page }) => {
      const w = wordsOf(view.lang);
      await openAlert(page, view.theme, view.lang, view.width);
      await failNext(page, 'notify.alert.reply', 'invalid_input');
      await page.getByRole('button', { name: w.alert.acknowledge, exact: true }).click();
      await expect(page.locator('[data-household-notice="alert-reply-failed"]')).toHaveText(
        w.alert.answerFailed,
      );
      // Nothing was taken: the answers are still offered, and Send again isn't (that is for a lost answer).
      await expect(page.locator('[data-home-alert-answers] button')).toHaveCount(2);
      await expect(page.getByRole('button', { name: w.alert.sendAgain })).toHaveCount(0);
      await focusOnOutcome(page, false);
      await stillFits(page, view, 'a failed answer');
      await settle(page, 100);
      await shot(page, `alert-failed-${nameOf(view)}`, '[data-home-alert-outcome]');
    });

    test(`while the Home box can't be reached (${nameOf(view)})`, async ({ page }) => {
      const w = wordsOf(view.lang);
      // Before it opened: it opens once the Home box is back.
      await openAlertAfter(page, view, () => unreachable(page));
      await expect(page.locator('[data-household-notice="alert-offline"]')).toBeVisible();
      await expect(page.locator('[data-household-card="alert"]')).toHaveCount(0);
      await stillFits(page, view, 'offline before it opened');
      await settle(page, 100);
      await shot(page, `alert-offline-unopened-${nameOf(view)}`);
      // After it opened: it shows, and nothing can be answered.
      await openAlert(page, view.theme, view.lang, view.width);
      await unreachable(page);
      await expect(page.locator('[data-household-notice="alert-offline"]')).toBeVisible();
      const answers = page.locator('[data-home-alert-answers] button');
      await expect(answers).toHaveCount(2);
      for (const button of await answers.all()) await expect(button).toBeDisabled();
      await expect(page.locator('[data-household-card="alert"]')).toContainText(w.alert.urgent);
      await stillFits(page, view, 'offline after it opened');
      await settle(page, 100);
      await shot(page, `alert-offline-${nameOf(view)}`);
    });

    test(`answers closed, not theirs here, and opened on Try again (${nameOf(view)})`, async ({ page }) => {
      const w = wordsOf(view.lang);
      // Answers closed: where it stands and when, and nothing to press.
      await openAlertAfter(page, view, () => page.clock.setFixedTime(AFTER_CLOSE));
      await expect(page.locator('[data-home-alert]')).toHaveAttribute('data-home-alert-status', 'expired');
      await expect(page.locator('[data-household-row="alert-status"]')).toContainText(w.alert.status.expired);
      await expect(page.locator('[data-home-alert] button')).toHaveCount(0);
      await noPlaceCurrent(page);
      await stillFits(page, view, 'answers closed');
      await settle(page, 100);
      await shot(page, `alert-closed-${nameOf(view)}`);

      // An alert the Home box doesn't have for them here.
      await open(page, OTHER_ALERT, view.theme, view.lang, view.width);
      await expect(page.locator('[data-household-card="alert-unknown"]')).toBeVisible();
      await expect(page.locator('[data-household-card="alert-unknown"]')).toContainText(w.alert.unknownLine);
      await stillFits(page, view, 'not theirs here');
      await settle(page, 100);
      await shot(page, `alert-unknown-${nameOf(view)}`);

      // It couldn't open: Try again, from the keyboard, opens it and starts the focus at its title.
      await openAlertAfter(page, view, () => failNext(page, 'notify.alert.open', 'busy'));
      const failed = page.locator('[data-household-notice="alert-failed"]');
      await expect(failed).toBeVisible();
      await stillFits(page, view, 'it couldn’t open');
      await settle(page, 100);
      await shot(page, `alert-load-failed-${nameOf(view)}`);
      await page.evaluate(() => {
        window.dispatchEvent(new Event('fixture:recovered'));
      });
      await failed.getByRole('button', { name: w.alert.tryAgain }).focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-home-alert]')).toHaveAttribute('data-home-alert-status', 'open');
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
      await settle(page, 100);
      await shot(page, `alert-load-again-${nameOf(view)}`);
    });
  });
}

/** The alert's words, by what a person calls them. */
const ALERT_GROWS = {
  title: '[data-home-alert] h1',
  home: '[data-home-alert] header p',
  says: '[data-home-alert-says]',
  'where it stands': '[data-household-row="alert-status"] strong',
  'when answers close': '[data-household-row="alert-status"] small',
  'Your answer': '[data-home-alert-answers] legend',
  'an answer': '[data-home-alert-answers] button',
};

for (const theme of THEMES) {
  const lang: Lang = theme === 'light' ? 'en' : 'nl';
  test.describe(`in a ${BROWSER[lang]} browser`, () => {
    test.use({ locale: BROWSER[lang] });

    test(`an alert at twice the text size on a phone (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      const where = `the alert, large text, ${theme}, ${lang}`;
      await openAlert(page, theme, lang, PHONE);
      const sizes = await expectTextGrows(page, ALERT_GROWS, where);
      mkdirSync(SHOTS, { recursive: true });
      writeFileSync(resolve(SHOTS, `alert-large-sizes-${theme}-${lang}.txt`), `${sizes.join('\n')}\n`);
      await fitsWidth(page, '[data-home-alert]', where);
      await bigTargets(page, '[data-home-alert-answers]');
      await tabsAtBottom(page);
      await shot(page, `alert-large-${theme}-${lang}`);
      await shot(page, `alert-large-answers-${theme}-${lang}`, '[data-home-alert-answers]');
      // An answer that got no reply: its line and Send again grow and fit too.
      await failNext(page, 'notify.alert.reply', 'dropped');
      await page.getByRole('button', { name: CHECK_WINDOW, exact: true }).click();
      const lost = page.locator('[data-household-notice="alert-reply-lost"]');
      await expect(lost).toBeVisible();
      const line = await lost.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
      expect(line, 'the lost answer’s words at twice the text size').toBeGreaterThanOrEqual(28);
      await fitsWidth(page, '[data-home-alert]', `${where}, lost`);
      await bigTargets(page, '[data-home-alert-outcome]');
      await tabsAtBottom(page);
      await shot(page, `alert-large-lost-${theme}-${lang}`, '[data-home-alert-outcome]');
      await lost.getByRole('button', { name: w.alert.sendAgain }).click();
      await answeredWith(page, w, CHECK_WINDOW);
      await fitsWidth(page, '[data-home-alert]', `${where}, answered`);
      await shot(page, `alert-large-answered-${theme}-${lang}`, '[data-home-alert-outcome]');
    });
  });
}
