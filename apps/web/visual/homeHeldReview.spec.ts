/**
 * Home's review of a control Home's one engine held (Home API 2.46, docs/contracts/home-targets.md “Native control”),
 * and the room's notice while Home's clock isn't set, drawn by the web's own Home components in fixture mode, in both
 * themes, at the desktop's 1440 and a phone's 390, then at 320 with text at 200 %. Teo, a member, on the design's
 * evening (12 December, 22:01:30 in Amsterdam). The made-up Home box's stories (`whombat:fixture-home-held` = `another`,
 * `whombat:fixture-home-clock` = `untrusted`, `fakeHeldControl.ts`): another resident chose the kitchen's Ceiling, its
 * Garden blind and the living room's Front blind until 22:15, and Home proposes 30 minutes from the minute.
 *
 * - A held light: the Ceiling's switch sends nothing and Home's review opens with the other choice's end, the proposed
 *   one, Cancel and Turn off, under the power mark. Turn off sends it once and the switch follows the light.
 * - A held blind: the Garden blind's slider and its Stop open the same review, under the blind's mark and Stop's square.
 *   The slider's review names the exact position asked for, as the blind's own slider says it (0 open, 100 closed);
 *   Stop's names none. Cancel and Escape leave the other choice, say so under the value and give focus back; Change
 *   moves the blind, and its slider then says what the review named.
 * - Home's clock isn't set: the living room says so above the room, and its ends and a held review's read as the time
 *   left, never a time of day. What happened (the wall switch in Right now, Recent activity, Activity) keeps its source
 *   and result but no time of day or date, and Right now offers Turn off and Resume but not Extend, which Home refuses
 *   without a set clock.
 * - An Ask me setting (`whombat:fixture-home-held` = `ask`): the kitchen Thermostat's set point is set to Ask me, so its
 *   plus on the device's page sends nothing and the same sheet opens with the setting and the exact choice, no ends and
 *   no time. Confirm shows Change, and a screen reader hears the device, the setting and the choice with it. Cancel
 *   sends nothing and says so under the value; Change sends it once and the thermostat reports the new set point.
 * - Away from Home's start (the Kitchen wall dashboard at `dashboards/<id>`): the Ceiling's switch opens the same review
 *   once. Cancel and Escape send nothing and give focus back to the switch; Turn off sends it once.
 *
 * The review sheet is compared with the room design's review (docs/design-handoff/home-room/index.html,
 * `screen=review`), whose Turn off is the same button, and the clock notice with the design's owner-pause notice
 * (`state=paused`), which it shares: sizes, places, type and surfaces, as homeRoom.spec.ts compares the room. Each state
 * also checks Home's words and ends, exactly the right controls, 44px targets (48 on a phone) and that nothing is cut
 * off or sticks out. At 320 with text at 200 % the review is also saved at its top, as it opens, beside the view
 * scrolled to its buttons, and so is the blind's, whose title with its position is the longest. There are no baselines:
 * with `HOME_HELD_SHOTS=<folder>` each state is saved there as a picture.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { homeBlindText, homeBoxWords } from '@whombat/client/home-box';
import { homeDashboardWords, homeRoomWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOME_HELD_SHOTS ? resolve(process.env.HOME_HELD_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const MOCK_FILE = resolve(REPO_ROOT, 'docs/design-handoff/home-room/index.html');
const HAS_MOCK = existsSync(MOCK_FILE);
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const KITCHEN = `/homebox/${BOX}/rooms/kitchen`;
const THERMOSTAT = `/homebox/${BOX}/devices/kitchen-thermostat`;
const LIVING_ROOM = `/homebox/${BOX}/rooms/living-room`;
/** The made-up Home box's shared Kitchen wall dashboard (`FAKE_DASHBOARD_IDS.kitchenWall`), nobody's start. */
const KITCHEN_WALL = `/homebox/${BOX}/dashboards/${FAKE_DASHBOARD_IDS.kitchenWall}`;
// The room design's evening, Europe/Amsterdam: the other choice ends at 22:15, Home proposes 22:31.
const NOW = new Date('2026-12-12T21:01:30Z');
const OTHER_END = '22:15';
const PROPOSED_END = '22:31';
const TIME_OF_DAY = /\b\d{1,2}[:.]\d{2}\b/;

const w = homeRoomWords('en');
const W = homeBoxWords('en');
/** An end as Home's review says it while Home's clock isn't set: “In 14 minutes”. */
const fromNow = (minutes: number) => w.end.fromNow.replace('{left}', w.end.left(minutes, { count: minutes }));
/** A blind's position as its own slider says it (0 open, 100 closed): what a held blind's review must name. */
const position = (value: number) => homeBlindText(value, { locale: 'en' });

// The fixture keys of apps/web/src/app/homeBoxAppFixtures.ts.
const HELD = { 'whombat:fixture-home-held': 'another' };
const ASK = { 'whombat:fixture-home-held': 'ask' };
const CLOCK_UNSET = { 'whombat:fixture-home-clock': 'untrusted', 'whombat:fixture-home-room': 'wall' };

type Prop =
  | 'width'
  | 'height'
  | 'left'
  | 'top'
  | 'bottom'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left';

type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

async function read(page: Page, selector: string, props: readonly Prop[]) {
  const found = page.locator(selector).first();
  await found.waitFor({ state: 'attached', timeout: 10_000 });
  return found.evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const out: Record<string, string | number> = {};
    for (const p of props) {
      if (p === 'width') out[p] = r.width;
      else if (p === 'height') out[p] = r.height;
      else if (p === 'left') out[p] = r.left;
      else if (p === 'top') out[p] = r.top;
      else if (p === 'bottom') out[p] = r.bottom;
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

/** Sizes and type within a pixel; places from the page's title down (`offset`), as homeRoom.spec.ts compares them. */
async function compare(mock: Page, app: Page, probes: readonly Probe[], offset = { mock: 0, app: 0 }) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      let wanted = want[p];
      let gotten = got[p];
      if (p === 'top' && typeof wanted === 'number' && typeof gotten === 'number') {
        wanted -= offset.mock;
        gotten -= offset.app;
      }
      if (typeof wanted === 'number' && typeof gotten === 'number')
        expect
          .soft(Math.abs(gotten - wanted), `${label}: ${p} is ${gotten}, the mock's ${wanted}`)
          .toBeLessThanOrEqual(1);
      else expect.soft(gotten, `${label}: ${p}`).toBe(wanted);
    }
  }
}

const viewport = (width: number) => ({ width, height: width < 600 ? 844 : 900 });

async function openMock(page: Page, query: string, theme: Theme, width: number) {
  await page.setViewportSize(viewport(width));
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MOCK_FILE).href}?shot=1&theme=${theme}&${query}`);
  await page.evaluate(() => document.fonts.ready);
}

/** The app in fixture mode as Teo, a member, with the made-up Home box's stories in `keys`. */
async function openHome(
  page: Page,
  path: string,
  theme: Theme,
  width: number,
  keys: Readonly<Record<string, string>>,
) {
  await page.setViewportSize(viewport(width));
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([t, k]) => {
      localStorage.setItem('whombat:theme', t);
      localStorage.setItem('whombat:fixture-homeboxes', 'member');
      for (const [key, value] of Object.entries(k)) localStorage.setItem(key, value);
    },
    [theme, keys] as const,
  );
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
}

async function openKitchen(page: Page, theme: Theme, width: number) {
  await openHome(page, KITCHEN, theme, width, HELD);
  await page.locator('[data-home-row="kitchen-ceiling"] [role="switch"]').waitFor();
  await page.locator('[data-home-row="kitchen-blind"] [role="slider"]').waitFor();
  await settle(page);
}

/** The kitchen Thermostat's own page, its set point set to Ask me. */
async function openThermostat(page: Page, theme: Theme, width: number) {
  await openHome(page, THERMOSTAT, theme, width, ASK);
  await setPoint(page).raise.waitFor();
  await settle(page);
}

/** The Thermostat's set point in Set it here: its row, its plus, and the figure between minus and plus. */
function setPoint(page: Page) {
  const row = page.locator('[data-home-set-it-here] [data-home-control-row="kitchen-thermostat.set-to"]');
  const stepper = row.locator('[data-home-control="stepper"]');
  return {
    row,
    // Stepper rows leave the value field empty. This tile shows Home's reading even during an optimistic edit.
    reading: page.locator('[data-home-tile-value="kitchen-thermostat.set-to"]'),
    raise: stepper.getByRole('button', { name: /^Raise/ }),
    figure: stepper.locator('[aria-live]'),
  };
}

/** Plus once: the figure shows the set point asked for, which is what Home's review must name. */
async function raiseOnce(page: Page): Promise<string> {
  const { raise, figure } = setPoint(page);
  const before = (await figure.textContent()) ?? '';
  await raise.click();
  await expect(figure).not.toHaveText(before);
  return (await figure.textContent()) ?? '';
}

async function shot(page: Page, testInfo: TestInfo, name: string, fullPage = false) {
  if (!SHOTS) return;
  const path = resolve(SHOTS, `${name}.png`);
  await page.screenshot({ path, fullPage, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

/**
 * What is cut off or sticks out inside `scope`: the part itself wider than the screen, words or a control past the
 * part's sides, words wider or taller than the box that holds them (an ellipsis, a clipped line), and words or a control
 * reaching past a box inside the part that hides what overflows it. Decoration (a knob, a drawing) isn't words.
 */
async function clipped(page: Page, scope: string): Promise<string[]> {
  return page.evaluate((scope) => {
    const root = document.querySelector<HTMLElement>(scope);
    if (!root) return [`nothing matches ${scope}`];
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()} “${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}”`;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      // Words only a screen reader reads are clipped to a pixel on purpose.
      return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.clipPath === 'none';
    };
    const words = (el: Element) =>
      [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
    const hiding = ['hidden', 'clip', 'auto', 'scroll'];
    const hides = (el: Element) => {
      const cs = getComputedStyle(el);
      return hiding.includes(cs.overflowX) || hiding.includes(cs.overflowY);
    };
    const out: string[] = [];
    const box = root.getBoundingClientRect();
    if (box.left < -0.5 || box.right > window.innerWidth + 0.5)
      out.push(`${name(root)} is wider than the screen`);
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
      if (el.closest('svg') || !shown(el)) continue;
      const said = words(el);
      if (!said && !el.matches('button, a[href], [role="switch"], [role="slider"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5)
        out.push(`${name(el)} sticks out of ${scope}`);
      if (said) {
        const cs = getComputedStyle(el);
        if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
          out.push(`${name(el)} is cut off at its side`);
        if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1)
          out.push(`${name(el)} is cut off below`);
        if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth)
          out.push(`${name(el)} ends in …`);
      }
      for (let up = el.parentElement; up && root.contains(up); up = up.parentElement) {
        if (!hides(up)) continue;
        const u = up.getBoundingClientRect();
        if (
          r.left < u.left - 0.5 ||
          r.right > u.right + 0.5 ||
          r.top < u.top - 0.5 ||
          r.bottom > u.bottom + 0.5
        ) {
          out.push(`${name(el)} is cut off by ${name(up)}`);
          break;
        }
      }
    }
    return out;
  }, scope);
}

/** Each control's name in `scope`, in order: its label, else its words. */
const controlNames = (scope: Locator) =>
  scope
    .locator('button, a[href], [role="switch"], [role="slider"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || (el.textContent ?? '').trim()));

/** Controls in `scope` smaller than `least` px either way. */
const smallTargets = (scope: Locator, least: number) =>
  scope.locator('button, a[href]').evaluateAll(
    (els, least) =>
      els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.width < least || r.height < least);
        })
        .map((el) => el.getAttribute('aria-label') || (el.textContent ?? '').trim()),
    least,
  );

/** The review's mark: a switch's power, the blind's own mark for its position, Stop's square, sliders for settings. */
type Mark = 'power' | 'blinds' | 'square' | 'sliders-horizontal';
const markOf = (dialog: Locator, mark: Mark) =>
  dialog.locator(`div:has(+ h2) > :first-child svg.lucide-${mark}`);

/**
 * Home's review as the person sees it: under the control's own mark, named after the change exactly (with the setting a
 * slider asks for, none after a switch or Stop), Home's held words, the other choice's end and the proposed one, the
 * hint, and only Close, Cancel and the change's own button, which isn't busy. Everything shows at once inside the
 * screen without being cut off, every button is a touch target, and focus starts on its title.
 */
async function expectReview(
  page: Page,
  review: { title: string; action: string; ends: readonly [string, string]; hint: string; mark: Mark },
  width: number,
) {
  const dialog = page.getByRole('dialog', { name: review.title });
  await expect(dialog).toBeVisible();
  await expect(markOf(dialog, review.mark), `the ${review.mark} mark`).toHaveCount(1);
  // The pointer that tapped the control may rest over the sheet: away from it, no button shows its hover.
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(dialog.getByRole('heading', { name: review.title })).toBeFocused();
  await expect(dialog.locator('h2')).toHaveText(review.title);
  await expect(dialog.locator('h2 + p')).toHaveText(w.review.held);
  await expect(dialog.locator('dt')).toHaveText([w.review.resumes, w.review.after]);
  await expect(dialog.locator('dd')).toHaveText([...review.ends]);
  await expect(dialog.locator('dl + p')).toContainText(review.hint);
  expect(await controlNames(dialog), 'the review’s controls').toEqual([
    w.act.close,
    w.act.cancel,
    review.action,
  ]);
  await expect(dialog.getByRole('button', { name: review.action, exact: true })).toBeEnabled();
  expect(await clipped(page, '[role="dialog"]'), 'nothing in the review is cut off').toEqual([]);
  const fits = await dialog.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      whole: el.scrollHeight <= el.clientHeight + 1,
      inside: r.top >= -0.5 && r.bottom <= window.innerHeight + 0.5,
    };
  });
  expect(fits, 'the whole review shows at once, inside the screen').toEqual({ whole: true, inside: true });
  expect(await smallTargets(dialog, width < 600 ? 48 : 44), 'touch targets').toEqual([]);
  return dialog;
}

const REVIEW_PROBES: readonly Probe[] = [
  ['sheet', 'dialog', '[role="dialog"]', ['width', 'left', ...SURFACE]],
  [
    'mark',
    'dialog .sheet-body > .line > .mark',
    '[role="dialog"] div:has(+ h2) > :first-child',
    [...BOX_SIZE, 'background-color', 'color'],
  ],
  ['close', 'dialog .close', `[role="dialog"] [aria-label="${w.act.close}"]`, BOX_SIZE],
  ['title', 'dialog h2', '[role="dialog"] h2', TYPE],
  ['sub', 'dialog #sheet-sub', '[role="dialog"] h2 + p', ['font-size', 'color']],
  ['ends', 'dialog dl', '[role="dialog"] dl', ['width', 'border-top-color', 'padding-top']],
  ['an end’s name', 'dialog dt', '[role="dialog"] dt', ['font-size', 'color']],
  ['an end', 'dialog dd', '[role="dialog"] dd', TYPE],
  ['hint', 'dialog .hint', '[role="dialog"] dl + p', ['font-size', 'color']],
  [
    'Cancel',
    'dialog .actions button:first-child',
    '[role="dialog"] [data-sheet-actions] button:first-child',
    [...BOX_SIZE, ...SURFACE],
  ],
  [
    'Turn off',
    'dialog .actions .primary',
    '[role="dialog"] [data-sheet-actions] button:last-child',
    [...BOX_SIZE, ...SURFACE, ...TYPE],
  ],
];

const ASK_WORDS = w.review.connector;
// The made-up home's names for the thermostat and its set point.
const ASK_TITLE = `${w.act.change} · Thermostat`;
const ASK_SETTING = 'Set to';
/** Confirm's name on an Ask me review: its own word and the device, then the setting and the exact choice. */
const askLabel = (choice: string) => `${ASK_TITLE} · ${ASK_SETTING} · ${choice}`;

/**
 * Home's review of an Ask me setting as the person sees it: the same sheet under the sliders, named after the change
 * and the device, Home's Ask me words, the setting and the exact choice where a held review has its ends, and the hint.
 * No time anywhere: it allows this setting once and replaces no other choice. Only Close, Cancel and Change, whose name
 * also says the setting and the choice; everything inside the screen, uncut, every button a touch target.
 */
async function expectAsk(page: Page, choice: string, width: number) {
  const dialog = page.getByRole('dialog', { name: ASK_TITLE });
  await expect(dialog).toBeVisible();
  await expect(markOf(dialog, 'sliders-horizontal'), 'the setting mark').toHaveCount(1);
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(dialog.getByRole('heading', { name: ASK_TITLE })).toBeFocused();
  await expect(dialog.locator('h2')).toHaveText(ASK_TITLE);
  await expect(dialog.locator('h2 + p')).toHaveText(ASK_WORDS.sub);
  await expect(dialog.locator('dt')).toHaveText([ASK_WORDS.setting, ASK_WORDS.choice]);
  await expect(dialog.locator('dd')).toHaveText([ASK_SETTING, choice]);
  await expect(dialog.locator('dl + p')).toHaveText(ASK_WORDS.hint);
  expect(await dialog.textContent(), 'no time of day in an Ask me review').not.toMatch(TIME_OF_DAY);
  expect(await controlNames(dialog), 'the review’s controls').toEqual([
    w.act.close,
    w.act.cancel,
    askLabel(choice),
  ]);
  const confirm = dialog.getByRole('button', { name: askLabel(choice), exact: true });
  await expect(confirm).toHaveText(w.act.change);
  await expect(confirm).toBeEnabled();
  expect(await clipped(page, '[role="dialog"]'), 'nothing in the review is cut off').toEqual([]);
  const fits = await dialog.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      whole: el.scrollHeight <= el.clientHeight + 1,
      inside: r.top >= -0.5 && r.bottom <= window.innerHeight + 0.5,
    };
  });
  expect(fits, 'the whole review shows at once, inside the screen').toEqual({ whole: true, inside: true });
  expect(await smallTargets(dialog, width < 600 ? 48 : 44), 'touch targets').toEqual([]);
  return dialog;
}

/** What the design draws the same for an Ask me review: all but the buttons' widths, which hold other words. */
const ASK_PROBES: readonly Probe[] = [
  ...REVIEW_PROBES.slice(0, -2),
  [
    'Cancel',
    'dialog .actions button:first-child',
    '[role="dialog"] [data-sheet-actions] button:first-child',
    ['height', ...SURFACE],
  ],
  [
    'Change',
    'dialog .actions .primary',
    '[role="dialog"] [data-sheet-actions] button:last-child',
    ['height', ...SURFACE, ...TYPE],
  ],
];

const NOTICE_PROBES: readonly Probe[] = [
  [
    'notice',
    'main .notice',
    '[data-home-clock]',
    [
      'width',
      'left',
      'top',
      'padding-top',
      'padding-left',
      'border-top-color',
      'border-top-left-radius',
      ...TYPE,
    ],
  ],
];

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    const at = `${width}-${theme}`;

    test(`a held light opens Home’s review, and only Turn off sends it (${at})`, async ({
      page,
      context,
    }, testInfo) => {
      await openKitchen(page, theme, width);
      const row = page.locator('[data-home-row="kitchen-ceiling"]');
      const sw = row.getByRole('switch', { name: 'Ceiling' });
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      await sw.click();
      await expectReview(
        page,
        {
          title: `${w.act.turnOff} · Ceiling`,
          action: w.act.turnOff,
          ends: [OTHER_END, PROPOSED_END],
          hint: PROPOSED_END,
          mark: 'power',
        },
        width,
      );
      // A modal hides the page behind it from the accessibility tree. Inspect the
      // switch in the DOM while the dialog is open, then use its accessible role again.
      await expect(row.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true');
      await shot(page, testInfo, `held-light-review-${at}`);
      if (!HAS_MOCK)
        testInfo.annotations.push({ type: 'note', description: 'no design reference here to compare' });
      else {
        const mock = await context.newPage();
        await openMock(mock, 'screen=review&state=wall', theme, width);
        await compare(
          mock,
          page,
          width < 600
            ? [...REVIEW_PROBES, ['sheet’s foot', 'dialog', '[role="dialog"]', ['bottom']]]
            : REVIEW_PROBES,
        );
        await mock.close();
      }

      await page.getByRole('dialog').getByRole('button', { name: w.act.turnOff, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // Sent once: the switch follows the light when it reports off, and nothing says the choice was held.
      await expect(sw).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
      await expect(row.getByText(W.control.held)).toHaveCount(0);
      await settle(page);
      expect(await clipped(page, '[data-home-row="kitchen-ceiling"]'), 'the row after the change').toEqual(
        [],
      );
      await shot(page, testInfo, `held-light-confirmed-${at}`, true);
    });

    test(`a held blind: Cancel and Escape keep the other choice, Change moves it (${at})`, async ({
      page,
    }, testInfo) => {
      await openKitchen(page, theme, width);
      const row = page.locator('[data-home-row="kitchen-blind"]');
      const slider = row.getByRole('slider');
      const before = await slider.getAttribute('aria-valuenow');
      const asked = String(Math.min(100, Number(before) + 10));
      const review = {
        title: `${w.act.change} · Garden blind · ${position(Number(asked))}`,
        action: w.act.change,
        ends: [OTHER_END, PROPOSED_END] as const,
        hint: PROPOSED_END,
        mark: 'blinds' as const,
      };

      // Page Up asks ten steps more, as a let-go would: Home holds it and opens its review.
      await slider.focus();
      await page.keyboard.press('PageUp');
      let dialog = await expectReview(page, review, width);
      await shot(page, testInfo, `held-blind-review-${at}`);
      await dialog.getByRole('button', { name: w.act.cancel, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // The other choice stands: the blind didn't move, the value says so, and focus is back on the slider.
      await expect(slider).toHaveAttribute('aria-valuenow', String(before));
      await expect(row.getByText(W.control.held)).toBeVisible();
      await expect(slider).toBeFocused();
      await settle(page);
      expect(await clipped(page, '[data-home-row="kitchen-blind"]'), 'the row after Cancel').toEqual([]);
      await shot(page, testInfo, `held-blind-cancelled-${at}`, true);

      // Its Stop is held the same way; Escape leaves it as Cancel does.
      const stop = row.locator('[data-home-control="stop"]');
      await stop.click();
      dialog = await expectReview(
        page,
        { ...review, title: `${w.act.stop} · Garden blind`, action: w.act.stop, mark: 'square' },
        width,
      );
      await shot(page, testInfo, `held-blind-stop-review-${at}`);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(stop).toBeFocused();

      await slider.focus();
      await page.keyboard.press('PageUp');
      dialog = await expectReview(page, review, width);
      await dialog.getByRole('button', { name: w.act.change, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // Sent once: the blind moves there in steps and the slider follows what it reports, then says what the review
      // named: the same position, the same way round.
      await expect(slider).toHaveAttribute('aria-valuenow', asked, { timeout: 15_000 });
      await expect(slider).toHaveAttribute('aria-valuetext', position(Number(asked)));
      await expect(row.getByText(W.control.held)).toHaveCount(0);
      await settle(page);
      await shot(page, testInfo, `held-blind-confirmed-${at}`, true);
    });

    test(`Home’s clock isn’t set: the room says so, and ends read as time left (${at})`, async ({
      page,
      context,
    }, testInfo) => {
      await openHome(page, LIVING_ROOM, theme, width, { ...HELD, ...CLOCK_UNSET });
      await page.locator('[data-room-page] h1').filter({ hasText: 'Living room' }).waitFor();
      await page.locator('[data-hero]').waitFor();
      await settle(page);
      const notice = page.locator('[data-home-clock]');
      await expect(notice).toHaveText(w.notice.clock);
      await expect(page.locator('[data-room-page] p').filter({ hasText: w.notice.clock })).toHaveCount(1);
      // The wall's choice ends in a minute on Home's own clock: said as time left, never as a time of day.
      const end = page.locator('[data-hero] p + div');
      await expect(end).toContainText(w.end.left(1, { count: 1 }));
      expect(await end.textContent(), 'the end has no time of day').not.toMatch(TIME_OF_DAY);
      expect(await clipped(page, '[data-home-clock]'), 'nothing in the notice is cut off').toEqual([]);
      expect(await clipped(page, '[data-hero]'), 'nothing in Right now is cut off').toEqual([]);
      // The wall press keeps its source and what it did, without a time of day Home can't vouch for. Right now offers
      // what Home allows without a set clock: the switch and Resume, not Extend.
      const hero = page.locator('[data-hero]');
      await expect(hero.locator('h2 + p')).toHaveText(w.untimed.wallBackOn);
      expect(await hero.textContent(), 'Right now has no time of day').not.toMatch(TIME_OF_DAY);
      expect(await controlNames(hero), 'Right now’s controls').toEqual([
        `${w.act.turnOff} · Reading lamp`,
        `${w.act.resume} · Reading lamp`,
      ]);
      const recent = page.locator('[data-room-activity="recent"]');
      expect(await recent.locator('time').allTextContents(), 'recent rows have no time').toEqual([
        '',
        '',
        '',
      ]);
      expect(await recent.textContent(), 'Recent activity has no time of day').not.toMatch(TIME_OF_DAY);
      await shot(page, testInfo, `clock-notice-${at}`, true);
      if (!HAS_MOCK)
        testInfo.annotations.push({ type: 'note', description: 'no design reference here to compare' });
      else {
        const mock = await context.newPage();
        await openMock(mock, 'screen=room&state=paused', theme, width);
        // Places from under the room's Room and Activity tabs: the owner's pause takes Good night from the heading.
        const below = (p: Page, selector: string) =>
          p
            .locator(selector)
            .first()
            .evaluate((el) => el.getBoundingClientRect().bottom);
        const offset = {
          mock: await below(mock, 'main nav'),
          app: await below(page, '[data-room-page] nav'),
        };
        await compare(
          mock,
          page,
          width < 600
            ? NOTICE_PROBES
            : [...NOTICE_PROBES, ['notice’s height', 'main .notice', '[data-home-clock]', ['height']]],
          offset,
        );
        await mock.close();
      }

      // Turn off still opens Home's review: the same facts, its ends as time left. Cancel leaves the lamp.
      await hero.getByRole('button', { name: `${w.act.turnOff} · Reading lamp` }).click();
      const turnOff = page.getByRole('dialog', { name: `${w.act.turnOff} · Reading lamp` });
      await expect(turnOff).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(turnOff.locator('h2 + p')).toContainText(w.untimed.wallBackOn);
      await expect(turnOff.locator('dd')).toHaveText([fromNow(1), fromNow(30)]);
      await expect(turnOff.locator('dl + p')).toContainText(w.end.left(30, { count: 30 }));
      expect(await turnOff.textContent(), 'no time of day in the review').not.toMatch(TIME_OF_DAY);
      expect(await clipped(page, '[role="dialog"]'), 'nothing in the review is cut off').toEqual([]);
      expect(await smallTargets(turnOff, width < 600 ? 48 : 44), 'touch targets').toEqual([]);
      await shot(page, testInfo, `clock-room-review-${at}`);
      await turnOff.getByRole('button', { name: w.act.cancel, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(hero.locator('h2')).toContainText(w.value.on);

      // The room's front blind below is held too, and its review counts from Home's own clock.
      const rest = page.locator('[data-room-rest] [data-home-row="living-blind"]');
      const slider = rest.getByRole('slider');
      await slider.scrollIntoViewIfNeeded();
      const before = await slider.getAttribute('aria-valuenow');
      const asked = String(Math.min(100, Number(before) + 10));
      await slider.focus();
      await page.keyboard.press('PageUp');
      const dialog = await expectReview(
        page,
        {
          title: `${w.act.change} · Front blind · ${position(Number(asked))}`,
          action: w.act.change,
          ends: [fromNow(14), fromNow(30)],
          hint: w.end.left(30, { count: 30 }),
          mark: 'blinds',
        },
        width,
      );
      for (const text of await dialog.locator('dd, dl + p').allTextContents())
        expect(text, 'no time of day while Home’s clock isn’t set').not.toMatch(TIME_OF_DAY);
      await shot(page, testInfo, `clock-held-review-${at}`);
      await dialog.getByRole('button', { name: w.act.change, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(slider).toHaveAttribute('aria-valuenow', asked, { timeout: 15_000 });
      await expect(slider).toHaveAttribute('aria-valuetext', position(Number(asked)));

      // Activity: one list newest first, under no day or date, and no row with a time of day.
      await page.locator('[data-room-page] nav').getByRole('button', { name: w.nav.activity }).click();
      const log = page.locator('[data-room-activity="all"]');
      await expect(log.locator('h2')).toHaveText([w.recent]);
      expect(await log.locator('time').allTextContents(), 'activity rows have no time').toEqual([
        '',
        '',
        '',
        '',
      ]);
      await expect(log.locator('li').first()).toContainText(w.untimed.wallBackOn);
      expect(await log.textContent(), 'Activity has no time of day').not.toMatch(TIME_OF_DAY);
      expect(await clipped(page, '[data-room-activity="all"]'), 'nothing in Activity is cut off').toEqual([]);
      await settle(page);
      await shot(page, testInfo, `clock-activity-${at}`, true);
    });
  }
}

for (const theme of THEMES) {
  const at = `390-${theme}`;

  test(`an Ask me setting: Home names it and its exact choice, Cancel sends nothing, Change sends it once (${at})`, async ({
    page,
    context,
  }, testInfo) => {
    await openThermostat(page, theme, 390);
    const { row, reading, figure } = setPoint(page);
    // The tile draws the unit in a separate element with no space before it.
    const reported = (await figure.innerText()).replace(/\s/g, '');
    await expect(reading).toHaveText(reported);
    const choice = await raiseOnce(page);
    const requested = choice.replace(/\s/g, '');
    expect(requested).not.toBe(reported);
    await expect(reading).toHaveText(reported);
    let dialog = await expectAsk(page, choice, 390);
    await shot(page, testInfo, `ask-setpoint-review-${at}`);
    if (!HAS_MOCK)
      testInfo.annotations.push({ type: 'note', description: 'no design reference here to compare' });
    else {
      const mock = await context.newPage();
      await openMock(mock, 'screen=review&state=wall', theme, 390);
      await compare(mock, page, ASK_PROBES);
      await mock.close();
    }

    // Cancel sends nothing: the thermostat keeps its set point, the value says so, and focus is back on plus.
    await dialog.getByRole('button', { name: w.act.cancel, exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row.getByText(W.control.askFirst)).toBeVisible();
    await expect(reading, 'the set point as it was').toHaveText(reported);
    await expect(setPoint(page).raise).toBeFocused();
    await settle(page);
    expect(await clipped(page, '[data-home-set-it-here]'), 'Set it here after Cancel').toEqual([]);
    await shot(page, testInfo, `ask-setpoint-cancelled-${at}`, true);

    // Plus again asks again; Change sends that very set point once, and the thermostat reports it.
    expect(await raiseOnce(page), 'the same set point asked again').toBe(choice);
    dialog = await expectAsk(page, choice, 390);
    await dialog.getByRole('button', { name: askLabel(choice), exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(reading).toHaveText(requested, { timeout: 10_000 });
    await expect(row).not.toContainText(W.control.waiting);
    await expect(row.getByText(W.control.askFirst)).toHaveCount(0);
    await expect(figure).toHaveText(choice);
    await settle(page);
    expect(await clipped(page, '[data-home-set-it-here]'), 'Set it here after Change').toEqual([]);
    await shot(page, testInfo, `ask-setpoint-confirmed-${at}`, true);
  });
}

type Sent = 'control' | 'targets.review' | 'targets.choose';
const SENT_KEY = '__homeHeldSent';

/** From now on, notes each control the app sends and each review it asks for or confirms, in order. */
async function noteSends(page: Page) {
  await page.evaluate((key) => {
    type Call = (name: string, input: unknown) => Promise<unknown>;
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: { session: { call: Call } } };
    const session = hub.app.session;
    const real: Call = session.call.bind(session);
    const sent: string[] = [];
    (window as unknown as Record<string, string[]>)[key] = sent;
    session.call = (name, input) => {
      if (name === 'control' || name === 'targets.review' || name === 'targets.choose') sent.push(name);
      return real(name, input);
    };
  }, SENT_KEY);
}

const sends = (page: Page): Promise<Sent[]> =>
  page.evaluate((key) => (window as unknown as Record<string, Sent[]>)[key] ?? [], SENT_KEY);

test('a dashboard away from Home’s start asks for the exact thermostat setting', async ({ page }, info) => {
  await openHome(
    page,
    `/homebox/${BOX}/dashboards/${FAKE_DASHBOARD_IDS.family}?page=kitchen`,
    'light',
    390,
    ASK,
  );
  const raise = page.getByRole('button', { name: homeDashboardWords('en').room.setHigher, exact: true });
  const reading = page.getByRole('group').filter({ has: raise }).locator('[aria-live]');
  await expect(reading).toHaveText(/21\.5\s*°C/);
  await noteSends(page);
  await raise.click();
  const choice = '22.0 °C';
  const review = await expectAsk(page, choice, 390);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  expect(await sends(page)).toEqual(['control']);
  await shot(page, info, 'dashboard-ask-review-390-light');
  await review.getByRole('button', { name: askLabel(choice), exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(reading).toHaveText(/22\.0\s*°C/);
  expect(await sends(page)).toEqual(['control', 'control']);
});

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    const at = `${width}-${theme}`;

    test(`a dashboard away from Home’s start opens Home’s review once; Cancel and Escape keep the light, Turn off sends it once (${at})`, async ({
      page,
    }, testInfo) => {
      await openHome(page, KITCHEN_WALL, theme, width, HELD);
      // The Ceiling's row; the modal hides it from the accessibility tree while the review shows.
      const row = page.locator('[data-dash-light]').filter({ has: page.locator('[aria-label^="Ceiling"]') });
      const sw = row.locator('[role="switch"]');
      await sw.waitFor();
      await settle(page);
      await noteSends(page);
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      const review = {
        title: `${w.act.turnOff} · Ceiling`,
        action: w.act.turnOff,
        ends: [OTHER_END, PROPOSED_END] as const,
        hint: PROPOSED_END,
        mark: 'power' as const,
      };
      const asked: Sent[] = ['control', 'targets.review'];

      await sw.click();
      let dialog = await expectReview(page, review, width);
      await expect(page.getByRole('dialog'), 'one review').toHaveCount(1);
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      expect(await sends(page)).toEqual(asked);
      await shot(page, testInfo, `dashboard-held-light-review-${at}`);

      // Cancel sends nothing: the light stays on and focus is back on its switch.
      await dialog.getByRole('button', { name: w.act.cancel, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      await expect(sw).toBeFocused();
      expect(await sends(page)).toEqual(asked);
      await settle(page);
      await shot(page, testInfo, `dashboard-held-light-cancelled-${at}`, true);

      // Asked again, Escape leaves it as Cancel does.
      await sw.click();
      await expectReview(page, review, width);
      await expect(page.getByRole('dialog'), 'one review').toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(sw).toBeFocused();
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      expect(await sends(page)).toEqual([...asked, ...asked]);

      // Asked a third time, Turn off sends it once and the switch follows the light.
      await sw.click();
      dialog = await expectReview(page, review, width);
      await expect(page.getByRole('dialog'), 'one review').toHaveCount(1);
      await dialog.getByRole('button', { name: w.act.turnOff, exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(sw).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
      expect(await sends(page)).toEqual([...asked, ...asked, ...asked, 'targets.choose']);
      await settle(page);
      await shot(page, testInfo, `dashboard-held-light-confirmed-${at}`, true);
    });
  }
}

/** What in the open review reaches past the screen's right side. */
const widerThanScreen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="dialog"] *')]
      .filter((el) => !el.closest('svg') && el.getBoundingClientRect().right > window.innerWidth + 0.5)
      .map((el) => `${el.tagName.toLowerCase()} “${(el.textContent ?? '').trim().slice(0, 40)}”`),
  );

test('a held review at 320px with text at 200 %: nothing wider than the screen, every control in reach', async ({
  page,
}, testInfo) => {
  await openKitchen(page, 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  await page.locator('[data-home-row="kitchen-ceiling"]').getByRole('switch', { name: 'Ceiling' }).click();
  const dialog = page.getByRole('dialog', { name: `${w.act.turnOff} · Ceiling` });
  await expect(dialog).toBeVisible();
  await settle(page);
  expect(await widerThanScreen(page), 'nothing wider than the screen').toEqual([]);
  // Taller than the screen, the review scrolls inside itself, so its ends and both buttons stay in reach.
  const scrolls = await dialog.evaluate((el) => {
    const y = getComputedStyle(el).overflowY;
    return el.scrollHeight <= el.clientHeight + 1 || y === 'auto' || y === 'scroll';
  });
  expect(scrolls, 'a review taller than the screen scrolls').toBe(true);
  // Its top as it opens: the power mark, the title and Home's words; the ends and both buttons further down.
  await dialog.evaluate((el) => el.scrollTo(0, 0));
  await settle(page, 100);
  await expect(markOf(dialog, 'power')).toBeInViewport();
  await expect(dialog.getByRole('heading', { name: `${w.act.turnOff} · Ceiling` })).toBeInViewport();
  await shot(page, testInfo, 'held-light-review-320-large-text-top');
  await expect(dialog.locator('dd')).toHaveText([OTHER_END, PROPOSED_END]);
  for (const name of [w.act.cancel, w.act.turnOff]) {
    const button = dialog.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
  }
  expect(await smallTargets(dialog, 48), 'touch targets').toEqual([]);
  await shot(page, testInfo, 'held-light-review-320-large-text');

  // The blind's review has the longest title, with the position it asks for: it wraps inside the screen, whole.
  await dialog.getByRole('button', { name: w.act.cancel, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const slider = page.locator('[data-home-row="kitchen-blind"]').getByRole('slider');
  const asked = Math.min(100, Number(await slider.getAttribute('aria-valuenow')) + 10);
  const title = `${w.act.change} · Garden blind · ${position(asked)}`;
  await slider.focus();
  await page.keyboard.press('PageUp');
  const blind = page.getByRole('dialog', { name: title });
  await expect(blind).toBeVisible();
  await settle(page);
  expect(await widerThanScreen(page), 'nothing wider than the screen').toEqual([]);
  await blind.evaluate((el) => el.scrollTo(0, 0));
  await settle(page, 100);
  await expect(markOf(blind, 'blinds')).toBeInViewport();
  await expect(blind.locator('h2')).toHaveText(title);
  await expect(blind.locator('h2')).toBeInViewport();
  expect(await clipped(page, '[role="dialog"] h2'), 'the whole title shows').toEqual([]);
  await shot(page, testInfo, 'held-blind-review-320-large-text-top');
  for (const name of [w.act.cancel, w.act.change]) {
    const button = blind.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
  }
  expect(await smallTargets(blind, 48), 'touch targets').toEqual([]);
  await shot(page, testInfo, 'held-blind-review-320-large-text');
});

test('an Ask me review at 320px with text at 200 %: nothing wider than the screen, every control in reach', async ({
  page,
}, testInfo) => {
  await openThermostat(page, 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  await setPoint(page).raise.scrollIntoViewIfNeeded();
  const choice = await raiseOnce(page);
  const dialog = page.getByRole('dialog', { name: ASK_TITLE });
  await expect(dialog).toBeVisible();
  await settle(page);
  expect(await widerThanScreen(page), 'nothing wider than the screen').toEqual([]);
  const scrolls = await dialog.evaluate((el) => {
    const y = getComputedStyle(el).overflowY;
    return el.scrollHeight <= el.clientHeight + 1 || y === 'auto' || y === 'scroll';
  });
  expect(scrolls, 'a review taller than the screen scrolls').toBe(true);
  // Its top as it opens: the mark, the title and Home's Ask me words; the setting, its choice and both buttons below.
  await dialog.evaluate((el) => el.scrollTo(0, 0));
  await settle(page, 100);
  await expect(markOf(dialog, 'sliders-horizontal')).toBeInViewport();
  await expect(dialog.getByRole('heading', { name: ASK_TITLE })).toBeInViewport();
  expect(await clipped(page, '[role="dialog"] h2'), 'the whole title shows').toEqual([]);
  await shot(page, testInfo, 'ask-setpoint-review-320-large-text-top');
  await expect(dialog.locator('dd')).toHaveText([ASK_SETTING, choice]);
  expect(await dialog.textContent(), 'no time of day in an Ask me review').not.toMatch(TIME_OF_DAY);
  for (const name of [w.act.cancel, askLabel(choice)]) {
    const button = dialog.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
  }
  expect(await smallTargets(dialog, 48), 'touch targets').toEqual([]);
  await shot(page, testInfo, 'ask-setpoint-review-320-large-text');
});
