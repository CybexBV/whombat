/**
 * The familiar move-in (Home API 2.22) in fixture mode, light and dark, 1440×900: each person's start screen after
 * Bring in, the familiar start once copied, where each thing stands with the owner's compatibility question, Bring in's
 * sources, a dashboard light Home reaches only through Home Assistant, and Shadow as only a pause (no score, nothing to
 * wait for) with Choose, Home's card and Settings' row saying so. The design references have no screen of their own for
 * these, so each screen's parts that share the references' language are measured against the closest screen there:
 * the wizard's head, cards and foot against Bring in and Rooms and devices, Shadow's head and its Nothing was sent
 * against Shadow on day 7 (docs/design-handoff/home-migrate), the done banner and what a copy left out against Brought
 * in and its Not copied list, and a light card against Lights (docs/design-handoff/home-dashboards). Each screen is
 * also written to `tmp/visual/home-move-in/` to look at.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const DASHBOARDS_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-dashboards/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MIGRATE = `/homebox/${BOX}/migrate`;
/** The owner's own dashboard in the fixture world: its Evening page has the bedroom lamp, which only Home Assistant reaches. */
const EVENING = `/homebox/${BOX}/dashboards/hb_myeveningaaaaaaa`;
const SHOTS = resolve(OUT, 'home-move-in');

type Prop =
  | 'width'
  | 'height'
  | 'left'
  | 'top'
  | 'text'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'line-height'
  | 'letter-spacing'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'padding-right'
  | 'padding-bottom'
  | 'column-gap';

/** One part: where it is in the reference and in the app, and what of it must match. */
type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];
const PRIMARY: readonly Prop[] = [
  'height',
  'font-size',
  'font-weight',
  'color',
  'background-color',
  'border-top-left-radius',
];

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
      else if (p === 'text') out[p] = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

/**
 * The app mixes its tints with `color-mix()`, which the browser writes as `color(srgb …)`; the reference writes the
 * same colour as `rgba(…)`. Both are written as `rgb[a](…)` here, so only a different colour differs.
 */
function sameColours(value: string | number | undefined): string | number | undefined {
  if (typeof value !== 'string') return value;
  return value.replace(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g, (_, r, g, b, a) => {
    const rgb = [r, g, b].map((c: string) => Math.round(Number(c) * 255)).join(', ');
    return a === undefined ? `rgb(${rgb})` : `rgba(${rgb}, ${Number(a)})`;
  });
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
      else expect.soft(sameColours(g), `${label}: ${p}`).toBe(sameColours(w));
    }
  }
}

async function openMock(page: Page, file: string, screen: string, theme: Theme) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(file).href}?screen=${screen}&theme=${theme}&shot=1`);
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture app as the shared Home box's owner, with the move where `migration` says. */
async function openMove(page: Page, path: string, theme: Theme, migration: string, dashboards = 'none') {
  await page.addInitScript(
    ([m, d]) => {
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-home-migration', m as string);
      localStorage.setItem('whombat:fixture-home-dashboards', d as string);
    },
    [migration, dashboards],
  );
  await openApp(page, { path, theme });
}

/** The window as it is, or scrolled to `at` first: the shell scrolls its main column, not the page. */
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

/** Another page of the app without a reload, which would start the fixture world again. */
async function goWithin(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, path);
}

const HOME = `/homebox/${BOX}`;
const STARTS = '[data-home-move-in="starts"]';
const PAUSED = '[data-home-migrate-shadow="paused"]';
const DONE = '[data-home-move-in="starts-done"]';

/** A step's kicker, title and lead, where only the words differ from Bring in's. */
function head(at: string): Probe[] {
  return [
    ['kicker', '.page.wz > p.kick', `${at} > p:first-child`, ['left', 'top', ...TYPE, 'letter-spacing']],
    ['title', '.page.wz h1', `${at} h1`, ['left', 'top', ...TYPE, 'letter-spacing', 'line-height']],
    ['lead', '.page.wz > p.lead', `${at} > p:nth-of-type(2)`, ['left', 'top', ...TYPE, 'line-height']],
    ['stepper', '.page.wz ol.stepper', `${at} ol`, [...BOX_SIZE, 'left']],
    [
      'stepper, this step',
      '.stepper li:nth-child(2) i',
      `${at} ol li:nth-child(2) i`,
      [...BOX_SIZE, ...TYPE, 'background-color'],
    ],
  ];
}

test.skip(
  !existsSync(MIGRATE_MOCK) || !existsSync(DASHBOARDS_MOCK),
  'the design references are not in this checkout',
);

for (const theme of THEMES) {
  test(`clear the Home Assistant import from Settings during Shadow (${theme})`, async ({ page }) => {
    await openMove(page, `${HOME}/settings`, theme, 'shadow');
    const clear = page.locator('[data-home-migrate-clear]');
    await expect(page.locator('[data-home-migrate-restart]')).toBeVisible();
    await settle(page);
    await shot(page, `clear-settings-${theme}`, '[data-home-migrate-clear]');
    await clear.click();
    await expect(
      page.locator('[data-home-clear-import="preview"] [data-home-clear-import-counts]'),
    ).toBeVisible();
    await page.locator('[data-home-clear-import-cancel]').click();
    await expect(page.locator('[data-home-migrate-row="shadow"]')).toBeVisible();
    await clear.click();
    const submit = page.locator('[data-home-clear-import-submit]');
    await expect(submit).toBeDisabled();
    await page.locator('label:has([data-home-clear-import-sure])').click();
    await expect(page.locator('[data-home-clear-import-sure]')).toBeChecked();
    await expect(submit).toBeEnabled();
    await settle(page);
    await shot(page, `clear-${theme}`);
    await submit.click();
    await expect(page.locator('[data-home-migrate-step="home_assistant"]')).toBeVisible();
    await expect(page.locator('[data-home-clear-import]')).toHaveCount(0);
  });

  test(`restart onboarding from Settings during Shadow (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, MIGRATE_MOCK, 'bringin', theme);
    await openMove(page, `${HOME}/settings`, theme, 'shadow');
    const restart = page.locator('[data-home-migrate-restart]');
    await restart.click();
    await expect(page.locator('[data-home-migrate-restart-confirm]')).toBeVisible();
    await page.locator('[data-home-restart-cancel]').click();
    await expect(page.locator('[data-home-migrate-row="shadow"]')).toBeVisible();
    await restart.click();
    await page.locator('[data-home-restart-begin]').waitFor();
    await settle(page);
    await compare(mock, page, [['Restart', '.wz-foot .btn.lg.pri', '[data-home-restart-begin]', PRIMARY]]);
    await shot(page, `restart-${theme}`);
    await page.locator('[data-home-restart-begin]').click();
    const next = page.locator('[data-home-migrate-continue]').filter({ visible: true });
    await expect(page.locator('[data-home-migrate-step="home_assistant"]')).toBeVisible();
    await next.click();
    await expect(page.locator('[data-home-move-in="starts"]')).toHaveCount(0);
    await page.locator('[data-home-migrate-step="bring_in"] [data-home-migrate-continue]').click();
    await page.locator('[data-home-move-in-copies]').waitFor();
    await next.click();
    await page.locator('[data-home-move-in-familiar]').waitFor();
    await next.click();
    await page.locator('[data-home-move-ai-skip]').click();
    await expect(page.locator('[data-home-migrate-step="rooms"]')).toBeVisible();
    await next.click();
    await expect(page.locator(PAUSED)).toBeVisible();
  });

  test(`the start screen after Bring in (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    const rooms = await context.newPage();
    await openMock(mock, MIGRATE_MOCK, 'bringin', theme);
    await openMock(rooms, MIGRATE_MOCK, 'rooms', theme);
    await openMove(page, `${MIGRATE}?starts=true`, theme, 'choose');
    await page.locator('[data-home-move-in-copies]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(STARTS),
      ['card', '.body > section.card', '[data-home-move-in-layouts]', ['width', 'left', ...SURFACE]],
      [
        'Later',
        '.wz-foot .btn.lg.ghost',
        `${STARTS} [data-home-migrate-later]`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['Copy', '.wz-foot .btn.lg.pri', `${STARTS} [data-home-migrate-continue]`, PRIMARY],
    ]);
    await compare(rooms, page, [
      ['card head', '.card .ch', '[data-home-move-in-yours] > div:first-child', [...PAD, 'column-gap']],
      [
        'its glyph',
        '.card .ch .ic:not(.warn)',
        '[data-home-move-in-yours] > div:first-child > span:first-child',
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      ['its title', '.card .ch h3', '[data-home-move-in-yours] h3', [...TYPE, 'letter-spacing']],
      ['its line', '.card .ch small', '[data-home-move-in-yours] > div:first-child small', TYPE],
    ]);
    await shot(page, `starts-${theme}`);
    await shot(page, `starts-copies-${theme}`, '[data-home-move-in-copies]');
    await page.locator('[data-home-move-in-layout="improve"]').click();
    await page.locator('label:has([data-home-move-in-household])').click();
    await settle(page, 100);
    await shot(page, `starts-improve-household-${theme}`, '[data-home-move-in-others]');
  });

  test(`the familiar start, copied (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, DASHBOARDS_MOCK, 'bringin-done', theme);
    await openMove(page, `${MIGRATE}?starts=true`, theme, 'choose');
    await page.locator('[data-home-move-in-copies]').waitFor();
    await page.locator('[data-home-migrate-continue]').click();
    await page.locator('[data-home-move-in-familiar]').waitFor();
    await settle(page);
    const banner = `${DONE} [role="status"]`;
    await compare(mock, page, [
      ['done', '.okbanner', banner, [...SURFACE, ...PAD, 'padding-right', 'padding-bottom', 'column-gap']],
      [
        'its tick',
        '.okbanner .tick',
        `${banner} > span:first-child`,
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.okbanner b', `${banner} b`, [...TYPE]],
      ['its line', '.okbanner p', `${banner} p`, [...TYPE, 'line-height']],
      ['Check the rest', '.wz-foot .btn.lg.pri', `${DONE} [data-home-migrate-continue]`, PRIMARY],
    ]);
    await shot(page, `starts-done-${theme}`);
    // What the copy left out, opened: each part as the reference's Not copied rows.
    const left = `${DONE} [data-home-move-in-left-out]`;
    const part = `${left} li[data-home-move-in-left-out-part]`;
    await page.locator(`${left} button[aria-expanded]`).first().click();
    await page.locator(part).first().waitFor();
    await settle(page, 100);
    await compare(mock, page, [
      ['not copied', '.card:has(.nc)', left, SURFACE],
      ['its title', '.card:has(.nc) .ch h3', `${left} h3`, [...TYPE, 'letter-spacing']],
      ['its line', '.card:has(.nc) .ch small', `${left} h3 + small`, TYPE],
      ['a part', '.nc', part, [...PAD, 'column-gap', 'border-top-color']],
      ['its name', '.nc .mono', `${part} > span:first-child`, TYPE],
      ['its reason', '.nc .why', `${part} > span:last-child`, [...TYPE, 'line-height']],
    ]);
    await shot(page, `starts-done-left-out-${theme}`, left);
  });

  test(`where each thing stands (${theme})`, async ({ page, context }) => {
    const rooms = await context.newPage();
    await openMock(rooms, MIGRATE_MOCK, 'rooms', theme);
    await openMove(page, `${MIGRATE}?status=true`, theme, 'choose');
    await page.locator('[data-home-move-in-row]').first().waitFor();
    await settle(page);
    const compat = '[data-home-move-in-compat]';
    await compare(rooms, page, [
      [
        'kicker',
        '.page.wz > p.kick',
        '[data-home-move-in="status"] > p:first-child',
        [...TYPE, 'letter-spacing'],
      ],
      ['card', 'section.card', compat, SURFACE],
      ['card head', '.card .ch', `${compat} > div:first-child`, [...PAD, 'column-gap']],
      [
        'its glyph',
        '.card .ch .ic:not(.warn)',
        `${compat} > div:first-child > span:first-child`,
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      ['its title', '.card .ch h3', `${compat} h3`, [...TYPE, 'letter-spacing']],
    ]);
    await shot(page, `status-${theme}`);
    await shot(page, `status-compat-${theme}`, compat);
    await page.locator('[data-home-move-in-row] button[aria-expanded]').first().click();
    await shot(page, `status-row-${theme}`, '[data-home-move-in-rows]');
    await page.locator('[data-home-move-in-filter="attention"]').click();
    await page.locator('[data-home-move-in-row]').first().waitFor();
    await shot(page, `status-filtered-${theme}`, '[data-home-move-in-rows]');
    await page.locator('[data-home-move-in-filter="all"]').click();
    await page.locator('[data-home-move-in-compat-on]').click();
    await page.locator('[data-home-move-in-compat-yes]').waitFor();
    await settle(page, 100);
    await shot(page, `compat-ask-${theme}`);
    await page.locator('[data-home-move-in-compat-yes]').click();
    await expect(page.locator('[data-home-move-in-compat="on"]')).toBeVisible();
    await shot(page, `compat-on-${theme}`, compat);
  });

  test(`Bring in's sources (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, MIGRATE_MOCK, 'bringin', theme);
    await openMove(page, MIGRATE, theme, 'bring_in');
    await page.locator('[data-home-move-in-sources]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ['card', '.body > section.card', '[data-home-move-in-sources]', ['width', 'left', ...SURFACE]],
    ]);
    await shot(page, `bring-in-sources-${theme}`, '[data-home-move-in-sources]');
    await page.locator('label:has([data-home-move-in-source="both"])').click();
    await page.locator('[data-home-move-in-read]').click();
    await page.locator('[data-home-move-in-from-files]').waitFor();
    await settle(page, 100);
    await shot(page, `bring-in-both-${theme}`, '[data-home-move-in-from-files]');
    await shot(page, `bring-in-both-sources-${theme}`, '[data-home-move-in-sources]');
  });

  test(`a dashboard light through Home Assistant (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, DASHBOARDS_MOCK, 'lights', theme);
    await openMove(page, `${MIGRATE}?status=true`, theme, 'choose', 'family');
    await page.locator('[data-home-move-in-compat-on]').click();
    await page.locator('[data-home-move-in-compat-yes]').click();
    await expect(page.locator('[data-home-move-in-compat="on"]')).toBeVisible();
    await goWithin(page, EVENING);
    const lamp = '[data-dash-light-moved]';
    await page.locator(`${lamp} [data-dash-light-on]`).waitFor();
    await settle(page);
    await compare(mock, page, [
      ['light card', '.lcard', lamp, ['border-top-left-radius', 'padding-top', 'padding-left']],
      ['its name', '.lcard .lhead b', `${lamp} b`, TYPE],
      [
        'its state',
        '.lcard .lhead small',
        `${lamp} small:not([data-dash-light-via])`,
        ['font-size', 'color'],
      ],
    ]);
    await shot(page, `dashboard-light-${theme}`);
    await page.locator(`${lamp} [data-dash-light-on]`).click();
    await expect(page.locator(`${lamp} [data-dash-light-on]`)).toBeEnabled();
    await settle(page, 100);
    await shot(page, `dashboard-light-on-${theme}`);
  });
}

for (const theme of THEMES) {
  test(`Shadow without a score (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, MIGRATE_MOCK, 'shadow', theme);
    await openMove(page, MIGRATE, theme, 'shadow');
    const sent = `${PAUSED} [data-home-migrate-sent]`;
    await page.locator(sent).waitFor();
    await page.locator('[data-home-move-in-entry]').waitFor();
    await settle(page);
    await expect(page.locator('[data-home-migrate-tile], [data-home-migrate-week]')).toHaveCount(0);
    await compare(mock, page, [
      [
        'kicker',
        '.page.wz > p.kick',
        `${PAUSED} > p:first-child`,
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'text'],
      ],
      [
        'title',
        '.page.wz h1',
        `${PAUSED} h1`,
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'text'],
      ],
      [
        'Take over now',
        '.ptop .acts .btn',
        '[data-home-migrate-take-now]',
        [...BOX_SIZE, 'left', 'top', ...TYPE, ...SURFACE, 'text'],
      ],
      ['line', '.page.wz > p.sub', `${PAUSED} > p:nth-of-type(2)`, ['width', 'left', 'top', ...TYPE]],
      [
        'Nothing was sent',
        '.two > .card.lkline:first-child',
        sent,
        [...SURFACE, ...PAD, 'padding-right', 'padding-bottom', 'column-gap'],
      ],
      [
        'its icon',
        '.two > .card.lkline:first-child .ic',
        `${sent} > span`,
        [...BOX_SIZE, 'background-color', 'color', 'border-top-left-radius'],
      ],
      ['its title', '.two > .card.lkline:first-child b', `${sent} b`, [...TYPE, 'text']],
      ['its line', '.two > .card.lkline:first-child p', `${sent} p`, [...TYPE, 'line-height']],
    ]);
    await shot(page, `shadow-${theme}`);
    await page.locator('[data-home-migrate-take-now]').click();
    await page.locator('[data-home-migrate-screen="take_over"]').waitFor();
    await settle(page);
    await shot(page, `shadow-take-over-${theme}`);
  });

  test(`Choose, Home's card and Settings without a week (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, MIGRATE_MOCK, 'choose', theme);
    await openMove(page, MIGRATE, theme, 'choose');
    const warn = '[data-home-migrate-option="take_over"] > p:has(svg)';
    await page.locator(warn).waitFor();
    await settle(page);
    await compare(mock, page, [
      ['Shadow’s text', '.opt.rec > p', '[data-home-migrate-option="shadow"] > p', [...TYPE, 'line-height']],
      ['a point', '.opt.rec li:first-child', '[data-home-migrate-option="shadow"] li:last-child', TYPE],
      ['the warning', '.opt:not(.rec) .rnote.warn', warn, [...SURFACE, ...PAD, ...TYPE]],
    ]);
    await shot(page, `choose-${theme}`);

    const shadow = await context.newPage();
    await openMove(shadow, HOME, theme, 'shadow');
    await shadow.locator('[data-home-migrate-card]').waitFor();
    await settle(shadow);
    await expect(shadow.locator('[data-home-migrate-dots]')).toHaveCount(0);
    await shot(shadow, `home-card-${theme}`, '[data-home-migrate-card]');
    await goWithin(shadow, `${HOME}/settings`);
    await shadow.locator('[data-home-box-row="migrate"] b').waitFor();
    await settle(shadow);
    await shot(shadow, `settings-${theme}`, '[data-home-box-row="migrate"]');
  });
}

test('Shadow without a score in Dutch (light)', async ({ page }) => {
  await openMove(page, `${MIGRATE}?lang=nl`, 'light', 'shadow');
  await page.locator(`${PAUSED} [data-home-migrate-sent]`).waitFor();
  await settle(page);
  await expect(page.locator('html')).toHaveAttribute('lang', /^nl/);
  await shot(page, 'shadow-nl');
});

test('the start screen in Dutch (light)', async ({ page }) => {
  await openMove(page, `${MIGRATE}?starts=true&lang=nl`, 'light', 'choose');
  await page.locator('[data-home-move-in-copies]').waitFor();
  await settle(page);
  await expect(page.locator('html')).toHaveAttribute('lang', /^nl/);
  await shot(page, 'starts-nl');
  await page.locator('[data-home-migrate-continue]').click();
  await page.locator('[data-home-move-in-familiar]').waitFor();
  await settle(page);
  await shot(page, 'starts-done-nl');
  await page.locator('[data-home-move-in-left-out] button[aria-expanded]').first().click();
  await page.locator('[data-home-move-in-left-out-part]').first().waitFor();
  await settle(page, 100);
  await shot(page, 'starts-done-left-out-nl', '[data-home-move-in-left-out]');
});
