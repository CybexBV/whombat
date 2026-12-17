/**
 * Cameras on Home and the owner's camera access (Home API 2.31), drawn by the harness (`/visual/homeCameras.html`:
 * Hearth Court, an invented home, over a stand-in Home box whose snapshot is a picture the page draws itself) in light
 * and dark, English and Dutch, at 390 (a phone) and 1440 (a desktop), and at twice the text size: the cameras card under
 * Around the house, a snapshot open in its sheet in both qualities, the owner's grants by person and the Give access
 * form naming what is missing, through a Whombat (no snapshots), the session away and a Home box at 2.30.
 *
 * There are no baselines: these check what a picture can't promise by itself. Nothing is wider than the screen, no
 * control's words spill out of it, every control is a 44px target on a phone, text keeps WCAG AA contrast in both
 * themes, the cameras card is drawn as Around the house is, focus goes to the sheet's title and back to the button that
 * opened it, and the picture is never a link, draggable or kept after Close. Every state is also saved to
 * `tmp/visual/home-cameras/` to look at.
 */
import type { Locator, Page } from '@playwright/test';
import { fillWords } from '@whombat/client/home-box-app';
import {
  ACCESS,
  AROUND,
  CARD,
  expectClean,
  GRANT,
  inspect,
  LANGS,
  openHarness,
  shotsIn,
  WIDTHS,
  wordsOf,
} from './homeCameraChecks';
import { expect, settle, THEMES, test } from './support/harness';

const shot = shotsIn('home-cameras');
const SNAPSHOT = '[data-household-sheet="camera-snapshot"]';

type Prop =
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius';
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];

async function styleOf(found: Locator, props: readonly Prop[]) {
  return found.first().evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props) out[p] = cs.getPropertyValue(p);
    return out;
  }, props);
}

/** The cameras card drawn as Around the house above it: the same computed styles, side by side. */
async function expectDrawnAsAround(page: Page, where: string) {
  const pairs: [string, Locator, Locator, readonly Prop[]][] = [
    ['card', page.locator(CARD), page.locator(AROUND), SURFACE],
    ['title', page.locator(`${CARD} h2`), page.locator(`${AROUND} h2`), TYPE],
    [
      'row title',
      page.locator(`${CARD} [data-household-row] strong`),
      page.locator(`${AROUND} [data-household-row] strong`),
      TYPE,
    ],
  ];
  for (const [label, mine, theirs, props] of pairs) {
    const [got, want] = [await styleOf(mine, props), await styleOf(theirs, props)];
    expect.soft(got, `${where}: the cameras ${label} drawn as Around the house`).toEqual(want);
  }
}

const takeButton = (page: Page, w: ReturnType<typeof wordsOf>, name: string) =>
  page.getByRole('button', { name: fillWords(w.snapshot.takeOf, { name }), exact: true });

/** Waits until the sheet's picture is drawn from its bytes. */
async function pictureDrawn(page: Page) {
  const img = page.locator(`${SNAPSHOT} [data-camera-picture] img`);
  await img.waitFor();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);
  return img;
}

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`cameras on Home fit, read and match the card above (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `home at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'home', theme, lang, width);
        const rows = page.locator(`${CARD} [data-household-row^="camera:"]`);
        await expect(rows).toHaveCount(3);
        // Snapshot only where the person's own grant opens it; live view says why it isn't here.
        await expect(takeButton(page, w, 'Gate bell')).toBeEnabled();
        await expect(takeButton(page, w, 'Back garden')).toBeEnabled();
        await expect(takeButton(page, w, 'Shed by the allotment path')).toHaveCount(0);
        await expect(page.locator('[data-household-notice="cameras-stream"]')).toContainText(
          w.stream.unavailable,
        );
        expectClean(await inspect(page, CARD, width < 720), where);
        await expectDrawnAsAround(page, where);
        await shot(page, `home-${width}-${theme}-${lang}`);

        // A snapshot: focus on the sheet's title, the picture checked and drawn, then the other quality.
        await takeButton(page, w, 'Gate bell').click();
        const sheet = page.locator(SNAPSHOT);
        await expect(sheet.locator('h2')).toBeFocused();
        const img = await pictureDrawn(page);
        await expect(img).toHaveAttribute('draggable', 'false');
        await expect(img).toHaveAttribute('alt', /Gate bell/);
        await expect(sheet.locator('a')).toHaveCount(0);
        await expect(sheet.locator('[data-camera-status]')).not.toHaveText('');
        await settle(page, 150);
        expectClean(await inspect(page, SNAPSHOT, width < 720), `${where}, a snapshot`);
        await shot(page, `snapshot-${width}-${theme}-${lang}`);
        await sheet.getByRole('radio', { name: w.snapshot.high }).check();
        await sheet.getByRole('button', { name: w.snapshot.again }).click();
        await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1280);
        await settle(page, 150);
        await shot(page, `snapshot-high-${width}-${theme}-${lang}`);
        // Close: the picture goes, and focus goes back to the button that opened it.
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(takeButton(page, w, 'Gate bell')).toBeFocused();
        await expect(page.locator('[data-camera-picture]')).toHaveCount(0);
      }
    });

    test(`the owner's camera access fits and reads (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      for (const width of WIDTHS) {
        const where = `access at ${width}, ${theme}, ${lang}`;
        await openHarness(page, 'settings', theme, lang, width);
        await expect(page.locator(`${ACCESS} [data-camera-person]`)).toHaveCount(2);
        await expect(page.locator(`${ACCESS} [data-household-row^="grant:"]`)).toHaveCount(3);
        await expect(
          page.getByRole('button', {
            name: fillWords(w.access.revokeOf, { camera: 'Back garden', name: 'Ilse van den Berg' }),
          }),
        ).toBeEnabled();
        // Noa's role changed since: her grant says it pauses.
        await expect(page.locator('[data-household-row="grant:cg_cccccccccccccccc"]')).toContainText(
          w.access.roleChanged,
        );
        expectClean(await inspect(page, ACCESS, width < 720), where);
        await shot(page, `access-${width}-${theme}-${lang}`);

        const give = page.getByRole('button', { name: w.access.give, exact: true });
        await give.click();
        const sheet = page.locator(GRANT);
        await expect(sheet.locator('h2')).toBeFocused();
        await sheet.locator('input[type="radio"]').first().waitFor();
        await expect(sheet.locator('input:checked')).toHaveCount(0);
        await sheet.getByRole('button', { name: w.access.give, exact: true }).click();
        for (const line of [
          w.access.form.choosePerson,
          w.access.form.chooseCamera,
          w.access.form.chooseMedia,
          w.access.form.chooseDays,
        ])
          await expect(sheet).toContainText(line);
        await settle(page, 150);
        expectClean(await inspect(page, GRANT, width < 720), `${where}, Give access`);
        await shot(page, `give-${width}-${theme}-${lang}`);
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await expect(give).toBeFocused();
      }
    });
  }
}

test('at twice the text size everything still fits on a phone', async ({ page }) => {
  const w = wordsOf('nl');
  for (const theme of THEMES) {
    await openHarness(page, 'home', theme, 'nl', 390, true);
    expectClean(await inspect(page, CARD, true), `home, large text, ${theme}`);
    await shot(page, `home-large-${theme}`);
    await takeButton(page, w, 'Gate bell').click();
    await pictureDrawn(page);
    await settle(page, 150);
    expectClean(await inspect(page, SNAPSHOT, true), `snapshot, large text, ${theme}`);
    await shot(page, `snapshot-large-${theme}`);
    await openHarness(page, 'settings', theme, 'nl', 390, true);
    expectClean(await inspect(page, ACCESS, true), `access, large text, ${theme}`);
    await shot(page, `access-large-${theme}`);
  }
});

test('through a Whombat no snapshot is offered, away nothing is asked, and 2.30 shows no cameras', async ({
  page,
}) => {
  const w = wordsOf('en');
  for (const width of WIDTHS) {
    await openHarness(page, 'relay', 'light', 'en', width);
    await expect(page.locator('[data-household-notice="cameras-route"]')).toContainText(w.snapshot.route);
    await expect(page.locator(`${CARD} button`)).toHaveCount(0);
    expectClean(await inspect(page, CARD, width < 720), `relay at ${width}`);
    await shot(page, `relay-${width}`);

    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.goto('/visual/homeCameras.html?area=offline&theme=dark&lang=en');
    await page.locator('[data-home-cameras-area="offline"]').waitFor();
    await settle(page);
    await expect(page.locator(CARD)).toHaveCount(0);
    await shot(page, `offline-${width}`);

    await openHarness(page, 'older', 'dark', 'en', width);
    await settle(page, 300);
    await expect(page.locator(CARD)).toHaveCount(0);
    await expect(page.locator(AROUND)).toHaveCount(1);
    await shot(page, `older-${width}`);
  }
});
