/**
 * Migrate from Home Assistant against its mock (docs/design-handoff/home-migrate/index.html): Connect (the list and the
 * address and token), Bring in (with the folder as a zip from this computer) and its page after, Take over (the owner's and an admin's), what Home runs with Hand
 * back everything, What still needs Home Assistant with Start over (its tabs for Home Assistant's automations, entries
 * and maintenance jobs are this app's own), the card on Rooms, Settings' row and the page of a Home box below 2.23.
 * Light and dark at 1440×900; the steps also at 390 wide and in Dutch. Fixture mode's made-up home is not the mock's
 * (other rooms, counts and times), so the pictures can't be diffed pixel by pixel: each screen's parts are found in
 * both and measured (size, place, type and colour), and what only the data sets (a card's height, a count's width) is
 * left out. The app draws the mock's parts with the mock's class names (CSS modules), so a mock selector finds the same
 * part in the app; where a part has a name of its own there, the probe says so.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, openApp, readableInReference, settle, THEMES, type Theme, test } from './support/harness';

const MOCK_FILE = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const BASE = `/homebox/${BOX}`;
const PHONE = 390;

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
  | 'box-shadow';

/** One part: where it is in the mock, in the app (null: the mock's selector, by its class names), what must match. */
type Probe = readonly [label: string, mock: string, app: string | null, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];
const PRIMARY: readonly Prop[] = ['height', ...TYPE, 'background-color', 'border-top-left-radius'];

/** `.card .ch h3` in the mock is `[class*="_card_"] [class*="_ch_"] h3` in the app: CSS modules keep the name. */
function inApp(selector: string): string {
  return selector.replace(/\.([a-zA-Z][\w]*)/g, (_, name: string) => `[class*="_${name}_"]`);
}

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
  for (const [label, inMock, there, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, there ?? inApp(inMock), props);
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

interface View {
  theme: Theme;
  width?: number;
  lang?: 'en' | 'nl';
}

async function openMock(page: Page, screen: string, { theme, width = 1440, lang = 'en' }: View) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  const size = width < 720 ? 'phone' : 'desktop';
  await page.goto(
    `${pathToFileURL(MOCK_FILE).href}?screen=${screen}&theme=${theme}&width=${size}&lang=${lang}&shot=1`,
  );
  await page.evaluate(() => document.fonts.ready);
  await readableInReference(page);
}

interface Setup {
  role?: 'owner' | 'admin';
  /** Where the move stands in fixture mode (`createFakeHomeApp`'s scenarios). */
  migration: string;
  /** The Home API minor the Home box says; the move needs 2.23. */
  minor?: number;
}

/** The fixture app as the shared Home box's owner (or an admin), with the move where `migration` says. */
async function openMove(page: Page, path: string, view: View, { role = 'owner', migration, minor }: Setup) {
  await page.addInitScript(
    ([r, m, n]) => {
      localStorage.setItem('whombat:fixture-homeboxes', r as string);
      localStorage.setItem('whombat:fixture-home-migration', m as string);
      if (n !== null) localStorage.setItem('whombat:fixture-home-api', `2.${n}`);
    },
    [role, migration, minor ?? null] as const,
  );
  const lang = view.lang === 'nl' ? `${path.includes('?') ? '&' : '?'}lang=nl` : '';
  await openApp(page, { path: `${BASE}${path}${lang}`, theme: view.theme, width: view.width ?? 1440 });
}

/** Connect opens on the address and token: the person's Whombats are looked through once the person asks. */
async function askWhombats(page: Page) {
  await page.locator('[data-home-migrate-from-whombats]').click();
}

/** A page's head: the kicker, title and lead, and on a step the stepper. */
function head({ stepper = true, lead = true } = {}): Probe[] {
  const out: Probe[] = [
    ['kicker', '.page p.kick', null, [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'text']],
    [
      'title',
      '.page .ptop h1',
      null,
      [...BOX_SIZE, 'left', 'top', ...TYPE, 'letter-spacing', 'line-height', 'text'],
    ],
  ];
  if (lead) out.push(['lead', '.page p.lead', null, ['width', 'left', ...TYPE, 'line-height']]);
  if (stepper)
    out.push(
      ['stepper', '.page ol.stepper', null, [...BOX_SIZE, 'left', 'top']],
      [
        'stepper, this step',
        '.stepper li[aria-current] i',
        null,
        [...BOX_SIZE, ...TYPE, 'background-color', 'border-top-color'],
      ],
      ['stepper, this step’s name', '.stepper li[aria-current] span', null, [...TYPE, 'text']],
    );
  return out;
}

/** The foot of a step: its button, Later and Back. */
function foot({ back = true, later = true, primary = true } = {}): Probe[] {
  const out: Probe[] = [];
  if (primary)
    out.push([
      'the step’s button',
      '.wz-foot .btn.lg.pri',
      '[data-home-migrate-foot] [data-home-migrate-primary]',
      PRIMARY,
    ]);
  if (later)
    out.push([
      'Later',
      '.wz-foot .btn.lg.ghost',
      '[data-home-migrate-later]',
      [...BOX_SIZE, ...TYPE, 'background-color', 'text'],
    ]);
  if (back)
    out.push([
      'Back',
      '.wz-foot .btn.lg:not(.ghost):not(.pri)',
      '[data-home-migrate-back]',
      [...BOX_SIZE, 'left', ...TYPE, ...SURFACE, 'text'],
    ]);
  return out;
}

/** The first card of the page: where it is and how it looks, and its head. */
function firstCard(app = '.page .body section.card'): Probe[] {
  return [
    ['first card', '.page .body section.card', inApp(app), ['width', 'left', ...SURFACE, 'box-shadow']],
    ['its title', '.page .body section.card .ch h3', `${inApp(app)} ${inApp('.ch h3')}`, TYPE],
  ];
}

test.skip(!existsSync(MOCK_FILE), 'the design references are not in this checkout');

for (const theme of THEMES) {
  const view: View = { theme };

  test(`Connect: the Home Assistant the Whombats reach (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'connect', view);
    await openMove(page, '/migrate', view, { migration: 'not_started' });
    await askWhombats(page);
    await page.locator('[data-home-migrate-ha-state="works"]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ['list card', '.page .body section.card', null, ['width', 'left', 'top', ...SURFACE, 'box-shadow']],
      ['list title', '.card .ch h3', null, [...TYPE, 'text']],
      ['list line', '.card .ch small', null, TYPE],
      ['its name', '.pk.first .nm b', '[data-home-migrate-ha-state="works"] b', [...TYPE, 'text']],
      [
        'Works',
        '.pk.first .chip-st',
        '[data-home-migrate-ha-state="works"] [class*="_chipSt_"]',
        [...TYPE, 'background-color', 'text'],
      ],
      ['the folder line', '.cardline', '[data-home-migrate-folder]', [...TYPE, 'border-top-color']],
      [
        'the address and token',
        '.qlink',
        '[data-home-migrate-manual]',
        ['height', 'font-size', 'font-weight', 'text'],
      ],
      ['what Continue does', '.page p.what', null, ['width', 'font-size', 'color', 'line-height']],
      ...foot({ back: false }),
    ]);
    await mock.close();
  });

  test(`Connect: an address and token (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'connect-manual', view);
    await openMove(page, '/migrate?manual=true', view, { migration: 'not_started' });
    await page.locator('[data-home-migrate-ha-url]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ...firstCard(),
      [
        'the address',
        '.page .field input[type="url"], .page .field input:not([type="password"])',
        '[data-home-migrate-ha-url]',
        [...BOX_SIZE, ...SURFACE, 'font-size'],
      ],
      ['its label', '.page .field label', null, [...TYPE, 'text']],
      [
        'back to the list',
        '.qlink',
        '[data-home-migrate-from-whombats]',
        ['height', 'font-size', 'font-weight', 'text'],
      ],
      ...foot({ back: false }),
    ]);
    await mock.close();
  });

  test(`Bring in (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'bringin', view);
    await openMove(page, '/migrate', view, { migration: 'bring_in' });
    await page.locator('[data-home-migrate-primary="bring-in"]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ['what it read', '.page p.sub', null, ['left', 'top', ...TYPE, 'line-height']],
      ['the first two cards', '.page .body .two', null, ['width', 'left', 'top']],
      ['Rooms', '.page .body .two section.card', null, ['width', 'left', 'top', ...SURFACE]],
      ['its title', '.two section.card .ch h3', null, [...TYPE, 'text']],
      ['a floor', '.two section.card .flr.first', null, ['height', ...TYPE]],
      ['its name', '.two section.card .flr.first b', null, [...TYPE, 'text']],
      ['a room', '.two section.card .rmrow', null, ['height', ...TYPE, 'border-top-color']],
      ...foot(),
    ]);
    await mock.close();
  });

  // The mock draws no zip from this computer: its line is the mock's quiet line and its links the mock's quiet link.
  // Like the other quiet links, not their colour: the mock's `.app button` rule draws its quiet links in ink.
  test(`Bring in: the folder as a zip (${theme})`, async ({ page, context }) => {
    const quiet = await context.newPage();
    await openMock(quiet, 'bringin-done', view);
    const link = await context.newPage();
    await openMock(link, 'connect-manual', view);
    await openMove(page, '/migrate', view, { migration: 'bring_in' });
    await page.locator('[data-home-migrate-file-choose]').waitFor();
    await settle(page);
    const LINK: Prop[] = ['height', 'font-size', 'font-weight'];
    await compare(quiet, page, [
      ['the line', '.page .body > p.quiet', '[data-home-migrate-file] > p', [...TYPE, 'line-height']],
    ]);
    await compare(link, page, [
      ['Add the folder as a zip', '.qlink', '[data-home-migrate-file-choose]', LINK],
    ]);
    // An empty zip is enough for fixture mode's Home box, which reads it beside its own connection.
    const empty = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    await page
      .locator('[data-home-migrate-file-input]')
      .setInputFiles({ name: 'config.zip', mimeType: 'application/zip', buffer: empty });
    await page.locator('[data-home-migrate-file-leave-out]').waitFor();
    await settle(page);
    await compare(link, page, [
      ['Choose another zip', '.qlink', '[data-home-migrate-file-choose]', LINK],
      ['Leave the zip out', '.qlink', '[data-home-migrate-file-leave-out]', LINK],
    ]);
    await expect(page.locator('[data-home-migrate-step="bring_in"]')).toBeVisible();
    await quiet.close();
    await link.close();
  });

  test(`brought in, with Home's guesses (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'bringin-done', view);
    await openMove(page, '/migrate?step=brought_in', view, { migration: 'shadow' });
    await page.locator('[data-home-migrate-guess]').first().waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ['a guess', '.gs', '[data-home-migrate-guess]', ['width', ...SURFACE, ...PAD]],
      [
        'its Change',
        '.gs .btn',
        '[data-home-migrate-guess] [class*="_btn_"]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      ['until you take over', '.page .body > p.quiet', null, [...TYPE, 'text']],
      ...foot(),
    ]);
    await mock.close();
  });

  test(`Take over (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'takeover', view);
    await openMove(page, '/migrate', view, { migration: 'shadow' });
    await page.locator('[data-home-migrate-take]').first().waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ...firstCard(),
      ['control', '.trw.first', '[data-home-migrate-take]', ['width', 'height', ...PAD]],
      [
        'its number',
        '.trw.first .nb',
        '[data-home-migrate-take] [class*="_nb_"]',
        [...BOX_SIZE, ...TYPE, 'border-top-color'],
      ],
      ['its name', '.trw.first .tn b', '[data-home-migrate-take] [class*="_tn_"] b', [...TYPE, 'text']],
      [
        'its line',
        '.trw.first .tn small',
        '[data-home-migrate-take] [class*="_tn_"] small',
        [...TYPE, 'text'],
      ],
      ...foot(),
    ]);
    await mock.close();
  });

  test(`Take over, for an admin (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'takeover-admin', view);
    await openMove(page, '/migrate', view, { role: 'admin', migration: 'shadow' });
    await page.locator('[data-home-migrate-owner-only]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head(),
      ['only the owner', '.wz-foot .note.owner', '[data-home-migrate-owner-only]', [...TYPE, 'text']],
      ...foot({ primary: false }),
    ]);
    await mock.close();
  });

  test(`Home runs it, with Hand back (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'takeover-done', view);
    await openMove(page, '/migrate', view, { migration: 'done' });
    await page.locator('[data-home-migrate-hand-back]').first().waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head({ stepper: false, lead: false }),
      ['since', '.page p.sub', null, ['left', 'top', ...TYPE]],
      ...firstCard(),
      ['Hand back', '.trw .btn', '[data-home-migrate-hand-back]', [...BOX_SIZE, ...TYPE, ...SURFACE, 'text']],
      [
        'Hand back everything',
        '.card.endrow:last-child .btn',
        '[data-home-migrate-everything]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
    ]);
    await mock.close();
  });

  test(`Hand back everything, asked once (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'handback', view);
    await openMove(page, '/migrate', view, { migration: 'done' });
    await page.locator('[data-home-migrate-everything]').click();
    await page.locator('[data-home-migrate-dialog]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ['the dialog', '.dlg', '[data-home-migrate-dialog]', [...BOX_SIZE, 'left', 'top', ...SURFACE, ...PAD]],
      ['its title', '.dlg h2', '[data-home-migrate-dialog] h2', [...TYPE, 'text']],
      ['what goes back', '.dlg .dl', '[data-home-migrate-dialog] [class*="_dl_"]', [...BOX_SIZE, ...SURFACE]],
      [
        'Hand back everything',
        '.dlg .dacts .btn.pri',
        '[data-home-migrate-everything-confirm]',
        [...BOX_SIZE, ...PRIMARY, 'text'],
      ],
    ]);
    await mock.close();
  });

  test(`What still needs Home Assistant (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'status', view);
    await openMove(page, '/migrate?status=true', view, { migration: 'done' });
    await page.locator('[data-home-migrate-start-over]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head({ stepper: false }),
      ['Home’s AI', '.page .body section.card', '[data-home-migrate-ai]', ['width', 'left', ...SURFACE]],
      [
        'its title',
        '.page .body section.card .tx b',
        '[data-home-migrate-ai] [class*="_tx_"] b',
        [...TYPE, 'text'],
      ],
      [
        'Bring in again',
        '.page .body section.card:last-child .btn',
        '[data-home-migrate-again]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
      [
        'Start over',
        '.page .body section.card:last-child .sorow:last-child .btn, .page .body section.card:last-child > div:last-child .btn',
        '[data-home-migrate-start-over]',
        ['height', ...TYPE, ...SURFACE, 'text'],
      ],
    ]);
    // Beside it, tabs the mock doesn't draw: Home Assistant's automations, entries and maintenance jobs.
    const tabs = page.locator('[data-home-migrate-step="status"] > [role="tablist"] [role="tab"]');
    await expect(tabs).toHaveCount(4);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await mock.close();
  });

  test(`Start over, asked once (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'startover', view);
    await openMove(page, '/migrate?status=true', view, { migration: 'done' });
    await page.locator('[data-home-migrate-start-over]').click();
    await page.locator('[data-home-migrate-start-over-sure]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ['the dialog', '.dlg', '[data-home-migrate-dialog]', ['width', 'left', ...SURFACE, ...PAD]],
      ['its title', '.dlg h2', '[data-home-migrate-dialog] h2', [...TYPE, 'text']],
      [
        'it hands back first',
        '.dlg .rnote',
        '[data-home-migrate-dialog] [class*="_rnote_"]',
        [...TYPE, 'background-color'],
      ],
      [
        'Start over',
        '.dlg .dacts .btn.pri',
        '[data-home-migrate-start-over-confirm]',
        [...BOX_SIZE, ...PRIMARY, 'text'],
      ],
    ]);
    await mock.close();
  });

  test(`the card on Rooms while Home only reads (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'home', view);
    await openMove(page, '/rooms', view, { migration: 'shadow' });
    await page.locator('[data-home-migrate-card="reads"]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ['the card', '.card.mig', '[data-home-migrate-card="reads"]', ['height', ...SURFACE, ...PAD]],
      [
        'its mark',
        '.card.mig .ic',
        '[data-home-migrate-card="reads"] [class*="_ic_"]',
        [...BOX_SIZE, 'background-color'],
      ],
      [
        'its title',
        '.card.mig .tx b',
        '[data-home-migrate-card="reads"] [class*="_tx_"] b',
        [...TYPE, 'text'],
      ],
      [
        'its line',
        '.card.mig .tx small',
        '[data-home-migrate-card="reads"] [class*="_tx_"] small',
        [...TYPE, 'text'],
      ],
      [
        'Go on',
        '.card.mig .btn',
        '[data-home-migrate-card-open]',
        [...BOX_SIZE, ...TYPE, ...SURFACE, 'text'],
      ],
    ]);
    await mock.close();
  });

  test(`the page of a Home box that updates first (${theme})`, async ({ page, context }) => {
    const mock = await context.newPage();
    await openMock(mock, 'old-box', view);
    await openMove(page, '/migrate', view, { migration: 'shadow', minor: 22 });
    await page.locator('[data-home-migrate="old"]').waitFor();
    await settle(page);
    await compare(mock, page, [
      ...head({ stepper: false }),
      [
        'the Home box',
        '.page .body section.card',
        '[data-home-migrate="old"]',
        ['width', 'left', 'top', ...SURFACE],
      ],
      ['its name', '.card .shead b', '[data-home-migrate="old"] [class*="_shead_"] b', [...TYPE, 'text']],
      ...foot({ later: false, primary: false }),
    ]);
    await mock.close();
  });
}

/** The steps at a phone's width: the step's bar instead of the stepper, and the button across the page. */
for (const [screen, path, migration, ready] of [
  ['connect', '/migrate', 'not_started', '[data-home-migrate-ha-state="works"]'],
  ['bringin', '/migrate', 'bring_in', '[data-home-migrate-primary="bring-in"]'],
  ['takeover', '/migrate', 'shadow', '[data-home-migrate-take]'],
] as const) {
  test(`${screen} at ${PHONE} wide`, async ({ page, context }) => {
    const view: View = { theme: 'light', width: PHONE };
    const mock = await context.newPage();
    await openMock(mock, screen, view);
    await openMove(page, path, view, { migration });
    if (screen === 'connect') await askWhombats(page);
    await page.locator(ready).first().waitFor();
    await settle(page);
    await compare(mock, page, [
      ['kicker', '.page p.kick', null, [...TYPE, 'text']],
      ['title', '.page .ptop h1', null, ['width', 'left', ...TYPE, 'line-height', 'text']],
      ['the step', '.page .pstep', null, ['width', 'left']],
      ['its line', '.page .pstep small', null, [...TYPE, 'text']],
      ['first card', '.page .body section.card', null, ['width', 'left', ...SURFACE]],
      [
        'the step’s button',
        '.wz-foot .btn.lg.pri',
        '[data-home-migrate-foot] [data-home-migrate-primary]',
        ['width', 'left', ...PRIMARY],
      ],
    ]);
    await mock.close();
  });
}

/** The steps and What still needs Home Assistant in Dutch: the same words as the mock's. */
for (const [screen, path, migration, ready, stepper] of [
  ['connect', '/migrate', 'not_started', '[data-home-migrate-ha-state="works"]', true],
  ['bringin', '/migrate', 'bring_in', '[data-home-migrate-primary="bring-in"]', true],
  ['bringin-done', '/migrate?step=brought_in', 'shadow', '[data-home-migrate-guess]', true],
  ['takeover', '/migrate', 'shadow', '[data-home-migrate-take]', true],
  ['status', '/migrate?status=true', 'done', '[data-home-migrate-start-over]', false],
] as const) {
  test(`${screen} in Dutch`, async ({ page, context }) => {
    const view: View = { theme: 'light', lang: 'nl' };
    const mock = await context.newPage();
    await openMock(mock, screen, view);
    await openMove(page, path, view, { migration });
    if (screen === 'connect') await askWhombats(page);
    await page.locator(ready).first().waitFor();
    await settle(page);
    const probes: Probe[] = [...head({ stepper })];
    if (stepper)
      probes.push(['Later', '.wz-foot .btn.lg.ghost', '[data-home-migrate-later]', ['width', 'text']]);
    await compare(mock, page, probes);
    await mock.close();
  });
}
