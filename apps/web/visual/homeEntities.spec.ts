/**
 * Entity coverage (Home API 2.27) and phone battery sharing in fixture mode, light and dark, English and Dutch, at
 * 1440×900 and at a phone's width: the Entries tab of What still needs Home Assistant, Home Assistant's entries by
 * what each needs, the summary with its exact percentage and the list before, the tracks, what Home can't support kept
 * apart by kind, the work left, every entry opened with its checks, a changed entry taken into the next fixed list with
 * one confirmation, and the battery card in Settings that starts nothing from a browser. The design references have no
 * screen of their own for these, so their cards are measured against the screen they sit in, What still needs Home
 * Assistant (docs/design-handoff/home-migrate); on a phone the parts sit side by side and the page's tabs two by two,
 * every one in view. The parts, the rows, the owner's choices and the page's tabs also work from the keyboard alone.
 * Each screen is also written to `tmp/visual/home-entities/` to look at.
 *
 * It needs the fixture world's Home box to answer `migration.entities` and `app.sensors` for the shared Home box's
 * owner, from the eight-entry demo inventory (`ENTITY_REFS` and `APP_SENSOR_REFS` in `@whombat/home-api`).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { homeAppSensorsWords, homeEntitiesWords, homeLedgerWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MIGRATE = `/homebox/${BOX}/migrate`;
const SETTINGS = `/homebox/${BOX}/settings`;
const SHOTS = resolve(OUT, 'home-entities');
const PAGE = '[data-home-migrate-step="status"]';
const COVERAGE = '[data-home-entities="coverage"]';
const SUMMARY = '[data-home-entities-summary]';
const PHONE = 390;

/** The example home's entries the steps below open and choose. */
const REF = {
  hallTemperature: 'Hall temperature',
  bedroomLamp: 'Bedroom lamp',
  porchMotion: 'Porch motion',
} as const;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const localeOf = (lang: Lang) => (lang === 'nl' ? 'nl-NL' : 'en');
const wordsOf = (lang: Lang) => homeEntitiesWords(localeOf(lang));
type Words = ReturnType<typeof wordsOf>;
/** The demo's second fixed list: 1 of 8 on Home alone. */
const percentOf = (lang: Lang) => (lang === 'nl' ? '12,50 %' : '12.50 %');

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

async function asOwner(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'done');
    localStorage.setItem('whombat:fixture-home-dashboards', 'none');
  });
}

/** The fixture app as the shared Home box's owner, the home taken over, with the entries' tab open. */
async function openEntities(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await asOwner(page);
  await openApp(page, { path: `${MIGRATE}?status=true&entities=true&lang=${lang}`, theme, width });
  await page.locator(`${COVERAGE} [data-home-entities-bucket]`).first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string, at?: string | Locator) {
  if (at) {
    await (typeof at === 'string' ? page.locator(at) : at)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 100);
  }
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing on the page is wider than the window. */
async function fitsWidth(page: Page, where: string, root = PAGE) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, root);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A part of the coverage by its name; its count follows the name. */
const tabOf = (page: Page, name: string) =>
  page.locator(COVERAGE).getByRole('tab', { name: new RegExp(`^${escaped(name)}`) });
// A new demo box creates fresh opaque references. Find the named entries inside this box.
const rowOf = (page: Page, name: string) =>
  page.locator(`${COVERAGE} [data-home-entities-row]`).filter({ hasText: name });
const porchChoice = (page: Page) =>
  page.locator('[data-home-entities-change]').filter({ hasText: REF.porchMotion }).getByRole('checkbox');
const headOf = (row: Locator) => row.locator(':scope > button[aria-expanded]');

async function part(page: Page, name: string, panel: string) {
  await tabOf(page, name).click();
  await expect(tabOf(page, name)).toHaveAttribute('aria-selected', 'true');
  await page.locator(panel).waitFor();
  await settle(page, 100);
}

/** A row opened, with its checks read from the Home box. */
async function open(row: Locator) {
  const head = headOf(row);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(row.locator('[data-home-entities-detail]')).toBeVisible();
}

/** The score as worked out from its counts, never claimed: an exact percentage, and nothing Home Assistant switches. */
async function scoreHolds(page: Page, lang: Lang, w: Words) {
  const percent = page.locator(`${SUMMARY} [data-home-entities-percent=""]`);
  await expect(percent).toContainText(percentOf(lang));
  await expect(page.locator(`${SUMMARY} [data-home-entities-score]`)).toHaveAttribute(
    'data-home-entities-score',
    '1',
  );
  await expect(page.locator('[data-home-entities-earlier]')).toBeVisible();
  for (const kind of ['hardware', 'account', 'field_type'])
    await expect(page.locator(`[data-home-entities-unsupported-kind="${kind}"]`)).toBeVisible();
  await expect(page.locator(SUMMARY)).not.toContainText(w.score.met);
}

/** A tab of What still needs Home Assistant itself, apart from the coverage's own parts. */
const pageTab = (page: Page, lang: Lang, name: string) =>
  page
    .getByRole('tablist', { name: homeLedgerWords(localeOf(lang)).views.label })
    .getByRole('tab', { name, exact: true });

/** To what still needs Home Assistant, to the automations and to the entries again, each by its tab. */
async function switchAround(page: Page, lang: Lang, w: Words) {
  const lw = homeLedgerWords(localeOf(lang));
  const things = pageTab(page, lang, lw.views.things);
  const automations = pageTab(page, lang, lw.views.automations);
  const entries = pageTab(page, lang, w.view);
  await expect(entries).toHaveAttribute('aria-selected', 'true');
  await things.click();
  await expect(page.locator('[data-home-migrate-still]')).toBeVisible();
  await expect(things).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(COVERAGE)).toHaveCount(0);
  await expect(page).not.toHaveURL(/entities=true/);
  await automations.click();
  await expect(page.locator('[data-home-ledger="ledger"]')).toBeVisible();
  await expect(page).toHaveURL(/ledger=true/);
  await entries.click();
  await expect(page.locator(COVERAGE)).toBeVisible();
  await expect(entries).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/entities=true/);
  await expect(page).not.toHaveURL(/ledger=true/);
}

test.skip(!existsSync(MIGRATE_MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`Home Assistant's entries by what each needs (${theme}, ${lang})`, async ({ page, context }) => {
      const w = wordsOf(lang);
      const rooms = await context.newPage();
      await openMock(rooms, 'status', theme);
      await openEntities(page, theme, lang);
      await expect(page.locator('[data-home-migrate-part="entries"]')).toBeVisible();
      await expect(pageTab(page, lang, w.view)).toHaveAttribute('aria-selected', 'true');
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
      await scoreHolds(page, lang, w);
      await expect(page.locator(COVERAGE).getByRole('tab')).toHaveCount(3);
      await shot(page, `entities-${theme}-${lang}`);
      await shot(page, `entities-tracks-${theme}-${lang}`, '[data-home-entities-tracks]');
      await shot(page, `entities-unsupported-${theme}-${lang}`, '[data-home-entities-unsupported]');
      await shot(page, `entities-queue-${theme}-${lang}`, '[data-home-entities-queue]');

      // Every entry, the owner's: a lamp Home Assistant still switches never counts; a row's checks read when opened.
      await part(page, w.sections.entries, '[data-home-entities-entries]');
      const lamp = rowOf(page, REF.bedroomLamp);
      await expect(lamp).toHaveAttribute('data-home-entities-row-counts', 'no');
      await expect(lamp).not.toHaveAttribute('data-home-entities-row-stage', 'independent');
      await open(rowOf(page, REF.porchMotion));
      await expect(
        rowOf(page, REF.porchMotion).locator('[data-home-entities-requirement]').first(),
      ).toBeVisible();
      await shot(page, `entities-row-${theme}-${lang}`, rowOf(page, REF.porchMotion));

      // The porch's change, taken into the next fixed list: previewed, confirmed once, a new revision.
      await part(page, w.sections.changes, '[data-home-entities-changes]');
      const revision = await page.locator(COVERAGE).getAttribute('data-home-entities-revision');
      const pick = porchChoice(page);
      await pick.check();
      await shot(page, `entities-changes-${theme}-${lang}`, '[data-home-entities-changes]');
      await page.locator('[data-home-entities-accept]').click();
      const preview = page.locator('[data-home-entities-preview]');
      await expect(preview).toBeVisible();
      await expect(preview).toContainText(w.baseline.restart(8, { count: '8' }));
      await shot(page, `entities-preview-${theme}-${lang}`, '[data-home-entities-preview]');
      await preview.getByRole('button', { name: w.baseline.confirm }).click();
      await expect(page.locator('[data-home-entities-saved="saved"]')).toBeVisible();
      await expect(page.locator(COVERAGE)).not.toHaveAttribute('data-home-entities-revision', revision ?? '');
      await expect(page.locator(`${SUMMARY} [data-home-entities-score]`)).toHaveAttribute(
        'data-home-entities-score',
        '0',
      );
      await shot(page, `entities-saved-${theme}-${lang}`, '[data-home-entities-saved]');

      await switchAround(page, lang, w);
    });

    test(`entities at a phone's width (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      await openEntities(page, theme, lang, PHONE);
      await expect(page.locator(COVERAGE).getByRole('tab')).toHaveCount(3);
      // The coverage's parts and the page's own tabs alike.
      const lw = homeLedgerWords(localeOf(lang));
      const tabs = [w.sections.queue, w.sections.entries, w.sections.changes].map((name) => ({
        name,
        t: tabOf(page, name),
      }));
      for (const name of [lw.views.things, lw.views.automations, w.view])
        tabs.push({ name, t: pageTab(page, lang, name) });
      for (const { name, t } of tabs) {
        await expect(t).toBeVisible();
        const box = await t.boundingBox();
        expect(box, name).not.toBeNull();
        if (!box) continue;
        expect(box.x, `${name} starts in the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${name} ends in the window`).toBeLessThanOrEqual(PHONE);
        expect(box.height, `${name} is a 44px target`).toBeGreaterThanOrEqual(44);
      }
      await scoreHolds(page, lang, w);
      await fitsWidth(page, 'the summary');
      await shot(page, `entities-phone-${theme}-${lang}`);
      await shot(page, `entities-phone-unsupported-${theme}-${lang}`, '[data-home-entities-unsupported]');
      await part(page, w.sections.entries, '[data-home-entities-entries]');
      await open(rowOf(page, REF.porchMotion));
      await open(rowOf(page, REF.hallTemperature));
      await fitsWidth(page, 'two rows opened');
      await shot(page, `entities-phone-row-${theme}-${lang}`, rowOf(page, REF.porchMotion));
      await part(page, w.sections.changes, '[data-home-entities-changes]');
      await fitsWidth(page, 'changes');
      await shot(page, `entities-phone-changes-${theme}-${lang}`, '[data-home-entities-changes]');
      await switchAround(page, lang, w);
      await fitsWidth(page, 'back at the entries');
    });

    test(`phone battery sharing in Settings (${theme}, ${lang})`, async ({ page }) => {
      const sw = homeAppSensorsWords(localeOf(lang));
      for (const width of [1440, PHONE]) {
        await asOwner(page);
        await openApp(page, { path: `${SETTINGS}?section=android&lang=${lang}`, theme, width });
        const card = page.locator('[data-household-card="app-sensors"]');
        await card.waitFor();
        await settle(page);
        // A browser never starts sharing: it says where to, and only stops.
        await expect(card.locator('[data-household-notice="app-sensors-phone-only"]')).toContainText(
          sw.notPhone,
        );
        await expect(card.getByRole('button', { name: sw.bind })).toHaveCount(0);
        await fitsWidth(page, `battery card at ${width}`, '[data-household-card="app-sensors"]');
        await shot(page, `battery-${width}-${theme}-${lang}`, '[data-household-card="app-sensors"]');
      }
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

for (const view of KEYBOARD) {
  test(`entities from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({ page }) => {
    const w = wordsOf(view.lang);
    await openEntities(page, view.theme, view.lang, view.width);
    const tab = (name: string) => tabOf(page, name);
    // Read again, then the stages, then the parts: the arrows, Home and End move between parts.
    await tab(w.sections.queue).focus();
    const ring = await tab(w.sections.queue).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('ArrowRight');
    await expect(tab(w.sections.entries)).toBeFocused();
    await expect(tab(w.sections.entries)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-home-entities-entries]')).toBeVisible();
    await page.keyboard.press('End');
    await expect(tab(w.sections.changes)).toBeFocused();
    await expect(page.locator('[data-home-entities-changes]')).toBeVisible();
    await page.keyboard.press('Home');
    await expect(tab(w.sections.queue)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(tab(w.sections.changes)).toBeFocused();
    await shot(page, `entities-keys-tabs-${view.width}-${view.theme}-${view.lang}`);

    // A stage of the summary opens the entries at that stage.
    const bound = page.locator('button[data-home-entities-stage="bound"]');
    await bound.focus();
    await page.keyboard.press('Enter');
    await expect(bound).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-home-entities-entries]')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(bound).toHaveAttribute('aria-pressed', 'false');

    // Enter opens a row and reads its checks; Space closes it.
    const head = headOf(rowOf(page, REF.porchMotion));
    await head.focus();
    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(rowOf(page, REF.porchMotion).locator('[data-home-entities-detail]')).toBeVisible();
    await page.keyboard.press('Space');
    await expect(head).toHaveAttribute('aria-expanded', 'false');

    // The owner picks the porch with Space, previews with Enter and confirms with Enter.
    await tab(w.sections.entries).focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(w.sections.changes)).toBeFocused();
    const pick = porchChoice(page);
    await pick.focus();
    await page.keyboard.press('Space');
    await expect(pick).toBeChecked();
    await page.locator('[data-home-entities-accept]').focus();
    await page.keyboard.press('Enter');
    const confirm = page.locator('[data-home-entities-confirm]');
    await expect(confirm).toBeEnabled();
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-home-entities-saved="saved"]')).toBeVisible();
    await shot(
      page,
      `entities-keys-saved-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-entities-saved]',
    );

    // The arrows move the page's tabs to the automations and back.
    const lw = homeLedgerWords(localeOf(view.lang));
    const entries = pageTab(page, view.lang, w.view);
    const automations = pageTab(page, view.lang, lw.views.automations);
    await entries.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(automations).toBeFocused();
    await expect(automations).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(COVERAGE)).toBeVisible();
    await expect(entries).toBeFocused();
    await expect(entries).toHaveAttribute('aria-selected', 'true');
  });
}
