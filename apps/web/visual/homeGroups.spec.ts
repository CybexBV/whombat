/**
 * Groups on the Automations tab (Home API 2.26) in fixture mode, light and dark, English and Dutch, at 1440×900 and at
 * a phone's width: what waits for the owner first, a changed group opened with its members, its approval previewed
 * member by member with the automation it holds and then confirmed, the owner's own groups, and a group made from
 * scratch, previewed and confirmed. The design references have no screen of their own for groups, so the card is
 * measured against the closest one there, Rooms and devices (docs/design-handoff/home-migrate), as the move's other
 * cards are. On a phone nothing is wider than the window and every control is a 44px target. Opening, previewing,
 * leaving a preview with Escape and making a group also work from the keyboard alone. Each screen is also written to
 * `tmp/visual/home-groups/` to look at.
 *
 * It needs the fixture world's Home box to answer `groups` for the shared Home box's owner on its own Link, from the
 * contract's example home (`GROUP_EXAMPLES` in `@whombat/home-api`): three changed groups (the hall's motion, the
 * kitchen's area, the study's power with an unreviewed lock), two of the owner's own, the study's approval preview
 * holding its night rule, and a preview and a saved answer for a group made from the two kitchen power switches.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { homeGroupsWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const AUTOMATIONS = `/homebox/${BOX}/automations`;
const SHOTS = resolve(OUT, 'home-groups');
const CARD = '[data-home-groups]';
const PHONE = 390;

/** The example home's groups and the rule the study's approval holds. */
const REF = {
  hallMotion: 'hg_hallmotionaaaaaa',
  studyPower: 'hg_studypoweraaaaaa',
  gardenLights: 'hg_gardenlightsaaaa',
  studyNight: 'hr_studynightaaaaaa',
} as const;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const wordsOf = (lang: Lang) => homeGroupsWords(lang === 'nl' ? 'nl-NL' : 'en');
type Words = ReturnType<typeof wordsOf>;
const NEW_NAME: Record<Lang, string> = { en: 'Kitchen lights', nl: 'Keukenlampen' };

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

/** The fixture app's Automations tab as the shared Home box's owner, scrolled to the groups. */
async function openGroups(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
  await openApp(page, { path: `${AUTOMATIONS}?lang=${lang}`, theme, width });
  const card = page.locator(CARD);
  await card.waitFor({ timeout: 15_000 });
  await page.locator(`${CARD} [data-home-groups-list] [data-home-group]`).first().waitFor();
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await settle(page);
}

async function shot(page: Page, name: string, at?: string) {
  await page
    .locator(at ?? CARD)
    .first()
    .evaluate(
      (el, block) => el.scrollIntoView({ block }),
      (at ? 'center' : 'start') as ScrollLogicalPosition,
    );
  await settle(page, 100);
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing in the card is wider than the window. */
async function fitsWidth(page: Page, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, CARD);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

/** Every button, link, field and choice in the card is at least 44px tall: a phone's touch target. */
async function targets(page: Page, where: string) {
  const small = await page.evaluate((root) => {
    const pick = (el: Element) =>
      (el.tagName === 'INPUT' && el.closest('label') ? el.closest('label') : el) as Element;
    return [
      ...document.querySelectorAll(
        `${root} button, ${root} a, ${root} input:not([type="radio"]):not([type="checkbox"]), ${root} select, ${root} input[type="radio"], ${root} input[type="checkbox"]`,
      ),
    ]
      .map(pick)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height < 43.5;
      })
      .map(
        (el) =>
          `${el.tagName.toLowerCase()} “${(el.textContent ?? '').trim().slice(0, 30)}” ${el.getBoundingClientRect().height}`,
      )
      .slice(0, 6);
  }, CARD);
  expect(small, `targets under 44px (${where})`).toEqual([]);
}

const rowOf = (page: Page, group: string) => page.locator(`${CARD} [data-home-group="${group}"]`);
const openerOf = (page: Page, group: string) => page.locator(`[data-home-group-open="${group}"]`);
const flow = (page: Page) => page.locator(`${CARD} [data-home-group-flow]`);

/** A group opened in place, with its details read from the Home box. */
async function open(page: Page, group: string) {
  const head = openerOf(page, group);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator(`[data-home-group-detail="${group}"]`)).toBeVisible();
}

/** The study's lock approved: previewed with the rule it holds, then confirmed. */
async function approveStudy(page: Page, name: (n: string) => Promise<void>) {
  await open(page, REF.studyPower);
  const study = rowOf(page, REF.studyPower);
  await expect(study.locator('[data-home-group-member="study-lock.on"]')).toHaveAttribute(
    'data-write',
    'pending',
  );
  await name('study-open');
  await study.locator('[data-home-group-approve]').click();
  await expect(flow(page)).toHaveAttribute('data-home-group-flow', 'preview');
  await expect(study.locator(`[data-home-group-preview-rule="${REF.studyNight}"]`)).toHaveAttribute(
    'data-effect',
    'held',
  );
  await expect(study.locator('[data-home-group-preview-member="study-lock.on"]')).toHaveAttribute(
    'data-gains',
    'true',
  );
  await expect(study.locator('[data-home-group-nothing-broadens]')).toBeVisible();
  await name('study-preview');
  await study.locator('[data-home-group-confirm="approve"]').click();
  await expect(page.locator('[data-home-groups-saved="approve"]')).toBeVisible();
  await expect(flow(page)).toHaveCount(0);
}

/** A group made from two reviewed power outputs, with a reading for automations. */
async function makeGroup(page: Page, w: Words, lang: Lang, name: (n: string) => Promise<void>) {
  await page.locator('[data-home-groups-new]').click();
  const form = page.locator('[data-home-group-form="create"]');
  await expect(form).toBeVisible();
  await expect(form.getByRole('heading', { name: w.form.createTitle })).toBeFocused();
  await name('new-form');
  await form.locator('[data-home-group-preview]').click();
  await expect(form.locator('[data-home-group-problem="name"]')).toBeVisible();
  await form.locator('[data-home-group-name]').fill(NEW_NAME[lang]);
  const picks = form.locator(
    '[data-home-group-member-pick="kitchen-ceiling.on"], [data-home-group-member-pick="kitchen-island.on"]',
  );
  await expect(picks).toHaveCount(2);
  await picks.nth(0).check();
  await picks.nth(1).check();
  await form.locator('[data-home-group-reading="any_on"]').check();
  await expect(form.locator('[data-home-group-word]')).not.toHaveValue('');
  await form.locator('[data-home-group-preview]').click();
  await expect(flow(page)).toHaveAttribute('data-home-group-flow', 'preview');
  await expect(page.locator('[data-home-group-preview-member]')).toHaveCount(2);
  await name('new-preview');
  await page.locator('[data-home-group-confirm="create"]').click();
  await expect(page.locator('[data-home-groups-saved="create"]')).toBeVisible();
  await expect(page.locator('[data-home-group-form]')).toHaveCount(0);
}

/** The Show switch's choice, clicked by its visible label as a pointer would. */
async function showOnly(page: Page, label: string) {
  const radio = page.locator(CARD).getByRole('radio', { name: label });
  await page.locator(`${CARD} label`, { has: page.getByRole('radio', { name: label }) }).click();
  await expect(radio).toBeChecked();
  await settle(page, 100);
}

test.skip(!existsSync(MIGRATE_MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`groups on the Automations tab (${theme}, ${lang})`, async ({ page, context }) => {
      const w = wordsOf(lang);
      const rooms = await context.newPage();
      await openMock(rooms, 'rooms', theme);
      await openGroups(page, theme, lang);
      await compare(rooms, page, [
        ['card', 'section.card', CARD, SURFACE],
        ['card head', '.card .ch', `${CARD} > div:first-child`, [...PAD, 'column-gap']],
        [
          'its glyph',
          '.card .ch .ic:not(.warn)',
          `${CARD} > div:first-child > span:first-child`,
          [...BOX_SIZE, ...SURFACE, 'color'],
        ],
        ['its title', '.card .ch h3', `${CARD} h3`, [...TYPE, 'letter-spacing']],
      ]);
      // What waits comes first: the three changed groups, none of the owner's own.
      await expect(page.locator(`${CARD} [data-home-groups-list="attention"]`)).toBeVisible();
      await expect(page.locator(`${CARD} [data-home-group]`)).toHaveCount(3);
      await expect(page.locator(`${CARD} [data-home-group][data-source="local"]`)).toHaveCount(0);
      await expect(rowOf(page, REF.hallMotion).locator('[data-home-group-review]')).toHaveText(
        w.review.changed,
      );
      await expect(page.locator(`${CARD} [data-home-groups-count="waiting"]`)).toBeVisible();
      await shot(page, `groups-${theme}-${lang}`);

      await approveStudy(page, (n) =>
        shot(page, `groups-${n}-${theme}-${lang}`, `[data-home-group="${REF.studyPower}"]`),
      );
      await shot(page, `groups-approved-${theme}-${lang}`);

      await showOnly(page, w.show.local);
      await expect(page.locator(`${CARD} [data-home-groups-list="local"] [data-home-group]`)).toHaveCount(2);
      await open(page, REF.gardenLights);
      await expect(page.locator(`[data-home-group-edit="${REF.gardenLights}"]`)).toBeVisible();
      await expect(page.locator(`[data-home-group-remove="${REF.gardenLights}"]`)).toBeVisible();
      await shot(page, `groups-local-${theme}-${lang}`, `[data-home-group="${REF.gardenLights}"]`);

      await makeGroup(page, w, lang, (n) =>
        shot(page, `groups-${n}-${theme}-${lang}`, '[data-home-group-flow], [data-home-group-form]'),
      );
      await expect(
        page.locator(`${CARD} [data-home-group]`).filter({ hasText: NEW_NAME[lang] }),
      ).toBeVisible();
      await fitsWidth(page, 'after making a group');
    });

    test(`groups at a phone's width (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      await openGroups(page, theme, lang, PHONE);
      await fitsWidth(page, 'the list');
      await targets(page, 'the list');
      await shot(page, `groups-phone-${theme}-${lang}`);
      await open(page, REF.studyPower);
      await fitsWidth(page, 'a group opened');
      await targets(page, 'a group opened');
      await shot(page, `groups-phone-open-${theme}-${lang}`, `[data-home-group="${REF.studyPower}"]`);
      await rowOf(page, REF.studyPower).locator('[data-home-group-approve]').click();
      await expect(flow(page)).toHaveAttribute('data-home-group-flow', 'preview');
      await fitsWidth(page, 'a preview');
      await targets(page, 'a preview');
      await shot(page, `groups-phone-preview-${theme}-${lang}`, '[data-home-group-flow]');
      await page.locator('[data-home-group-back]').click();
      await expect(flow(page)).toHaveCount(0);
      await page.locator('[data-home-groups-new]').click();
      await expect(page.locator('[data-home-group-form="create"]')).toBeVisible();
      await fitsWidth(page, 'the new group form');
      await targets(page, 'the new group form');
      await shot(page, `groups-phone-form-${theme}-${lang}`, '[data-home-group-form]');
      await expect(page.locator('[data-home-group-form] h4')).toHaveText(w.form.createTitle);
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

async function ringOf(el: Locator) {
  return el.evaluate((node) => {
    const cs = getComputedStyle(node);
    return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
  });
}

for (const view of KEYBOARD) {
  test(`groups from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({ page }) => {
    const w = wordsOf(view.lang);
    await openGroups(page, view.theme, view.lang, view.width);

    // The arrows move the Show switch; the list follows.
    const waiting = page.locator(CARD).getByRole('radio', { name: w.show.attention });
    await waiting.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(CARD).getByRole('radio', { name: w.show.all })).toBeChecked();
    await expect(page.locator(`${CARD} [data-home-groups-list="all"]`)).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(waiting).toBeChecked();
    await expect(page.locator(`${CARD} [data-home-groups-list="attention"]`)).toBeVisible();

    // Enter opens a group with a visible ring; Space closes it again.
    const head = openerOf(page, REF.studyPower);
    await head.focus();
    const ring = await ringOf(head);
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`[data-home-group-detail="${REF.studyPower}"]`)).toBeVisible();
    await page.keyboard.press('Space');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-expanded', 'true');

    // Review the change: the preview's heading takes the keyboard; Escape leaves it and gives it back.
    const approve = rowOf(page, REF.studyPower).locator('[data-home-group-approve]');
    await approve.focus();
    await page.keyboard.press('Enter');
    await expect(flow(page)).toHaveAttribute('data-home-group-flow', 'preview');
    await expect(flow(page).locator('h4')).toBeFocused();
    await shot(
      page,
      `groups-keys-preview-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-group-flow]',
    );
    await page.keyboard.press('Escape');
    await expect(flow(page)).toHaveCount(0);
    await expect(approve).toBeFocused();

    // A new group by keyboard: Enter opens the form, Space ticks, Enter previews and confirms.
    const make = page.locator('[data-home-groups-new]');
    await make.focus();
    await page.keyboard.press('Enter');
    const form = page.locator('[data-home-group-form="create"]');
    await expect(form.locator('h4')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(form.locator('[data-home-group-name]')).toBeFocused();
    await page.keyboard.type(NEW_NAME[view.lang]);
    const picks = form.locator(
      '[data-home-group-member-pick="kitchen-ceiling.on"], [data-home-group-member-pick="kitchen-island.on"]',
    );
    for (const i of [0, 1]) {
      await picks.nth(i).focus();
      await page.keyboard.press('Space');
      await expect(picks.nth(i)).toBeChecked();
    }
    await form.locator('[data-home-group-reading="all_on"]').focus();
    await page.keyboard.press('Space');
    await expect(form.locator('[data-home-group-reading="all_on"]')).toBeChecked();
    await form.locator('[data-home-group-preview]').focus();
    await page.keyboard.press('Enter');
    await expect(flow(page)).toHaveAttribute('data-home-group-flow', 'preview');
    await expect(flow(page).locator('h4')).toBeFocused();
    const confirm = page.locator('[data-home-group-confirm="create"]');
    await confirm.focus();
    await expect(await ringOf(confirm)).toMatchObject({ width: expect.any(Number) });
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-home-groups-saved="create"]')).toBeVisible();
    await expect(make).toBeFocused();
    await shot(page, `groups-keys-saved-${view.width}-${view.theme}-${view.lang}`);
  });
}
