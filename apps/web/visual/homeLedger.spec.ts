/**
 * The move's ledger (Home API 2.24) in fixture mode, light and dark, at 1440×900 and at a phone's width: where each
 * thing stands switched to Home Assistant's automations one by one, the summary with its score and stages, a row opened
 * with its reasons, what it does and its next steps, the essential tasks with the owner's choices and Add, the changed
 * automations and the groups. The design references have no screen of their own for it, so its cards are measured
 * against the closest screen there, Rooms and devices (docs/design-handoff/home-migrate), as where each thing stands is.
 * Each screen is also written to `tmp/visual/home-ledger/` to look at.
 *
 * It needs the fixture world's Home box to answer `migration.ledger` for the shared Home box's owner.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MIGRATE = `/homebox/${BOX}/migrate`;
const SHOTS = resolve(OUT, 'home-ledger');
const LEDGER = '[data-home-ledger="ledger"]';
const SUMMARY = '[data-home-ledger-summary]';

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

/** The fixture app as the shared Home box's owner, with the move at Choose. */
async function openLedger(page: Page, theme: Theme, width = 1440) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-migration', 'choose');
    localStorage.setItem('whombat:fixture-home-dashboards', 'none');
  });
  await openApp(page, { path: `${MIGRATE}?status=true&ledger=true`, theme, width });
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

/** Nothing on the page is wider than the window. */
async function fitsWidth(page: Page) {
  const spill = await page.evaluate(() => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll('[data-home-ledger] *')]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  });
  expect(spill, 'parts wider than the window').toEqual([]);
}

test.skip(!existsSync(MIGRATE_MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  test(`Home Assistant's automations one by one (${theme})`, async ({ page, context }) => {
    const rooms = await context.newPage();
    await openMock(rooms, 'rooms', theme);
    await openLedger(page, theme);
    await expect(page.locator('[data-home-move-in-view="automations"]')).toBeVisible();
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
    await shot(page, `ledger-${theme}`);
    await page.locator('[data-home-ledger-row] button[aria-expanded]').first().click();
    await shot(page, `ledger-row-${theme}`, '[data-home-ledger-row] [aria-expanded="true"]');
    // Something done through Home Assistant never shows as on Home alone.
    for (const via of await page.locator('[data-home-ledger-via="compatibility"]').all())
      expect(
        await via.evaluate((el) =>
          el.closest('[data-home-ledger-row]')?.getAttribute('data-home-ledger-row-stage'),
        ),
      ).not.toBe('independent');
    await page.getByRole('tab', { name: /Essential tasks/ }).click();
    await page.locator('[data-home-ledger-task]').first().waitFor();
    await shot(page, `ledger-tasks-${theme}`, '[data-home-ledger-tasks]');
    await page.locator('[data-home-ledger-add-open]').click();
    await page.locator('[data-home-ledger-add]').waitFor();
    await shot(page, `ledger-add-${theme}`, '[data-home-ledger-add]');
    await page.getByRole('tab', { name: /Changes/ }).click();
    await settle(page, 100);
    await shot(page, `ledger-changes-${theme}`, '[data-home-ledger-changes]');
    await page.getByRole('tab', { name: /Groups/ }).click();
    await settle(page, 100);
    await shot(page, `ledger-groups-${theme}`, '[data-home-ledger-groups]');
    // Back to the things of the house, as the switch says.
    await page.getByRole('radio', { name: /Things/ }).check();
    await expect(page.locator('[data-home-move-in="status"]')).toBeVisible();
  });

  test(`the ledger at a phone's width (${theme})`, async ({ page }) => {
    await openLedger(page, theme, 390);
    await fitsWidth(page);
    await shot(page, `ledger-phone-${theme}`);
    await page.locator('[data-home-ledger-row] button[aria-expanded]').first().click();
    await fitsWidth(page);
    await shot(page, `ledger-phone-row-${theme}`, '[data-home-ledger-row] [aria-expanded="true"]');
  });
}
