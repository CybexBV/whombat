/**
 * A light Home can set without knowing what it reads (Home API 2.46, `manualWithoutState`), on the room-first page in
 * fixture mode (`whombat:fixture-home-room` = `quiet`, `fakeRoomPilot.ts`), in both themes, at the desktop's 1440 and a
 * phone's 390, then at 320 with text at 200 %. Teo, a member, on the design's evening (12 December, 22:01:30 in
 * Amsterdam): the reading lamp last reported On at 21:21, when another resident chose it until 22:21, and has been quiet
 * since; the desk lamp never reports back and needs a yes for each change.
 *
 * - Right now reads the lamp as Unknown with its last reading, and offers Turn on and Turn off as two buttons named
 *   with the lamp, then Resume, Extend and Check again. Neither quiet lamp has a switch in Lights; the ceiling light,
 *   which reported a moment ago, keeps its own.
 * - Turn off opens Home’s review: the other choice's end, Home's proposed one, Cancel and Turn off. Escape leaves the
 *   other choice as it is.
 *
 * Each state checks the words and exactly the right controls, 44px targets (48 on a phone) and that nothing sticks out
 * sideways. There are no baselines: with `HOME_QUIET_SHOTS=<folder>` each state is saved there as a picture.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { dashRoutinesWords, homeRoomWords } from '@whombat/client/home-box-app';
import { expect, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = process.env.HOME_QUIET_SHOTS ? resolve(process.env.HOME_QUIET_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const ROOM = `/homebox/${BOX}/rooms/living-room`;
const NOW = new Date('2026-12-12T21:01:30Z');
const LAMP = 'ht_g4nxa73wsyfkcazv';
const CEILING = 'ht_ko4oa5ngrwdz7ovf';
const DESK = 'ht_byvgpzzvybdeapzf';
// The lamp's last reading, the other choice's end and Home's proposed one, in Amsterdam.
const LAST_HEARD = '21:21';
const OTHER_END = '22:21';
const PROPOSED_END = '22:31';

const w = homeRoomWords('en');
const REHEARSAL = dashRoutinesWords('en').holds.rehearsal;
const named = (action: string) => `${action} · Reading lamp`;

async function openRoom(page: Page, theme: Theme, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => {
    localStorage.setItem('whombat:theme', t);
    localStorage.setItem('whombat:fixture-homeboxes', 'member');
    localStorage.setItem('whombat:fixture-home-room', 'quiet');
  }, theme);
  await page.clock.setFixedTime(NOW);
  await page.goto(ROOM);
  await page.locator('[data-room-page] h1').filter({ hasText: 'Living room' }).waitFor();
  await page.locator('[data-hero]').filter({ hasText: 'Reading lamp' }).waitFor();
  await settle(page);
}

async function shot(page: Page, testInfo: TestInfo, name: string, fullPage = false) {
  if (!SHOTS) return;
  const path = resolve(SHOTS, `${name}.png`);
  await page.screenshot({ path, fullPage, animations: 'disabled' });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

/** Each control's name in `scope`, in order: its label, else its words. */
const controlNames = (scope: Locator) =>
  scope
    .locator('button, a[href], [role="switch"]')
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

/** Whether `upper` ends above where `lower` starts. */
async function above(upper: Locator, lower: Locator) {
  const a = await upper.boundingBox();
  const b = await lower.boundingBox();
  return !!a && !!b && a.y + a.height <= b.y + 0.5;
}

/** What on the room-first page (not the room's other rows) reaches past the screen's right side. */
const wide = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('[data-room-page]') as HTMLElement;
    return [...root.querySelectorAll<HTMLElement>(':scope > :not([data-room-rest]) *, :scope > *')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5 && !el.closest('svg'))
      .map((el) => `${el.tagName}.${el.className}`)
      .slice(0, 5);
  });

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    const at = `${width}-${theme}`;
    const least = width < 600 ? 48 : 44;

    test(`a quiet lamp offers Turn on and Turn off apart, and no switch, at ${width} (${theme})`, async ({
      page,
    }, testInfo) => {
      await openRoom(page, theme, width);
      const hero = page.locator('[data-hero]');
      await expect(hero.getByRole('heading', { level: 2 })).toContainText(w.value.unknown);
      await expect(hero.locator('p').first()).toContainText(LAST_HEARD);
      await expect(hero).toContainText(w.end.resume.replace('{time}', OTHER_END));
      expect(await controlNames(hero)).toEqual([
        named(w.act.turnOn),
        named(w.act.turnOff),
        named(w.act.resume),
        named(w.act.extend),
        w.act.check,
      ]);
      expect(await smallTargets(hero, least)).toEqual([]);
      const lights = page.locator('[data-room-lights]');
      await expect(lights.locator(`[data-target="${LAMP}"]`)).toContainText(w.value.unknown);
      await expect(lights.locator(`[data-target="${DESK}"]`)).toContainText(w.detail.noReading);
      await expect(lights.locator(`[data-target="${LAMP}"] [role="switch"]`)).toHaveCount(0);
      await expect(lights.locator(`[data-target="${DESK}"] [role="switch"]`)).toHaveCount(0);
      await expect(lights.locator(`[data-target="${CEILING}"] [role="switch"]`)).toHaveCount(1);
      expect(await wide(page)).toEqual([]);
      await shot(page, testInfo, `quiet-room-${at}`);
    });

    test(`its Turn off opens Home’s review first at ${width} (${theme})`, async ({ page }, testInfo) => {
      await openRoom(page, theme, width);
      const turnOff = page.locator('[data-hero]').getByRole('button', { name: named(w.act.turnOff) });
      await turnOff.click();
      const dialog = page.getByRole('dialog', { name: named(w.act.turnOff) });
      await expect(dialog).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(dialog.locator('h2 + p')).toContainText(w.value.unknown);
      await expect(dialog.locator('dt')).toHaveText([w.review.resumes, w.review.after]);
      await expect(dialog.locator('dd')).toHaveText([OTHER_END, PROPOSED_END]);
      expect(await controlNames(dialog)).toEqual([w.act.close, w.act.cancel, w.act.turnOff]);
      expect(await smallTargets(dialog, least)).toEqual([]);
      await shot(page, testInfo, `quiet-review-${at}`);
      // Escape leaves the other choice as it is: the lamp still offers both.
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(turnOff).toBeVisible();
    });
  }
}

test('reads at 320px with text at 200 %: nothing scrolls sideways, every control a touch target', async ({
  page,
}, testInfo) => {
  await openRoom(page, 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  expect(await wide(page)).toEqual([]);
  expect(await smallTargets(page.locator('[data-hero]'), 44)).toEqual([]);
  expect(await smallTargets(page.locator('[data-room-lights]'), 44)).toEqual([]);
  await shot(page, testInfo, 'quiet-room-320-large-text', true);
  // The room scrolls inside the page. Check each action is reachable even when the heading fills the first screen.
  const hero = page.locator('[data-hero]');
  for (const name of [
    named(w.act.turnOn),
    named(w.act.turnOff),
    named(w.act.resume),
    named(w.act.extend),
    w.act.check,
  ]) {
    const button = hero.getByRole('button', { name, exact: true });
    await button.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  await settle(page);
  await shot(page, testInfo, 'quiet-room-320-large-text-controls');
});

for (const theme of THEMES) {
  test(`a quiet light on the dashboard can be resumed with Home’s clock unset (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((t) => {
      localStorage.setItem('whombat:theme', t);
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-home-room', 'quiet');
      localStorage.setItem('whombat:fixture-home-clock', 'untrusted');
      localStorage.setItem('whombat:fixture-home-dashboards', 'family');
    }, theme);
    await page.clock.setFixedTime(NOW);
    await page.goto(`/homebox/${BOX}/dashboards`);
    await page.locator('[data-dash-layout]').click();
    await page.locator('[data-dash-tab="living"]').click();
    const card = page.locator('[data-dash-widget="holds"]');
    const lamp = card.locator(`[data-dash-hold="target:${LAMP}"]`);
    await expect(lamp).toContainText('Reading lamp');
    await expect(lamp).toContainText('Kept by someone else');
    await expect(lamp).not.toContainText(/\b(On|Off)\b/);
    await expect(card).toContainText(/For 20 min more/);
    await expect(card).not.toContainText(/\d{1,2}:\d{2}/);
    await expect(card.locator('[data-dash-hold-extend]')).toHaveCount(0);
    const resume = card.getByRole('button', { name: 'Resume Reading lamp now' });
    await expect(resume).toBeEnabled();
    // The lamp is live and the Garage's charging hold only rehearses: only the Garage's row says so, the card as a
    // whole doesn't, and the lamp's Resume stays with the lamp, above the Garage.
    const garage = card.locator('[data-dash-hold^="charging:"]');
    await expect(garage).toContainText('Garage');
    await expect(garage).toContainText(REHEARSAL);
    await expect(lamp).not.toContainText(REHEARSAL);
    expect((await card.textContent())?.split(REHEARSAL).length).toBe(2);
    await card.scrollIntoViewIfNeeded();
    await settle(page);
    expect(await above(lamp, resume)).toBe(true);
    expect(await above(resume, garage)).toBe(true);
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shot(page, testInfo, `quiet-dashboard-clock-390-${theme}`);
    await resume.click();
    await expect(card).toContainText('Home hands Reading lamp back to its automations now.');
    // Home's question is asked once, about the lamp, under the lamp and above the Garage.
    const question = card.locator('[data-dash-hold-ask]');
    await expect(question).toHaveCount(1);
    await expect(question).toHaveAttribute('data-dash-hold-ask', `target:${LAMP}:resume`);
    await expect(card.getByRole('button', { name: 'Confirm' })).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await settle(page);
    expect(await above(lamp, question)).toBe(true);
    expect(await above(question, garage)).toBe(true);
    await shot(page, testInfo, `quiet-dashboard-resume-390-${theme}`);
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect(lamp).toBeVisible();
    await resume.click();
    await card.getByRole('button', { name: 'Confirm' }).click();
    await expect(lamp).toHaveCount(0);
    await expect(card).toContainText('Automatic control resumed');
    // Only the rehearsed hold is left: the card's own note says so again, once.
    await expect(garage).not.toContainText(REHEARSAL);
    await expect(card).toContainText(REHEARSAL);
    expect((await card.textContent())?.split(REHEARSAL).length).toBe(2);
  });
}
