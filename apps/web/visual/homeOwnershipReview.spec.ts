/**
 * A Take over Home paused (Home API 2.46, docs/decisions/home.md): Home Assistant refused to switch its “Good night”
 * off, so Home left the automation Good night off for the owner to decide (`whombat:fixture-home-takeover` = `paused`,
 * apps/web/src/app/homeBoxAppFixtures.ts). Drawn by the web's own Home components in fixture mode, in both themes, at
 * the desktop's 1440 and a phone's 390, then at 320 with text at 200 %.
 *
 * - The owner: Good night's row says why Home didn't take it over and what to check in Home Assistant first, and offers
 *   Take over anyway, which asks first. Escape and Not now send nothing and give focus back. Switching it on only tries
 *   again: its review says nothing of Home Assistant and gives Home's all-clear. Yes to Take over anyway opens a fresh
 *   review that warns Home Assistant may still run it, with no all-clear, and Switch on there takes it over: the note
 *   goes.
 * - An admin reads the same note, that only the owner can take it over anyway, and has no way to; switching on tries
 *   again, with a review that says nothing of Home Assistant.
 * - A member reads why, without a next step or a button.
 * - The automation's own page leads with the same note, and its Take over anyway asks the same.
 *
 * The row's note is compared with the automations reference's “Couldn’t take over” note
 * (docs/design-handoff/home-automations, `screen=states`), which has no state of its own for this: type, padding,
 * corner and the colour it paints. Each state also checks Home's words, exactly the right controls, the keyboard (Tab
 * order, focus kept in the ask and given back), 44px targets in the ask and the review, and that nothing is cut off or
 * wider than the screen. Nothing sent is read from the page: the switch stays off, the note stays and no review opens.
 * At 320 with text at 200 % the ask and the review are also saved at their top, as they open, beside the view scrolled
 * to their buttons. There are no baselines: with `HOME_OWNER_SHOTS=<folder>` each state is saved there as a picture.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { homeRulesWords } from '@whombat/client/home-box';
import { homeOperationWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOME_OWNER_SHOTS ? resolve(process.env.HOME_OWNER_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-automations/index.html');
const HAS_MOCK = existsSync(MOCK);
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const BASE = `/homebox/${BOX}`;
// The automation, and its counterpart in Home Assistant by the name Home shows for it.
const NAME = 'Good night';
// The fixture key of apps/web/src/app/homeBoxAppFixtures.ts.
const PAUSED = { 'whombat:fixture-home-takeover': 'paused' };

type Person = 'owner' | 'admin' | 'member';

const R = homeRulesWords('en');
const O = homeOperationWords('en');
const fill = (text: string) => text.replaceAll('{name}', NAME);
/** Why Home didn't take it over, and what to check in Home Assistant first: every role reads it. */
const WHY = `${fill(R.ownership.why.refused)} ${fill(R.ownership.check)}`;
const REVIEW_TITLE = fill(O.sheet.switchOnTitle);

const viewport = (width: number) => (width < 600 ? 844 : 900);

/** The app in fixture mode as `who` on the shared Home box, with Good night's Take over paused. */
async function openAs(page: Page, who: Person, path: string, theme: Theme, width: number) {
  await page.addInitScript(
    ([person, keys]) => {
      localStorage.setItem('whombat:fixture-homeboxes', person);
      for (const [key, value] of Object.entries(keys)) localStorage.setItem(key, value);
    },
    [who, PAUSED] as const,
  );
  await openApp(page, { path: `${BASE}${path}?lang=en`, theme, width, height: viewport(width) });
}

/** Good night's row on Automations, found by its note: its rule id, the row and its switch (absent for a member). */
async function openNight(page: Page, who: Person, theme: Theme, width: number) {
  await openAs(page, who, '/automations', theme, width);
  const found = page.locator('[data-home-rule] [data-home-rule-ownership="refused"]');
  await found.waitFor({ timeout: 15_000 });
  const rule = await found.evaluate(
    (el) => el.closest('[data-home-rule]')?.getAttribute('data-home-rule') ?? '',
  );
  expect(rule, 'the paused rule’s id').not.toBe('');
  const row = page.locator(`[data-home-rule="${rule}"]`);
  await expect(row.locator('a').first()).toHaveText(NAME);
  await settle(page);
  return {
    rule,
    row,
    note: row.locator('[data-home-rule-ownership]'),
    sw: page.locator(`[data-home-rule-switch="${rule}"]`),
  };
}

async function shot(page: Page, testInfo: TestInfo, name: string, at?: Locator) {
  if (!SHOTS) return;
  if (at) {
    await at.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 100);
  }
  const path = resolve(SHOTS, `${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

/**
 * What is cut off or sticks out inside `scope`: the part itself wider than the screen, words or a control past the
 * part's sides, words wider or taller than the box that holds them (an ellipsis, a clipped line), and words or a control
 * reaching past a box inside the part that hides what overflows it. Decoration (an icon) isn't words.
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
    if (box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5)
      out.push(`${name(root)} is wider than the screen`);
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
      if (el.closest('svg') || !shown(el)) continue;
      const said = words(el);
      if (!said && !el.matches('button, a[href], [role="switch"]')) continue;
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

/** What in `scope` reaches past the screen's right edge: the part or any of its words or controls. */
const wider = (page: Page, scope: string) =>
  page.evaluate(
    (scope) =>
      [...document.querySelectorAll<HTMLElement>(`${scope}, ${scope} *`)]
        .filter(
          (el) =>
            !el.closest('svg') &&
            el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5,
        )
        .map((el) => `${el.tagName.toLowerCase()} “${(el.textContent ?? '').trim().slice(0, 40)}”`),
    scope,
  );

/** Each control's name in `scope`, in order: its label, else its words. */
const controlNames = (scope: Locator) =>
  scope
    .locator('button, a[href], [role="switch"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || (el.textContent ?? '').trim()));

/** Buttons in `scope` smaller than `least` px either way. */
const smallTargets = (scope: Locator, least: number) =>
  scope.locator('button').evaluateAll(
    (els, least) =>
      els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.width < least || r.height < least);
        })
        .map(
          (el) =>
            `${el.getAttribute('aria-label') || (el.textContent ?? '').trim()} ${Math.round(el.getBoundingClientRect().height)}px`,
        ),
    least,
  );

/** Whether the focus is inside `scope`. */
const holdsFocus = (scope: Locator) => scope.evaluate((el) => el.contains(document.activeElement));

/**
 * The note as `who` reads it: Home's title, why with what to check first, the next step for whoever may switch (the
 * owner's with Take over anyway, an admin's saying only the owner can), and for a member why alone, without a button.
 */
async function expectNote(note: Locator, who: Person) {
  await expect(note).toBeVisible();
  await expect(note.locator('b').first()).toHaveText(R.ownership.title);
  const next = who === 'owner' ? R.ownership.next : who === 'admin' ? R.ownership.nextAdmin : null;
  await expect(note.locator('b + span')).toHaveText(next ? `${WHY} ${next}` : WHY);
  expect(await controlNames(note), `the note’s controls (${who})`).toEqual(
    who === 'owner' ? [R.ownership.anyway] : [],
  );
}

/**
 * Where the note sits in Good night's row: under its name and sentence, from the name's left edge to past the switch
 * (or the member's On or Off), inside the row and the screen, and nothing in the row cut off. The owner's Take over
 * anyway shows whole, at the row's small buttons' height at least.
 */
async function expectRowLayout(page: Page, rule: string, who: Person) {
  const scope = `[data-home-rule="${rule}"]`;
  const at = await page.locator(scope).evaluate((el) => {
    const box = (found: Element | null) => {
      if (!found) return null;
      const b = found.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, height: b.height };
    };
    return {
      row: box(el),
      name: box(el.querySelector(':scope > a')),
      says: box(el.querySelector(':scope > p')),
      side: box(el.querySelector('[role="switch"], [data-home-rule-word]')),
      note: box(el.querySelector('[data-home-rule-ownership]')),
      anyway: box(el.querySelector('[data-home-rule-ownership-anyway]')),
      screen: document.documentElement.clientWidth,
    };
  });
  const { row, name, says, side, note, anyway, screen } = at;
  if (!row || !name || !says || !side || !note)
    throw new Error(`Good night’s row is missing a part: ${JSON.stringify(at)}`);
  expect.soft(row.left, 'the row starts on the screen').toBeGreaterThanOrEqual(-0.5);
  expect.soft(row.right, 'the row ends on the screen').toBeLessThanOrEqual(screen + 0.5);
  expect.soft(note.top, 'the note is under the sentence').toBeGreaterThanOrEqual(says.bottom - 0.5);
  expect.soft(Math.abs(note.left - name.left), 'the note starts where the name does').toBeLessThanOrEqual(1);
  expect.soft(note.right, 'the note reaches past the switch').toBeGreaterThanOrEqual(side.right - 1);
  expect.soft(note.right, 'the note stays in the row').toBeLessThanOrEqual(row.right + 0.5);
  if (who === 'owner') {
    if (!anyway) throw new Error('no Take over anyway in the owner’s note');
    expect.soft(anyway.right, 'Take over anyway stays in the note').toBeLessThanOrEqual(note.right + 0.5);
    expect.soft(anyway.height, 'Take over anyway is a small button at least').toBeGreaterThanOrEqual(32);
  } else expect(anyway, `${who}: no Take over anyway`).toBeNull();
  expect(await clipped(page, scope), 'nothing in Good night’s row is cut off').toEqual([]);
}

/** Nothing was sent: no review or ask is open, Good night is off, isn't switching, and its note still stands. */
async function expectNothingSent(page: Page, row: Locator) {
  await settle(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-home-operation-sheet]')).toHaveCount(0);
  await expect(row).toHaveAttribute('data-home-rule-on', 'false');
  await expect(row.locator('[data-home-rule-line="switching"]')).toHaveCount(0);
  await expect(row.locator('[data-home-rule-ownership="refused"]')).toBeVisible();
}

/**
 * Take over anyway's ask, as the owner sees it: Home's question, why with what to do first, and only Not now and Take
 * over anyway, both touch targets. The whole ask shows at once inside the screen, nothing in it is cut off, and the
 * focus is in it (the dialog itself, as every modal of the app starts).
 */
async function expectAsk(page: Page) {
  const ask = page.getByRole('dialog', { name: R.ownership.dlgTitle });
  await expect(ask).toBeVisible();
  await expect(ask.locator('[data-home-ownership-ask]')).toBeVisible();
  // The pointer may rest over the dialog: away from it, no button shows its hover.
  await page.mouse.move(0, 0);
  await settle(page);
  expect(await holdsFocus(ask), 'the focus is in the ask').toBe(true);
  await expect(ask.locator('[data-home-ownership-ask] > p')).toHaveText(fill(R.ownership.dlg));
  expect(await controlNames(ask), 'the ask’s controls').toEqual([R.ownership.dlgKeep, R.ownership.anyway]);
  expect(await clipped(page, '[role="dialog"]'), 'nothing in the ask is cut off').toEqual([]);
  const fits = await ask.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      whole: el.scrollHeight <= el.clientHeight + 1,
      inside:
        r.top >= -0.5 &&
        r.left >= -0.5 &&
        r.bottom <= window.innerHeight + 0.5 &&
        r.right <= document.documentElement.clientWidth + 0.5,
    };
  });
  expect(fits, 'the whole ask shows at once, inside the screen').toEqual({ whole: true, inside: true });
  expect(await smallTargets(ask, 44), 'the ask’s touch targets').toEqual([]);
  return ask;
}

/**
 * The switch-on review for Good night, read whole: titled after it, Cancel and Switch on (ready) as touch targets, its
 * head and foot whole inside the screen. `ownership`: whether it says Home Assistant may still run it.
 */
async function expectReview(page: Page, rule: string, ownership: boolean) {
  const sheet = page.locator(`[data-home-operation-sheet="${rule}"]`);
  await sheet.waitFor({ timeout: 15_000 });
  await expect(page.getByRole('dialog', { name: REVIEW_TITLE })).toBeVisible();
  await page.locator('[data-home-operation-switch]:enabled').waitFor({ timeout: 15_000 });
  await page.mouse.move(0, 0);
  await settle(page);
  expect(
    await sheet.locator('[data-home-operation-rows] > li').count(),
    'every step it sends',
  ).toBeGreaterThan(0);
  const line = sheet.locator('[data-home-operation-ownership]');
  const allClear = sheet.locator('[data-home-operation-summary="ok"]');
  if (ownership) {
    await expect(line).toHaveText(fill(R.ownership.review));
    await expectWarning(line);
    // While Home Assistant may still run it, nothing in the review says all is clear.
    await expect(allClear).toHaveCount(0);
    await expect(sheet).not.toContainText(O.summary.ok);
  } else {
    await expect(line).toHaveCount(0);
    // Trying again is an ordinary switch on: Home's all-clear stays.
    await expect(allClear).toHaveCount(1);
    await expect(allClear).toContainText(O.summary.ok);
  }
  await expect(page.locator('[data-home-operation-switch]')).toHaveText(O.sheet.switchOn);
  await expect(page.locator('[data-home-operation-cancel]')).toHaveText(O.sheet.cancel);
  const sheetScope = `[data-home-operation-sheet="${rule}"]`;
  expect(
    await clipped(page, `${sheetScope} > :first-child`),
    'nothing in the review’s head is cut off',
  ).toEqual([]);
  expect(
    await clipped(page, `${sheetScope} > :last-child`),
    'nothing in the review’s foot is cut off',
  ).toEqual([]);
  const parts = await sheet.evaluate((el) => {
    const inside = (part: Element | null) => {
      if (!part) return false;
      const r = part.getBoundingClientRect();
      return (
        r.top >= -0.5 &&
        r.left >= -0.5 &&
        r.bottom <= window.innerHeight + 0.5 &&
        r.right <= document.documentElement.clientWidth + 0.5
      );
    };
    return { head: inside(el.firstElementChild), foot: inside(el.lastElementChild) };
  });
  expect(parts, 'the review’s head and its buttons show inside the screen').toEqual({
    head: true,
    foot: true,
  });
  expect(await smallTargets(sheet.locator(':scope > :last-child'), 44), 'the review’s touch targets').toEqual(
    [],
  );
  expect(
    await holdsFocus(page.getByRole('dialog', { name: REVIEW_TITLE })),
    'the focus is in the review',
  ).toBe(true);
  return sheet;
}

/**
 * The review's note that Home Assistant may still run it is a warning, as the review's other warnings are: Home's warning
 * mark in the warning colour, on a wash, not the lead's plain words.
 */
async function expectWarning(line: Locator) {
  await expect(line.locator('svg.lucide-triangle-alert')).toHaveCount(1);
  const look = await line.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--warn-text)';
    el.append(probe);
    const warn = getComputedStyle(probe).color;
    probe.remove();
    const mark = el.querySelector('svg');
    return { mark: mark ? getComputedStyle(mark).color : null, warn };
  });
  expect(look.mark, 'the warning mark’s colour').toBe(look.warn);
  expect(await painted(line, 'background-color'), 'the warning sits on a wash').not.toEqual([
    255, 255, 255, 0, 0, 0,
  ]);
}

/** Tab until `target` has the focus, as a keyboard alone would reach it. */
async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('the keyboard never reached it');
}

/** A colour as painted over white and over black, so a colour-mix and its rgba() compare as the eye sees them. */
async function painted(target: Locator, prop: 'background-color') {
  return target.evaluate((el, prop) => {
    const colour = getComputedStyle(el).getPropertyValue(prop);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    return ['#ffffff', '#000000'].flatMap((under) => {
      ctx.fillStyle = under;
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
  }, prop);
}

const NOTE_PROPS = ['font-size', 'color', 'padding-top', 'padding-left', 'border-top-left-radius'] as const;

/** The owner's note against the reference's “Couldn’t take over” note: type, padding, corner and painted colour. */
async function compareWithReference(mock: Page, note: Locator) {
  const theirs = mock
    .locator('.sheet')
    .filter({ has: mock.locator('.cap b', { hasText: 'Couldn’t take over' }) })
    .locator('.rnote.warn');
  await theirs.waitFor({ state: 'attached', timeout: 10_000 });
  const style = (target: Locator) =>
    target.evaluate((el, props) => {
      const cs = getComputedStyle(el);
      return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
    }, NOTE_PROPS);
  const want = await style(theirs);
  const got = await style(note);
  for (const p of NOTE_PROPS)
    expect.soft(got[p], `the note’s ${p}, the reference’s ${want[p]}`).toBe(want[p]);
  const wantPaint = await painted(theirs, 'background-color');
  const gotPaint = await painted(note, 'background-color');
  const far = gotPaint.map((v, i) => Math.abs(v - (wantPaint[i] ?? 0)));
  expect
    .soft(Math.max(...far), `the note’s amber ${gotPaint.join(',')}, the reference’s ${wantPaint.join(',')}`)
    .toBeLessThanOrEqual(1);
}

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    const at = `${width}-${theme}`;

    test(`the owner: Take over anyway asks first, sends nothing until yes, then a fresh review says so (${at})`, async ({
      page,
      context,
    }, testInfo) => {
      const { rule, row, note, sw } = await openNight(page, 'owner', theme, width);
      // Home paused it: off, one note in place of the problem's, and Take over anyway for the owner.
      await expect(row).toHaveAttribute('data-home-rule-on', 'false');
      await expect(sw).toHaveAttribute('aria-checked', 'false');
      await expect(row.locator('[data-home-rule-note]')).toHaveCount(1);
      await expectNote(note, 'owner');
      await expectRowLayout(page, rule, 'owner');
      await shot(page, testInfo, `paused-owner-${at}`, row);
      if (width > 600) {
        if (!HAS_MOCK)
          testInfo.annotations.push({ type: 'note', description: 'no design reference here to compare' });
        else {
          const mock = await context.newPage();
          await mock.setViewportSize({ width: 1440, height: 900 });
          await mock.emulateMedia({ colorScheme: theme });
          await mock.goto(`${pathToFileURL(MOCK).href}?screen=states&theme=${theme}&width=desktop&shot=1`);
          await mock.evaluate(() => document.fonts.ready);
          await compareWithReference(mock, note);
          await mock.close();
        }
      }

      // The keyboard: from the switch, Tab reaches Take over anyway next, and Enter asks first.
      const anyway = note.getByRole('button', { name: R.ownership.anyway, exact: true });
      await sw.focus();
      await page.keyboard.press('Tab');
      await expect(anyway).toBeFocused();
      await page.keyboard.press('Enter');
      const ask = await expectAsk(page);
      await shot(page, testInfo, `ask-owner-${at}`);
      // Tab goes Not now, Take over anyway, and round again inside the ask.
      const keep = ask.getByRole('button', { name: R.ownership.dlgKeep, exact: true });
      const yes = ask.getByRole('button', { name: R.ownership.anyway, exact: true });
      await page.keyboard.press('Tab');
      await expect(keep).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(yes).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(keep).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(yes).toBeFocused();
      // Escape sends nothing and gives the focus back.
      await page.keyboard.press('Escape');
      await expectNothingSent(page, row);
      await expect(anyway).toBeFocused();

      // Not now sends nothing either.
      await page.keyboard.press('Enter');
      await expectAsk(page);
      await tabTo(page, keep);
      await page.keyboard.press('Enter');
      await expectNothingSent(page, row);
      await expect(anyway).toBeFocused();

      // Switching it on only tries again: its review says nothing of Home Assistant, and Escape sends nothing.
      await sw.focus();
      await page.keyboard.press('Space');
      await expectReview(page, rule, false);
      await shot(page, testInfo, `retry-review-owner-${at}`);
      await page.keyboard.press('Escape');
      await expectNothingSent(page, row);
      await expect(sw).toBeFocused();

      // Yes: the ask closes and a fresh review opens, saying Home Assistant may still run it. Nothing is sent yet.
      await anyway.focus();
      await page.keyboard.press('Enter');
      await expectAsk(page);
      await tabTo(page, yes);
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-home-ownership-ask]')).toHaveCount(0);
      const sheet = await expectReview(page, rule, true);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(row).toHaveAttribute('data-home-rule-on', 'false');
      // The warning sits in the review's head, under its title, inside the sheet.
      const order = await sheet.evaluate((el) => {
        const title = el.querySelector('h2')?.getBoundingClientRect();
        const line = el.querySelector('[data-home-operation-ownership]')?.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return (
          !!title &&
          !!line &&
          line.top >= title.bottom - 0.5 &&
          line.left >= box.left &&
          line.right <= box.right
        );
      });
      expect(order, 'the warning is under the review’s title, inside it').toBe(true);
      await shot(page, testInfo, `anyway-review-owner-${at}`);

      // Switch on, from the keyboard, takes it over: the switch follows and the note goes.
      await tabTo(page, page.locator('[data-home-operation-switch]'));
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-home-operation-sheet]')).toHaveCount(0, { timeout: 10_000 });
      await expect(row).toHaveAttribute('data-home-rule-on', 'true', { timeout: 10_000 });
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      await expect(row.locator('[data-home-rule-ownership]')).toHaveCount(0);
      await settle(page);
      expect(await clipped(page, `[data-home-rule="${rule}"]`), 'the row once taken over').toEqual([]);
      await shot(page, testInfo, `taken-owner-${at}`, row);
    });

    test(`an admin reads that only the owner can take it over anyway, and can only try again (${at})`, async ({
      page,
    }, testInfo) => {
      const { rule, row, note, sw } = await openNight(page, 'admin', theme, width);
      await expect(sw).toHaveAttribute('aria-checked', 'false');
      await expectNote(note, 'admin');
      await expect(page.locator('[data-home-rule-ownership-anyway]')).toHaveCount(0);
      await expectRowLayout(page, rule, 'admin');
      await shot(page, testInfo, `paused-admin-${at}`, row);

      // The keyboard passes the note by: it has nothing to press.
      await sw.focus();
      await page.keyboard.press('Tab');
      expect(await holdsFocus(note), 'nothing in the note takes the focus').toBe(false);

      // Switching on tries again, with a review that says nothing of Home Assistant; Escape sends nothing.
      await sw.focus();
      await page.keyboard.press('Space');
      await expectReview(page, rule, false);
      await expect(page.locator('[data-home-ownership-ask]')).toHaveCount(0);
      await shot(page, testInfo, `retry-review-admin-${at}`);
      await page.keyboard.press('Escape');
      await expectNothingSent(page, row);
      await expect(sw).toBeFocused();
    });

    test(`a member reads why, with no next step and nothing to press (${at})`, async ({ page }, testInfo) => {
      const { rule, row, note, sw } = await openNight(page, 'member', theme, width);
      await expectNote(note, 'member');
      await expect(sw).toHaveCount(0);
      await expect(row.locator('[data-home-rule-word="off"]')).toBeVisible();
      await expect(note).not.toContainText(R.ownership.next);
      await expect(note).not.toContainText(R.ownership.nextAdmin);
      await expectRowLayout(page, rule, 'member');
      await shot(page, testInfo, `paused-member-${at}`, row);
    });

    test(`the automation’s page leads with the note, and its Take over anyway asks the same (${at})`, async ({
      page,
    }, testInfo) => {
      const { row } = await openNight(page, 'owner', theme, width);
      await row.locator('a').first().click();
      const note = page.locator('[data-home-rule-ownership="refused"]');
      await note.waitFor({ timeout: 15_000 });
      await expect(page.locator('h1', { hasText: NAME }).first()).toBeVisible();
      await expect(note).toHaveCount(1);
      await expectNote(note, 'owner');
      // Not the refusal's or the problem's note beside it: the reason is said once.
      await expect(
        page.locator('[data-home-rule-note]', { hasText: fill(R.ownership.why.refused) }),
      ).toHaveCount(1);
      await settle(page);
      expect(
        await clipped(page, '[data-home-rule-ownership="refused"]'),
        'nothing in the note is cut off',
      ).toEqual([]);
      await shot(page, testInfo, `page-owner-${at}`, note);

      const anyway = note.getByRole('button', { name: R.ownership.anyway, exact: true });
      await anyway.focus();
      await page.keyboard.press('Enter');
      await expectAsk(page);
      await shot(page, testInfo, `page-ask-owner-${at}`);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('[data-home-operation-sheet]')).toHaveCount(0);
      await expect(anyway).toBeFocused();
      await expect(note).toBeVisible();
    });
  }
}

test('the note and its ask at 320px with text at 200 %: nothing wider than the screen, every control in reach', async ({
  page,
}, testInfo) => {
  const { row, note } = await openNight(page, 'owner', 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  const wide = (scope: string) => wider(page, scope);
  expect(await wide('[data-home-rule-ownership]'), 'nothing in the note is wider than the screen').toEqual(
    [],
  );
  const anyway = note.getByRole('button', { name: R.ownership.anyway, exact: true });
  await anyway.scrollIntoViewIfNeeded();
  await expect(anyway).toBeInViewport({ ratio: 1 });
  await shot(page, testInfo, 'paused-owner-320-large-text', row);

  await anyway.click();
  const ask = page.getByRole('dialog', { name: R.ownership.dlgTitle });
  await expect(ask).toBeVisible();
  await settle(page);
  expect(await wide('[role="dialog"]'), 'nothing in the ask is wider than the screen').toEqual([]);
  // Taller than the screen, the ask scrolls, so both its buttons stay in reach.
  const scrolls = await ask.evaluate((el) => {
    const y = getComputedStyle(el).overflowY;
    return el.scrollHeight <= el.clientHeight + 1 || y === 'auto' || y === 'scroll';
  });
  expect(scrolls, 'an ask taller than the screen scrolls').toBe(true);
  // Its top as it opens: the question first, its buttons further down.
  await ask.evaluate((el) => el.scrollTo(0, 0));
  await settle(page, 100);
  await expect(ask.getByRole('heading', { name: R.ownership.dlgTitle })).toBeInViewport();
  await shot(page, testInfo, 'ask-owner-320-large-text-top');
  for (const name of [R.ownership.dlgKeep, R.ownership.anyway]) {
    const button = ask.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  expect(await smallTargets(ask, 44), 'the ask’s touch targets').toEqual([]);
  await shot(page, testInfo, 'ask-owner-320-large-text');
  await ask.getByRole('button', { name: R.ownership.dlgKeep, exact: true }).click();
  await expectNothingSent(page, row);
});

test('Take over anyway’s review at 320px with text at 200 %: the warning at its top, no all-clear, every control in reach', async ({
  page,
}, testInfo) => {
  const { rule, row, note } = await openNight(page, 'owner', 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  const anyway = note.getByRole('button', { name: R.ownership.anyway, exact: true });
  await anyway.scrollIntoViewIfNeeded();
  await anyway.click();
  const ask = page.getByRole('dialog', { name: R.ownership.dlgTitle });
  await expect(ask).toBeVisible();
  const yes = ask.getByRole('button', { name: R.ownership.anyway, exact: true });
  await yes.scrollIntoViewIfNeeded();
  await yes.click();
  const sheet = page.locator(`[data-home-operation-sheet="${rule}"]`);
  await sheet.waitFor({ timeout: 15_000 });
  const switchOn = page.locator('[data-home-operation-switch]');
  await page.locator('[data-home-operation-switch]:enabled').waitFor({ timeout: 15_000 });
  await page.mouse.move(0, 0);
  await settle(page);
  expect(await wider(page, '[role="dialog"]'), 'nothing in the review is wider than the screen').toEqual([]);

  // Its top as it opens: the title, then the warning, before anything it sends.
  await sheet.evaluate((el) => el.scrollTo(0, 0));
  await settle(page, 100);
  const line = sheet.locator('[data-home-operation-ownership]');
  await expect(line).toHaveText(fill(R.ownership.review));
  await expect(sheet.getByRole('heading', { name: REVIEW_TITLE })).toBeInViewport();
  await expect(line).toBeInViewport();
  await expectWarning(line);
  await expect(sheet.locator('[data-home-operation-summary="ok"]')).toHaveCount(0);
  await expect(sheet).not.toContainText(O.summary.ok);
  await shot(page, testInfo, 'anyway-review-owner-320-large-text-top');

  // Taller than the screen, the review scrolls, so Cancel and Switch on stay in reach as touch targets.
  const cancel = page.locator('[data-home-operation-cancel]');
  for (const button of [cancel, switchOn]) {
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  expect(await smallTargets(sheet.locator(':scope > :last-child'), 44), 'the review’s touch targets').toEqual(
    [],
  );
  await shot(page, testInfo, 'anyway-review-owner-320-large-text');
  await cancel.click();
  await expectNothingSent(page, row);
});
