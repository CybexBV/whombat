/** A connector suggestion in ordinary Chat has no Home question or access to a home.
 * Open the persisted thread as a fresh visit, then keep the review and the handoff in that tab. */
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import type { FakeHomeAskControls } from '../src/managed/fake/homeAsk';
import { claimFresh, claimHomeByLink, fake, fresh, homeBox, signIn } from './support';

type World = { __WHOMBAT_FAKE__: { homeAsk: FakeHomeAskControls } };

async function ownerWithHome(page: Page) {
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
  return { key, device };
}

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
  const { key, device } = await ownerWithHome(page);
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
  const directory = page.locator('[data-home-connectors]');
  await expect(directory.getByRole('searchbox')).toHaveValue('Hue');
  await expect(directory.locator('[data-home-connector-family="hue"]')).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain('Hue');
  await shots(page, info, 'directory');
  await directory.locator('[data-home-connector-family="hue"]').click();
  await directory
    .locator('[data-home-connector-detail="hue"] header [data-home-connector-action="hue"]')
    .click();
  const guide = page.locator('[data-home-hue]');
  await expect(guide.getByRole('button', { name: /Check bridge.*downstairs/i })).toBeVisible();
  await expect(guide.getByRole('button', { name: /Check bridge.*upstairs/i })).toBeVisible();
  await expect(guide.getByRole('button', { name: 'Continue to pairing' })).toHaveCount(0);
});

test('asking Home shares the Hue match count only after review and keeps the bridge choice local', async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const { key } = await ownerWithHome(page);
  await page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.on());
  await page.goto(`/homebox/${key}/connectors`);
  await page.locator('[data-home-connector-family="hue"]').click({ timeout: 30_000 });
  const detail = page.locator('[data-home-connector-detail="hue"]');
  await detail.getByRole('combobox').selectOption('start');
  await detail.locator('[data-home-ask]').click();
  const question = page.locator('[data-home-question]');
  const send = question.getByRole('button', { name: 'Share and ask' });
  await expect(send).toBeEnabled({ timeout: 30_000 });
  await expect(question).toContainText('Philips Hue');
  await expect(question).toContainText('Matches in Home · 2');
  const threads = () => page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.threads());
  expect(await threads()).toEqual([]);
  await shots(page, info, 'ask');
  await send.click();
  const card = page.locator('[data-home-connector-chat]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  const sent = await threads();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.request).toMatchObject({ intent: 'start', family: 'Philips Hue', matches: 2 });
  expect(JSON.stringify(sent)).not.toMatch(/downstairs|upstairs|10\.100\./i);
  await card.getByRole('button', { name: 'Open in Home' }).click();
  const review = page.locator('[data-home-connector-review]');
  await expect(review.getByRole('radio')).toHaveCount(2);
  const confirm = review.getByRole('button', { name: 'Continue in Home' });
  await expect(confirm).toBeDisabled();
  await review.getByRole('radio', { name: /downstairs/i }).check();
  await shots(page, info, 'choice');
  await confirm.click();
  await expect(page).toHaveURL(`/homebox/${key}/connectors`);
  await expect(detail).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-home-hue]')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toMatch(
    /downstairs|10\.100\./i,
  );
});
