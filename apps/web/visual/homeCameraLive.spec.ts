/**
 * Live view of a camera on Home (Home API 2.40), drawn by the cameras harness (`/visual/homeCameras.html`, area `live`:
 * Hearth Court, an invented home, over the made-up Home box's live view, whose frames are invented drawings) in light
 * and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size: Live view beside
 * Snapshot on Gate bell, the live sheet drawing frames, stopped and watched again in the other quality, a hidden tab,
 * the made-up Home box's faults, through a Whombat, and the owner's form saying what a grant of live view gives.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes and grows with the reader's text size, frames are drawn on a canvas from memory (never an image, a link or an
 * address of any kind) and keep coming, focus goes to the sheet's title and back to the button that opened it, and the
 * frame is gone the moment the view stops. Every state is also saved to `tmp/visual/home-camera-live/` to look at.
 */
import type { Locator, Page } from '@playwright/test';
import { fillWords } from '@whombat/client/home-box-app';
import {
  ACCESS,
  CARD,
  expectClean,
  GRANT,
  inspect,
  LANGS,
  type Lang,
  openHarness,
  shotsIn,
  WIDTHS,
  wordsOf,
} from './homeCameraChecks';
import { expect, settle, THEMES, type Theme, test } from './support/harness';
import { expectTextGrows } from './support/largeText';

const shot = shotsIn('home-camera-live');
const LIVE = '[data-household-sheet="camera-live"]';
const CANVAS = '[data-camera-live-canvas]';

const watchButton = (page: Page, lang: Lang, name = 'Gate bell') =>
  page.getByRole('button', { name: fillWords(wordsOf(lang).live.watchOf, { name }), exact: true });

/** A line of the catalog with its `{time}` as any clock time. */
const withTime = (line: string) =>
  new RegExp(`^${line.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace('{time}', '\\d\\d:\\d\\d')}$`);

/** Waits until the canvas holds a checked frame, drawn: the drawing's size, and more than a few colours in it. */
async function frameDrawn(sheet: Locator) {
  const canvas = sheet.locator(CANVAS);
  await expect(canvas).toHaveAttribute('data-camera-frame', /^\d+$/);
  const drawn = await canvas.evaluate((el: HTMLCanvasElement) => {
    const g = el.getContext('2d') as CanvasRenderingContext2D;
    const { data } = g.getImageData(0, 0, el.width, el.height);
    const colours = new Set<number>();
    for (let i = 0; i < data.length; i += 4 * 31) {
      colours.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
    }
    return { width: el.width, height: el.height, colours: colours.size };
  });
  expect(drawn).toMatchObject({ width: 192, height: 144 });
  expect(drawn.colours).toBeGreaterThan(8);
  return canvas;
}

/** Nothing in the page names a picture by address, nor the view by its reference. */
async function expectNoAddress(page: Page, where: string) {
  const body = await page.evaluate(() => document.body.innerHTML);
  expect
    .soft(body, `${where}: no blob or data address, no view reference`)
    .not.toMatch(/blob:|data:image\/jpeg|lv_[A-Za-z0-9_-]{22}/);
}

async function setTabHidden(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`live view fits, reads and draws frames from memory (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const phone = width < 720;
        const where = `live at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'live', theme, lang, width);
        // Live view only where the row lists it, beside Snapshot; no line about why it isn't here.
        const watch = watchButton(page, lang);
        await expect(watch).toBeEnabled();
        await expect(watchButton(page, lang, 'Back garden')).toHaveCount(0);
        await expect(page.locator('[data-household-notice="cameras-stream"]')).toHaveCount(0);
        expectClean(await inspect(page, CARD, phone), where);
        await shot(page, `card-${width}-${theme}-${lang}`);

        await watch.click();
        const sheet = page.locator(LIVE);
        await expect(sheet.locator('h2')).toBeFocused();
        await expect(sheet.locator('h2')).toHaveText(fillWords(w.live.title, { name: 'Gate bell' }));
        const canvas = await frameDrawn(sheet);
        await expect(canvas).toHaveAttribute('role', 'img');
        await expect(canvas).toHaveAttribute('aria-label', fillWords(w.live.alt, { name: 'Gate bell' }));
        await expect(sheet.locator('[data-camera-live-status]')).toHaveText(withTime(w.live.on));
        await expect(sheet.getByRole('radio', { name: w.live.low })).toBeChecked();
        await expect(sheet.locator('img, a, video')).toHaveCount(0);
        // Frames keep coming.
        const first = await canvas.getAttribute('data-camera-frame');
        await expect.poll(() => canvas.getAttribute('data-camera-frame')).not.toBe(first);
        await expectNoAddress(page, where);
        await settle(page, 150);
        expectClean(await inspect(page, LIVE, phone), `${where}, watching`);
        await shot(page, `live-${width}-${theme}-${lang}`);

        // Stop: the frame goes at once and the sheet says so; Watch again opens the other quality.
        await sheet.getByRole('button', { name: w.live.stop, exact: true }).click();
        await expect(sheet.locator(CANVAS)).toHaveCount(0);
        await expect(sheet.locator('[data-household-notice="camera-live-stopped"]')).toHaveText(
          w.live.stopped.closed,
        );
        await settle(page, 150);
        expectClean(await inspect(page, LIVE, phone), `${where}, stopped`);
        await shot(page, `stopped-${width}-${theme}-${lang}`);
        await sheet.getByRole('radio', { name: w.live.medium }).check();
        await sheet.getByRole('button', { name: w.live.again, exact: true }).click();
        await frameDrawn(sheet);
        await expect(sheet.getByRole('radio', { name: w.live.medium })).toBeChecked();
        await settle(page, 150);
        await shot(page, `live-medium-${width}-${theme}-${lang}`);

        // Close: the frame goes, and focus goes back to Live view.
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(watch).toBeFocused();
        await expect(page.locator(CANVAS)).toHaveCount(0);
      }
    });
  }
}

test('at twice the text size live view grows and still fits on a phone', async ({ page }) => {
  const w = wordsOf('nl');
  for (const theme of THEMES) {
    await openHarness(page, 'live', theme, 'nl', 390);
    await watchButton(page, 'nl').click();
    const sheet = page.locator(LIVE);
    await frameDrawn(sheet);
    await expect(sheet.locator('[data-camera-live-status]')).toHaveText(withTime(w.live.on));
    await expectTextGrows(
      page,
      {
        title: `${LIVE} h2`,
        status: `${LIVE} [data-camera-live-status]`,
        time: `${LIVE} figcaption`,
        quality: `${LIVE} legend`,
        'quality choice': `${LIVE} label`,
        'Live view': `${CARD} [data-household-row="camera:yard/gate-bell"] button`,
      },
      `live view, large text, ${theme}`,
    );
    await frameDrawn(sheet);
    await settle(page, 150);
    expectClean(await inspect(page, LIVE, true), `live view, large text, ${theme}`);
    await shot(page, `live-large-${theme}`);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expectClean(await inspect(page, CARD, true), `cameras with Live view, large text, ${theme}`);
    await shot(page, `card-large-${theme}`);
  }
});

test('a hidden tab stops live view and says so; only Watch again opens it again', async ({ page }) => {
  const w = wordsOf('en');
  for (const theme of THEMES) {
    await openHarness(page, 'live', theme, 'en', 390);
    await watchButton(page, 'en').click();
    const sheet = page.locator(LIVE);
    await frameDrawn(sheet);
    await setTabHidden(page, true);
    await expect(sheet.locator(CANVAS)).toHaveCount(0);
    await expect(sheet.locator('[data-household-notice="camera-live-stopped"]')).toHaveText(
      w.live.stopped.hidden,
    );
    await expect(sheet.getByRole('button', { name: w.live.again, exact: true })).toBeDisabled();
    await setTabHidden(page, false);
    await settle(page, 1000);
    await expect(sheet.locator(CANVAS)).toHaveCount(0);
    await shot(page, `hidden-${theme}`);
    await sheet.getByRole('button', { name: w.live.again, exact: true }).click();
    await frameDrawn(sheet);
  }
});

test('the made-up Home box’s faults never show a frame and each says why', async ({ page }) => {
  const w = wordsOf('en');
  const faults: [string, string, Theme][] = [
    ['spoil', w.live.stopped.spoiled, 'light'],
    ['busy', w.live.stopped.busy, 'dark'],
    ['disconnect', w.live.stopped.not_live, 'light'],
    ['stall', w.live.stopped.timeout, 'dark'],
  ];
  for (const [fault, says, theme] of faults) {
    await openHarness(page, 'live', theme, 'en', 390, false, fault);
    await watchButton(page, 'en').click();
    const sheet = page.locator(LIVE);
    await expect(sheet.locator('[data-household-notice="camera-live-stopped"]')).toHaveText(says, {
      timeout: 20_000,
    });
    await expect(sheet.locator(CANVAS)).toHaveCount(0);
    await settle(page, 150);
    expectClean(await inspect(page, LIVE, true), `fault ${fault}, ${theme}`);
    await shot(page, `fault-${fault}-${theme}`);
  }
});

test('through a Whombat live view says where it opens; the owner’s form says what a grant gives', async ({
  page,
}) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'live-away', 'dark', 'en', width);
    await expect(page.locator('[data-household-notice="cameras-stream"]')).toHaveText(w.stream.away);
    await expect(watchButton(page, 'en')).toHaveCount(0);
    expectClean(await inspect(page, CARD, width < 720), `away at ${width}`);
    await shot(page, `away-${width}`);
  }
  for (const [area, line] of [
    ['live-settings', w.access.streamLine.live],
    ['settings', w.access.streamLine.older],
  ] as const) {
    await openHarness(page, area, 'light', 'en', 390);
    const give = page.locator(ACCESS).getByRole('button', { name: w.access.give, exact: true });
    await give.click();
    const sheet = page.locator(GRANT);
    await expect(sheet.locator('h2')).toBeFocused();
    await expect(sheet).toContainText(line);
    await settle(page, 150);
    expectClean(await inspect(page, GRANT, true), `Give access, ${area}`);
    await shot(page, `give-${area}`);
  }
});
