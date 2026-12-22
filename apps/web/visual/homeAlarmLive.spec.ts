/**
 * The alarm card, its steps and its setup from Home API 2.59, drawn by the harness (`/visual/homeAlarmLive.html`) in
 * light and dark, English and Dutch, on a phone and a desktop: each phase of a rehearsal and of a live alarm, the pad on
 * a shared tablet, panic, a person's codes, the log, every step and the setup's new parts. No baselines: these check that
 * everything fits, reads and can be tapped, that a rehearsal never looks like protection and that no code is ever on
 * the page. Every state is saved to `tmp/visual/home-alarm-live/` to look at.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { fillWords, homeAlarmLiveWords, homeAlarmWords } from '@whombat/client/home-box-app';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';
import { expectClean, inspect } from './support/inspect';

const SHOTS = resolve(OUT, 'home-alarm-live');
mkdirSync(SHOTS, { recursive: true });
const HOME = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const LANGS = ['en', 'nl'] as const;
const WIDTHS = [390, 1440] as const;
const ROOT = '[data-home-alarm-live]';
const CARD = '[data-household-card="alarm"]';
const sheet = (name: string) => `[data-household-sheet="${name}"]`;
const LIVE = [
  'armed',
  'exit',
  'entry',
  'triggered',
  'silent',
  'paused',
  'unreached',
  'sensors',
  'offline',
] as const;

test.describe.configure({ mode: 'parallel' });

async function open(page: Page, area: string, theme: Theme, lang: string, width: number, big = false) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`/visual/homeAlarmLive.html?area=${area}&theme=${theme}&lang=${lang}`);
  if (big) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.locator(`${ROOT} [data-household-row]`).first().waitFor();
  await settle(page);
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });

for (const theme of THEMES)
  for (const lang of LANGS)
    for (const width of WIDTHS) {
      const name = `${width}-${theme}-${lang}`;
      const phone = width < 720;
      test(`each state of the card fits and reads (${theme}, ${lang}, ${width})`, async ({ page }) => {
        for (const area of ['rehearsal', ...LIVE, 'tablet']) {
          await open(page, area, theme, lang, width);
          expectClean(await inspect(page, CARD, phone), `${area} at ${name}`);
          await shot(page, `${area}-${name}`);
        }
      });
      test(`the steps and the setup fit and read (${theme}, ${lang}, ${width})`, async ({ page }) => {
        const w = homeAlarmLiveWords(lang);
        await open(page, 'settings', theme, lang, width);
        expectClean(await inspect(page, ROOT, phone), `settings at ${name}`);
        await shot(page, `settings-${name}`);
        await page.getByRole('button', { name: w.steps.see, exact: true }).click();
        await page.locator('[data-alarm-steps-list] button').first().waitFor();
        await expect(page.locator('[data-household-notice="alarm-steps-rehearses"]')).toBeVisible();
        await shot(page, `steps-${name}`);
        await page.locator('[data-alarm-steps-list] button').first().click();
        for (let n = 1; n <= 8; n++) {
          await page.locator('[data-alarm-step]').waitFor();
          await expect(page.locator('[data-household-notice="alarm-steps-rehearses"]')).toBeVisible();
          expectClean(await inspect(page, ROOT, phone), `step ${n} at ${name}`);
          await shot(page, `step${n}-${name}`);
          if (n < 8) await page.getByRole('button', { name: w.steps.next, exact: true }).click();
        }
        // Nothing here opens the last step before the release.
        await expect(page.locator('[data-household-notice="alarm-enable-shut"]')).toBeVisible();
      });
    }

test('a rehearsal is called one in every phase, and never on', async ({ page }) => {
  for (const [lang, theme, width] of [
    ['nl', 'light', 390],
    ['nl', 'dark', 390],
    ['en', 'light', 1440],
    ['en', 'dark', 390],
  ] as const)
    for (const phase of ['exit', 'armed', 'entry', 'triggered'] as const) {
      const w = homeAlarmLiveWords(lang);
      const name = `rehearsal-${phase}-${width}-${theme}-${lang}`;
      await open(page, `rehearsal-${phase}`, theme, lang, width);
      await expect(page.locator(CARD)).toContainText(w.rehearse.phases[phase]);
      await expect(page.locator(CARD)).not.toContainText(`${w.phases.armed} ·`);
      // The block that counts down speaks of the rehearsal too.
      await expect(page.locator(CARD)).not.toContainText(w.proof.go);
      await expect(
        page
          .locator(CARD)
          .getByRole('button', { name: new RegExp(`^${w.rehearse.act.disarm}`) })
          .first(),
      ).toBeVisible();
      expectClean(await inspect(page, CARD, width < 720), name);
      await shot(page, name);
    }
});

test('a rehearsal is started in its own words', async ({ page }) => {
  const w = homeAlarmLiveWords('nl').rehearse;
  await open(page, 'rehearsal', 'light', 'nl', 390);
  await page
    .locator(CARD)
    .getByRole('button', { name: `${w.act.arm} · Shed`, exact: true })
    .click();
  const arm = page.locator(sheet('alarm-arm'));
  await expect(arm).toContainText(w.note);
  await settle(page, 150);
  expectClean(await inspect(page, sheet('alarm-arm'), true), 'starting a rehearsal');
  await shot(page, 'rehearsal-start-390-light-nl');
  await arm.getByRole('radio').first().check();
  await arm.getByRole('button', { name: w.act.arm, exact: true }).click();
  await expect(page.locator(CARD)).toContainText(fillWords(w.done.arm, { name: 'Shed' }));
});

test('a live alarm that changed since it was checked shows the way to the steps', async ({ page }) => {
  for (const [lang, theme] of [
    ['en', 'light'],
    ['nl', 'dark'],
  ] as const) {
    const w = homeAlarmLiveWords(lang).steps;
    await open(page, 'drifted', theme, lang, 390);
    await expect(page.locator('[data-household-notice="alarm-steps"]')).toContainText(w.drifted);
    await expect(page.locator('[data-household-notice="alarm-steps"]')).toContainText(w.see);
    expectClean(await inspect(page, CARD, true), `drifted, ${theme}, ${lang}`);
    await shot(page, `drifted-390-${theme}-${lang}`);
  }
});

test('an incident on a shared tablet takes the code first', async ({ page }) => {
  const old = homeAlarmWords('en').act;
  await open(page, 'tablet-incident', 'light', 'en', 390);
  await page.locator(CARD).getByRole('button', { name: old.acknowledge }).first().click();
  const pad = page.locator(sheet('alarm-code'));
  await pad.getByRole('button', { name: 'Femke' }).click();
  await pad.locator('input').fill('482913');
  await settle(page, 150);
  expectClean(await inspect(page, sheet('alarm-code'), true), 'the code for an incident');
  await shot(page, 'pad-incident-390-light-en');
  await pad.getByRole('button', { name: old.acknowledge, exact: true }).click();
  await expect(pad).toHaveCount(0);
  await expect(page.locator(CARD)).toContainText('acknowledged');
});

test('a routine on the alarm says that it waits, on its page and in the editor', async ({ page }) => {
  for (const [lang, theme, width] of [
    // Dutch first: the page after these keeps the language of the last.
    ['nl', 'dark', 390],
    ['en', 'light', 1440],
  ] as const) {
    const w = homeAlarmLiveWords(lang).rule;
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/visual/homeAlarmLive.html?area=routine&theme=${theme}&lang=${lang}`);
    await expect(page.locator('[data-home-rule-alarm-waits]')).toHaveText(w.waits);
    expectClean(await inspect(page, ROOT, width < 720), `a routine’s page, ${lang}`);
    await shot(page, `routine-${width}-${theme}-${lang}`);
  }
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  for (const theme of THEMES) {
    await openApp(page, { path: `/homebox/${HOME}/automations/new`, theme, width: 390 });
    await page.locator('select:has(option[value="alarm"])').first().selectOption('alarm');
    const note = page.locator('[data-home-rule-alarm-waits]').first();
    await expect(note).toHaveText(homeAlarmLiveWords('en').rule.waits);
    await note.scrollIntoViewIfNeeded();
    await settle(page, 150);
    await page.screenshot({ path: resolve(SHOTS, `routine-editor-390-${theme}-en.png`) });
  }
});

test('the setup offers nothing after the siren but to guard on', async ({ page }) => {
  for (const [lang, theme] of [
    ['en', 'dark'],
    ['nl', 'light'],
  ] as const) {
    const w = homeAlarmWords(lang).setup;
    await open(page, 'settings', theme, lang, 390);
    await expect(page.locator(ROOT)).toContainText(w.partitionMore.guardsOn);
    await page
      .getByRole('button', { name: fillWords(w.of, { action: w.change, name: 'Shed' }), exact: true })
      .click();
    const part = page.locator(sheet('alarm-setup-partition'));
    await expect(part.locator('[data-alarm-guards-on]')).toHaveText(w.partitionMore.guardsOn);
    await expect(part).not.toContainText(w.partitionMore.rearm);
    await settle(page, 150);
    expectClean(await inspect(page, sheet('alarm-setup-partition'), true), `a part’s settings, ${lang}`);
    await part.locator('[data-alarm-guards-on]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(SHOTS, `partition-390-${theme}-${lang}.png`) });
  }
});

test('a rehearsal never looks like protection, and a live alarm never like a rehearsal', async ({ page }) => {
  const w = homeAlarmWords('en');
  await open(page, 'rehearsal', 'light', 'en', 390);
  await expect(page.locator(CARD)).toContainText(w.rehearsal.tag);
  await expect(page.locator(CARD)).toContainText(w.rehearsal.shadow);
  await expect(page.locator(CARD)).not.toContainText(homeAlarmLiveWords('en').tag.on);
  for (const area of LIVE) {
    await open(page, area, 'light', 'en', 390);
    await expect(page.locator(CARD)).not.toContainText(w.rehearsal.tag);
    await expect(page.locator('[data-household-notice="alarm-rehearsal"]')).toHaveCount(0);
  }
});

test('on a shared tablet: who, a wrong code that says no more, then the alarm is off', async ({ page }) => {
  const w = homeAlarmLiveWords('en');
  await open(page, 'tablet', 'light', 'en', 1440);
  await page.locator('[data-alarm-now="entry"]').getByRole('button', { name: w.proof.go }).click();
  const pad = page.locator(sheet('alarm-code'));
  await expect(pad).toContainText('Lotte');
  await settle(page, 150);
  await shot(page, 'pad-who');
  await pad.getByRole('button', { name: 'Femke' }).click();
  for (const k of '482914') await pad.getByRole('button', { name: k, exact: true }).click();
  await expect(pad).not.toContainText('482914');
  await shot(page, 'pad-code');
  await pad.getByRole('button', { name: w.proof.go }).click();
  await expect(pad.getByRole('alert')).toHaveText(w.proof.wrong);
  await expect(pad.locator('input')).toHaveValue('');
  await pad.locator('input').fill('482913');
  await page.keyboard.press('Enter');
  await expect(pad).toHaveCount(0);
  await expect(page.locator('[data-alarm-now]')).toHaveCount(0);
  await expect(page.locator(CARD)).toContainText(fillWords(w.done.disarm, { name: 'House' }));
});

for (const [lang, theme, width] of [
  ['en', 'dark', 1440],
  ['nl', 'light', 390],
] as const)
  test(`on a shared tablet a code opens a lock, and away from home a passkey ends the alarm (${lang}, ${theme}, ${width})`, async ({
    page,
  }) => {
    const w = homeAlarmLiveWords(lang);
    const old = homeAlarmWords(lang);
    const name = `${width}-${theme}-${lang}`;
    const pad = page.locator(sheet('alarm-code'));
    await open(page, 'tablet-door', theme, lang, width);
    await page.getByRole('button', { name: `${old.act.unlock} · Front door lock`, exact: true }).click();
    await pad.getByRole('button', { name: 'Femke' }).click();
    await expect(pad.locator('[data-alarm-pad-line]')).toHaveText(
      fillWords(w.proof.open, { name: 'Front door lock' }),
    );
    await settle(page, 150);
    expectClean(await inspect(page, sheet('alarm-code'), width < 720), `the pad for a lock, ${name}`);
    await page.screenshot({ path: resolve(SHOTS, `pad-lock-${name}.png`) });
    await pad.locator('input').fill('482913');
    await page.keyboard.press('Enter');
    await expect(pad).toHaveCount(0);
    await expect(page.locator(CARD)).toContainText(fillWords(old.done.withheld, { name: 'Front door lock' }));

    await open(page, 'tablet-away', theme, lang, width);
    await expect(page.locator(CARD)).toContainText(w.proof.away);
    expectClean(await inspect(page, CARD, width < 720), `a shared tablet away from home, ${name}`);
    await shot(page, `tablet-away-${name}`);
    await page
      .locator('[data-alarm-partition="house"]')
      .getByRole('button', { name: `${old.act.disarm} · House`, exact: true })
      .click();
    await expect(page.locator('[data-household-notice="alarm-proof"]')).toBeVisible();
    await expect(pad).toHaveCount(0);
  });

test('a rehearsal has no panic button; on a live alarm it is held for two seconds', async ({ page }) => {
  const w = homeAlarmLiveWords('en');
  await open(page, 'rehearsal', 'light', 'en', 390);
  await expect(page.getByRole('button', { name: /Panic/ })).toHaveCount(0);
  await open(page, 'armed', 'light', 'en', 390);
  await page.locator('[data-alarm-more]').getByRole('button', { name: /Panic/ }).click();
  const panic = page.locator(sheet('alarm-panic'));
  await expect(panic).toContainText(w.panic.silentLine);
  await settle(page, 150);
  expectClean(await inspect(page, sheet('alarm-panic'), true), 'panic');
  const hold = panic.getByRole('button', { name: new RegExp(w.panic.silent) });
  await hold.click();
  await expect(panic.locator('[data-alarm-panic-said]')).toHaveCount(0);
  await hold.hover();
  await page.mouse.down();
  await expect(panic.locator('[data-alarm-panic-said]')).toContainText(
    /Home can’t tell if anyone has seen it/,
    {
      timeout: 6_000,
    },
  );
  await page.mouse.up();
  await shot(page, 'panic-390-light-en');
});

test('a person’s codes are set twice over, and never on the page', async ({ page }) => {
  const w = homeAlarmLiveWords('en').codes;
  await open(page, 'rehearsal', 'light', 'en', 390);
  await page.locator('[data-alarm-more]').getByRole('button', { name: w.open }).click();
  const codes = page.locator(sheet('alarm-codes'));
  await codes.getByRole('button', { name: w.change, exact: true }).click();
  await codes.getByLabel(w.field).fill('739201');
  await codes.getByLabel(w.again).fill('739202');
  await codes.getByRole('button', { name: w.save, exact: true }).click();
  await expect(codes.getByRole('alert')).toHaveText(w.differ);
  await codes.getByLabel(w.again).fill('739201');
  expectClean(await inspect(page, sheet('alarm-codes'), true), 'a new code');
  await codes.getByRole('button', { name: w.save, exact: true }).click();
  await expect(codes.locator('[data-alarm-codes="done"]')).toBeVisible();
  expect(await page.content()).not.toContain('739201');
  await shot(page, 'codes-390-light-en');
});

test('the setup’s new parts: the judged sensors, the doors, and large text', async ({ page }) => {
  const w = homeAlarmWords('en').setup;
  const l = homeAlarmLiveWords('en').setup;
  await open(page, 'settings', 'light', 'en', 390);
  await page.getByRole('button', { name: w.add.zone, exact: true }).click();
  const pick = page.locator(sheet('alarm-setup-pick-zone'));
  await pick.getByRole('radio', { name: /Attic window/ }).check();
  // The one anybody on the network can write is named with why, and can't be chosen.
  await expect(pick.locator('[data-alarm-setup-never]')).toContainText('Cellar window');
  await expect(pick.getByRole('radio', { name: /Cellar window/ })).toHaveCount(0);
  await settle(page, 150);
  expectClean(await inspect(page, sheet('alarm-setup-pick-zone'), true), 'the sensors as Home judged them');
  await shot(page, 'pick-sensors-390-light-en');
  await page.keyboard.press('Escape');
  await page
    .getByRole('button', { name: fillWords(w.of, { action: w.change, name: l.doors }), exact: true })
    .click();
  await expect(page.locator(sheet('alarm-setup-doors'))).toContainText('Drive gate');
  await settle(page, 150);
  await shot(page, 'doors-390-light-en');
  await page.keyboard.press('Escape');
  for (const area of ['entry', 'settings']) {
    await open(page, area, 'dark', 'nl', 390, true);
    expectClean(await inspect(page, ROOT, true), `${area} at twice the text size`);
    await shot(page, `${area}-390-big-nl`);
  }
});

test('below 2.59 the card has none of it', async ({ page }) => {
  await open(page, 'old', 'light', 'en', 390);
  await expect(
    page.locator('[data-alarm-more], [data-alarm-now], [data-household-notice="alarm-steps"]'),
  ).toHaveCount(0);
  await shot(page, 'old-390-light-en');
});
