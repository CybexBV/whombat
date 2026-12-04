/**
 * Whombat House on the web (milestone 1a, step 2) compared against `docs/design-handoff/house/house.html`
 * at 1440 wide in light and dark themes:
 * - `#sam-1`: Sam's House page, the whole page height (summary line, For you, Rooms by group, Doors and gates,
 *   Technical), and For you's edit mode
 * - `#sam-1-down`: Home Assistant not answering, the whole page height
 * - `#setup-1`: setting up a house, the whole page height
 * - Sheets and dialogs at 1440×900: the Keuken and Mara room sheets, House settings, Technical, “Add to For you”,
 *   and the door's confirm
 *
 * Deliberate deviations, the only masks and renames:
 * - The sidebar (`mainRegion`: the app has the one-agent shell's sidebar).
 * - Lucide icons and the assistant's avatar (`deviationMasks`: `svg.lucide`, `[data-avatar]`).
 * - The assistant is Neo in the fixture world (`renameInReference`; docs/decisions/house.md HOU-78).
 * - The Technical tile is named “Technical” for all it holds, where the reference says “Verwarming” (HOU-77);
 *   renamed in the reference. Its lines are live readings where the reference has fixed words, and so are the
 *   Technical row's line and the Technical sheet's subtitle, built from the house's own devices (HOU-83):
 *   `[data-house-live]`, each to its own edge.
 * - Step 2 has no scenes, so For you's edit hint doesn't offer one (HOU-82); renamed in the reference.
 * - House settings: members' rows are step 1b (HOU-80), so the reference's member rows and their note are hidden.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import {
  deviationMasks,
  elementMasks,
  expect,
  expectMatch,
  HEIGHT,
  mainRegion,
  openApp,
  type Rect,
  renameInReference,
  settle,
  THEMES,
  type Theme,
  test,
} from './support/harness';

const HOUSE_REF_PATH = resolve(REPO_ROOT, 'docs/design-handoff/house/house.html');
const HAS_REF = existsSync(HOUSE_REF_PATH);
const WIDTH = 1440;
const BUDGET = 0.05;

/** The reference's words the fixture world says differently, on purpose (see the header). */
const REFERENCE_WORDS: Readonly<Record<string, string>> = {
  Dusty: 'Neo',
  'a room, a light, a scene or a door': 'a room, a light or a door',
  // The Technical tile is named for all it holds, as the section and the sheet are.
  Verwarming: 'Technical',
};

type HouseFixture = 'seeded' | 'down' | 'setup';

async function openHouseApp(page: Page, path: string, fixture: HouseFixture, theme: Theme): Promise<void> {
  await page.addInitScript((kind) => {
    localStorage.setItem('whombat:fixture-house', kind);
    // The sidebar remembers each burrow's last House answer; start every page without one.
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('whombat:house-status:')) localStorage.removeItem(key);
    }
  }, fixture);
  await openApp(page, { path, theme });
}

/**
 * Opens the reference at `hash` in `theme`, without the mock's own chrome. With `fullHeight` the frame grows to its
 * content instead of scrolling inside 900px, so the whole page compares.
 */
async function openHouseReference(
  page: Page,
  hash: string,
  theme: Theme,
  options: { fullHeight?: boolean; action?: (p: Page) => Promise<void> } = {},
): Promise<void> {
  await page.setViewportSize({ width: WIDTH, height: HEIGHT });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`file://${HOUSE_REF_PATH}#${hash}`);
  await page.waitForSelector('.app.web');
  await page.locator(`#seg-theme button[data-v="${theme}"]`).click();
  // A style tag rather than inline styles, so the mock's re-renders keep the frameless layout.
  await page.addStyleTag({
    content: `
      .mockbar, .notes { display: none !important; }
      .stage { max-width: none !important; margin: 0 !important; justify-content: flex-start !important; }
      .app.web { border: 0 !important; border-radius: 0 !important; box-shadow: none !important; width: ${WIDTH}px !important; height: ${HEIGHT}px !important; }
      ${
        options.fullHeight
          ? `.app.web { height: auto !important; min-height: 100vh !important; }
             .app.web .shell { height: auto !important; min-height: 100vh !important; }
             .app.web .pane { overflow: visible !important; }`
          : ''
      }
    `,
  });
  await renameInReference(page, REFERENCE_WORDS);
  if (options.action) await options.action(page);
}

/** How tall the reference's frame is once it grows to its content. */
async function referenceHeight(page: Page): Promise<number> {
  return page.evaluate(() => Math.ceil(document.querySelector('.app.web')?.scrollHeight ?? 0));
}

/** How tall the House screen is, from the top of the page to the end of its scrolling column. */
async function appHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const screen = document.querySelector('[data-screen^="house"]');
    let el: HTMLElement | null = screen instanceof HTMLElement ? screen : null;
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    if (!el) return document.documentElement.scrollHeight;
    return Math.ceil(el.getBoundingClientRect().top + el.scrollHeight);
  });
}

/** Grows both pages to the taller of the two, so a page longer or shorter than the reference shows in the diff. */
async function matchHeights(app: Page, reference: Page): Promise<number> {
  const height = Math.max(HEIGHT, await appHeight(app), await referenceHeight(reference));
  await app.setViewportSize({ width: WIDTH, height });
  await reference.setViewportSize({ width: WIDTH, height });
  await settle(app);
  await settle(reference, 150);
  return height;
}

/** The documented masks: Lucide icons, the assistant's avatar, and the Technical tile's live lines. */
async function houseMasks(page: Page, region: Rect): Promise<Rect[]> {
  return [
    ...(await deviationMasks(page, region, { icons: true, avatars: true, logos: true, pad: 2 })),
    ...(await elementMasks(page.locator('[data-house-live]'), region, 2)),
  ];
}

/** Puts the House column back at its top: the reference's sheets open over an unscrolled page. */
async function scrollHouseToTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const screen = document.querySelector('[data-screen^="house"]');
    let el: HTMLElement | null = screen instanceof HTMLElement ? screen : null;
    while (el && !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    if (el) el.scrollTop = 0;
    window.scrollTo(0, 0);
  });
}

async function waitForHousePage(page: Page): Promise<void> {
  await page.getByRole('heading', { name: 'House', level: 1 }).waitFor();
  await page.getByText('Keuken').first().waitFor();
  await settle(page);
}

test.describe('Whombat House visual comparison against house.html', () => {
  test.skip(!HAS_REF, 'house.html design reference is not present');

  for (const theme of THEMES) {
    for (const [title, hash, fixture, path, ready] of [
      ['#sam-1 House page', 'sam-1', 'seeded', '/house', 'Keuken'],
      ['#sam-1-down source not answering', 'sam-1-down', 'down', '/house', /Home Assistant isn’t answering/],
      ['#setup-1 setting up', 'setup-1', 'setup', '/house/setup', 'Poort relais'],
    ] as const) {
      test(`${title}, whole page (${theme})`, async ({ page, context }, testInfo) => {
        await openHouseApp(page, path, fixture, theme);
        await page.getByText(ready).first().waitFor();
        await settle(page);

        const refPage = await context.newPage();
        await openHouseReference(refPage, hash, theme, { fullHeight: true });
        const height = await matchHeights(page, refPage);
        const reference = await refPage.screenshot();
        await refPage.close();

        const region = mainRegion(WIDTH, height);
        const masks = await houseMasks(page, region);
        await expectMatch(testInfo, {
          name: `house-${hash}-${theme}`,
          reference,
          mine: await page.screenshot(),
          region,
          masks,
          budget: BUDGET,
        });
      });
    }

    test(`#sam-1 the Technical tile's live lines fit without cutting (${theme})`, async ({ page }) => {
      // Masked in the comparisons above, so measured here: a cut line ends in “…” where its text overflows.
      for (const fixture of ['seeded', 'down'] as const) {
        await openHouseApp(page, '/house', fixture, theme);
        await waitForHousePage(page);
        const tile = page
          .locator('div', { has: page.getByRole('button', { name: 'Technical', exact: true }) })
          .last();
        const lines = tile.locator('[data-house-live]');
        expect(await lines.count()).toBeGreaterThan(0);
        for (const line of await lines.all()) {
          const fits = await line.evaluate((el) => el.scrollWidth <= el.clientWidth);
          expect(fits, `${fixture}: “${await line.textContent()}” is cut`).toBe(true);
        }
      }
    });

    test(`#sam-1 For you's edit mode, whole page (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house', 'seeded', theme);
      await waitForHousePage(page);
      await page.getByRole('button', { name: 'Change' }).first().click();
      await page.getByText(/At most eight tiles/).waitFor();
      await settle(page);

      const refPage = await context.newPage();
      await openHouseReference(refPage, 'sam-1', theme, {
        fullHeight: true,
        action: async (p) => {
          await p.locator('[data-act="edit"]').first().click();
          await p.waitForSelector('.tiles.editing');
        },
      });
      const height = await matchHeights(page, refPage);
      const reference = await refPage.screenshot();
      await refPage.close();

      const region = mainRegion(WIDTH, height);
      const masks = await houseMasks(page, region);
      await expectMatch(testInfo, {
        name: `house-edit-${theme}`,
        reference,
        mine: await page.screenshot(),
        region,
        masks,
        budget: BUDGET,
      });
    });

    const sheets: {
      name: string;
      title: string;
      open: (p: Page) => Promise<void>;
      openReference: (p: Page) => Promise<void>;
      reference?: (p: Page) => Promise<void>;
    }[] = [
      {
        name: 'room-keuken',
        title: 'Keuken room sheet',
        open: async (p) => {
          await p
            .getByRole('button', { name: /^Keuken/ })
            .first()
            .click();
          await p.getByRole('dialog', { name: 'Keuken' }).waitFor();
          await p.getByText('Spots').waitFor();
        },
        openReference: async (p) => {
          await p.locator('[data-act="room"][data-id="keuken"]').first().click();
          await p.waitForSelector('.sheet');
        },
      },
      {
        name: 'room-mara',
        title: 'Mara’s room sheet: blinds and temperature',
        open: async (p) => {
          await p.getByRole('button', { name: /^Mara/ }).first().click();
          await p.getByRole('dialog', { name: 'Mara' }).waitFor();
          await p.getByText('Dakraam').waitFor();
        },
        openReference: async (p) => {
          await p.locator('[data-act="room"][data-id="mara"]').first().click();
          await p.waitForSelector('.sheet');
        },
      },
      {
        name: 'technical',
        title: 'Technical sheet',
        open: async (p) => {
          await p.getByRole('button', { name: 'More detail' }).last().click();
          await p.getByRole('dialog', { name: 'Technical' }).getByText('Thuisbatterij').waitFor();
          // The Technical row is below the fold, so clicking it scrolled the page.
          await scrollHouseToTop(p);
        },
        openReference: async (p) => {
          await p.locator('.techrow [data-act="tech"]').click();
          await p.waitForSelector('.sheet');
        },
      },
      {
        name: 'pick',
        title: '“Add to For you”',
        open: async (p) => {
          await p.getByRole('button', { name: 'Change' }).first().click();
          await p.getByRole('button', { name: 'Add' }).click();
          await p.getByRole('dialog', { name: 'Add to For you' }).waitFor();
          await p.getByText('Woonkamer').first().waitFor();
        },
        openReference: async (p) => {
          await p.locator('[data-act="edit"]').first().click();
          await p.locator('[data-act="pick"]').click();
          await p.waitForSelector('.sheet');
        },
      },
      {
        name: 'door-confirm',
        title: 'the gate’s confirm',
        open: async (p) => {
          await p.getByRole('button', { name: 'Open', exact: true }).first().click();
          await p.getByRole('alertdialog').waitFor();
        },
        openReference: async (p) => {
          await p.locator('[data-act="door"][data-id="poort"][data-a="open"]').first().click();
          await p.waitForSelector('.dialog');
        },
      },
      {
        name: 'settings',
        title: 'House settings',
        open: async (p) => {
          await p.getByRole('button', { name: 'House settings' }).click();
          await p.getByRole('dialog', { name: 'House settings' }).waitFor();
          await p.getByText('18 rooms in 4 groups').waitFor();
        },
        openReference: async (p) => {
          await p.locator('[data-act="settings"]').first().click();
          await p.waitForSelector('.sheet');
          // Members' rows are step 1b: hide the reference's member rows and their note.
          await p.evaluate(() => {
            for (const el of document.querySelectorAll<HTMLElement>('.sheet .ctl')) {
              if (/\b(Anna|Mara|Tijn|Noor)\b/.test(el.querySelector('b')?.textContent ?? '')) {
                el.style.display = 'none';
              }
            }
            for (const hint of document.querySelectorAll<HTMLElement>('.sheet .hint')) {
              if (hint.textContent?.includes('Settings → People')) hint.style.display = 'none';
            }
          });
        },
      },
    ];

    for (const sheet of sheets) {
      test(`#sam-1 ${sheet.title} (${theme})`, async ({ page, context }, testInfo) => {
        await openHouseApp(page, '/house', 'seeded', theme);
        await waitForHousePage(page);
        await sheet.open(page);
        await settle(page);

        const refPage = await context.newPage();
        await openHouseReference(refPage, 'sam-1', theme, { action: sheet.openReference });
        await settle(refPage, 150);
        const reference = await refPage.screenshot();
        await refPage.close();

        const region = mainRegion(WIDTH, HEIGHT);
        const masks = await houseMasks(page, region);
        await expectMatch(testInfo, {
          name: `house-${sheet.name}-${theme}`,
          reference,
          mine: await page.screenshot(),
          region,
          masks,
          budget: BUDGET,
        });
      });
    }
  }
});
