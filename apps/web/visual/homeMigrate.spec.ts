/**
 * The move from Home Assistant against its mock (docs/design-handoff/home-migrate/index.html), light and dark,
 * 1440×900: the four steps (which Home Assistant, Bring in, Rooms and devices, Shadow or Take over), Shadow with its
 * ready banner, Take over, Hand back everything, the card on Home's Rooms and Settings' two rows. Fixture mode's
 * made-up home is not the mock's (other rooms, counts, times and scores), so the pictures can't be diffed pixel by
 * pixel: each screen's parts are found in both and measured (size, place, spacing, type and colour), and what only
 * the data sets (a row's height when its line wraps, a count's width) is left out.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { FAKE_RECOVERY_CODE } from '@whombat/client/home-box/fake';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MOCK_FILE = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MIGRATE = `/homebox/${BOX}/migrate`;

type Prop =
  | 'width'
  | 'height'
  | 'left'
  | 'top'
  | 'text'
  | 'font-size'
  | 'font-weight'
  | 'font-family'
  | 'line-height'
  | 'letter-spacing'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-width'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'padding-right'
  | 'padding-bottom'
  | 'box-shadow';

/** One part: where it is in the mock and in the app, and what of it must match. */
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
      else if (p === 'left') out[p] = r.left;
      else if (p === 'top') out[p] = r.top;
      else if (p === 'text') out[p] = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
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
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the mock's ${w}`).toBeLessThanOrEqual(0.5);
      else expect.soft(sameColours(g), `${label}: ${p}`).toBe(sameColours(w));
    }
  }
}

/**
 * The app mixes its tints with `color-mix()`, which the browser writes as `color(srgb …)`; the mock writes the same
 * colour as `rgba(…)`. Both are written as `rgb[a](…)` here, so only a different colour differs.
 */
function sameColours(value: string | number | undefined): string | number | undefined {
  if (typeof value !== 'string') return value;
  return value.replace(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g, (_, r, g, b, a) => {
    const rgb = [r, g, b].map((c: string) => Math.round(Number(c) * 255)).join(', ');
    return a === undefined ? `rgb(${rgb})` : `rgba(${rgb}, ${Number(a)})`;
  });
}

async function openMock(page: Page, screen: string, theme: Theme, extra = '') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MOCK_FILE).href}?screen=${screen}&theme=${theme}&shot=1${extra}`);
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture app as the shared Home box's owner, with the move where `migration` says. */
async function openMigrate(page: Page, path: string, theme: Theme, migration: string) {
  await page.addInitScript((m) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    // Match the reference's four steps and scored Shadow. homeMoveIn.spec.ts covers the current box.
    localStorage.setItem('whombat:fixture-home-api', '2.13');
    localStorage.setItem('whombat:fixture-home-migration', m);
  }, migration);
  await openApp(page, { path, theme });
}

/** A step's head: the kicker, title, lead and the stepper, as every step has them. */
function head(step: string, current: number): Probe[] {
  const at = `[data-home-migrate-step="${step}"]`;
  return [
    [
      'kicker',
      '.page.wz > p.kick',
      `${at} > p:first-child`,
      [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'text'],
    ],
    [
      'title',
      '.page.wz h1',
      `${at} h1`,
      [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'line-height', 'text'],
    ],
    [
      'lead',
      '.page.wz > p.lead',
      `${at} > p:nth-of-type(2)`,
      ['width', 'left', 'top', ...TYPE, 'line-height'],
    ],
    ['stepper', '.page.wz ol.stepper', `${at} ol`, [...BOX_SIZE, 'left', 'top']],
    [
      'stepper, this step',
      `.stepper li:nth-child(${current})`,
      `${at} ol li:nth-child(${current})`,
      [...BOX_SIZE, 'left'],
    ],
    [
      'stepper, this step’s number',
      `.stepper li:nth-child(${current}) i`,
      `${at} ol li:nth-child(${current}) i`,
      [...BOX_SIZE, ...TYPE, 'background-color', 'border-top-color'],
    ],
    [
      'stepper, this step’s name',
      `.stepper li:nth-child(${current}) span`,
      `${at} ol li:nth-child(${current}) span`,
      [...TYPE, 'text'],
    ],
    [
      'stepper, a step to come',
      '.stepper li:nth-child(4) i',
      `${at} ol li:nth-child(4) i`,
      [...TYPE, 'background-color'],
    ],
    [
      'stepper, a step to come’s name',
      '.stepper li:nth-child(4) span',
      `${at} ol li:nth-child(4) span`,
      TYPE,
    ],
  ];
}

/** A step's foot: its primary button, Later and (after step 1) Back. */
function foot(step: string, back: boolean): Probe[] {
  const at = `[data-home-migrate-step="${step}"]`;
  const out: Probe[] = [
    [
      'Later',
      '.wz-foot .btn.lg.ghost',
      `${at} [data-home-migrate-later]`,
      [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
    ],
  ];
  if (back)
    out.push([
      'Back',
      '.wz-foot .btn.lg:not(.ghost):not(.pri)',
      `${at} [data-home-migrate-back]`,
      [...BOX_SIZE, 'left', ...TYPE, ...SURFACE, 'text'],
    ]);
  return out;
}

const PRIMARY: readonly Prop[] = [
  'height',
  'font-size',
  'font-weight',
  'color',
  'background-color',
  'border-top-left-radius',
];

test.skip(!existsSync(MOCK_FILE), 'the design references are not in this checkout');

for (const theme of THEMES) {
  test(`step 1, which Home Assistant (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'pick', theme);
    await openMigrate(page, MIGRATE, theme, 'not_started');
    await page.locator('[data-home-migrate-ha-state="cant_use"]').waitFor();
    await settle(page);
    const works = '[data-home-migrate-ha-state="works"]';
    const cant = '[data-home-migrate-ha-state="cant_use"]';
    await compare(mock, page, [
      ...head('home_assistant', 1),
      [
        'list card',
        '.body > section.card:first-child',
        '[data-home-migrate-step] section:first-of-type',
        [...BOX_SIZE, 'left', 'top', ...SURFACE, 'box-shadow'],
      ],
      ['list title', '.body .card .ch h3', '[data-home-migrate-step] section h3', [...TYPE, 'text']],
      ['list line', '.body .card .ch small', '[data-home-migrate-step] section h3 + small', TYPE],
      ['row that works', '.pk.first', works, [...BOX_SIZE, 'left', 'top', ...PAD, 'border-top-color']],
      [
        'its radio',
        '.pk.first .rd',
        `${works} > span:first-child`,
        [...BOX_SIZE, 'left', 'background-color', 'border-top-color', 'border-top-width'],
      ],
      ['its mark', '.pk.first .halogo', `${works} > span:nth-child(2)`, [...BOX_SIZE, 'left', ...SURFACE]],
      ['its name', '.pk.first .nm b', `${works} b`, [...TYPE, 'text']],
      ['its address', '.pk.first .nm small', `${works} small`, TYPE],
      ['its address, the address', '.pk.first .nm .mono', `${works} small > span`, [...TYPE, 'text']],
      ['its Whombat', '.pk.first .via', `${works} div > span:last-child`, [...BOX_SIZE, ...TYPE, 'text']],
      ['its test', '.pk.first .test', `${works} > div:last-child`, ['width', 'left']],
      [
        'Works',
        '.pk.first .chip-st',
        `${works} > div:last-child > span:first-child`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'border-top-left-radius', 'text'],
      ],
      [
        'what the test found',
        '.pk.first .test > span:last-child',
        `${works} > div:last-child > span:last-child`,
        TYPE,
      ],
      ['row it can’t use', '.pk:not(.first)', cant, ['width', 'height', ...PAD, 'border-top-color']],
      ['its name, greyed', '.pk:not(.first) .nm b', `${cant} b`, [...TYPE, 'text']],
      [
        'Can’t use it',
        '.pk:not(.first) .chip-st',
        `${cant} > div:last-child > span:first-child`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['why', '.pk:not(.first) .test > span:last-child', `${cant} > div:last-child > span:last-child`, TYPE],
      [
        'below the list',
        '.belowlist > span',
        '[data-home-migrate-step] section:first-of-type > div:last-child > span',
        [...TYPE, 'text'],
      ],
      [
        'Test again',
        '.belowlist .btn',
        '[data-home-migrate-test-again]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'What Continue does',
        '.card.lkline',
        '[data-home-migrate-step] section:nth-of-type(2)',
        [...BOX_SIZE, 'top', ...SURFACE, ...PAD],
      ],
      [
        'its icon',
        '.card.lkline .ic',
        '[data-home-migrate-step] section:nth-of-type(2) > span',
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.card.lkline b', '[data-home-migrate-step] section:nth-of-type(2) b', [...TYPE, 'text']],
      ['its line', '.card.lkline p', '[data-home-migrate-step] section:nth-of-type(2) p', [...TYPE, 'text']],
      [
        'Continue',
        '.wz-foot .btn.lg.pri',
        '[data-home-migrate-continue]',
        [...BOX_SIZE, 'left', 'top', ...PRIMARY, 'text'],
      ],
      ...foot('home_assistant', false),
    ]);
  });

  test(`step 2, Bring in (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'bringin', theme);
    await openMigrate(page, MIGRATE, theme, 'bring_in');
    await page.locator('[data-home-migrate-group="left"]').waitFor();
    await settle(page);
    const devices = '[data-home-migrate-group="devices"]';
    const look = '[data-home-migrate-group="look"]';
    const auto = '[data-home-migrate-group="auto"]';
    const left = '[data-home-migrate-group="left"]';
    await compare(mock, page, [
      ...head('bring_in', 2),
      [
        'stepper, a step done',
        '.stepper li.done i',
        '[data-home-migrate-step] ol li:first-child i',
        [...BOX_SIZE, 'color', 'background-color', 'border-top-color'],
      ],
      [
        'stepper, a step done’s name',
        '.stepper li.done span',
        '[data-home-migrate-step] ol li:first-child span',
        TYPE,
      ],
      [
        'card',
        '.body > section.card',
        '[data-home-migrate-step] section',
        ['width', 'left', 'top', ...SURFACE],
      ],
      [
        'what it read',
        '.bi-head',
        '[data-home-migrate-step] section > div:first-child',
        [...BOX_SIZE, ...PAD],
      ],
      [
        'what it read, title',
        '.bi-head h2',
        '[data-home-migrate-step] section h2',
        [...TYPE, 'letter-spacing', 'line-height'],
      ],
      ['what it read, line', '.bi-head p', '[data-home-migrate-step] section h2 + p', TYPE],
      [
        'Read it again',
        '.bi-head .btn',
        '[data-home-migrate-read-again]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'group label',
        '.card .grp.label',
        `${devices} > div:first-child`,
        [...BOX_SIZE, ...PAD, ...TYPE, 'letter-spacing', 'text', 'background-color'],
      ],
      [
        'a maker',
        '.card .grp.label + .lr',
        `${devices} > div:nth-child(2)`,
        ['width', ...PAD, 'border-top-color'],
      ],
      [
        'its glyph',
        '.card .grp.label + .lr .gl',
        `${devices} > div:nth-child(2) > span:first-child`,
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      ['its name', '.card .grp.label + .lr b', `${devices} > div:nth-child(2) b`, [...TYPE, 'text']],
      [
        'its lines',
        '.card .grp.label + .lr small',
        `${devices} > div:nth-child(2) small`,
        [...TYPE, 'line-height'],
      ],
      [
        'its address',
        '.card .grp.label + .lr .mono',
        `${devices} > div:nth-child(2) small [class*="_mono_"]`,
        [...TYPE],
      ],
      ['its count', '.card .grp.label + .lr .n', `${devices} > div:nth-child(2) > span:last-child`, TYPE],
      [
        'Needs a look',
        '.card .grp.label:has-text("Needs a look")',
        `${look} > div:first-child`,
        [...BOX_SIZE, ...TYPE, 'text'],
      ],
      [
        'its glyph',
        '.card .gl.warn',
        `${look} > div:nth-child(2) > span:first-child`,
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      [
        'automations, a glyph',
        '.card .gl.ok',
        `${auto} > div:nth-child(2) > span:first-child`,
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      ['automations, a row', '.card .lr:has(.gl.ok)', `${auto} > div:nth-child(2)`, [...BOX_SIZE, ...PAD]],
      ['left out, a row', '.card .lr.sub2', `${left} > div:nth-child(2)`, [...BOX_SIZE, ...PAD]],
      ['left out, its name', '.card .lr.sub2 b', `${left} > div:nth-child(2) b`, TYPE],
      ['left out, its line', '.card .lr.sub2 small', `${left} > div:nth-child(2) small`, TYPE],
      [
        'foot note',
        '.wz-foot .note',
        '[data-home-migrate-step] > div:last-child > span:nth-child(2)',
        [...TYPE, 'left'],
      ],
      [
        'Bring in',
        '.wz-foot .btn.lg.pri',
        '[data-home-migrate-continue]',
        [...BOX_SIZE, 'left', ...PRIMARY, 'text'],
      ],
      ...foot('bring_in', true),
    ]);
  });

  test(`step 3, Rooms and devices (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'rooms', theme);
    await openMigrate(page, MIGRATE, theme, 'rooms');
    await page.locator('[data-home-migrate-right]').first().waitFor();
    await page.locator('[data-home-migrate-match] button').first().waitFor();
    await settle(page);
    const rooms = '[data-home-migrate-rooms]';
    const guess = '[data-home-migrate-guess]:has([data-home-migrate-right])';
    await compare(mock, page, [
      ...head('rooms', 3),
      ['rooms card', '.two > section.card', rooms, ['width', 'left', 'top', ...SURFACE]],
      ['its head', '.two > section.card .ch', `${rooms} > div:first-child`, [...BOX_SIZE, ...PAD]],
      [
        'its icon',
        '.two > section.card .ch .ic',
        `${rooms} > div:first-child > span`,
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.two > section.card .ch h3', `${rooms} h3`, [...TYPE, 'text']],
      [
        'first floor label',
        '.flr.first',
        `${rooms} > div:nth-child(2) > div:first-child`,
        [...BOX_SIZE, ...PAD],
      ],
      ['floor name', '.flr.first b', `${rooms} > div:nth-child(2) > div:first-child b`, [...TYPE, 'text']],
      ['floor count', '.flr.first span', `${rooms} > div:nth-child(2) > div:first-child span`, TYPE],
      [
        'a later floor label',
        '.flr:not(.first)',
        `${rooms} > div:nth-child(3) > div:first-child`,
        ['height', ...PAD],
      ],
      [
        'a room',
        '.rmrow',
        `${rooms} > div:nth-child(2) > div:nth-child(2)`,
        [...BOX_SIZE, ...PAD, 'border-top-color'],
      ],
      [
        'its name',
        '.rmrow > span:first-child',
        `${rooms} > div:nth-child(2) > div:nth-child(2) > span:first-child`,
        TYPE,
      ],
      [
        'its count',
        '.rmrow > span:last-child',
        `${rooms} > div:nth-child(2) > div:nth-child(2) > span:last-child`,
        TYPE,
      ],
      [
        '1 guessed',
        '.rmrow .chip-st.warn',
        `${rooms} div:has(> span:nth-child(3)) > span:nth-child(2)`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      [
        'guesses card',
        '.col > section.card:first-child',
        '[data-home-migrate-guesses]',
        ['width', 'left', 'top', ...SURFACE],
      ],
      [
        'its icon',
        '.col .ch .ic.warn',
        '[data-home-migrate-guesses] > div:first-child > span',
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      [
        'its title',
        '.col > section.card:first-child h3',
        '[data-home-migrate-guesses] h3',
        [...TYPE, 'text'],
      ],
      [
        'its line',
        '.col > section.card:first-child .ch small',
        '[data-home-migrate-guesses] h3 + small',
        TYPE,
      ],
      [
        'a guess',
        '.gs:not(.first):has(.btn:not(.ghost))',
        `${guess}:not(:nth-child(2))`,
        ['width', ...PAD, 'border-top-color'],
      ],
      [
        'its glyph',
        '.gs:has(.btn:not(.ghost)) .gl',
        `${guess} > span:first-child`,
        [...BOX_SIZE, ...SURFACE, 'color'],
      ],
      ['its name', '.gs:has(.btn:not(.ghost)) b', `${guess} b`, TYPE],
      ['what it is', '.gs:has(.btn:not(.ghost)) .mono', `${guess} small [class*="_mono_"]`, [...TYPE]],
      ['why', '.gs:has(.btn:not(.ghost)) p.g', `${guess} p`, [...TYPE, 'line-height']],
      [
        'Right',
        '.gs:has(.btn:not(.ghost)) .btn.sm:not(.ghost)',
        `${guess} [data-home-migrate-right]`,
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'Change',
        '.gs:has(.btn:not(.ghost)) .btn.sm.ghost',
        `${guess} [data-home-migrate-right] + button`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['a checked guess', '.gs .done', '[data-home-migrate-guess] [class*="_done_"]', ['height', ...TYPE]],
      [
        'compared card',
        '.col > section.card:nth-child(2)',
        '[data-home-migrate-match]',
        ['width', 'left', ...SURFACE],
      ],
      [
        'its counts',
        '.mstat',
        '[data-home-migrate-match] > div:nth-child(2)',
        [...BOX_SIZE, ...SURFACE, ...PAD],
      ],
      [
        'a count',
        '.mstat > div:first-child b',
        '[data-home-migrate-match] > div:nth-child(2) > div:first-child b',
        [...TYPE, 'letter-spacing'],
      ],
      [
        'its word',
        '.mstat > div:first-child span',
        '[data-home-migrate-match] > div:nth-child(2) > div:first-child span',
        TYPE,
      ],
      [
        'the guess count',
        '.mstat > div.warn b',
        '[data-home-migrate-match] > div:nth-child(2) > div:nth-child(2) b',
        TYPE,
      ],
      [
        'a suggestion',
        '.lr.sugg',
        '[data-home-migrate-match] > div:has(> button)',
        ['width', ...PAD, 'border-top-color'],
      ],
      [
        'Use it',
        '.lr.sugg .btn',
        '[data-home-migrate-match] > div:has(> button) button',
        [...BOX_SIZE, ...TYPE, 'text'],
      ],
      [
        'foot note',
        '.wz-foot .note',
        '[data-home-migrate-step] > div:last-child > span:nth-child(2)',
        [...TYPE, 'text'],
      ],
      [
        'Continue',
        '.wz-foot .btn.lg.pri',
        '[data-home-migrate-continue]',
        [...BOX_SIZE, 'left', ...PRIMARY, 'text'],
      ],
      ...foot('rooms', true),
    ]);
  });

  test(`step 4, Shadow or Take over (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'choose', theme);
    await openMigrate(page, MIGRATE, theme, 'choose');
    await page.locator('[data-home-migrate-start-shadow]').waitFor();
    await settle(page);
    const shadow = '[data-home-migrate-option="shadow"]';
    const take = '[data-home-migrate-option="take_over"]';
    await compare(mock, page, [
      ...head('choose', 4),
      [
        'Shadow card',
        '.opt.rec',
        shadow,
        [...BOX_SIZE, 'left', 'top', ...SURFACE, 'border-top-width', 'box-shadow', ...PAD],
      ],
      ['its head', '.opt.rec .oh', `${shadow} > div:first-child`, BOX_SIZE],
      [
        'its icon',
        '.opt.rec .oh .ic',
        `${shadow} > div:first-child > span:first-child`,
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.opt.rec h2', `${shadow} h2`, [...TYPE, 'letter-spacing', 'text']],
      [
        'Start here',
        '.opt.rec .chip-st',
        `${shadow} > div:first-child > span:last-child`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['its text', '.opt.rec > p', `${shadow} > p`, [...BOX_SIZE, ...TYPE, 'line-height', 'text']],
      ['its list', '.opt.rec ul', `${shadow} ul`, ['width', 'top']],
      ['a point', '.opt.rec li:first-child', `${shadow} li:first-child`, [...BOX_SIZE, ...TYPE]],
      [
        'a point’s tick',
        '.opt.rec li:first-child svg',
        `${shadow} li:first-child svg`,
        [...BOX_SIZE, 'color'],
      ],
      [
        'Start Shadow',
        '.opt.rec .btn.pri',
        '[data-home-migrate-start-shadow]',
        [...BOX_SIZE, 'top', ...PRIMARY, 'text'],
      ],
      [
        'Take over card',
        '.opt:not(.rec)',
        take,
        [...BOX_SIZE, 'left', 'top', ...SURFACE, 'border-top-width', 'box-shadow'],
      ],
      ['its title', '.opt:not(.rec) h2', `${take} h2`, [...TYPE, 'text']],
      [
        'a step’s number',
        '.opt:not(.rec) .nb',
        `${take} li:first-child > span:first-child`,
        [...BOX_SIZE, ...TYPE, 'background-color'],
      ],
      [
        'a step',
        '.opt:not(.rec) li:first-child > span:last-child',
        `${take} li:first-child > span:last-child`,
        [...TYPE, 'text'],
      ],
      [
        'the warning',
        '.opt:not(.rec) .rnote.warn',
        `${take} > p:last-of-type`,
        [...BOX_SIZE, 'top', ...TYPE, ...SURFACE, ...PAD],
      ],
      ['its icon', '.opt:not(.rec) .rnote.warn svg', `${take} > p:last-of-type svg`, [...BOX_SIZE, 'color']],
      [
        'its words',
        '.opt:not(.rec) .rnote.warn span',
        `${take} > p:last-of-type span`,
        ['width', 'left', 'text'],
      ],
      [
        'Take over',
        '.opt:not(.rec) .btn.lg',
        '[data-home-migrate-choose-take]',
        [...BOX_SIZE, 'top', ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'foot note',
        '.wz-foot .note',
        '[data-home-migrate-step] > div:last-child > span:nth-child(2)',
        [...BOX_SIZE, ...TYPE, 'text'],
      ],
      ...foot('choose', true),
    ]);
  });

  test(`Shadow, ready to take over (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'shadow', theme, '&day=ready');
    await openMigrate(page, MIGRATE, theme, 'ready');
    await page.locator('[data-home-migrate-ready]').waitFor();
    await page.locator('[data-home-migrate-day="today"]').waitFor();
    await settle(page);
    const at = '[data-home-migrate-screen="shadow"]';
    const ready = '[data-home-migrate-ready]';
    const good = '[data-home-migrate-day="good"]';
    await compare(mock, page, [
      ['kicker', '.page.wz > p.kick', `${at} > p:first-child`, [...BOX_SIZE, 'left', 'top', ...TYPE, 'text']],
      ['title', '.page.wz h1', `${at} h1`, [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'text']],
      ['line', '.page.wz > p.sub', `${at} > p:nth-of-type(2)`, ['width', 'height', 'left', 'top', ...TYPE]],
      ['banner', '.card.banner.ok', ready, [...BOX_SIZE, 'left', 'top', ...SURFACE, ...PAD]],
      [
        'its icon',
        '.card.banner.ok .ic.ok',
        `${ready} > span:first-child`,
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.card.banner.ok b', `${ready} b`, [...TYPE, 'line-height', 'text']],
      ['its line', '.card.banner.ok small', `${ready} small`, [...BOX_SIZE, ...TYPE]],
      [
        'Take over',
        '.card.banner.ok .btn.pri',
        '[data-home-migrate-take]',
        [...BOX_SIZE, 'left', ...PRIMARY, 'text'],
      ],
      [
        'Keep listening',
        '.card.banner.ok .btn.ghost',
        '[data-home-migrate-keep]',
        [...BOX_SIZE, 'left', ...TYPE, 'background-color', 'text'],
      ],
      ['tiles', '.tiles', `${at} div:has(> [data-home-migrate-tile])`, ['width', 'top', ...SURFACE]],
      [
        'a tile',
        '.tiles .tile:first-child',
        '[data-home-migrate-tile="matched"]',
        [...BOX_SIZE, 'left', ...SURFACE, ...PAD],
      ],
      [
        'its label',
        '.tiles .tile:first-child .label',
        '[data-home-migrate-tile="matched"] > span:first-child',
        [...BOX_SIZE, ...TYPE, 'letter-spacing', 'text'],
      ],
      [
        'its value',
        '.tiles .tile:first-child .v',
        '[data-home-migrate-tile="matched"] > div',
        ['height', ...TYPE, 'letter-spacing'],
      ],
      ['its line', '.tiles .tile:nth-child(2) .s', '[data-home-migrate-tile="good"] > span:last-child', TYPE],
      [
        'good days',
        '.tiles .tile:nth-child(2) .v',
        '[data-home-migrate-tile="good"] > div',
        [...TYPE, 'text'],
      ],
      [
        'Nothing',
        '.tiles .tile:nth-child(3) .v',
        '[data-home-migrate-tile="sent"] > div',
        ['height', ...TYPE, 'text'],
      ],
      ['the week', '.card:has(.week)', '[data-home-migrate-week]', ['width', 'left', ...SURFACE]],
      ['its title', '.card:has(.week) h3', '[data-home-migrate-week] h3', [...TYPE, 'text']],
      ['its days', '.week', '[data-home-migrate-week] > div:nth-child(2)', ['width', ...PAD]],
      ['a good day', '.day.good', good, ['width', 'left', ...SURFACE, ...PAD]],
      ['its weekday', '.day.good .wd', `${good} > span:first-child`, [...BOX_SIZE, ...TYPE]],
      ['its score', '.day.good .sc', `${good} > span:nth-child(2)`, [...TYPE, 'letter-spacing']],
      [
        'its bar',
        '.day.good .bar',
        `${good} > span:nth-child(3)`,
        [...BOX_SIZE, 'background-color', 'border-top-left-radius'],
      ],
      [
        'its bar, filled',
        '.day.good .bar i',
        `${good} > span:nth-child(3) i`,
        ['height', 'background-color'],
      ],
      ['its state', '.day.good .ds', `${good} > span:nth-child(4)`, [...BOX_SIZE, ...TYPE, 'text']],
      ['today', '.day.today', '[data-home-migrate-day="today"]', ['width', ...SURFACE]],
      [
        'today’s bar, filled',
        '.day.today .bar i',
        '[data-home-migrate-day="today"] > span:nth-child(3) i',
        ['background-color'],
      ],
      ['today, so far', '.day.today .ds small', '[data-home-migrate-day="today"] small', [...TYPE, 'text']],
      ['the week’s foot', '.wkfoot', '[data-home-migrate-week] > p', [...BOX_SIZE, ...TYPE, ...PAD]],
      [
        'Nothing was sent',
        '.two > .card.lkline:first-child',
        '[data-home-migrate-sent]',
        [...BOX_SIZE, ...SURFACE, ...PAD],
      ],
      [
        'its icon',
        '.two > .card.lkline:first-child .ic',
        '[data-home-migrate-sent] > span',
        [...BOX_SIZE, 'background-color', 'color'],
      ],
      ['its title', '.two > .card.lkline:first-child b', '[data-home-migrate-sent] b', [...TYPE, 'text']],
      [
        'Home Assistant card',
        '.two > .card.lkline:last-child',
        '[data-home-migrate-sent] + section',
        ['width', ...SURFACE, ...PAD],
      ],
      [
        'its mark',
        '.two > .card.lkline:last-child .halogo',
        '[data-home-migrate-sent] + section > span',
        ['height'],
      ],
      [
        'its state',
        '.two > .card.lkline:last-child .chip-st',
        '[data-home-migrate-sent] + section p:last-child > span',
        ['height', ...TYPE, 'background-color'],
      ],
    ]);
  });

  test(`Take over (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'takeover', theme);
    await openMigrate(page, MIGRATE, theme, 'taking_over');
    await page.locator('[data-home-migrate-pairs]').waitFor();
    await settle(page);
    const control = '[data-home-migrate-stage="control"]';
    const rooms = '[data-home-migrate-stage="rooms"]';
    const energy = '[data-home-migrate-stage="energy"]';
    const taken = '[data-home-migrate-group-state="taken"]';
    const lookRow = '[data-home-migrate-group-state="needs_look"]';
    const open = '[data-home-migrate-group]:has([data-home-migrate-pairs])';
    await compare(mock, page, [
      [
        'title',
        '.page.wz h1',
        '[data-home-migrate-screen] h1',
        [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'text'],
      ],
      [
        'line',
        '.page.wz > p.sub',
        '[data-home-migrate-screen] > p:nth-of-type(2)',
        ['width', 'height', 'top', ...TYPE],
      ],
      ['step done', '.stage.done', control, [...BOX_SIZE, 'left', 'top', ...SURFACE, 'box-shadow']],
      [
        'its number',
        '.stage.done .nb i',
        `${control} > div:first-child > i`,
        [...BOX_SIZE, 'left', 'top', 'color', 'background-color', 'border-top-color'],
      ],
      [
        'its step',
        '.stage.done .sh .label',
        `${control} > div:nth-child(2) > div:first-child > span`,
        [...BOX_SIZE, ...TYPE, 'letter-spacing', 'text'],
      ],
      ['its title', '.stage.done h3', `${control} h3`, [...BOX_SIZE, ...TYPE, 'letter-spacing', 'text']],
      [
        'Done',
        '.stage.done .chip-st',
        `${control} h3 + span`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      [
        'Hand back',
        '.stage.done .btn',
        '[data-home-migrate-hand-back="control"]',
        [...BOX_SIZE, 'left', ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'its text',
        '.stage.done > .sb > p',
        `${control} > div:nth-child(2) > p`,
        [...BOX_SIZE, ...TYPE, 'line-height'],
      ],
      [
        'step now',
        '.stage.now',
        rooms,
        ['width', 'left', 'top', ...SURFACE, 'border-top-width', 'box-shadow'],
      ],
      [
        'its number',
        '.stage.now .nb i',
        `${rooms} > div:first-child > i`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'border-top-color'],
      ],
      ['its title', '.stage.now h3', `${rooms} h3`, [...BOX_SIZE, ...TYPE, 'text']],
      ['its count', '.stage.now .chip-st', `${rooms} h3 + span`, ['height', ...TYPE, 'background-color']],
      [
        'progress',
        '.prog',
        '[data-home-migrate-progress]',
        [...BOX_SIZE, 'left', 'top', 'background-color', 'border-top-left-radius'],
      ],
      [
        'progress, taken',
        '.prog i.done',
        '[data-home-migrate-progress] > i:first-child',
        ['height', 'background-color'],
      ],
      [
        'progress, needs a look',
        '.prog i.look',
        '[data-home-migrate-progress] > i:nth-child(2)',
        ['height', 'background-color'],
      ],
      [
        'progress, ready',
        '.prog i.ready',
        '[data-home-migrate-progress] > i:last-child',
        ['height', 'background-color'],
      ],
      [
        'room list',
        '.tlist',
        `${rooms} div:has(> [data-home-migrate-group])`,
        ['width', 'left', 'top', ...SURFACE],
      ],
      [
        'a room taken',
        '.tr:not(.first):has(small.ok)',
        `${taken}:not(:first-child)`,
        ['width', 'height', ...PAD, 'border-top-color', 'background-color'],
      ],
      ['its name', '.tr:has(small.ok) .tn b', `${taken} b`, TYPE],
      ['its line', '.tr small.ok', `${taken} small`, [...TYPE, 'line-height']],
      [
        'its Hand back',
        '.tr:has(small.ok) .btn',
        `${taken} [data-home-migrate-hand-back-group]`,
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      ['a room to look at', '.tr.look', lookRow, ['width', ...PAD, 'background-color', 'border-top-color']],
      ['its line', '.tr.look small.warn', `${lookRow} small`, TYPE],
      [
        'Try again',
        '.tr.look .btn:not(.ghost)',
        `${lookRow} div:last-child > button:first-child`,
        [...BOX_SIZE, ...TYPE, 'text'],
      ],
      [
        'its Hand back',
        '.tr.look .btn.ghost',
        `${lookRow} [data-home-migrate-hand-back-group]`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['an open room', '.tr.open', open, ['width', ...PAD, 'background-color', 'border-top-color']],
      [
        'its Take over',
        '.tr.open .btn.pri',
        `${open} [data-home-migrate-take-group]`,
        [...BOX_SIZE, ...PRIMARY, 'text'],
      ],
      [
        'a pair',
        '.tr.open .pair:first-child',
        '[data-home-migrate-pairs] > div:first-child',
        ['width', 'left', ...SURFACE, ...PAD],
      ],
      [
        'Home Assistant’s name',
        '.pair .ha b',
        '[data-home-migrate-pairs] > div:first-child > div:first-child b',
        [...TYPE, 'text'],
      ],
      [
        'its entity',
        '.pair .ha small.mono',
        '[data-home-migrate-pairs] > div:first-child > div:first-child small:first-of-type',
        [...TYPE, 'text'],
      ],
      [
        'goes off',
        '.pair .ha small:not(.mono)',
        '[data-home-migrate-pairs] > div:first-child > div:first-child small:last-of-type',
        [...TYPE, 'text'],
      ],
      [
        'the arrow',
        '.pair .ar',
        '[data-home-migrate-pairs] > div:first-child > span',
        [...BOX_SIZE, 'color'],
      ],
      [
        'Home’s',
        '.pair .hm',
        '[data-home-migrate-pairs] > div:first-child > div:last-child',
        ['width', 'background-color', 'border-top-width', 'border-top-left-radius', ...PAD],
      ],
      [
        'Home’s name',
        '.pair .hm b',
        '[data-home-migrate-pairs] > div:first-child > div:last-child b',
        [...TYPE, 'text'],
      ],
      [
        'Home’s sentence',
        '.pair .hm span',
        '[data-home-migrate-pairs] > div:first-child > div:last-child span',
        TYPE,
      ],
      [
        'the list’s foot',
        '.tfoot2',
        `${rooms} [data-home-migrate-group] ~ div:last-child`,
        ['width', ...PAD, ...TYPE, 'background-color'],
      ],
      // Its height holds the waiting step's Take over, which the mock draws (disabled) beside the chip.
      ['step waiting', '.stage.wait', energy, [...BOX_SIZE, ...SURFACE, 'box-shadow']],
      [
        'its number',
        '.stage.wait .nb i',
        `${energy} > div:first-child > i`,
        [...BOX_SIZE, ...TYPE, 'background-color'],
      ],
      ['its title', '.stage.wait h3', `${energy} h3`, [...TYPE, 'text']],
      [
        'Waiting',
        '.stage.wait .chip-st',
        `${energy} h3 + span`,
        [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
      ],
      ['its text', '.stage.wait > .sb > p', `${energy} > div:nth-child(2) > p`, [...TYPE]],
      [
        'the end row',
        '.card.endrow',
        'section:has(> [data-home-migrate-everything])',
        [...BOX_SIZE, 'left', ...SURFACE, ...PAD],
      ],
      [
        'its words',
        '.card.endrow p',
        'section:has(> [data-home-migrate-everything]) p',
        [...BOX_SIZE, ...TYPE, 'text'],
      ],
      [
        'Hand back everything',
        '.card.endrow .btn',
        '[data-home-migrate-everything]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
    ]);
  });

  test(`Hand back everything (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'handback', theme);
    await openMigrate(page, MIGRATE, theme, 'taking_over');
    await page.locator('[data-home-migrate-everything]').click();
    await page.locator('[data-home-migrate-everything-yes]').waitFor();
    await settle(page);
    const dlg = '[role="dialog"]';
    // The dialog's frame (its width, padding, corners and surface) is the app's one dialog, which the Home box's mock
    // draws as built: only what this dialog puts in it is compared.
    await compare(mock, page, [
      ['title', '.dlg h2', `${dlg} h2`, ['height', ...TYPE, 'letter-spacing', 'line-height', 'text']],
      ['text', '.dlg > p', `${dlg} h2 + div > p`, [...TYPE, 'line-height', 'text']],
      ['the list', '.dlg .dl', `${dlg} h2 + div > p + div`, SURFACE],
      [
        'a row',
        '.dlg .dl .lr.first',
        `${dlg} h2 + div > p + div > div:first-child`,
        ['height', ...PAD, 'border-top-color'],
      ],
      ['its name', '.dlg .dl .lr.first b', `${dlg} h2 + div > p + div > div:first-child b`, TYPE],
      [
        'what goes back',
        '.dlg .dl .lr.first .val',
        `${dlg} h2 + div > p + div > div:first-child > span`,
        TYPE,
      ],
      [
        'the last row',
        '.dlg .dl .lr:last-child b',
        `${dlg} h2 + div > p + div > div:last-child b`,
        [...TYPE, 'text'],
      ],
      [
        'what control does',
        '.dlg .dl .lr:last-child .val',
        `${dlg} h2 + div > p + div > div:last-child > span`,
        [...TYPE, 'text'],
      ],
      [
        'Cancel',
        '.dlg .dacts .btn:not(.pri)',
        `${dlg} [data-home-migrate-everything-yes] ~ button, ${dlg} button:has(+ [data-home-migrate-everything-yes])`,
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'Hand back everything',
        '.dlg .dacts .btn.pri',
        '[data-home-migrate-everything-yes]',
        [...BOX_SIZE, ...PRIMARY, 'text'],
      ],
    ]);
  });

  test(`the card on Home's Rooms while Home listens (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'home', theme);
    await openMigrate(page, `/homebox/${BOX}`, theme, 'shadow');
    await page.locator('[data-home-migrate-card="shadow"]').waitFor();
    await settle(page);
    const card = '[data-home-migrate-card="shadow"]';
    await compare(mock, page, [
      ['card', '.card.mig', card, [...BOX_SIZE, 'left', ...SURFACE, ...PAD, 'box-shadow']],
      [
        'its icon',
        '.card.mig .ic',
        `${card} > span:first-child`,
        [...BOX_SIZE, 'background-color', 'color', 'border-top-left-radius'],
      ],
      ['its title', '.card.mig b', `${card} b`, [...TYPE, 'line-height', 'text']],
      ['its line', '.card.mig small', `${card} small`, [...BOX_SIZE, ...TYPE, 'line-height']],
      ['its dots', '.card.mig .dots', `${card} small + div`, [...BOX_SIZE, 'top']],
      [
        'a good day',
        '.card.mig .dots i.g',
        `${card} small + div > i:first-child`,
        [...BOX_SIZE, 'background-color', 'border-top-left-radius'],
      ],
      [
        'today',
        '.card.mig .dots i.t',
        `${card} small + div > i:last-child`,
        [...BOX_SIZE, 'background-color'],
      ],
      [
        'Open',
        '.card.mig .btn',
        '[data-home-migrate-card-open]',
        [...BOX_SIZE, 'left', ...TYPE, ...SURFACE, 'text'],
      ],
    ]);
  });

  test(`Home recovery choices (${theme})`, async ({ page }, info) => {
    await openMigrate(page, `/homebox/${BOX}/settings`, theme, 'shadow');
    const row = page.locator('[data-home-box-row="backups"]');
    await row.locator('[data-home-box-restore]').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button').first().click();
    await expect(dialog.locator('input[type="password"]')).toBeVisible();
    await expect(dialog.locator('input[type="file"]')).toHaveCount(1);
    await settle(page);
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`recovery-${theme}.png`) });
    await dialog.locator('input[type="password"]').fill(FAKE_RECOVERY_CODE);
    await dialog.getByRole('button', { name: 'Review restore' }).click();
    await expect(dialog).toContainText('Control stays paused');
    await expect(dialog.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
    await settle(page);
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`restore-review-${theme}.png`) });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(row.locator('[data-home-box-restore]')).toBeEnabled();
  });

  test(`Home updates without Link (${theme})`, async ({ page }, info) => {
    await openMigrate(page, `/homebox/${BOX}/settings`, theme, 'shadow');
    const row = page.locator('[data-home-box-row="internet-updates"]');
    const toggle = row.getByRole('switch');
    const link = page.locator('[data-home-own-link]');
    await expect(toggle).not.toBeChecked();
    const previous = String(await link.isChecked());
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(link).toHaveAttribute('aria-checked', previous);
    await settle(page);
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`updates-${theme}.png`) });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
  });

  test(`Settings' Home Assistant and Migrate rows (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'settings', theme);
    await openMigrate(page, `/homebox/${BOX}/settings`, theme, 'shadow');
    await page.locator('[data-home-box-row="migrate"]').waitFor();
    await page.locator('[data-home-box-row="home-assistant"] dd > span:last-child > span').waitFor();
    await settle(page);
    const ha = '[data-home-box-row="home-assistant"]';
    const mig = '[data-home-box-row="migrate"]';
    const haM = '.srow.new:has(> b:text-is("Home Assistant"))';
    const migM = '.srow.new:has(> b:text-is("Migrate from Home Assistant"))';
    // The rows' own frame (label column, row width) is Settings' as built today, not this change's: only what the
    // two rows put in it is compared.
    await compare(mock, page, [
      ['Home Assistant, label', `${haM} > b`, `${ha} dt`, [...TYPE, 'text']],
      ['its text', `${haM} .t`, `${ha} dd`, [...TYPE, 'line-height']],
      ['its address', `${haM} .mono`, `${ha} dd [class*="_mono_"]`, [...TYPE, 'text']],
      [
        'its state',
        `${haM} .chip-st`,
        `${ha} dd > span:last-child > span`,
        [...BOX_SIZE.slice(1), ...TYPE, 'background-color'],
      ],
      ['Change', `${haM} .btn`, '[data-home-migrate-ha-change]', [...BOX_SIZE, ...TYPE, ...SURFACE, 'text']],
      ['Migrate, label', `${migM} > b`, `${mig} dt`, [...TYPE, 'text']],
      ['where it stands', `${migM} .t b`, `${mig} dd b`, [...TYPE, 'text']],
      ['its line', `${migM} .t small`, `${mig} dd small`, [...TYPE, 'text']],
      ['Open', `${migM} .btn`, '[data-home-migrate-row]', [...BOX_SIZE, ...TYPE, ...SURFACE, 'text']],
    ]);
  });
}
