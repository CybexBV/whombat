/**
 * The room-first page against its design reference (docs/design-handoff/home-room/index.html), in both themes, at the
 * desktop's 1440 and a phone's 390: the parts' sizes, places, type and surfaces match the mock's. Then the page at
 * 320px with text at 200 %: nothing scrolls sideways and every control of the room-first parts keeps a 44px target
 * (the room's other rows below keep the existing page's design). Fixture mode's made-up
 * living room plays the mock's stories (`whombat:fixture-home-room`), seen by Teo, a member, on 12 December at 22:01.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, settle, THEMES, type Theme, test } from './support/harness';

const MOCK_FILE = resolve(REPO_ROOT, 'docs/design-handoff/home-room/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const ROOM = `/homebox/${BOX}/rooms/living-room`;
// The mock's evening: Good night at 22:00, the wall switch at 22:01, Europe/Amsterdam.
const NOW = new Date('2026-12-12T21:01:30Z');

type Prop =
  | 'width'
  | 'height'
  | 'left'
  | 'top'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left';

type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];

const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const PLACE: readonly Prop[] = ['left', 'top'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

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
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

/**
 * Sizes and type within half a pixel. Places within the frame's own difference: the app's top bar on a phone and its
 * sidebar's own rows sit above the page, so places compare from the page's title down (`offset`).
 */
async function compare(mock: Page, app: Page, probes: readonly Probe[], offset = { mock: 0, app: 0 }) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      let w = want[p];
      let g = got[p];
      if (p === 'top' && typeof w === 'number' && typeof g === 'number') {
        w -= offset.mock;
        g -= offset.app;
      }
      if (typeof w === 'number' && typeof g === 'number')
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the mock's ${w}`).toBeLessThanOrEqual(1);
      else expect.soft(g, `${label}: ${p}`).toBe(w);
    }
  }
}

async function openMock(page: Page, query: string, theme: Theme, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MOCK_FILE).href}?shot=1&theme=${theme}&${query}`);
  await page.evaluate(() => document.fonts.ready);
}

async function openRoom(page: Page, story: string, theme: Theme, width: number, search = '') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([t, s]) => {
      localStorage.setItem('whombat:theme', t);
      localStorage.setItem('whombat:fixture-homeboxes', 'member');
      localStorage.setItem('whombat:fixture-home-room', s);
    },
    [theme, story] as const,
  );
  await page.clock.setFixedTime(NOW);
  await page.goto(`${ROOM}${search}`);
  await page.locator('[data-room-page] h1').filter({ hasText: 'Living room' }).waitFor();
  await page.locator('[data-hero]').waitFor();
  await settle(page);
}

const top = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => el.getBoundingClientRect().top);

const ROOM_PROBES: readonly Probe[] = [
  ['title', 'main h1', '[data-room-page] h1', [...TYPE, 'height']],
  [
    'Good night',
    '[data-action="night"]',
    '[data-room-page] [aria-label="Good night results"]',
    [...BOX_SIZE, ...SURFACE, 'top'],
  ],
  ['Room tab', 'nav [aria-current]', '[data-room-page] nav [aria-current]', [...BOX_SIZE, ...TYPE, ...PLACE]],
  [
    'Right now',
    '.hero',
    '[data-hero]',
    [...BOX_SIZE, ...PLACE, 'border-top-color', 'border-top-left-radius'],
  ],
  ['Right now title', '.hero h2', '[data-hero] h2', [...TYPE, ...PLACE]],
  ['why', '.hero p', '[data-hero] p', [...TYPE, ...PLACE]],
  ['Turn off', '.hero .primary', '[data-hero] button', [...BOX_SIZE, ...SURFACE, ...PLACE]],
  [
    'Lights',
    '.grid > .list',
    '[data-room-lights]',
    [...BOX_SIZE, ...PLACE, ...SURFACE, 'padding-top', 'padding-left'],
  ],
  ['a light', '.device', '[data-room-lights] [data-target]', [...BOX_SIZE, ...PLACE]],
  ['its switch', '.switch', '[data-room-lights] [role="switch"]', [...BOX_SIZE, ...PLACE]],
  ['Recent activity', '.log', '[data-room-activity]', [...BOX_SIZE, ...PLACE]],
  ['a time', '.log time', '[data-room-activity] time', [...TYPE, ...PLACE]],
];

const SHEET_PROBES: readonly Probe[] = [
  ['sheet', 'dialog', '[role="dialog"]', [...BOX_SIZE, ...PLACE, ...SURFACE]],
  ['sheet title', 'dialog h2', '[role="dialog"] h2', [...TYPE, ...PLACE]],
  ['a result', 'dialog .device', '[role="dialog"] [data-target]', [...BOX_SIZE, ...PLACE]],
  [
    'its action',
    'dialog .primary',
    '[role="dialog"] [data-sheet-actions] button:last-child',
    [...BOX_SIZE, ...SURFACE, ...PLACE],
  ],
];

test.skip(!existsSync(MOCK_FILE), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const width of [1440, 390]) {
    test(`the room matches its reference at ${width} (${theme})`, async ({ page, context }) => {
      const mock = await context.newPage();
      await openMock(mock, 'screen=room&state=wall', theme, width);
      await openRoom(page, 'wall', theme, width);
      const offset = { mock: await top(mock, 'main h1'), app: await top(page, '[data-room-page] h1') };
      await compare(mock, page, ROOM_PROBES, offset);
    });

    test(`Good night's results match their reference at ${width} (${theme})`, async ({ page, context }) => {
      const mock = await context.newPage();
      await openMock(mock, 'screen=results&state=offline', theme, width);
      await openRoom(page, 'offline', theme, width);
      await page.getByRole('button', { name: 'Good night results' }).click();
      await page.getByRole('dialog').waitFor();
      await settle(page);
      await compare(mock, page, SHEET_PROBES);
    });
  }
}

test('reads at 320px with text at 200 %: nothing scrolls sideways, every control a touch target', async ({
  page,
}) => {
  await openRoom(page, 'wall', 'light', 320);
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await settle(page);
  for (const show of ['', '?show=activity']) {
    if (show) {
      await page.goto(`${ROOM}${show}`);
      await page.locator('[data-room-activity="all"]').waitFor();
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      await settle(page);
    }
    const overflow = await page.evaluate(() => {
      const root = document.querySelector('[data-room-page]') as HTMLElement;
      const wide = [
        ...root.querySelectorAll<HTMLElement>(':scope > :not([data-room-rest]) *, :scope > *'),
      ].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5 && !el.closest('svg'));
      return wide.map((el) => `${el.tagName}.${el.className}`).slice(0, 5);
    });
    expect(overflow, `nothing wider than the screen${show}`).toEqual([]);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-room-page] button, [data-room-page] a')]
        // The room's other rows keep the existing page's own design.
        .filter((el) => el.offsetParent !== null && !el.closest('[data-room-rest]'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.height < 44 || r.width < 44;
        })
        .map((el) => el.textContent?.trim() || el.getAttribute('aria-label')),
    );
    expect(small, `touch targets${show}`).toEqual([]);
  }
});
