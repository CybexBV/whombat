/** A connector suggestion in ordinary Chat has no Home question or access to a home.
 * Open the persisted thread as a fresh visit, then keep the review and the handoff in that tab. */
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { connectorHelpWords } from '@whombat/client/home-box-app';
import type { FakeHomeAskControls } from '../src/managed/fake/homeAsk';
import { claimFresh, claimHomeByLink, connectorFamily, fake, fresh, homeBox, signIn } from './support';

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
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await page.screenshot({
        animations: 'disabled',
        path: info.outputPath(`connector-${part}-${width}-${colorScheme}.png`),
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

for (const language of ['en', 'nl'] as const) {
  test.describe(language, () => {
    const nl = language === 'nl';
    const hw = connectorHelpWords(language);
    const proceed = nl ? 'Verder in Home' : 'Continue in Home';

    test('a private Chat suggestion opens the selected home without putting the query in its address', async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      const { key, device } = await ownerWithHome(page);
      const box = encodeURIComponent(device);
      await page.goto(`/chat?new=1&box=${box}&lang=${language}`);
      const input = page.getByRole('region', { name: 'Chat', exact: true }).getByRole('textbox', {
        name: nl ? /^Vraag .+ alles$/ : /^Ask .+ anything$/,
      });
      await expect(input).toBeVisible({ timeout: 30_000 });
      await page.evaluate(() => {
        const { homeAsk } = (window as unknown as World).__WHOMBAT_FAKE__;
        homeAsk.on();
        homeAsk.suggestConnector({ intent: 'start', query: 'Hue' });
      });
      await input.fill(nl ? 'Help me Hue beneden te verbinden.' : 'Help me connect Hue downstairs.');
      await input.press('Enter');
      const sent = () =>
        page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.threads()[0]);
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
      await review.getByRole('button', { name: proceed }).click();
      await expect(page).toHaveURL(`/homebox/${key}/connectors`, { timeout: 30_000 });
      await expect(page.locator('[data-homebox-me]')).toHaveAttribute('data-role', 'owner', {
        timeout: 30_000,
      });
      await expect(page.locator('[data-connect-add]')).toBeVisible();
      const directory = page.locator('[data-home-connectors]');
      await expect(directory.getByRole('searchbox')).toHaveValue('Hue');
      const tile = directory.locator('[data-connect-tile="c-philips-hue"]');
      await expect(tile).toBeVisible();
      expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain('Hue');
      await shots(page, info, 'directory');
      await tile.click();
      // Nothing picks one of the two for the person, and nothing is paired.
      const found = directory.locator('[data-connector="c-philips-hue"] [data-connect-row="found"]');
      await expect(found.filter({ hasText: /downstairs/i })).toHaveCount(1);
      await expect(found.filter({ hasText: /upstairs/i })).toHaveCount(1);
      await expect(page.locator('[data-home-hue]')).toHaveCount(0);
    });

    test('help on a connector’s page answers there, and its thread leads back to Home', async ({
      page,
    }, info) => {
      test.setTimeout(150_000);
      const { key } = await ownerWithHome(page);
      await page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.on());
      await page.goto(`/homebox/${key}/connectors?connector=c-philips-hue&lang=${language}`);
      const hue = page.locator('[data-connector="c-philips-hue"]');
      await expect(hue.locator('[data-connect-row="found"]')).toHaveCount(2, { timeout: 30_000 });
      const address = page.url();
      await hue.locator('[data-connect-ask]').click();
      const help = page.locator('[data-connect-help]');
      const typed = nl ? 'Moet de bridge op stroom blijven?' : 'Does the bridge have to stay powered?';
      await help.locator('[data-connect-question]').fill(typed);
      const threads = () =>
        page.evaluate(() => (window as unknown as World).__WHOMBAT_FAKE__.homeAsk.threads());
      expect(await threads()).toEqual([]);
      await help.getByRole('button', { name: hw.send, exact: true }).click();
      await expect(help.getByRole('log')).toContainText(typed);
      const inChat = help.getByRole('link', { name: hw.chat });
      await expect(inChat).toBeVisible({ timeout: 30_000 });
      await expect(inChat).toHaveAttribute('target', '_blank');
      await shots(page, info, 'help');
      // It never led away, and what was found went along without a name or an address.
      expect(page.url()).toBe(address);
      const sent = await threads();
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent)).not.toMatch(/downstairs|upstairs|10\.100\./i);

      // The thread's own card leads back to the connector. It names no bridge: none was told.
      await page.goto((await inChat.getAttribute('href')) ?? '');
      const card = page.locator('[data-home-connector-chat]');
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.getByRole('button', { name: 'Open in Home' }).click();
      const go = page.getByRole('dialog');
      await expect(go).toContainText('Philips Hue');
      await expect(go.getByRole('radio')).toHaveCount(0);
      await go.getByRole('button', { name: 'Open in Home' }).click();
      await expect(page).toHaveURL(new RegExp(`/homebox/${key}/connectors`), { timeout: 30_000 });
      await (await connectorFamily(page, 'hue')).click();
      const chosen = page.locator('[data-connect-row="found"]').filter({ hasText: 'Hue Bridge downstairs' });
      await chosen.locator('[data-home-connector-action="hue"]').click();
      const guide = page.locator('[data-home-hue]');
      await expect(
        guide.getByRole('heading', { name: nl ? 'Deze Hue Bridge koppelen?' : 'Pair this Hue Bridge?' }),
      ).toBeVisible();
      await expect(guide).toContainText('Hue Bridge downstairs');
      await expect(guide).not.toContainText(/upstairs/i);
      expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toMatch(
        /downstairs|10\.100\./i,
      );
      await guide.getByRole('button', { name: nl ? 'Verder met koppelen' : 'Continue to pairing' }).click();
      await expect(
        guide.getByRole('heading', { name: nl ? 'Verbonden' : 'Connected', exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      expect(await threads()).toEqual(sent);
    });
  });
}
