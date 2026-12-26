/**
 * The move's ledger (Home API 2.24) in fixture mode, light and dark, English and Dutch, at 1440×900 and at a phone's
 * width: the Automations tab of What still needs Home Assistant, the home taken over, Home Assistant's automations one
 * by one: the summary with its score and stages, every row opened with its reasons, what it does, its proposed values
 * and its next steps, the essential tasks with the owner's choice saved and a task added, a changed automation
 * accepted, and the groups. The design references have no screen of their own for it, so its cards are measured
 * against the screen it sits in, What still needs Home Assistant (docs/design-handoff/home-migrate); on a phone its
 * parts and the page's tabs sit two by two like the references' phone tabs, every one in view. The parts, the rows,
 * the owner's choices and the tabs back to what still needs Home Assistant also work from the keyboard alone. Each
 * screen is also written to `tmp/visual/home-ledger/` to look at.
 *
 * It needs the fixture world's Home box to answer `migration.ledger` for the shared Home box's owner, from the
 * contract's example home (`LEDGER_REFS` in `@whombat/home-api`).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { homeLedgerWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MIGRATE = `/homebox/${BOX}/migrate`;
const SHOTS = resolve(OUT, 'home-ledger');
const PAGE = '[data-home-migrate-step="status"]';
const LEDGER = '[data-home-ledger="ledger"]';
const SUMMARY = '[data-home-ledger-summary]';
const PHONE = 390;

/** The example home's automations and tasks the steps below choose. */
const REF = {
  hallLights: 'lo_halllightsunseta',
  wakeUp: 'lo_bedroomwakeupaaa',
  bathroomFan: 'lo_bathroomfanaaaaa',
  kitchenDashboard: 'lt_kitchendashboard',
} as const;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const wordsOf = (lang: Lang) => homeLedgerWords(lang === 'nl' ? 'nl-NL' : 'en');
type Words = ReturnType<typeof wordsOf>;

type Prop =
  | 'width'
  | 'height'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'letter-spacing'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'column-gap';

type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];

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
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

async function compare(mock: Page, app: Page, probes: readonly Probe[]) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      const w = want[p];
      const g = got[p];
      if (typeof w === 'number' && typeof g === 'number')
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the reference's ${w}`).toBeLessThanOrEqual(0.5);
      else expect.soft(g, `${label}: ${p}`).toBe(w);
    }
  }
}

async function openMock(page: Page, screen: string, theme: Theme) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MIGRATE_MOCK).href}?screen=${screen}&theme=${theme}&shot=1`);
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture app as the shared Home box's owner, the home taken over, with the automations' tab open. */
async function openLedger(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'done');
    localStorage.setItem('whombat:fixture-home-dashboards', 'none');
  });
  await openApp(page, { path: `${MIGRATE}?status=true&ledger=true&lang=${lang}`, theme, width });
  await page.locator(`${LEDGER} [data-home-ledger-row]`).first().waitFor();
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

/** Nothing on the page, its tabs and the ledger included, is wider than the window. */
async function fitsWidth(page: Page, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, PAGE);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A part of the ledger by its name; its count follows the name. */
const tabOf = (page: Page, name: string) =>
  page.locator(LEDGER).getByRole('tab', { name: new RegExp(`^${escaped(name)}`) });
const rowOf = (page: Page, ref: string) => page.locator(`${LEDGER} [data-home-ledger-row="${ref}"]`);
const headOf = (row: Locator) => row.locator(':scope > button[aria-expanded]');

/** Picks a part of the ledger and waits for its panel. */
async function part(page: Page, name: string, panel: string) {
  await tabOf(page, name).click();
  await expect(tabOf(page, name)).toHaveAttribute('aria-selected', 'true');
  await page.locator(panel).waitFor();
  await settle(page, 100);
}

/** A row opened, with its details read from the Home box. */
async function open(row: Locator) {
  const head = headOf(row);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(row.locator('[data-home-ledger-detail]')).toBeVisible();
}

/**
 * Every row opened: each has its details, and something done through Home Assistant for now never shows as on Home
 * alone, neither by its stage nor by its chip.
 */
async function compatibilityNeverIndependent(page: Page, w: Words) {
  const rows = page.locator(`${LEDGER} [data-home-ledger-row]`);
  const n = await rows.count();
  expect(n, 'rows in the ledger').toBeGreaterThan(1);
  for (let i = 0; i < n; i++) await open(rows.nth(i));
  const vias = await page.locator(`${LEDGER} [data-home-ledger-via]`).evaluateAll((els) =>
    els.map((el) => {
      const row = el.closest('[data-home-ledger-row]');
      return {
        via: el.getAttribute('data-home-ledger-via'),
        row: row?.getAttribute('data-home-ledger-row'),
        stage: row?.getAttribute('data-home-ledger-row-stage'),
        chip: row?.querySelector(':scope > button[aria-expanded]')?.textContent ?? '',
      };
    }),
  );
  const compatibility = vias.filter((v) => v.via === 'compatibility');
  expect(compatibility.map((v) => v.row)).toContain(REF.wakeUp);
  for (const v of compatibility) {
    expect(v.stage, `${v.row} goes through Home Assistant`).not.toBe('independent');
    expect(v.chip, `${v.row}'s chip`).not.toContain(w.stages.independent);
  }
  await expect(
    rowOf(page, REF.wakeUp).locator('[data-home-ledger-via="compatibility"]').first(),
  ).toContainText(w.via.compatibility);
}

/** A tab of What still needs Home Assistant itself, apart from the ledger's parts (whose first is also Automations). */
const pageTab = (page: Page, w: Words, name: string) =>
  page.getByRole('tablist', { name: w.views.label }).getByRole('tab', { name, exact: true });

/** Back to what still needs Home Assistant and to the automations again, each by its tab, as a pointer would. */
async function switchBothWays(page: Page, w: Words) {
  const things = pageTab(page, w, w.views.things);
  const automations = pageTab(page, w, w.views.automations);
  await expect(automations).toHaveAttribute('aria-selected', 'true');
  await things.click();
  await expect(page.locator('[data-home-migrate-part="things"]')).toBeVisible();
  await expect(page.locator('[data-home-migrate-still]')).toBeVisible();
  await expect(things).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(LEDGER)).toHaveCount(0);
  await expect(page).not.toHaveURL(/ledger=true/);
  await automations.click();
  await expect(page.locator(LEDGER)).toBeVisible();
  await expect(automations).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/ledger=true/);
}

test.skip(!existsSync(MIGRATE_MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`Home Assistant's automations one by one (${theme}, ${lang})`, async ({ page, context }) => {
      const w = wordsOf(lang);
      const rooms = await context.newPage();
      await openMock(rooms, 'status', theme);
      await openLedger(page, theme, lang);
      await expect(page.locator('[data-home-migrate-part="automations"]')).toBeVisible();
      await expect(pageTab(page, w, w.views.automations)).toHaveAttribute('aria-selected', 'true');
      await compare(rooms, page, [
        ['card', 'section.card', SUMMARY, SURFACE],
        ['card head', '.card .ch', `${SUMMARY} > div:first-child`, [...PAD, 'column-gap']],
        [
          'its glyph',
          '.card .ch .ic:not(.warn)',
          `${SUMMARY} > div:first-child > span:first-child`,
          [...BOX_SIZE, ...SURFACE, 'color'],
        ],
        ['its title', '.card .ch h3', `${SUMMARY} h3`, [...TYPE, 'letter-spacing']],
      ]);
      await expect(page.locator(LEDGER).getByRole('tab')).toHaveCount(4);
      await shot(page, `ledger-${theme}-${lang}`);

      // A row through Home Assistant for now, opened: its proposed values read from the Home box.
      const wake = rowOf(page, REF.wakeUp);
      await open(wake);
      await expect(wake.locator('[data-home-ledger-binding]').first()).toBeVisible();
      await shot(page, `ledger-row-${theme}-${lang}`, `[data-home-ledger-row="${REF.wakeUp}"]`);
      await compatibilityNeverIndependent(page, w);
      await expect(rowOf(page, REF.bathroomFan).locator('[data-home-ledger-detail]')).toContainText(
        'Shower fan run-on',
      );

      // The owner makes the dashboard essential: one save, a new version of the list.
      await part(page, w.sections.tasks, '[data-home-ledger-tasks]');
      await page.locator('[data-home-ledger-task]').first().waitFor();
      await shot(page, `ledger-tasks-${theme}-${lang}`, '[data-home-ledger-tasks]');
      const revision = await page.locator(LEDGER).getAttribute('data-home-ledger-revision');
      const kitchen = page.locator(`[data-home-ledger-essential="${REF.kitchenDashboard}"]`);
      await expect(kitchen).not.toBeChecked();
      await kitchen.check();
      await page.locator('[data-home-ledger-save]').click();
      await expect(page.locator('[data-home-ledger-saved="saved"]')).toHaveText(w.saved);
      await expect(page.locator(LEDGER)).not.toHaveAttribute('data-home-ledger-revision', revision ?? '');
      await expect(kitchen).toBeChecked();
      await expect(page.locator('[data-home-ledger-save]')).toHaveCount(0);
      await shot(page, `ledger-tasks-saved-${theme}-${lang}`, '[data-home-ledger-saved]');

      // And adds one Bring in couldn't find.
      await page.locator('[data-home-ledger-add-open]').click();
      const form = page.locator('[data-home-ledger-add]');
      await form.waitFor();
      await shot(page, `ledger-add-${theme}-${lang}`, '[data-home-ledger-add]');
      const named = lang === 'nl' ? 'Schakelaar op de overloop' : 'Landing wall switch';
      await form.locator('[data-home-ledger-add-name]').fill(named);
      await form.locator(`[data-home-ledger-add-original="${REF.hallLights}"]`).check();
      await form.locator('[data-home-ledger-add-submit]').click();
      await expect(page.locator('[data-home-ledger-saved="saved"]')).toHaveText(w.tasks.add.added);
      await expect(form).toHaveCount(0);
      await expect(page.locator('[data-home-ledger-task]').filter({ hasText: named })).toBeVisible();

      // A changed automation, accepted: it leaves the list of changes.
      await part(page, w.sections.changes, '[data-home-ledger-changes]');
      const fan = page.locator(`[data-home-ledger-accept="${REF.bathroomFan}"]`);
      await fan.check();
      await shot(page, `ledger-changes-${theme}-${lang}`, '[data-home-ledger-changes]');
      await page.locator('[data-home-ledger-accept-submit]').click();
      await expect(page.locator('[data-home-ledger-saved="saved"]')).toHaveText(w.changes.accepted);
      await expect(page.locator('[data-home-ledger-change]')).toHaveCount(0);
      await expect(page.locator('[data-home-ledger-empty]')).toBeVisible();

      await part(page, w.sections.groups, '[data-home-ledger-groups]');
      await shot(page, `ledger-groups-${theme}-${lang}`, '[data-home-ledger-groups]');

      await switchBothWays(page, w);
    });

    test(`the ledger at a phone's width (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      await openLedger(page, theme, lang, PHONE);
      // Every part and every tab of the page is there, in view and big enough to tap: none hidden, none scrolled away.
      await expect(page.locator(LEDGER).getByRole('tab')).toHaveCount(4);
      const tabs = [w.sections.originals, w.sections.tasks, w.sections.changes, w.sections.groups].map(
        (name) => ({
          name,
          t: tabOf(page, name),
        }),
      );
      for (const name of [w.views.things, w.views.automations])
        tabs.push({ name, t: pageTab(page, w, name) });
      for (const { name, t } of tabs) {
        await expect(t).toBeVisible();
        const box = await t.boundingBox();
        expect(box, name).not.toBeNull();
        if (!box) continue;
        expect(box.x, `${name} starts in the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${name} ends in the window`).toBeLessThanOrEqual(PHONE);
        expect(box.height, `${name} is a 44px target`).toBeGreaterThanOrEqual(44);
      }
      await fitsWidth(page, 'the automations');
      await shot(page, `ledger-phone-${theme}-${lang}`);
      await open(rowOf(page, REF.wakeUp));
      await open(rowOf(page, REF.bathroomFan));
      await fitsWidth(page, 'two rows opened');
      await shot(page, `ledger-phone-row-${theme}-${lang}`, `[data-home-ledger-row="${REF.wakeUp}"]`);
      await part(page, w.sections.tasks, '[data-home-ledger-tasks]');
      await page.locator('[data-home-ledger-task]').first().waitFor();
      await fitsWidth(page, 'essential tasks');
      await shot(page, `ledger-phone-tasks-${theme}-${lang}`, '[data-home-ledger-tasks]');
      await page.locator('[data-home-ledger-add-open]').click();
      await page.locator('[data-home-ledger-add]').waitFor();
      await fitsWidth(page, 'adding a task');
      await shot(page, `ledger-phone-add-${theme}-${lang}`, '[data-home-ledger-add]');
      await part(page, w.sections.changes, '[data-home-ledger-changes]');
      await fitsWidth(page, 'changes');
      await shot(page, `ledger-phone-changes-${theme}-${lang}`, '[data-home-ledger-changes]');
      await part(page, w.sections.groups, '[data-home-ledger-groups]');
      await fitsWidth(page, 'groups');
      await shot(page, `ledger-phone-groups-${theme}-${lang}`, '[data-home-ledger-groups]');
      await switchBothWays(page, w);
      await fitsWidth(page, 'back at the automations');
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

for (const view of KEYBOARD) {
  test(`from devices to the most affected automations (${view.width}, ${view.theme}, ${view.lang})`, async ({
    page,
  }) => {
    const w = wordsOf(view.lang);
    await openLedger(page, view.theme, view.lang, view.width);
    await pageTab(page, w, w.views.things).click();
    await expect(page.locator('[data-home-migrate-reach="devices"]').first()).toBeVisible();
    await fitsWidth(page, 'devices that depend on Home Assistant');
    await shot(page, `ledger-devices-${view.width}-${view.lang}`, '[data-home-migrate-card="reach"]');
    await page.locator('[data-home-migrate-checks]').click();
    const priority = page.locator('[data-home-ledger-priority]').first();
    await expect(priority).toContainText('Front door');
    await fitsWidth(page, 'the recommended checks');
    await shot(page, `ledger-checks-${view.width}-${view.lang}`, '[data-home-ledger-priorities]');
    await priority.click();
    const rows = page.locator('[data-home-ledger-row]');
    await expect(rows).toHaveCount(2);
    await expect(rows).toContainText(['Front door', 'Porch light']);
    await fitsWidth(page, 'the affected automations');
    await page.locator('[data-home-ledger-clear]').click();
    await expect(rowOf(page, REF.hallLights)).toBeVisible();
  });

  test(`the ledger from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({
    page,
  }) => {
    const w = wordsOf(view.lang);
    await openLedger(page, view.theme, view.lang, view.width);
    const tab = (name: string) => tabOf(page, name);
    // Tab reaches the part shown, with a visible focus ring; the arrows, Home and End move between parts.
    const readAgain = page.locator('[data-home-ledger-read-again]');
    await expect(readAgain).toBeEnabled();
    await readAgain.focus();
    await page.keyboard.press('Tab');
    await expect(tab(w.sections.originals)).toBeFocused();
    const ring = await tab(w.sections.originals).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('ArrowRight');
    await expect(tab(w.sections.tasks)).toBeFocused();
    await expect(tab(w.sections.tasks)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-home-ledger-tasks]')).toBeVisible();
    await page.keyboard.press('End');
    await expect(tab(w.sections.groups)).toBeFocused();
    await expect(page.locator('[data-home-ledger-groups]')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(tab(w.sections.originals)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(w.sections.groups)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tab(w.sections.originals)).toBeFocused();
    await expect(tab(w.sections.originals)).toHaveAttribute('aria-selected', 'true');
    await shot(page, `ledger-keys-tabs-${view.width}-${view.theme}-${view.lang}`);

    // Enter opens a row and reads its details; Space closes it again.
    const head = headOf(rowOf(page, REF.wakeUp));
    await head.focus();
    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(rowOf(page, REF.wakeUp).locator('[data-home-ledger-detail]')).toBeVisible();
    await page.keyboard.press('Space');
    await expect(head).toHaveAttribute('aria-expanded', 'false');

    // The owner ticks a task with Space and saves it with Enter.
    await tab(w.sections.originals).focus();
    await page.keyboard.press('ArrowRight');
    // Tabs moves focus on the next animation frame. Wait for it before entering the panel.
    await expect(tab(w.sections.tasks)).toBeFocused();
    await expect(page.locator('[data-home-ledger-tasks]')).toBeVisible();
    const kitchen = page.locator(`[data-home-ledger-essential="${REF.kitchenDashboard}"]`);
    await expect(kitchen).not.toBeChecked();
    await kitchen.focus();
    await expect(kitchen).toBeFocused();
    await page.keyboard.press('Space');
    await expect(kitchen).toBeChecked();
    await page.locator('[data-home-ledger-save]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-home-ledger-saved="saved"]')).toHaveText(w.saved);
    await shot(
      page,
      `ledger-keys-saved-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-ledger-saved]',
    );

    // The arrows move the page's tabs to what still needs Home Assistant and back.
    const automations = pageTab(page, w, w.views.automations);
    const things = pageTab(page, w, w.views.things);
    await automations.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-home-migrate-still]')).toBeVisible();
    await expect(things).toBeFocused();
    await expect(things).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(LEDGER)).toBeVisible();
    await expect(automations).toBeFocused();
    await expect(automations).toHaveAttribute('aria-selected', 'true');
  });
}
