/**
 * A household's first use of a new Whombat Home box in the hosted app, start to end, with nothing but the app's own
 * pages: no Home Assistant, no assistant, no YAML. The fake world's Home box (scenario `new`: Linden Lane's rooms and
 * nothing else) runs in the page and speaks Home API 2 over the sealed session, so every tick of the first-use card is
 * that Home box's own answer about one lamp.
 *
 * The journey follows the card: the owner's phone joins with the invite People makes; Add a device refuses a
 * Bluetooth-only Matter code and then finds a colour bulb, a door sensor and a plug over Zigbee; the bulb gets its room
 * from the card; another device's switch ticks nothing, and the bulb's own switch ticks only once the bulb confirms;
 * the routine is made in the real editor, saved off (which ticks nothing) and switched on from its page, after which
 * the card leaves. A bedside lamp joins later, in the bedroom, and the routine is copied there: its own room isn't
 * offered, a room without a matching lamp offers nothing, nothing is chosen for the person, the review names the
 * bedside lamp and the bedroom, the copy is read back against what was saved, and Undo takes it away.
 *
 * English and Dutch, light and dark, a desktop and phones, and the card in a larger text size. Along the way it checks
 * what a screen reader and a keyboard get: the card and its controls by their names, the step that's next, the focus
 * kept on a step whose control went with it, the copy's matches said, and the focus on what a copy did and back on its
 * button when it closes. The made-up home lives in the page: after the claim the journey only moves inside the app,
 * as its own links do.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { homeRuleEditorWords } from '@whombat/client/home-box';
import { homeDeviceSetupWords, homeEverydayWords } from '@whombat/client/home-box-app';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

interface Variant {
  lang: 'en' | 'nl';
  theme: 'light' | 'dark';
  width: number;
  height: number;
}

const VARIANTS: readonly Variant[] = [
  { lang: 'en', theme: 'light', width: 1440, height: 900 },
  { lang: 'nl', theme: 'dark', width: 390, height: 844 },
  { lang: 'nl', theme: 'light', width: 1440, height: 900 },
  { lang: 'en', theme: 'dark', width: 320, height: 640 },
];

/** The invented equipment and rooms of the fake world's new home (`FAKE_NEW_HOME_JOINERS`, Linden Lane's rooms). */
const BULB = 'zigbee-colour-bulb';
const SENSOR = 'zigbee-door-sensor';
const PLUG = 'zigbee-smart-plug';
const BEDSIDE = 'zigbee-bedside-lamp';

// An action that can't happen fails within the step instead of waiting out the whole journey.
test.use({ actionTimeout: 20_000 });

const card = (page: Page) => page.locator('[data-home-everyday-setup]');
const step = (page: Page, id: string) => card(page).locator(`[data-home-everyday-step="${id}"]`);

/** One of the household's places, as a person reaches it: the sidebar on a desktop, the tabs at the bottom of a phone. */
async function place(page: Page, id: 'home' | 'rooms') {
  const tab = page.locator(`[data-household-tab="${id}"]`);
  if (await tab.isVisible()) await tab.click();
  else await page.locator(`a[data-nav="${id}"]`).click();
}

/** Nothing on the page is wider than the screen. */
async function fits(page: Page, where: string) {
  const over = await page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(over, `${where} is wider than the screen`).toBeLessThanOrEqual(1);
}

/** On a phone, nothing floating over the page (a toast) covers the household's tabs at its foot. */
async function clearOfTabs(page: Page, where: string) {
  const over = await page.evaluate(() => {
    const tabs = document.querySelector('[data-household-tabs]');
    const t = tabs?.getBoundingClientRect();
    if (!tabs || !t || t.height < 1) return [];
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => !el.contains(tabs) && !tabs.contains(el) && getComputedStyle(el).position === 'fixed')
      .filter((el) => (el.textContent ?? '').trim() !== '')
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 1 &&
          r.height > 1 &&
          r.bottom > t.top + 0.5 &&
          r.top < t.bottom &&
          r.left < t.right &&
          r.right > t.left
        );
      })
      .map((el) => (el.textContent ?? '').trim().slice(0, 48));
  });
  expect(over, `${where}: nothing covers the household's tabs`).toEqual([]);
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: test.info().outputPath(`${name}.png`),
    fullPage: true,
    animations: 'disabled',
  });
}

/** The card at a larger text size (a browser's “Very large”): taller, never wider than its place. */
async function largerText(page: Page) {
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '150%';
  });
  const over = await card(page).evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(over, 'the card at a larger text size is wider than its place').toBeLessThanOrEqual(1);
  await shot(page, 'card-larger-text');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

/** The card's progress, as a screen reader hears it. */
async function progress(page: Page, done: number) {
  await expect(card(page).getByRole('progressbar')).toHaveAttribute('aria-valuenow', String(done));
}

/** Switching a routine on reads what it will send first (Home API 2.28): the sheet's Switch on, once it has read. */
async function switchOn(page: Page, rule: string) {
  const toggle = page.locator(`[data-home-rule-switch="${rule}"]`);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  const sheet = page.locator(`[data-home-operation-sheet="${rule}"]`);
  await expect(sheet).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  const go = sheet.locator('[data-home-operation-switch]');
  await expect(go).toBeEnabled({ timeout: 20_000 });
  await go.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
}

/** Back through the browser's history to `path`: the pages a person came through, without loading the app again. */
async function backTo(page: Page, path: RegExp) {
  for (let i = 0; i < 6 && !path.test(new URL(page.url()).pathname); i += 1) await page.goBack();
  await expect(page).toHaveURL(path);
}

/** Add a device's dialog: its close button by its name, as a screen reader finds it. */
function dialogClose(page: Page, label: string): Locator {
  return page.getByRole('dialog').getByRole('button', { name: label, exact: true });
}

for (const v of VARIANTS) {
  const label = `${v.lang} ${v.theme} ${v.width}`;
  test(`first use on a new home, one lamp from joining to a routine copied to another room (${label})`, async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const tag = v.lang === 'nl' ? 'nl-NL' : 'en-GB';
    const dw = homeDeviceSetupWords(tag);
    const ew = homeRuleEditorWords(tag);
    const everyday = homeEverydayWords(tag);
    const routineName = v.lang === 'nl' ? 'Avondlamp' : 'Evening lamp';
    await page.emulateMedia({ colorScheme: v.theme });
    await page.setViewportSize({ width: 1440, height: 900 });

    const key =
      await test.step('a new Home box is added with its Link code and letters: she owns it', async () => {
        await fresh(page);
        await fake(page, 'reset');
        await page.reload();
        await signIn(page);
        await claimFresh(page);
        await homeBox(page, 'scenario', 'new');
        await page.reload();
        await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
        const key = await claimHomeByLink(page);
        await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
          timeout: 20_000,
        });
        return key;
      });
    const base = `/homebox/${key}`;

    if (v.lang === 'nl')
      await test.step('choose Dutch from the Home box account menu', async () => {
        await page.locator('[data-homebox-me]').click();
        const menu = page.locator('[data-home-account-menu]');
        const dutch = menu.getByRole('radio', { name: 'Nederlands', exact: true });
        if (v.width === 1440) {
          await menu.getByText('Dark', { exact: true }).click();
          await expect(menu.locator('input[value="dark"]')).toBeChecked();
          await menu.getByText('Light', { exact: true }).click();
          await expect(menu.locator('input[value="light"]')).toBeChecked();
          await menu.getByText('Nederlands', { exact: true }).click();
        } else {
          await dutch.focus();
          await page.keyboard.press('Space');
        }
        await expect(page.locator('html')).toHaveAttribute('lang', 'nl-NL');
        // Changing the language reconnects the Home session and remounts its menu.
        const account = page.locator('[data-homebox-me]');
        await expect(account).toHaveAttribute('aria-expanded', 'false');
        await account.click();
        await expect(dutch).toBeChecked();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
      });
    await page.setViewportSize({ width: v.width, height: v.height });

    await test.step('the first-use card starts at her phone, with nothing ticked that the Home box didn’t say', async () => {
      await place(page, 'home');
      await expect(card(page)).toBeVisible({ timeout: 30_000 });
      // A screen reader finds the card by its title and hears which step is next.
      await expect(page.getByRole('region', { name: everyday.setup.title, exact: true })).toBeVisible();
      await progress(page, 0);
      await expect(step(page, 'phone')).toHaveAttribute('data-state', 'now');
      await expect(card(page).locator('[aria-current="step"]')).toHaveCount(1);
      await expect(step(page, 'phone')).toHaveAttribute('aria-current', 'step');
      for (const id of ['lamp', 'room', 'operate', 'routine'])
        await expect(step(page, id)).not.toHaveAttribute('data-state', 'done');
      // No lamp yet: nothing to place or switch.
      await expect(card(page).locator('[data-home-everyday-act="room"]')).toHaveCount(0);
      await expect(card(page).locator('[data-home-everyday-act="switch"]')).toHaveCount(0);
      await fits(page, 'the first-use card');
      await shot(page, 'card-start');
      await largerText(page);
    });

    await test.step('her phone joins with the invite People makes; the same invite never lets in a second one', async () => {
      await card(page).locator('[data-home-everyday-act="people"]').click();
      await expect(page).toHaveURL(new RegExp(`${base}/people$`));
      await page.locator('[data-home-invite-make]').click();
      const form = page.locator('[data-home-invite-form]');
      await form.locator('button[type="submit"]').click();
      const link = (await page.locator('[data-home-invite-link]').textContent())?.trim() ?? '';
      expect(link).toContain('/home/join#');
      await page.locator('[data-home-invite-made]').getByRole('button').first().click();
      expect(
        await homeBox<boolean>(page, 'inviteJoins', { link, kind: 'phone', device: 'Pixel test phone' }),
      ).toBe(true);
      expect(
        await homeBox<boolean>(page, 'inviteJoins', { link, kind: 'phone', device: 'Another phone' }),
      ).toBe(false);
      await expect(page.locator('[data-home-you] [data-home-way-kind="phone"]')).toHaveCount(1, {
        timeout: 20_000,
      });
      await place(page, 'home');
      await expect(step(page, 'phone')).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
      await expect(step(page, 'lamp')).toHaveAttribute('data-state', 'now');
      await expect(step(page, 'lamp')).toHaveAttribute('aria-current', 'step');
      await progress(page, 1);
    });

    await test.step('Add a device: a Bluetooth-only Matter code is refused and adds nothing', async () => {
      await card(page).locator('[data-home-everyday-act="discover"]').click();
      await expect(page).toHaveURL(new RegExp(`${base}/discover$`));
      await page.locator('[data-home-add="matter"]').click();
      const guide = page.locator('[data-home-everyday-matter]');
      await expect(guide).toHaveAttribute('data-home-everyday-matter', 'closed');
      await page.locator('[data-home-matter-code]').fill('11111111111');
      await page.locator('[data-home-matter-code]').press('Enter');
      await expect(page.locator('[data-home-matter-problem="ble_only"]')).toBeVisible({ timeout: 20_000 });
      await expect(guide).toHaveAttribute('data-home-everyday-matter', 'open');
      await expect(page.locator('[data-home-matter="done"]')).toHaveCount(0);
      await fits(page, 'the Matter dialog');
      await dialogClose(page, dw.add.close).click();
    });

    await test.step('Zigbee finds a colour bulb, a door sensor and a plug, each only once; the plug goes in the study', async () => {
      await page.locator('[data-home-add="zigbee"]').click();
      await page.locator('[data-home-zigbee-join]').click();
      await expect(page.locator('[data-home-zigbee-open]')).toBeVisible();
      for (const device of [BULB, SENSOR, PLUG])
        await expect(page.locator(`[data-home-joined="${device}"]`)).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-home-joined]')).toHaveCount(3);
      const plug = page.locator(`[data-home-joined="${PLUG}"]`);
      await plug.getByLabel(dw.add.room, { exact: true }).selectOption('study');
      await plug.locator('button[type="submit"]').click();
      await expect(page.getByText(dw.add.saved, { exact: true })).toBeVisible({ timeout: 20_000 });
      await fits(page, 'the Zigbee dialog');
      await shot(page, 'zigbee-joined');
      await page.locator('[data-home-zigbee-open]').getByRole('button').click();
      await expect(page.locator('[data-home-zigbee-join]')).toBeVisible();
      await dialogClose(page, dw.add.close).click();
      await place(page, 'home');
      await expect(step(page, 'lamp')).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
      await expect(step(page, 'lamp')).toContainText('Colour bulb');
      // The plug in a room places no lamp.
      await expect(step(page, 'room')).toHaveAttribute('data-state', 'now');
      await progress(page, 2);
    });

    await test.step('the card puts the bulb in the study, and says so with both names', async () => {
      const room = card(page).locator('[data-home-everyday-act="room"]');
      // Only rooms are offered, no device is placed for her; the field is named after the bulb.
      const pick = room.getByRole('combobox', { name: /Colour bulb/ });
      await expect(pick).toHaveValue('');
      await pick.selectOption('study');
      await room.locator('button[type="submit"]').click();
      await expect(step(page, 'room')).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
      // Its Save went with the step: the step keeps the focus, so a keyboard keeps its place.
      await expect(step(page, 'room')).toBeFocused();
      await expect(step(page, 'room')).toContainText('Colour bulb');
      await expect(step(page, 'room')).toContainText('Study');
      await expect(step(page, 'operate')).toHaveAttribute('data-state', 'now');
      await progress(page, 3);
    });

    await test.step('another device’s switch ticks nothing: the step is about the bulb', async () => {
      await place(page, 'rooms');
      await page.locator(`a[href="${base}/rooms/study"]`).click();
      const plug = page.locator(`[data-home-row="${PLUG}"] [role="switch"]`);
      await expect(plug).toHaveAttribute('aria-checked', 'false', { timeout: 20_000 });
      await plug.click();
      await expect(plug).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 });
      await expect(plug).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
      await place(page, 'home');
      await expect(step(page, 'operate')).toHaveAttribute('data-state', 'now', { timeout: 20_000 });
      await progress(page, 3);
    });

    await test.step('the bulb’s own switch: waiting while the bulb hasn’t said, ticked once it confirms', async () => {
      const toggle = card(page).locator('[data-home-everyday-act="switch"] [role="switch"]');
      await expect(card(page).locator('[data-home-everyday-act="switch"]')).toContainText('Colour bulb');
      // The bulb joined as it was when it got power; the switch turns it the other way.
      await toggle.click();
      const note = step(page, 'operate').getByRole('status');
      await expect(note).toContainText('Colour bulb', { timeout: 10_000 });
      await expect(step(page, 'operate')).not.toHaveAttribute('data-state', 'done');
      await expect(step(page, 'operate')).toHaveAttribute('data-state', 'done', { timeout: 20_000 });
      await expect(step(page, 'operate')).toContainText('Colour bulb');
      // Done, the step keeps its line and loses its switch, and the focus the switch had.
      await expect(card(page).locator('[data-home-everyday-act="switch"]')).toHaveCount(0);
      await expect(step(page, 'operate')).toBeFocused();
      await expect(step(page, 'routine')).toHaveAttribute('data-state', 'now');
      await progress(page, 4);
      await fits(page, 'the card with four steps done');
      await shot(page, 'card-switched');
    });

    const rule =
      await test.step('the routine is made in the editor: only devices it can switch, read back before saving', async () => {
        await card(page)
          .locator('[data-home-everyday-act="routine"][data-home-everyday-routine="new"]')
          .click();
        await expect(page).toHaveURL(new RegExp(`${base}/automations/new$`));
        const editor = page.locator('[data-home-rule-editor="new"]');
        await expect(editor).toBeVisible({ timeout: 20_000 });
        await editor.locator('[data-home-rule-name]').fill(routineName);
        await editor.getByLabel(ew.part.at, { exact: true }).fill('19:30');
        const device = editor.getByLabel(ew.part.device, { exact: true });
        // The door sensor sets nothing: it is never offered as something a routine switches.
        await expect(device.locator(`option[value="${BULB}.on"]`)).toHaveCount(1);
        await expect(device.locator(`option[value^="${SENSOR}."]`)).toHaveCount(0);
        await device.selectOption(`${BULB}.on`);
        await page
          .locator('[data-home-rule-editor-card="do"]')
          .getByLabel(ew.part.to, { exact: true })
          .selectOption('yes');
        await expect(page.locator('[data-home-rule-says]')).toContainText(/colour bulb/i, {
          timeout: 20_000,
        });
        await expect(page.locator('[data-home-rule-says]')).toContainText('19:30');
        const save = page.locator('[data-home-rule-save]');
        await expect(save).toBeEnabled({ timeout: 20_000 });
        const routines = page.locator('[data-household-tab="routines"]');
        const current = (await routines.isVisible()) ? routines : page.locator('a[data-nav="routines"]');
        await expect(current).toHaveAttribute('aria-current', 'page');
        await fits(page, 'the editor');
        await shot(page, 'editor');
        await save.click();
        await expect(page).toHaveURL(new RegExp(`${base}/automations/(?!new)[^/]+$`), { timeout: 20_000 });
        const toggle = page.locator('[data-home-rule-switch]');
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        return (await toggle.getAttribute('data-home-rule-switch')) ?? '';
      });

    await test.step('a routine saved off ticks nothing; the card leads to it, and switched on the card leaves', async () => {
      await place(page, 'home');
      const open = card(page).locator(
        `[data-home-everyday-act="routine"][data-home-everyday-routine="${rule}"]`,
      );
      await expect(open).toBeVisible({ timeout: 20_000 });
      await expect(step(page, 'routine')).toHaveAttribute('data-state', 'now');
      await expect(step(page, 'routine')).toContainText(routineName);
      await progress(page, 4);
      await open.click();
      await expect(page).toHaveURL(new RegExp(`${base}/automations/${rule}$`));
      await switchOn(page, rule);
      await place(page, 'rooms');
      await expect(page.locator(`a[href="${base}/rooms/study"]`)).toBeVisible({ timeout: 20_000 });
      await expect(card(page)).toHaveCount(0, { timeout: 20_000 });
      await place(page, 'home');
      await expect(page).toHaveURL(new RegExp(`${base}$`));
      // A new home's start draws its rooms until the Home box says more: drawn, and still no card.
      await expect(page.locator(`main a[href="${base}/rooms/study"]`)).toBeVisible({ timeout: 20_000 });
      await expect(card(page)).toHaveCount(0);
      await shot(page, 'home-set-up');
    });

    await test.step('later a bedside lamp joins, alone, and goes in the bedroom', async () => {
      await place(page, 'rooms');
      await page.locator('[data-home-rooms-discover]').click();
      await page.locator('[data-home-add="zigbee"]').click();
      await page.locator('[data-home-zigbee-join]').click();
      const lamp = page.locator(`[data-home-joined="${BEDSIDE}"]`);
      await expect(lamp).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-home-joined]')).toHaveCount(1);
      await lamp.getByLabel(dw.add.room, { exact: true }).selectOption('bedroom');
      await lamp.locator('button[type="submit"]').click();
      await expect(page.getByText(dw.add.saved, { exact: true })).toBeVisible({ timeout: 20_000 });
      await page.locator('[data-home-zigbee-open]').getByRole('button').click();
      await dialogClose(page, dw.add.close).click();
      await place(page, 'rooms');
      await expect(page.locator(`a[href="${base}/rooms/bedroom"]`)).toBeVisible({ timeout: 20_000 });
    });

    await test.step('copied to another room: nothing chosen for her, its own room not offered, a room without a lamp gets nothing', async () => {
      await backTo(page, new RegExp(`${base}/automations/${rule}$`));
      const reuse = page.locator('[data-home-rule-reuse]');
      await reuse.locator('[data-home-rule-reuse-open]').click();
      await expect(reuse).toHaveAttribute('data-home-rule-reuse', 'select', { timeout: 20_000 });
      // The panel starts at its heading, so a screen reader hears where it is.
      await expect(reuse.locator('h3[tabindex="-1"]')).toBeFocused();
      const matches = reuse.locator('[data-home-rule-reuse-matches]');
      const roomPick = reuse.locator('[data-home-rule-reuse-room]');
      const review = reuse.locator('[data-home-rule-reuse-review]');
      await expect(review).toBeDisabled();

      // Its own room is not offered: a copy goes somewhere else.
      await expect(roomPick.locator('option[value="bedroom"]')).toHaveCount(1);
      await expect(roomPick.locator('option[value="study"]')).toHaveCount(0);

      await roomPick.selectOption('garage');
      const slot = reuse.locator(`[data-home-rule-reuse-slot="${BULB}.on"]`);
      await expect(slot).toBeVisible({ timeout: 20_000 });
      await expect(slot.locator('[data-home-rule-reuse-candidate]')).toHaveCount(0);
      await expect(matches).toHaveAttribute('data-home-rule-reuse-matches', 'none');
      await expect(review).toBeDisabled();

      await roomPick.selectOption('bedroom');
      const candidate = slot.locator(`[data-home-rule-reuse-candidate="${BEDSIDE}.on"]`);
      await expect(candidate).toBeVisible({ timeout: 20_000 });
      await expect(slot.locator('[data-home-rule-reuse-candidate]')).toHaveCount(1);
      await expect(candidate).toContainText('Bedside lamp');
      await expect(slot).toHaveAttribute('data-chosen', 'no');
      await expect(matches).toHaveAttribute('data-home-rule-reuse-matches', 'some');
      await expect(review).toBeDisabled();
      await slot.getByRole('radio', { name: /bedside lamp/i }).check();
      await expect(slot).toHaveAttribute('data-chosen', 'yes');
      await fits(page, 'the copy’s choices');
      await shot(page, 'reuse-choose');
      await review.click();
    });

    await test.step('the review names the bedroom and the bedside lamp; saved, it is read back and then undone', async () => {
      const reuse = page.locator('[data-home-rule-reuse]');
      await expect(reuse).toHaveAttribute('data-home-rule-reuse', 'review', { timeout: 20_000 });
      await expect(reuse.locator('[data-home-rule-reuse-review-room]')).toContainText('Bedroom');
      const mapped = reuse.locator(`[data-home-rule-reuse-map="${BULB}.on"]`);
      await expect(mapped).toContainText(/colour bulb/i);
      await expect(mapped).toContainText(/bedside lamp/i);
      const lines = reuse.locator('[data-home-rule-reuse-lines]');
      await expect(lines).toContainText(/bedside lamp/i);
      await expect(lines).not.toContainText(/colour bulb/i);
      await expect(reuse.locator('[data-home-rule-reuse-timer]')).toBeVisible();
      await fits(page, 'the copy’s review');
      await clearOfTabs(page, 'the copy’s review');
      // A quick move from pairing to a copy must not leave the previous “Saved” over this review.
      expect(await page.getByText(dw.add.saved, { exact: true }).count()).toBe(0);
      await shot(page, 'reuse-review');
      await reuse.locator('[data-home-rule-reuse-save]').click();

      await expect(reuse).toHaveAttribute('data-home-rule-reuse', 'saved', { timeout: 20_000 });
      // What the copy did is the first thing heard: the focus is on it.
      await expect(reuse.locator('[data-home-rule-reuse-saved]')).toBeFocused();
      await expect(reuse.locator('[data-home-rule-reuse-check="confirmed"]')).toBeVisible({
        timeout: 20_000,
      });
      await expect(reuse.locator('[data-home-rule-reuse-differs]')).toHaveCount(0);
      await shot(page, 'reuse-saved');
      await reuse.locator('[data-home-rule-reuse-undo]').click();
      await expect(reuse.locator('[data-home-rule-reuse-undone]')).toBeVisible({ timeout: 20_000 });
      await expect(reuse.locator('[data-home-rule-reuse-undone]')).toBeFocused();
      // Escape closes the panel and puts the focus back on the button that opened it.
      await page.keyboard.press('Escape');
      await expect(reuse.locator('[data-home-rule-reuse-open]')).toBeFocused();
      // The routine itself is untouched and still on.
      await expect(page.locator(`[data-home-rule-switch="${rule}"]`)).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('Automations lists the routine alone again, on', async () => {
      await page.locator(`a[href="${base}/automations"]`).first().click();
      await expect(page.locator(`[data-home-rule="${rule}"]`)).toHaveAttribute('data-home-rule-on', 'true', {
        timeout: 20_000,
      });
      await expect(page.locator('[data-home-rule]')).toHaveCount(1);
      await fits(page, 'Automations');
    });

    await test.step('the keyboard reaches Flows and Scripts from the top of Automations', async () => {
      const jump = page.locator('[data-home-flows-jump]');
      await expect(jump).toBeVisible();
      await jump.press('Enter');
      const place = page.locator('#home-flows-place');
      await expect(place).toBeFocused();
      await expect(place).toBeInViewport();
      await fits(page, 'Flows and Scripts');
      await shot(page, 'flows-jump');
    });
  });
}
