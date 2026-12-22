/** Ordinary rooms, outside the room-first pilot. Check both card layouts with the fixture Home box. */
import { expect, settle, THEMES, test } from './support/harness';

const box = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

for (const theme of THEMES) {
  for (const width of [1440, 390, 320]) {
    test.describe(`room cards at ${width} in ${theme}`, () => {
      test.use({ locale: width === 320 ? 'nl-NL' : 'en-GB' });
      test('keeps the thermostat, blinds and lights usable', async ({ page }, info) => {
        await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript((t) => {
          localStorage.setItem('whombat:theme', t);
          localStorage.setItem('whombat:fixture-homeboxes', 'owner');
          localStorage.setItem('whombat:fixture-home-household', 'ready');
        }, theme);
        await page.goto(`/homebox/${box}`);
        await page.locator('[data-dash-room="kitchen"] a').click();
        await expect(page.locator('[data-room-header] h1')).toHaveText('Kitchen');
        const thermostat = page.locator('[data-room-card="thermostat"]');
        const blinds = page.locator('[data-room-card="blinds"]');
        await expect(thermostat.locator('[data-room-dial]')).toBeVisible();
        await expect(blinds.locator('[data-room-window]')).toBeVisible();
        await expect(blinds.locator('[data-home-control="stop"]')).toBeEnabled();
        await expect(blinds.locator('[data-home-control="move"]')).toHaveCount(2);
        await expect(page.locator('[data-room-card="lights"]').getByRole('switch').first()).toBeVisible();
        await settle(page);
        await page.screenshot({ path: info.outputPath(`room-${theme}-${width}.png`) });
        if (width < 600) {
          await blinds.scrollIntoViewIfNeeded();
          await page.screenshot({ path: info.outputPath(`room-controls-${theme}-${width}.png`) });
        }
        for (const target of await page
          .locator(
            '[data-room-card] [data-home-control="stepper"] button,[data-room-card] [data-home-control="slider"],[data-room-card] [data-home-control="move"],[data-room-card] [data-home-control="stop"]',
          )
          .all()) {
          expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
        const columns = await page
          .locator('[data-room-card]')
          .evaluateAll(
            ([first, second]) => first?.getBoundingClientRect().top === second?.getBoundingClientRect().top,
          );
        expect(columns).toBe(width === 1440);
        const overflow = () =>
          page
            .locator('[data-room-header],[data-room-card]')
            .evaluateAll((els) =>
              els
                .filter(
                  (el) =>
                    el.scrollWidth > el.clientWidth + 1 ||
                    el.getBoundingClientRect().right > window.innerWidth + 1,
                )
                .map((el) => el.getAttribute('data-room-card') ?? 'header'),
            );
        expect(await overflow()).toEqual([]);
        await page.locator('[data-room-arrange-start]').click();
        await blinds.locator('[data-room-arrange="pin"]').click();
        await expect(page.locator('[data-room-card]').first()).toHaveAttribute('data-room-card', 'blinds');
        expect(await overflow()).toEqual([]);
      });
    });
  }
}

test('a saved room page keeps its sections with the same dial and window', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-dashboards', 'family');
  });
  await page.goto(`/homebox/${box}`);
  await page.locator('[data-dash-room="kitchen"] a').click();
  await expect(page.locator('[data-dash-page="kitchen"]')).toBeVisible();
  await expect(page.locator('[data-room-window]')).toBeVisible();
  await expect(page.locator('[data-room-dial]')).toBeVisible();
  await expect(page.locator('[data-dash-blind]').getByRole('slider')).toBeEnabled();
  await page.locator('[data-room-dial]').scrollIntoViewIfNeeded();
  await settle(page);
  await page.screenshot({ path: info.outputPath('room-family.png') });
});

const LABELS = [
  'Slaapkamers verwarming',
  'Vloerverwarmingsverdeler',
  'Woonkamer',
  'Keuken',
  'Badkamer boven',
  'Vermogen warmtepomp',
  'Buitentemperatuur',
  'Luchtvochtigheid',
  'Zolder',
  'Garage',
  'Tuinhuis',
  'Kelder',
];

for (const width of [1440, 820, 390]) {
  test(`one to twelve readings wrap inside their tiles at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => localStorage.setItem('whombat:fixture-homeboxes', 'owner'));
    await page.goto(`/homebox/${box}/dashboards/hb_familyaaaaaaaaaa?page=kitchen`);
    const band = page.locator('[data-dash-page="kitchen"] [style*="--n"]').first();
    // The first page a development server is asked for takes longer than a check waits.
    await expect(band.locator('svg').first()).toBeVisible({ timeout: 20_000 });
    // The made-up home's band has three readings: its tiles stand in for more, with long Dutch labels.
    const drawn = (labels: string[]) =>
      band.evaluate((el, words) => {
        const store = window as { tiles?: Element[] };
        store.tiles ??= [...el.children];
        const kept = store.tiles;
        el.replaceChildren(
          ...words.map((word, i) => {
            const tile = kept[i % kept.length]?.cloneNode(true) as HTMLElement;
            (tile.firstElementChild as HTMLElement).textContent = word;
            return tile;
          }),
        );
        (el as HTMLElement).style.setProperty('--n', String(words.length));
        const inside = el.getBoundingClientRect();
        const tiles = [...el.children].map((tile) => {
          const at = tile.getBoundingClientRect();
          const label = tile.firstElementChild as HTMLElement;
          const text = document.createRange();
          text.selectNodeContents(label);
          return { top: at.top, width: at.width, over: text.getBoundingClientRect().right - at.right };
        });
        const top = tiles[0]?.top ?? 0;
        return {
          across: inside.width,
          columns: tiles.filter((t) => Math.abs(t.top - top) < 2).length,
          narrowest: Math.min(...tiles.map((t) => t.width)),
          over: Math.max(...tiles.map((t) => t.over)),
        };
      }, labels);
    for (let n = 1; n <= LABELS.length; n++) {
      const { across, columns, narrowest, over } = await drawn(LABELS.slice(0, n));
      expect(over, `${n} labels`).toBeLessThan(0);
      if (width === 390) expect(columns, `${n} on a phone`).toBe(Math.min(n, 2));
      else {
        expect(columns, `${n} readings`).toBe(Math.min(n, Math.floor((across - 2) / 150)));
        expect(narrowest, `${n} readings`).toBeGreaterThanOrEqual(150);
      }
    }
    await settle(page);
    await page.screenshot({ path: info.outputPath(`readings-${width}.png`) });
  });
}
