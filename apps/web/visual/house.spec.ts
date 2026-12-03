/**
 * Whombat House on the web (milestone 1a, step 2) compared against `docs/design-handoff/house/house.html`
 * at 1440×900 in light and dark themes:
 * - `#sam-1`: Sam's House main page (summary line, For you, Rooms by group, Doors & gates, Technical)
 * - `#sam-1-down`: Home Assistant not answering banner and dimmed HA rooms while Victron stays live
 * - `#setup-1`: First-time setup (sources, Rooms & groups chips, Needs a word switches)
 * - Keuken room sheet: lights with why-on causes, blinds, climate
 * - House settings sheet: Sources, Rooms & devices, Comfort, People (HA users), Remove House
 *
 * Deliberate deviations masked/normalised:
 * - Sidebar shell (`mainRegion`: the real app uses the one-agent shell sidebar).
 * - Lucide icons (`svg.lucide`) vs hand-drawn inline SVGs in `house.html`.
 * - Assistant name (`Dusty` in `house.html` renamed to `Neo`, the fixture world's assistant name).
 * - House settings: members' permissions rows (`Who can use what`) are deferred to step 1b, so those
 *   two rows are hidden in the reference when comparing the step-1a settings sheet.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { REPO_ROOT } from '@whombat/visual-tools';
import {
  deviationMasks,
  expectMatch,
  HEIGHT,
  mainRegion,
  openApp,
  type Rect,
  settle,
  THEMES,
  type Theme,
  test,
} from './support/harness';

const HOUSE_REF_PATH = resolve(REPO_ROOT, 'docs/design-handoff/house/house.html');
const HAS_REF = existsSync(HOUSE_REF_PATH);

type HouseFixture = 'seeded' | 'down' | 'setup';

async function openHouseApp(page: Page, path: string, fixture: HouseFixture, theme: Theme): Promise<void> {
  await page.addInitScript((kind) => {
    localStorage.setItem('whombat:fixture-house', kind);
    localStorage.removeItem('whombat:house-status:v1');
  }, fixture);
  await openApp(page, { path, theme });
}

async function openHouseReference(
  page: Page,
  hash: string,
  theme: Theme,
  action?: (p: Page) => Promise<void>,
): Promise<Buffer> {
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`file://${HOUSE_REF_PATH}#${hash}`);
  await page.waitForSelector('.app.web');
  if (theme === 'dark') {
    await page.locator('#seg-theme button[data-v="dark"]').click();
  } else {
    await page.locator('#seg-theme button[data-v="light"]').click();
  }
  // Inject CSS instead of inline styles so house.html's `render()` re-renders keep the frameless 1440x900 layout.
  await page.addStyleTag({
    content: `
      .mockbar, .notes { display: none !important; }
      .stage { max-width: none !important; margin: 0 !important; justify-content: flex-start !important; }
      .app.web { border: 0 !important; border-radius: 0 !important; box-shadow: none !important; width: 1440px !important; height: 900px !important; }
    `,
  });
  await page.evaluate(() => {
    // Rename Dusty -> Neo (the fixture world's assistant name).
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      if (node.nodeValue?.includes('Dusty')) {
        node.nodeValue = node.nodeValue.replaceAll('Dusty', 'Neo');
      }
      if (node.nodeValue === 'D' && node.parentElement?.classList.contains('dusty')) {
        node.nodeValue = 'N';
      }
      node = walker.nextNode();
    }
  });
  if (action) await action(page);
  // Re-apply Dusty -> Neo for sheets opened after initial render.
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      if (node.nodeValue?.includes('Dusty')) {
        node.nodeValue = node.nodeValue.replaceAll('Dusty', 'Neo');
      }
      if (node.nodeValue === 'D' && node.parentElement?.classList.contains('dusty')) {
        node.nodeValue = 'N';
      }
      node = walker.nextNode();
    }
  });
  await settle(page, 150);
  return page.screenshot();
}

const REGION: Rect = mainRegion(1440, HEIGHT);

test.describe('Whombat House visual comparison against house.html', () => {
  test.skip(!HAS_REF, 'house.html design reference is not present');

  for (const theme of THEMES) {
    test(`#sam-1 main House page (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house', 'seeded', theme);
      await page.getByRole('heading', { name: 'House', level: 1 }).waitFor();
      await page.getByText('Keuken').first().waitFor();
      await settle(page);

      const refPage = await context.newPage();
      const reference = await openHouseReference(refPage, 'sam-1', theme);
      await refPage.close();

      const masks = await deviationMasks(page, REGION, { icons: true, avatars: true, logos: true, pad: 2 });
      const mine = await page.screenshot();
      await expectMatch(testInfo, {
        name: `house-sam-1-${theme}`,
        reference,
        mine,
        region: REGION,
        masks,
        budget: 0.5,
      });
    });

    test(`#sam-1-down source not answering (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house', 'down', theme);
      await page.getByText(/Home Assistant isn’t answering/).waitFor();
      await settle(page);

      const refPage = await context.newPage();
      const reference = await openHouseReference(refPage, 'sam-1-down', theme);
      await refPage.close();

      const masks = await deviationMasks(page, REGION, { icons: true, avatars: true, logos: true, pad: 2 });
      const mine = await page.screenshot();
      await expectMatch(testInfo, {
        name: `house-sam-1-down-${theme}`,
        reference,
        mine,
        region: REGION,
        masks,
        budget: 0.5,
      });
    });

    test(`#setup-1 first-time setup (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house/setup', 'setup', theme);
      await page.getByText('Home Assistant · Thuis').waitFor();
      await page.getByText('Poort relais').waitFor();
      await settle(page);

      const refPage = await context.newPage();
      const reference = await openHouseReference(refPage, 'setup-1', theme);
      await refPage.close();

      const masks = await deviationMasks(page, REGION, { icons: true, avatars: true, logos: true, pad: 2 });
      const mine = await page.screenshot();
      await expectMatch(testInfo, {
        name: `house-setup-1-${theme}`,
        reference,
        mine,
        region: REGION,
        masks,
        budget: 0.5,
      });
    });

    test(`#sam-1 Keuken room sheet (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house', 'seeded', theme);
      await page.getByRole('heading', { name: 'House', level: 1 }).waitFor();
      await page
        .getByRole('button', { name: /Keuken/ })
        .first()
        .click();
      await page.getByRole('dialog', { name: 'Keuken' }).waitFor();
      await page.getByText('Spots').waitFor();
      await settle(page);

      const refPage = await context.newPage();
      const reference = await openHouseReference(refPage, 'sam-1', theme, async (p) => {
        await p.locator('[data-act="room"][data-id="keuken"]').first().click();
        await p.waitForSelector('.sheet');
      });
      await refPage.close();

      const masks = await deviationMasks(page, REGION, { icons: true, avatars: true, logos: true, pad: 2 });
      const mine = await page.screenshot();
      await expectMatch(testInfo, {
        name: `house-room-keuken-${theme}`,
        reference,
        mine,
        region: REGION,
        masks,
        budget: 0.5,
      });
    });

    test(`#sam-1 House settings sheet (${theme})`, async ({ page, context }, testInfo) => {
      await openHouseApp(page, '/house', 'seeded', theme);
      await page.getByRole('heading', { name: 'House', level: 1 }).waitFor();
      await page.getByRole('button', { name: 'House settings' }).click();
      await page.getByRole('dialog', { name: 'House settings' }).waitFor();
      await page.getByText('18 rooms in 4 groups').waitFor();
      await settle(page);

      const refPage = await context.newPage();
      const reference = await openHouseReference(refPage, 'sam-1', theme, async (p) => {
        await p.locator('[data-act="settings"]').first().click();
        await p.waitForSelector('.sheet');
        // Step 1a omits members' permissions (left for step 1b); hide the reference's members rows and note so the rest compares cleanly.
        await p.evaluate(() => {
          for (const el of document.querySelectorAll('.sheet .ctl')) {
            const text = el.textContent ?? '';
            if (
              text.includes('Anna') ||
              text.includes('Mara') ||
              text.includes('Tijn') ||
              text.includes('Noor')
            ) {
              (el as HTMLElement).style.display = 'none';
            }
          }
          for (const hint of document.querySelectorAll('.sheet .hint')) {
            if (hint.textContent?.includes('Settings → People')) {
              (hint as HTMLElement).style.display = 'none';
            }
          }
        });
      });
      await refPage.close();

      const masks = await deviationMasks(page, REGION, { icons: true, avatars: true, logos: true, pad: 2 });
      const mine = await page.screenshot();
      await expectMatch(testInfo, {
        name: `house-settings-${theme}`,
        reference,
        mine,
        region: REGION,
        masks,
        budget: 0.5,
      });
    });
  }
});
