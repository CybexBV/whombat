/** Someone with an ETS project and no KNX training gets a blind working, then adds a wall button by pushing it. The
 * fixture home starts empty; its made-up household moves the blind and pushes the button. */
import type { Locator, TestInfo } from '@playwright/test';
import { homeBoxPath, knxDevicesWords, knxSetupWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { zipStored } from '@whombat/core/text';
import { encodeUtf8 } from '@whombat/core/text/utf8';
import { FROZEN_NOW } from '@whombat/visual-tools';
import { expect, openApp, settle, type Theme, test } from './support/harness';

const button = (root: Locator, name: string | RegExp) =>
  root.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });

async function shot(info: TestInfo, name: string, focus: Locator, block: 'start' | 'center' = 'center') {
  const page = focus.page();
  await focus.evaluate((el, at) => el.scrollIntoView({ block: at }), block);
  await settle(page, 0);
  await page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  expect(fits, `${name} fits the screen`).toBe(true);
}

/** An invented house: two floors of blinds, a lamp and a thermostat. */
function project() {
  const xml = (body: string) =>
    encodeUtf8(`<KNX xmlns="http://knx.org/xml/project/21"><Project Id="P-0001">${body}</Project></KNX>`);
  const range = (name: string, body: string) => `<GroupRange Name="${name}">${body}</GroupRange>`;
  const group = (main: number, middle: number, sub: number, name: string, type: string) =>
    `<GroupAddress Address="${main * 2048 + middle * 256 + sub}" Name="${name}" DatapointType="DPST-${type}"/>`;
  const rooms = ['Study', 'Kitchen', 'Bedroom'];
  const all = (middle: number, type: string, what: string) =>
    rooms.map((room, i) => group(2, middle, i + 1, `${room} blind ${what}`, type)).join('');
  const ranges = [
    range(
      'Blinds',
      range('Up and down', all(0, '1-8', 'up/down')) +
        range('Stop', all(5, '1-7', 'stop')) +
        range('Position', all(6, '5-1', 'position')) +
        range('Position status', all(7, '5-1', 'position status')),
    ),
    range(
      'Lighting',
      range('Switch', group(1, 0, 40, 'Hall lamp', '1-1') + group(1, 0, 41, 'Fault', '16-0')),
    ),
  ].join('');
  const parts = zipStored([
    { path: 'P-0001/project.xml', bytes: xml('<ProjectInformation/>') },
    {
      path: 'P-0001/0.xml',
      bytes: xml(
        `<Installations><Installation><GroupAddresses><GroupRanges>${ranges}</GroupRanges></GroupAddresses></Installation></Installations>`,
      ),
    },
  ]);
  return { name: 'home.knxproj', mimeType: 'application/octet-stream', buffer: Buffer.concat(parts) };
}

const VIEWS: readonly ['en' | 'nl', Theme, number][] = [
  ['en', 'light', 1440],
  ['nl', 'dark', 1440],
  ['nl', 'light', 390],
  ['en', 'dark', 390],
];

test.use({ actionTimeout: 10_000 });
test.describe.configure({ timeout: 90_000 });

for (const [lang, theme, width] of VIEWS) {
  test(`set up a KNX blind and a wall button (${lang}, ${theme}, ${width})`, async ({ page }, info) => {
    const w = knxDevicesWords(lang);
    const sw = knxSetupWords(lang);
    await page.addInitScript(() => {
      localStorage.setItem('whombat:fixture-homeboxes', 'owner');
      localStorage.setItem('whombat:fixture-home-connectors', 'empty');
    });
    await openApp(page, {
      path: `${homeBoxPath(FAKE_HOME_BOX.key)}/connectors?lang=${lang}`,
      theme,
      width,
      height: width === 390 ? 844 : 900,
    });
    const root = page.locator('[data-home-connectors]');
    // A cold development server compiles the page on its first visit.
    await expect(root.getByRole('searchbox')).toBeVisible({ timeout: 40_000 });
    await root.getByRole('searchbox').fill('KNX');
    await root.locator('[data-home-connector-found] [data-home-connector-action="knx"]').first().click();
    const setup = page.locator('[data-home-knx="devices"]');
    await setup.locator('[aria-current="true"]').getByRole('button', { name: sw.reviewInterface }).click();
    await button(setup, sw.saveInterface).click();
    await expect(setup).toContainText(sw.tunnel.connected);
    await expect(setup).toContainText(w.empty);
    await shot(info, '01-empty', setup, 'start');

    // The project, then the kind, then only what that kind has.
    const chooser = page.waitForEvent('filechooser');
    await button(setup, w.ets.pick).click();
    await (await chooser).setFiles(project());
    await expect(setup).toContainText(w.ets.open(13));
    await button(setup, w.add).click();
    await expect(setup).toContainText(w.gateDoors);
    await shot(info, '02-kinds', setup, 'start');
    await setup.locator('[data-knx-kind="blind"]').click();
    const form = setup.locator('[data-knx-row="1"]');
    await expect(form.getByLabel(w.form.name, { exact: true })).toBeFocused();
    await page.keyboard.type('Study blind');
    await form.getByLabel(w.form.room, { exact: true }).selectOption('study');
    const dialog = page.getByRole('dialog');
    async function pick(part: string, field: string, address: string, picture?: string) {
      await button(form, `${w.ets.choose} · ${part} · ${field}`).click();
      const search = dialog.getByRole('searchbox');
      await expect(search).toHaveValue('Study blind');
      if (picture) await shot(info, picture, dialog);
      await dialog.getByRole('button', { name: address }).click();
      await expect(form.getByLabel(`${part} · ${field}`, { exact: true })).toHaveValue(address);
    }
    await pick(w.point.move, w.form.command, '2/0/1', '03-from-ets');
    await button(setup, w.form.review).click();
    await expect(form.getByLabel(`${w.point.stop} · ${w.form.command}`, { exact: true })).toHaveAttribute(
      'aria-invalid',
    );
    await expect(setup).toContainText(w.issue.missing_command);
    await shot(info, '04-problem', setup, 'start');
    await pick(w.point.stop, w.form.command, '2/5/1');
    await button(form, w.point.position).click();
    await pick(w.point.position, w.form.command, '2/6/1');
    await pick(w.point.position, w.form.feedback, '2/7/1');
    await shot(info, '05-form', setup, 'start');
    await button(setup, w.form.review).click();
    await expect(setup.locator('[data-household-card="knx-review"]')).toContainText('2/7/1');
    await shot(info, '06-review', setup, 'start');
    await button(setup, w.review.confirmAdd(1)).click();

    // The new blind is open and says what to do. Nothing can be sent yet.
    const blind = setup.getByRole('article', { name: 'Study blind' });
    await expect(blind).toContainText(w.prove.position);
    await expect(button(blind, w.prove.review)).toHaveCount(0);
    await shot(info, '07-prove', blind, 'start');
    await page.clock.setFixedTime(FROZEN_NOW.getTime() + 1_100);
    await button(blind, w.prove.refresh).click();
    await expect(blind).toContainText(w.prove.done);
    await shot(info, '08-seen', blind, 'start');
    await button(blind, w.prove.review).click();
    await expect(setup).toContainText(w.review.enableHint);
    await shot(info, '09-enable', setup, 'start');
    await button(setup, w.review.confirmEnable).click();
    await expect(blind).toContainText(w.state.enabled);
    await shot(info, '10-enabled', setup, 'start');

    // A wall button: push it, and its address and scene number are there.
    await button(setup, w.add).click();
    await setup.locator('[data-knx-kind="button"]').click();
    await form.getByLabel(w.form.name, { exact: true }).fill('Hall button');
    await form.getByLabel(w.key.sends).selectOption('scene');
    await button(form, new RegExp(`^${w.find.open}`)).click();
    const heard = dialog.getByRole('button', { name: '6/1/9' });
    await expect(heard).toBeEnabled();
    await expect(dialog.getByRole('button', { name: '2/0/9' })).toBeDisabled();
    await shot(info, '11-find', dialog);
    await heard.click();
    await expect(form.getByLabel(w.key.sceneNumber, { exact: true })).toHaveValue('2');
    await shot(info, '12-button', setup, 'start');
    await button(setup, w.form.review).click();
    await button(setup, w.review.confirmAdd(1)).click();
    await expect(setup.getByRole('article', { name: 'Hall button' })).toContainText(w.state.button);

    // Changing one address says what must be checked again; removing says what it touches.
    await blind.getByRole('button', { name: /Study blind/ }).click();
    await button(blind, w.change).click();
    await form.getByLabel(`${w.point.stop} · ${w.form.command}`, { exact: true }).fill('2/5/9');
    await button(setup, w.form.reviewChange).click();
    await expect(setup).toContainText(w.review.changeHint);
    await shot(info, '13-change', setup, 'start');
    await button(setup, w.back).click();
    await button(setup, w.cancel).click();
    await button(blind, w.remove).click();
    await button(setup, w.review.confirmRemove).click();
    await expect(blind).toHaveCount(0);
  });
}
