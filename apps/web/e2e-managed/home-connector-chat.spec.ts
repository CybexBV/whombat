/** A connector suggestion in ordinary Chat has no Home question or access to a home.
 * Open the persisted thread as a fresh visit, then keep the review and the handoff in that tab. */
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import type { FakeHomeAskControls } from '../src/managed/fake/homeAsk';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

type World = { __WHOMBAT_FAKE__: { homeAsk: FakeHomeAskControls } };

async function shots(page: Page, info: TestInfo, part: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        animations: 'disabled',
        path: info.outputPath(`connector-${part}-${width}-${colorScheme}.png`),
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

test('a private Chat suggestion opens the selected home without putting the query in its address', async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await fake(page, 'reset');
  await page.reload();
  await signIn(page);
  const { device } = await claimFresh(page);
  await homeBox(page, 'scenario', 'fresh');
  await page.reload();
  await expect(page.locator('[data-screen]').first()).toBeVisible({ timeout: 30_000 });
  const key = await claimHomeByLink(page);
  await page.locator('[data-home-assistant-skip]').click({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`/homebox/${key}/?$`));

  const box = encodeURIComponent(device);
  await page.goto(`/chat?new=1&box=${box}`);
  const input = page.locator('[data-composer="chat"] textarea');
  await expect(input).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    const { homeAsk } = (window as unknown as World).__WHOMBAT_FAKE__;
    homeAsk.on();
    homeAsk.suggestConnector({ intent: 'start', query: 'Hue' });
  });
  await input.fill('Help me connect Hue downstairs.');
  await input.press('Enter');
  const sent = () => page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.threads()[0]);
  await expect
    .poll(sent)
    .toMatchObject({ device, request: null, connector: { intent: 'start', query: 'Hue' } });
  const thread = await sent();
  if (!thread) throw new Error('Missing private Chat thread');
  await page.goto(`/chat?thread=${encodeURIComponent(thread.root)}&box=${box}`);
  const card = page.locator('[data-home-connector-chat]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await shots(page, info, 'chat');
  await card.getByRole('button', { name: 'Open in Home' }).click();
  const review = page.locator('[data-home-connector-review]');
  await expect(review).toContainText('Hue', { timeout: 30_000 });
  await shots(page, info, 'review');
  await review.getByRole('button', { name: 'Continue in Home' }).click();
  await expect(page).toHaveURL(`/homebox/${key}/connectors`, { timeout: 30_000 });
  await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', { timeout: 30_000 });
  await expect(page.getByText('Connectors', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain('Hue');
  await shots(page, info, 'directory');
});
