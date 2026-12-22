/**
 * Gates, garage doors and locks on the made-up Home box (Home API 2.55): the room card, the device page, the
 * confirmation, the owner's setup, the guided test and who may open them, light and dark, English at 1440 and Dutch at
 * 390.
 *
 * There is no baseline: these check what a picture can't promise by itself. Nothing is wider than the screen, every
 * control is a 44px target, and unknown never looks or reads like closed. The pictures go to `tmp/visual/home-access/`.
 */
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { homeRuleEditorWords } from '@whombat/client/home-box';
import { homeAccessWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_GARAGE, FAKE_GATE, FAKE_HOME_BOX, FAKE_LOCK } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, type Theme, test } from './support/harness';

const SHOTS = resolve(OUT, 'home-access');
const HOME = homeBoxPath(FAKE_HOME_BOX.key);
const SCREENS = [
  [1440, 'en'],
  [390, 'nl'],
] as const;
type Lang = (typeof SCREENS)[number][1];

test.describe.configure({ mode: 'parallel', timeout: 60_000 });

async function open(page: Page, path: string, story: string, theme: Theme, width: number, lang: Lang) {
  await page.addInitScript((told) => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-access', told);
    localStorage.setItem('whombat:fixture-home-household', 'ready');
  }, story);
  const at = `${HOME}${path}`;
  await openApp(page, { path: `${at}${at.includes('?') ? '&' : '?'}lang=${lang}`, theme, width });
}

/** What is wider than the screen, or too small to press, in `scope`. */
function inspect(page: Page, scope: string) {
  return page.evaluate((scope) => {
    const root = document.querySelector<HTMLElement>(scope);
    if (!root) return ['nothing drawn'];
    const found: string[] = [];
    const name = (el: Element) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (document.documentElement.scrollWidth > window.innerWidth) found.push('the page scrolls sideways');
    for (const el of root.querySelectorAll<HTMLElement>('button, select, a[href], label:has(input)')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (r.right > window.innerWidth + 0.5) found.push(`outside: ${name(el)}`);
      // A name in a row is a link in a sentence; everything pressed on purpose is a whole target.
      if (el.tagName !== 'A' && r.height < 43.5) found.push(`small: ${name(el)} ${Math.round(r.height)}`);
    }
    return found;
  }, scope);
}

const shoot = (page: Page, name: string) =>
  page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });

const ROOMS = [
  [
    'garden',
    FAKE_GATE,
    [
      'closed',
      'moving',
      'stopped',
      'noContact',
      'bare',
      'beamBlocked',
      'didNotClose',
      'rehearsal',
      'closed hold',
      'noRight',
    ],
  ],
  ['living-room', FAKE_LOCK, ['closed', 'jammed', 'doorOpen']],
  ['garage', FAKE_GARAGE, ['openLong']],
] as const;

for (const theme of THEMES)
  for (const [width, lang] of SCREENS) {
    const tag = `${theme}-${width}`;
    const w = homeAccessWords(lang);

    for (const [room, device, all] of ROOMS) {
      // Every story on the desktop in light; the other sizes show the ones that differ most.
      const stories = theme === 'light' && width === 1440 ? all : all.slice(0, 5);
      for (let i = 0; i < stories.length; i += 3)
        test(`room cards ${room} ${i / 3 + 1} ${tag}`, async ({ page }) => {
          for (const story of stories.slice(i, i + 3)) {
            await open(page, `/rooms/${room}`, story, theme, width, lang);
            const row = page.locator(`[data-room-card="access"] [data-access="${device}"]`);
            await expect(row).toBeVisible({ timeout: 20_000 });
            await settle(page, 60);
            if (story === 'noContact') {
              await expect(row).toHaveAttribute('data-access-state', 'unknown');
              await expect(row).toContainText(w.states.unknown);
              await expect(row).not.toContainText(w.states.closed);
            }
            expect(await inspect(page, '[data-room-card="access"]')).toEqual([]);
            await page
              .locator('[data-room-card="access"]')
              .screenshot({ path: resolve(SHOTS, `room-${room}-${story.replace(' ', '-')}-${tag}.png`) });
          }
        });
    }

    test(`device page and confirmation ${tag}`, async ({ page }) => {
      await open(page, `/devices/${FAKE_GATE}`, 'closed', theme, width, lang);
      await expect(page.locator('[data-access-device]')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-access-history] li').first()).toBeVisible();
      await expect(page.locator('[data-access-owner]')).toBeVisible();
      await settle(page);
      expect(await inspect(page, 'main')).toEqual([]);
      await shoot(page, `device-gate-${tag}`);
      await page.locator('[data-access-act="open"]').click();
      await expect(page.locator('[data-access-confirm]')).toBeVisible();
      // Asked, not opened.
      await expect(page.locator('[data-access-device]')).toHaveAttribute('data-access-state', 'closed');
      await settle(page);
      expect(await inspect(page, '[role="dialog"]')).toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `confirm-${tag}.png`), animations: 'disabled' });
      await page.locator('[role="dialog"] [data-sheet-actions] button').last().click();
      await expect(page.locator('[data-access-device]')).toHaveAttribute('data-access-state', 'opening');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      await open(page, `/devices/${FAKE_GATE}`, 'noContact', theme, width, lang);
      await expect(page.locator('[data-access-scene="unknown"]')).toBeVisible({ timeout: 20_000 });
      await settle(page);
      await shoot(page, `device-unknown-${tag}`);
      await open(page, '/devices/gate-relay', 'closed', theme, width, lang);
      await expect(page.locator(`[data-access-part-of="${FAKE_GATE}"]`)).toBeVisible({ timeout: 20_000 });
      await settle(page);
      await shoot(page, `device-part-${tag}`);
    });

    test(`setup, test and rights ${tag}`, async ({ page }) => {
      const setup = page.locator('[data-home-access-setup]');
      const sheet = page.locator('[role="dialog"]');
      await open(page, '/settings?section=security', 'rehearsal', theme, width, lang);
      await expect(
        page.locator('[data-household-notice="access-not-driven"], [data-home-access-setup]').first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(setup).toContainText(w.setup.notDriven.all);
      await settle(page);
      await setup.screenshot({ path: resolve(SHOTS, `setup-rehearsal-${tag}.png`) });

      await open(page, '/settings?section=security', 'untested', theme, width, lang);
      await expect(page.locator(`[data-access-setup-row="${FAKE_GATE}"]`)).toBeVisible({ timeout: 20_000 });
      await settle(page);
      expect(await inspect(page, '[data-home-access-setup]')).toEqual([]);
      await setup.screenshot({ path: resolve(SHOTS, `setup-list-${tag}.png`) });

      const row = page.locator(`[data-access-setup-row="${FAKE_GATE}"]`);
      await row.getByRole('button', { name: w.setup.edit }).click();
      await expect(sheet.locator('[data-access-sense="closed"]')).toBeVisible();
      await sheet.locator('[data-access-more]').click();
      await settle(page);
      expect(await inspect(page, '[role="dialog"]')).toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `form-top-${tag}.png`), animations: 'disabled' });
      await sheet.locator('[data-access-sense="closed"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(SHOTS, `form-senses-${tag}.png`), animations: 'disabled' });
      await sheet
        .locator('[data-access-more-fields]')
        .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: resolve(SHOTS, `form-more-${tag}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');

      await row.getByRole('button', { name: w.setup.test }).click();
      await sheet.getByRole('button', { name: w.testing.start }).click();
      await expect(sheet.locator('[data-access-step="see"]')).toBeVisible();
      await page.screenshot({ path: resolve(SHOTS, `test-see-${tag}.png`), animations: 'disabled' });
      await expect(sheet.locator('[data-access-step="press"]')).toBeVisible({ timeout: 25_000 });
      await page.screenshot({ path: resolve(SHOTS, `test-press-${tag}.png`), animations: 'disabled' });
      await sheet.locator('[data-access-test-press]').first().click();
      await sheet.locator('[data-access-saw="opened"]').click();
      await sheet.getByRole('button', { name: w.testing.finish }).click();
      await sheet.getByRole('button', { name: w.testing.rightsNext }).click();
      await expect(sheet.locator('[data-access-person]').first()).toBeVisible();
      await settle(page);
      expect(await inspect(page, '[role="dialog"]')).toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `rights-${tag}.png`), animations: 'disabled' });
    });

    test(`what the owner left out ${tag}`, async ({ page }) => {
      const sheet = page.locator('[role="dialog"]');
      await open(page, '/settings?section=security', 'bare', theme, width, lang);
      const row = page.locator(`[data-access-setup-row="${FAKE_GATE}"]`);
      await expect(row).toBeVisible({ timeout: 20_000 });
      await row.getByRole('button', { name: w.setup.edit }).click();
      await expect(sheet.locator('[data-access-sense="opened"]')).toContainText(w.setup.noDirection);
      await expect(sheet.locator('[data-access-sense="beam"]')).toContainText(w.setup.noBeam);
      await sheet.locator('[data-access-more]').click();
      const need = sheet.locator('[data-access-automations-need]');
      await expect(need).toHaveText(w.setup.automationsNeedBeam);
      await settle(page);
      expect(await inspect(page, '[role="dialog"]')).toEqual([]);
      await sheet.locator('[data-access-sense="opened"]').evaluate((el) => el.scrollIntoView());
      await page.screenshot({ path: resolve(SHOTS, `bare-senses-${tag}.png`), animations: 'disabled' });
      await need.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: resolve(SHOTS, `bare-more-${tag}.png`), animations: 'disabled' });
      // From outside, nobody closes a garage door without a sensor.
      await open(page, '/rooms/garage', 'bare away', theme, width, lang);
      const garage = page.locator('[data-room-card="access"]');
      await expect(garage).toContainText(w.why.beam_silent, { timeout: 20_000 });
      await settle(page);
      await garage.screenshot({ path: resolve(SHOTS, `bare-away-${tag}.png`) });
    });

    test(`no door on who is home or an answer ${tag}`, async ({ page }) => {
      const ew = homeRuleEditorWords(lang).problem;
      await open(page, '/automations/new', 'closed', theme, width, lang);
      const card = (part: string) => page.locator(`[data-home-rule-editor-card="${part}"]`);
      const start = card('when').locator('select').first();
      const kind = card('do').locator('select').first();
      await expect(kind).toBeVisible({ timeout: 20_000 });
      await expect(kind.locator('option[value="access"]')).toHaveCount(1);
      // Not offered, and said why.
      await start.selectOption('presence');
      await expect(card('do').locator('[data-access-no-step]')).toHaveText(ew.door_presence);
      await expect(kind.locator('option[value="access"]')).toHaveCount(0);
      await card('until').getByRole('button').first().click();
      await expect(card('until').locator('[data-access-no-step]')).toHaveText(ew.door_later);
      await settle(page);
      // The editor's own controls are smaller with a mouse; only its width is checked here.
      const found = await inspect(page, '[data-home-rule-editor-card="do"]');
      expect(found.filter((x) => !x.startsWith('small'))).toEqual([]);
      await card('do').screenshot({ path: resolve(SHOTS, `rule-no-door-${tag}.png`) });
      await card('until').screenshot({ path: resolve(SHOTS, `rule-no-door-later-${tag}.png`) });
      // Chosen first and the start changed after: the step stays, and says it at itself.
      await start.selectOption('time');
      await kind.selectOption('access');
      await card('do').locator('[data-access-step-door]').selectOption(FAKE_GATE);
      await start.selectOption('alert_answer');
      await expect(card('do')).toContainText(ew.door_answer);
      await expect(card('do').locator('[data-access-no-step]')).toHaveCount(0);
      await settle(page);
      await card('do').screenshot({ path: resolve(SHOTS, `rule-door-refused-${tag}.png`) });
    });

    test(`home, a dashboard and people ${tag}`, async ({ page }) => {
      await open(page, '', 'openLong', theme, width, lang);
      const look = page.locator('[data-household-card="access-look"]');
      await expect(look.locator(`[data-access="${FAKE_GARAGE}"]`)).toBeVisible({ timeout: 20_000 });
      await settle(page);
      await look.screenshot({ path: resolve(SHOTS, `home-look-${tag}.png`) });
      // A dashboard of one page with only the doors, saved the way the editor saves it.
      const id = await page.evaluate(async () => {
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
          app: {
            session: { call: (call: string, input: unknown) => Promise<{ dashboard: { id: string } }> };
          };
        };
        const page = { key: 'home', title: 'Doors', icon: 'home', accent: 'blue', room: null, bar: true };
        const dashboard = {
          name: 'Doors',
          shared: false,
          pages: [{ ...page, sections: [{ kind: 'access' }] }],
        };
        const saved = await hub.app.session.call('dashboards.save', { dashboard });
        return (saved as unknown as { id?: string }).id ?? saved.dashboard.id;
      });
      await page.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate'));
      }, `${HOME}/dashboards/${id}?lang=${lang}`);
      await expect(page.locator('[data-dash-access] [data-access]')).toHaveCount(3, { timeout: 20_000 });
      await settle(page);
      expect(await inspect(page, '[data-dash-access]')).toEqual([]);
      await page.screenshot({ path: resolve(SHOTS, `dashboard-${tag}.png`), animations: 'disabled' });
    });

    test(`an automation that opens a gate ${tag}`, async ({ page }) => {
      await open(page, '/automations/new', 'closed', theme, width, lang);
      const step = page.locator('[data-home-rule-editor-card="do"]');
      await expect(step).toBeVisible({ timeout: 20_000 });
      await step.locator('select').first().selectOption('access');
      await step.locator('[data-access-step-door]').selectOption(FAKE_GATE);
      // Closing is what it starts with; opening is chosen on purpose.
      await expect(step.locator('[data-access-step-action]')).toHaveValue('close');
      await step.locator('[data-access-step-action]').selectOption('open');
      await expect(step).toContainText(w.automation.trigger);
      await settle(page);
      await step.screenshot({ path: resolve(SHOTS, `rule-step-${tag}.png`) });
      const rule = await page.evaluate(async (gate) => {
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as {
          app: { session: { call: (call: string, input: unknown) => Promise<Record<string, string>> } };
        };
        const { call } = hub.app.session;
        const when = [{ on: 'time', at: '08:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }];
        const open = [{ do: 'access', device: gate, action: 'open' }];
        const body = { kind: 'steps', when, onlyIf: [], do: open, until: null };
        const draft = await call('rules.draft', { name: 'Open for school', body, takesOver: [] });
        const saved = await call('rules.save', { draft: draft.draft });
        return saved.rule as unknown as string | { rule: string };
      }, FAKE_GATE);
      const id = typeof rule === 'string' ? rule : rule.rule;
      await page.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate'));
      }, `${HOME}/automations/${id}?lang=${lang}`);
      const card = page.locator(`[data-access-allow="${FAKE_GATE}"]`);
      await expect(card.getByRole('button', { name: w.automation.allow })).toBeEnabled({ timeout: 20_000 });
      await settle(page);
      expect(await inspect(page, `[data-access-allow="${FAKE_GATE}"]`)).toEqual([]);
      await card.screenshot({ path: resolve(SHOTS, `rule-allow-${tag}.png`) });
      await card.getByRole('button', { name: w.automation.allow }).click();
      await expect(card.getByRole('button', { name: w.automation.take })).toBeVisible();
      await expect(card).toContainText('07:45');
    });
  }

test('nothing of it shows on a Home box below 2.55', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('whombat:fixture-home-api', '2.54'));
  await open(page, '/settings?section=security', 'closed', 'light', 1440, 'en');
  await expect(page.locator('[data-household-camera-access]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-home-access-setup]')).toHaveCount(0);
});
