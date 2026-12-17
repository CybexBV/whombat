/**
 * Live view of a camera on Home (Home API 2.40), drawn by the cameras harness (`/visual/homeCameras.html`, area `live`:
 * Hearth Court, an invented home, over the made-up Home box's live view, whose frames are invented drawings) in light
 * and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size at 390 and 320: Live
 * view with Snapshot under Gate bell's words, the live sheet drawing frames, stopped and watched again in the other
 * quality, a hidden tab, the made-up Home box's faults, through a Whombat, and the owner's form saying what a grant of
 * live view gives.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, each camera's buttons stay whole inside the card (wrapping their words rather than
 * leaving it), every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes and grows with the reader's text size (the quality choices' controls too, beside their words), frames are
 * drawn on a canvas from memory (never an image, a link or an address of any kind) and keep coming, focus goes to the
 * sheet's title and back to the button that opened it, and the frame is gone the moment the view stops. Stop, the
 * view's privacy control, and Close stay in sight and uncovered wherever the sheet is scrolled, while all of the sheet
 * can still be scrolled to above them, and a view that stopped is said as a warning. Every state is also saved to
 * `tmp/visual/home-camera-live/` to look at.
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
const STOPPED = '[data-household-notice="camera-live-stopped"]';
const GATE_ROW = `${CARD} [data-household-row="camera:yard/gate-bell"]`;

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

/** Waits two frames, so what scrolled has drawn where it now sits. */
const drawnFrames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/**
 * The sheet's buttons stay pinned in sight at its foot: each of `buttons` (Stop, or Watch again once stopped, and Close)
 * inside the sheet and the screen with nothing over it, scrolled to the top and to the end; and scrolled to the end,
 * the privacy line shows whole above them, so all of the sheet can be reached.
 */
async function expectButtonsPinned(page: Page, sheet: Locator, buttons: readonly string[], where: string) {
  for (const to of ['top', 'end'] as const) {
    await sheet.evaluate((el, to) => {
      el.scrollTop = to === 'top' ? 0 : el.scrollHeight;
    }, to);
    await drawnFrames(page);
    const at = await sheet.evaluate((el, buttons) => {
      const box = el.getBoundingClientRect();
      const found = [...el.querySelectorAll('button')].filter((b) =>
        buttons.includes((b.textContent ?? '').trim()),
      );
      const hidden = buttons.filter((name) => {
        const b = found.find((f) => (f.textContent ?? '').trim() === name);
        if (!b) return true;
        const r = b.getBoundingClientRect();
        const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return (
          r.top < box.top - 0.5 ||
          r.bottom > box.bottom + 0.5 ||
          r.bottom > window.innerHeight + 0.5 ||
          !over ||
          !b.contains(over)
        );
      });
      const bar = found[0]?.parentElement?.getBoundingClientRect();
      const words = el.querySelector('[data-camera-live-private]')?.getBoundingClientRect();
      return {
        hidden,
        privacy: words && bar ? { top: words.top, bottom: words.bottom, bar: bar.top, sheet: box.top } : null,
      };
    }, buttons);
    expect
      .soft(at.hidden, `${where}, scrolled to the ${to}: the sheet's buttons in sight, uncovered`)
      .toEqual([]);
    if (to === 'end') {
      expect.soft(at.privacy, `${where}: the privacy line is there`).not.toBeNull();
      if (at.privacy) {
        expect
          .soft(at.privacy.bottom, `${where}, scrolled to the end: the privacy line ends above the buttons`)
          .toBeLessThanOrEqual(at.privacy.bar + 0.5);
        expect
          .soft(at.privacy.top, `${where}, scrolled to the end: the privacy line starts in the sheet`)
          .toBeGreaterThanOrEqual(at.privacy.sheet - 0.5);
      }
    }
  }
  await sheet.evaluate((el) => {
    el.scrollTop = 0;
  });
}

/** The keyboard's next stop after the sheet's title, a quality choice, scrolls clear of the pinned buttons. */
async function expectFocusClear(page: Page, sheet: Locator, where: string) {
  await sheet.locator('h2').focus();
  await page.keyboard.press('Tab');
  const radio = sheet.getByRole('radio', { checked: true });
  await expect(radio).toBeFocused();
  await drawnFrames(page);
  const at = await radio.evaluate((input) => {
    const label = (input.closest('label') ?? input).getBoundingClientRect();
    const sheet = input.closest('[data-household-sheet]');
    const bar = sheet?.querySelector('[data-camera-live-body]')?.nextElementSibling?.getBoundingClientRect();
    return {
      top: label.top,
      bottom: label.bottom,
      sheet: sheet?.getBoundingClientRect().top ?? 0,
      bar: bar?.top ?? 0,
    };
  });
  expect
    .soft(at.bottom, `${where}: the focused choice ends above the pinned buttons`)
    .toBeLessThanOrEqual(at.bar + 0.5);
  expect
    .soft(at.top, `${where}: the focused choice starts in the sheet`)
    .toBeGreaterThanOrEqual(at.sheet - 0.5);
}

/** A quality choice's control: its size, and where its middle sits against the middle of its words' first line. */
const choiceControl = (sheet: Locator) =>
  sheet
    .getByRole('radio')
    .first()
    .evaluate((input) => {
      const r = input.getBoundingClientRect();
      const words = [...(input.closest('label')?.childNodes ?? [])].find(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim(),
      );
      const range = document.createRange();
      if (words) range.selectNodeContents(words);
      const line = words ? range.getClientRects()[0] : undefined;
      return {
        size: r.width,
        off: line ? Math.abs(r.top + r.height / 2 - (line.top + line.height / 2)) : Number.POSITIVE_INFINITY,
        line: line?.height ?? 0,
      };
    });

/** Gate bell's Live view and Snapshot sit under its words, which keep the card's width instead of a narrow column. */
async function expectButtonsUnderWords(page: Page, where: string) {
  const at = await page.locator(GATE_ROW).evaluate((row) => {
    const words = row.querySelector('strong')?.parentElement?.getBoundingClientRect();
    const ends = row.querySelector('[data-camera-row-ends]')?.getBoundingClientRect();
    return words && ends
      ? { words: words.bottom, ends: ends.top, wide: words.width / row.clientWidth }
      : null;
  });
  expect(at, `${where}: Gate bell's words and buttons`).not.toBeNull();
  if (!at) return;
  expect
    .soft(at.ends, `${where}: Gate bell's buttons under its words`)
    .toBeGreaterThanOrEqual(at.words - 0.5);
  expect.soft(at.wide, `${where}: Gate bell's words keep most of the card's width`).toBeGreaterThan(0.6);
}

/**
 * Gate bell's Snapshot and Live view and Back garden's Snapshot, Snapshot on both rows, each stay whole inside the card's
 * edges with their picture and every line of their words inside the button: a button may wrap its words, never lose,
 * clip or cut them short.
 */
async function expectRowButtonsInCard(page: Page, lang: Lang, where: string) {
  const w = wordsOf(lang);
  const wanted = [
    { label: fillWords(w.snapshot.takeOf, { name: 'Gate bell' }), words: w.snapshot.take },
    { label: fillWords(w.snapshot.takeOf, { name: 'Back garden' }), words: w.snapshot.take },
    { label: fillWords(w.live.watchOf, { name: 'Gate bell' }), words: w.live.watch },
  ];
  const found = await page.locator(CARD).evaluate(
    (card, labels) => {
      const box = card.getBoundingClientRect();
      const cs = getComputedStyle(card);
      const left = box.left + Number.parseFloat(cs.borderLeftWidth) + Number.parseFloat(cs.paddingLeft);
      const right = box.right - Number.parseFloat(cs.borderRightWidth) - Number.parseFloat(cs.paddingRight);
      const buttons = [...card.querySelectorAll('[data-household-row^="camera:"] button')];
      return labels.map((label) => {
        const b = buttons.find((x) => x.getAttribute('aria-label') === label);
        if (!b) return { label, present: false, inCard: false, whole: false, words: '' };
        const r = b.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(b);
        const parts = [...range.getClientRects()].filter((p) => p.width > 0 && p.height > 0);
        const inside = (p: DOMRect) =>
          p.left >= r.left - 0.5 &&
          p.right <= r.right + 0.5 &&
          p.top >= r.top - 0.5 &&
          p.bottom <= r.bottom + 0.5;
        return {
          label,
          present: true,
          inCard: r.left >= left - 0.5 && r.right <= right + 0.5,
          whole:
            parts.length > 0 &&
            parts.every(inside) &&
            b.scrollWidth <= b.clientWidth + 1 &&
            b.scrollHeight <= b.clientHeight + 1,
          words: (b.textContent ?? '').trim(),
        };
      });
    },
    wanted.map((x) => x.label),
  );
  expect
    .soft(
      found.filter((f) => !f.present).map((f) => f.label),
      `${where}: Snapshot on both rows, and Live view`,
    )
    .toEqual([]);
  expect
    .soft(
      found.filter((f) => f.present && !f.inCard).map((f) => f.label),
      `${where}: each camera's buttons inside the card`,
    )
    .toEqual([]);
  expect
    .soft(
      found.filter((f) => f.present && !f.whole).map((f) => f.label),
      `${where}: each camera's buttons hold their picture and all their words`,
    )
    .toEqual([]);
  expect
    .soft(
      found.filter((f, i) => f.present && f.words !== wanted[i]?.words).map((f) => `${f.label}: ${f.words}`),
      `${where}: each camera's buttons say their words in full`,
    )
    .toEqual([]);
}

/** A deliberate stop is polite. A fault gets a warning and interrupts. */
async function expectStopTone(notice: Locator, where: string, warning: boolean) {
  await expect(notice).toHaveAttribute('role', warning ? 'alert' : 'status');
  const tone = await notice.evaluate((el) => {
    // Each colour from a probe of its own that never transitions: a probe whose colour changes reads, while the change
    // runs, as the colour it had before.
    const colourOf = (value: string) => {
      const probe = document.createElement('span');
      probe.style.transition = 'none';
      probe.style.color = value;
      el.parentElement?.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    const icon = el.querySelector('svg');
    return {
      edge: getComputedStyle(el).borderTopColor,
      icon: icon ? getComputedStyle(icon).color : '',
      plain: colourOf('var(--line2)'),
      brand: colourOf('var(--brand)'),
      warn: colourOf('var(--warn)'),
      warnText: colourOf('var(--warn-text)'),
    };
  });
  expect.soft(tone.edge, where).toBe(warning ? tone.warn : tone.plain);
  expect.soft(tone.icon, where).toBe(warning ? tone.warnText : tone.brand);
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
        await expectButtonsUnderWords(page, where);
        await expectRowButtonsInCard(page, lang, where);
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
        await expect(sheet.locator(STOPPED)).toHaveText(w.live.stopped.closed);
        await expectStopTone(sheet.locator(STOPPED), `${where}, stopped`, false);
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

test('at twice the text size live view grows, keeps Stop in sight and still fits on a phone', async ({
  page,
}) => {
  const w = wordsOf('nl');
  for (const [width, theme] of [
    [390, 'light'],
    [390, 'dark'],
    [320, 'dark'],
    [320, 'light'],
  ] as const) {
    const where = `live view, large text, ${width}, ${theme}`;
    await openHarness(page, 'live', theme, 'nl', width);
    await watchButton(page, 'nl').click();
    const sheet = page.locator(LIVE);
    await frameDrawn(sheet);
    await expect(sheet.locator('[data-camera-live-status]')).toHaveText(withTime(w.live.on));
    const control = await choiceControl(sheet);
    await expectTextGrows(
      page,
      {
        title: `${LIVE} h2`,
        status: `${LIVE} [data-camera-live-status]`,
        time: `${LIVE} figcaption`,
        quality: `${LIVE} legend`,
        'quality choice': `${LIVE} label`,
        'quality control': `${LIVE} input[type="radio"]`,
        privacy: `${LIVE} [data-camera-live-private]`,
        Stop: `${LIVE} button`,
        'Live view': `${GATE_ROW} button`,
      },
      where,
    );
    await frameDrawn(sheet);
    await settle(page, 150);
    // The quality choices' controls grow with their words and stay beside their first line.
    const grown = await choiceControl(sheet);
    expect
      .soft(grown.size, `${where}: the quality control grows with the text`)
      .toBeGreaterThanOrEqual(control.size * 1.9);
    expect
      .soft(grown.off, `${where}: the quality control sits by its words' first line`)
      .toBeLessThanOrEqual(grown.line * 0.2);
    expectClean(await inspect(page, LIVE, true), where);
    await expectButtonsPinned(page, sheet, [w.live.stop, w.live.close], where);
    await expectFocusClear(page, sheet, where);
    await sheet.evaluate((el) => {
      el.scrollTop = 0;
    });
    await settle(page, 150);
    await shot(page, `live-large-${width}-${theme}`);

    // Stopped at this size: the warning shows, and Watch again and Close stay in sight.
    await sheet.getByRole('button', { name: w.live.stop, exact: true }).click();
    await expect(sheet.locator(STOPPED)).toHaveText(w.live.stopped.closed);
    await expectStopTone(sheet.locator(STOPPED), `${where}, stopped`, false);
    await expectButtonsPinned(page, sheet, [w.live.again, w.live.close], `${where}, stopped`);
    expectClean(await inspect(page, LIVE, true), `${where}, stopped`);
    await shot(page, `stopped-large-${width}-${theme}`);

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expectClean(await inspect(page, CARD, true), `cameras with Live view, large text, ${width}, ${theme}`);
    await expectButtonsUnderWords(page, `cameras, large text, ${width}, ${theme}`);
    await expectRowButtonsInCard(page, 'nl', `cameras, large text, ${width}, ${theme}`);
    await shot(page, `card-large-${width}-${theme}`);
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
    await expect(sheet.locator(STOPPED)).toHaveText(w.live.stopped.hidden);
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
    await expect(sheet.locator(STOPPED)).toHaveText(says, { timeout: 20_000 });
    await expect(sheet.locator(CANVAS)).toHaveCount(0);
    await expectStopTone(sheet.locator(STOPPED), `fault ${fault}, ${theme}`, true);
    await settle(page, 150);
    expectClean(await inspect(page, LIVE, true), `fault ${fault}, ${theme}`);
    await shot(page, `fault-${fault}-${theme}`);
  }
});

test('on a 320px phone at twice the text size each fault is a warning, with Watch again in sight', async ({
  page,
}) => {
  const w = wordsOf('nl');
  const faults: [string, string, Theme][] = [
    ['spoil', w.live.stopped.spoiled, 'dark'],
    ['busy', w.live.stopped.busy, 'light'],
    ['disconnect', w.live.stopped.not_live, 'dark'],
    ['stall', w.live.stopped.timeout, 'light'],
  ];
  for (const [fault, says, theme] of faults) {
    const where = `fault ${fault}, large text, 320, ${theme}`;
    await openHarness(page, 'live', theme, 'nl', 320, true, fault);
    await watchButton(page, 'nl').click();
    const sheet = page.locator(LIVE);
    await expect(sheet.locator(STOPPED)).toHaveText(says, { timeout: 20_000 });
    await expect(sheet.locator(CANVAS)).toHaveCount(0);
    await expectStopTone(sheet.locator(STOPPED), where, true);
    await settle(page, 150);
    expectClean(await inspect(page, LIVE, true), where);
    await expectButtonsPinned(page, sheet, [w.live.again, w.live.close], where);
    await shot(page, `fault-${fault}-large-320-${theme}`);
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
