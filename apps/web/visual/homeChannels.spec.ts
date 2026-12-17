/**
 * Channels and local devices (Home API 2.25) in fixture mode, light and dark, English and Dutch, at 1440×900 and at a
 * phone's width: the owner's whole journey from the Devices tab. Who switches what, a tie previewed and confirmed
 * once, a held routine with its next steps, a value opened with its hardware and routines; then MQTT and ESPHome: each
 * family's budget, a ready device ticked at Ask me, previewed against the budget and confirmed once, a device whose
 * identity is unclear never offered, and a node's key changed by name through a preview. The design references have no
 * screen of their own for it, so its cards are measured against the closest screen there, What still needs Home Assistant
 * (docs/design-handoff/home-migrate), as the move's ledger is. No preview token, key, address or topic ever shows. The
 * parts, the choices and the confirmations also work from the keyboard alone. Each screen is also written to
 * `tmp/visual/home-channels/` to look at.
 *
 * It needs the fixture world's Home box to speak Home API 2.25 and answer `devices.channels` and `push.setup` for the
 * shared Home box's owner over an allowed route, from the contract's example home (`CHANNEL_REFS`, `PUSH_REFS` and
 * `SETUP_TOKENS` in `@whombat/home-api`).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { homeChannelsWords, homePushWords } from '@whombat/client/home-box-app';
import { REPO_ROOT } from '@whombat/visual-tools';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const MIGRATE_MOCK = resolve(REPO_ROOT, 'docs/design-handoff/home-migrate/index.html');
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const DEVICES = `/homebox/${BOX}/devices`;
const SHOTS = resolve(OUT, 'home-channels');
const PAGE = '[data-home-channel-setup]';
const CHANNELS = '[data-home-channels]';
const PUSH = '[data-home-push]';
const PHONE = 390;

/** The example home's references the steps below choose. */
const REF = {
  landingTie: 'pt_landinglampaaaaa',
  landingLamp: 'landing-lamp',
  landingEvening: 'hr_landingeveningaa',
  shedPlug: 'pd_shedplugaaaaaaaa',
  hallMotion: 'pd_hallmotionaaaaaa',
  kitchenNode: 'pn_kitchennodeaaaaa',
  kitchenKey: 'pk_kitchennodekeyaa',
  kitchenKeyNext: 'pk_kitchennodekeyab',
} as const;
/** The example home's preview tokens: they go back to the Home box and never show. */
const TOKENS = ['5e0c'.repeat(16), '7a41'.repeat(16), '2b9d'.repeat(16), 'c3f8'.repeat(16)] as const;

const LANGS = ['en', 'nl'] as const;
type Lang = (typeof LANGS)[number];
const wordsOf = (lang: Lang) => {
  const locale = lang === 'nl' ? 'nl-NL' : 'en';
  return { cw: homeChannelsWords(locale), pw: homePushWords(locale) };
};
type Words = ReturnType<typeof wordsOf>;

type Prop =
  | 'width'
  | 'height'
  | 'font-size'
  | 'font-weight'
  | 'color'
  | 'letter-spacing'
  | 'background-color'
  | 'border-top-color'
  | 'border-top-left-radius'
  | 'padding-top'
  | 'padding-left'
  | 'column-gap';
type Probe = readonly [label: string, mock: string, app: string, props: readonly Prop[]];
const BOX_SIZE: readonly Prop[] = ['width', 'height'];
const TYPE: readonly Prop[] = ['font-size', 'font-weight', 'color'];
const SURFACE: readonly Prop[] = ['background-color', 'border-top-color', 'border-top-left-radius'];
const PAD: readonly Prop[] = ['padding-top', 'padding-left'];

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
      else out[p] = cs.getPropertyValue(p);
    }
    return out;
  }, props);
}

async function compare(mock: Page, app: Page, probes: readonly Probe[]) {
  for (const [label, inMock, inApp, props] of probes) {
    const want = await read(mock, inMock, props);
    const got = await read(app, inApp, props);
    for (const p of props) {
      const w = want[p];
      const g = got[p];
      if (typeof w === 'number' && typeof g === 'number')
        expect.soft(Math.abs(g - w), `${label}: ${p} is ${g}, the reference's ${w}`).toBeLessThanOrEqual(0.5);
      else expect.soft(g, `${label}: ${p}`).toBe(w);
    }
  }
}

async function openMock(page: Page, theme: Theme) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${pathToFileURL(MIGRATE_MOCK).href}?screen=status&theme=${theme}&shot=1`);
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture app as the shared Home box's owner, on its Devices tab, then into channels by its own link. */
async function openChannels(page: Page, theme: Theme, lang: Lang, width = 1440) {
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
  });
  await openApp(page, { path: `${DEVICES}?lang=${lang}`, theme, width });
  const entry = page.locator('[data-home-devices-channels]');
  await entry.waitFor();
  await entry.click();
  await page.locator(`${CHANNELS} [data-home-channels-tie]`).first().waitFor();
  await settle(page);
}

async function shot(page: Page, name: string, at?: string) {
  if (at) {
    await page
      .locator(at)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await settle(page, 100);
  }
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

/** Nothing on the page is wider than the window. */
async function fitsWidth(page: Page, where: string) {
  const spill = await page.evaluate((root) => {
    const max = document.documentElement.clientWidth;
    return [...document.querySelectorAll(`${root} *`)]
      .filter((el) => el.getBoundingClientRect().right > max + 1)
      .map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className).split(' ')[0]}` : ''))
      .slice(0, 5);
  }, PAGE);
  expect(spill, `parts wider than the window (${where})`).toEqual([]);
}

/** No preview token shows anywhere on the page. */
async function noTokens(page: Page) {
  const text = (await page.locator('body').textContent()) ?? '';
  for (const token of TOKENS) expect(text).not.toContain(token);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tabOf = (page: Page, name: string) =>
  page.locator(PAGE).getByRole('tab', { name: new RegExp(`^${escaped(name)}`) });

async function part(page: Page, name: string, panel: string) {
  await tabOf(page, name).click();
  await expect(tabOf(page, name)).toHaveAttribute('aria-selected', 'true');
  await page.locator(panel).waitFor();
  await settle(page, 100);
}

/** The owner lets the landing lamp's first record switch it: a preview, then one confirmation. */
async function chooseWriter(page: Page, w: Words, name: string) {
  await page.locator(`[data-home-channels-choose="${REF.landingLamp}"]`).click();
  const panel = page.locator('[data-home-setup-preview="writer"]');
  await panel.waitFor();
  await expect(panel.getByRole('heading', { level: 4 })).toBeFocused();
  await expect(panel.locator('[data-home-channels-preview-rule="held"]')).toHaveCount(1);
  await noTokens(page);
  await shot(page, `${name}-preview`, '[data-home-setup-preview="writer"]');
  await panel.getByRole('button', { name: w.cw.preview.confirm }).click();
  await expect(page.locator('[data-home-setup-saved="saved"]')).toBeVisible();
  await expect(page.locator('[data-home-setup-confirm]')).toHaveCount(0);
  await shot(page, `${name}-saved`, '[data-home-setup-saved]');
}

/** MQTT and ESPHome: the shed plug ticked at Ask me, previewed against the budget, and confirmed once. */
async function addShedPlug(page: Page, w: Words, name: string) {
  // The switch by its visible label, as a pointer would.
  await page.locator('label', { has: page.getByRole('radio', { name: w.cw.views.push }) }).click();
  await page.locator(`${PUSH} [data-home-push-candidate]`).first().waitFor();
  await expect(page).toHaveURL(/push=true/);
  await expect(page.locator(`[data-home-push-add="${REF.hallMotion}"]`)).toHaveCount(0);
  await shot(page, `${name}-push`);
  await page.locator(`[data-home-push-add="${REF.shedPlug}"]`).check();
  await page.locator(`[data-home-push-ask="${REF.shedPlug}"]`).check();
  await expect(page.locator('[data-home-push-draft="add"]')).toBeVisible();
  await shot(page, `${name}-push-draft`, '[data-home-push-draft="add"]');
  await page.locator('[data-home-push-preview-add]').click();
  const panel = page.locator('[data-home-setup-preview="push"]');
  await panel.waitFor();
  await expect(panel.locator('[data-home-push-preview-fits="yes"]')).toBeVisible();
  await noTokens(page);
  await shot(page, `${name}-push-preview`, '[data-home-setup-preview="push"]');
  await panel.getByRole('button', { name: w.cw.preview.confirm }).click();
  await expect(page.locator('[data-home-setup-saved="saved"]')).toBeVisible();
  await expect(page.locator('[data-home-setup-confirm]')).toHaveCount(0);
}

/** The kitchen node's key changed by name: never to the key it already has. */
async function rotateKey(page: Page, w: Words, name: string) {
  await part(page, w.pw.sections.connections, '[data-home-push-connections]');
  const pick = page.locator(`[data-home-push-key-pick="${REF.kitchenNode}"]`);
  await pick.waitFor();
  await expect(pick.locator(`option[value="${REF.kitchenKey}"]`)).toHaveCount(0);
  await pick.selectOption(REF.kitchenKeyNext);
  await page.locator(`[data-home-push-key-set="${REF.kitchenNode}"]`).click();
  const panel = page.locator('[data-home-setup-preview="push"]');
  await panel.waitFor();
  await noTokens(page);
  await shot(page, `${name}-key-preview`, '[data-home-setup-preview="push"]');
  await page.locator('[data-home-setup-cancel]').click();
  await expect(panel).toHaveCount(0);
}

test.skip(!existsSync(MIGRATE_MOCK), 'the design references are not in this checkout');

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test(`channels and local devices (${theme}, ${lang})`, async ({ page, context }) => {
      const w = wordsOf(lang);
      const statusPage = await context.newPage();
      await openMock(statusPage, theme);
      await openChannels(page, theme, lang);
      await compare(statusPage, page, [
        ['card', 'section.card', '[data-home-channels-summary]', SURFACE],
        ['card head', '.card .ch', '[data-home-channels-summary] > div:first-child', [...PAD, 'column-gap']],
        [
          'its glyph',
          '.card .ch .ic:not(.warn)',
          '[data-home-channels-summary] > div:first-child > span:first-child',
          [...BOX_SIZE, ...SURFACE, 'color'],
        ],
        ['its title', '.card .ch h3', '[data-home-channels-summary] h3', [...TYPE, 'letter-spacing']],
      ]);
      await expect(page.locator(CHANNELS).getByRole('tab')).toHaveCount(3);
      await shot(page, `channels-${theme}-${lang}`);
      await chooseWriter(page, w, `channels-${theme}-${lang}`);
      await part(page, w.cw.sections.approvals, '[data-home-channels-approvals]');
      await expect(page.locator(`[data-home-channels-approval="${REF.landingEvening}"]`)).toBeVisible();
      await shot(page, `channels-approvals-${theme}-${lang}`, '[data-home-channels-approvals]');
      await part(page, w.cw.sections.values, '[data-home-channels-values]');
      const row = page.locator('[data-home-channels-value]').first();
      await row.locator(':scope > button[aria-expanded]').click();
      await expect(row.locator('dl')).toBeVisible();
      await shot(page, `channels-value-${theme}-${lang}`, '[data-home-channels-value]');
      await addShedPlug(page, w, `channels-${theme}-${lang}`);
      await rotateKey(page, w, `channels-${theme}-${lang}`);
      await fitsWidth(page, 'the whole journey');
    });

    test(`channels and local devices at a phone's width (${theme}, ${lang})`, async ({ page }) => {
      const w = wordsOf(lang);
      await openChannels(page, theme, lang, PHONE);
      for (const name of [w.cw.sections.ties, w.cw.sections.approvals, w.cw.sections.values]) {
        const t = tabOf(page, name);
        await expect(t).toBeVisible();
        const box = await t.boundingBox();
        expect(box, name).not.toBeNull();
        if (!box) continue;
        expect(box.x, `${name} starts in the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${name} ends in the window`).toBeLessThanOrEqual(PHONE);
        expect(box.height, `${name} is a 44px target`).toBeGreaterThanOrEqual(44);
      }
      await fitsWidth(page, 'channels');
      await shot(page, `channels-phone-${theme}-${lang}`);
      await chooseWriter(page, w, `channels-phone-${theme}-${lang}`);
      await fitsWidth(page, 'a confirmed choice');
      await part(page, w.cw.sections.approvals, '[data-home-channels-approvals]');
      await fitsWidth(page, 'held routines');
      await shot(page, `channels-phone-approvals-${theme}-${lang}`, '[data-home-channels-approvals]');
      await addShedPlug(page, w, `channels-phone-${theme}-${lang}`);
      await fitsWidth(page, 'MQTT and ESPHome');
      await rotateKey(page, w, `channels-phone-${theme}-${lang}`);
      await fitsWidth(page, 'connections and keys');
      await shot(page, `channels-phone-connections-${theme}-${lang}`, '[data-home-push-connections]');
    });
  }
}

const KEYBOARD = [
  { width: 1440, theme: 'light', lang: 'en' },
  { width: PHONE, theme: 'dark', lang: 'nl' },
] as const satisfies readonly { width: number; theme: Theme; lang: Lang }[];

for (const view of KEYBOARD) {
  test(`channels from the keyboard alone (${view.width}, ${view.theme}, ${view.lang})`, async ({ page }) => {
    const w = wordsOf(view.lang);
    await openChannels(page, view.theme, view.lang, view.width);
    const tab = (name: string) => tabOf(page, name);
    // The parts: Tab reaches the one shown with a visible ring; the arrows, Home and End move between them.
    const readAgain = page.locator('[data-home-setup-read-again]');
    await expect(readAgain).toBeEnabled();
    await readAgain.focus();
    await page.keyboard.press('Tab');
    await expect(tab(w.cw.sections.ties)).toBeFocused();
    const ring = await tab(w.cw.sections.ties).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: Number.parseFloat(cs.outlineWidth) };
    });
    expect(ring.style).not.toBe('none');
    expect(ring.width).toBeGreaterThanOrEqual(2);
    await page.keyboard.press('ArrowRight');
    await expect(tab(w.cw.sections.approvals)).toBeFocused();
    await page.keyboard.press('End');
    await expect(tab(w.cw.sections.values)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tab(w.cw.sections.ties)).toBeFocused();
    await expect(page.locator('[data-home-channels-ties]')).toBeVisible();
    // Enter asks for the preview, which takes the focus; Enter on Confirm saves it once.
    const choose = page.locator(`[data-home-channels-choose="${REF.landingLamp}"]`);
    await choose.focus();
    await page.keyboard.press('Enter');
    const panel = page.locator('[data-home-setup-preview="writer"]');
    await expect(panel.getByRole('heading', { level: 4 })).toBeFocused();
    await panel.locator('[data-home-setup-confirm]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-home-setup-saved="saved"]')).toBeVisible();
    await shot(
      page,
      `channels-keys-saved-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-setup-saved]',
    );
    // The switch moves to MQTT and ESPHome with the arrows; Space ticks a device, Enter previews it.
    const channels = page.getByRole('radio', { name: w.cw.views.channels });
    await channels.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(PUSH)).toBeVisible();
    const add = page.locator(`[data-home-push-add="${REF.shedPlug}"]`);
    await add.focus();
    await page.keyboard.press('Space');
    await expect(add).toBeChecked();
    await page.locator('[data-home-push-preview-add]').focus();
    await page.keyboard.press('Enter');
    await expect(
      page.locator('[data-home-setup-preview="push"]').getByRole('heading', { level: 4 }),
    ).toBeFocused();
    await shot(
      page,
      `channels-keys-push-${view.width}-${view.theme}-${view.lang}`,
      '[data-home-setup-preview]',
    );
    await noTokens(page);
  });
}
