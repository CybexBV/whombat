/** The Energy route with a resident's own session, including a recheck after Home stops steering the charger. */
import { resolve } from 'node:path';
import { homeBoxPath, homeEnergyPlanWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, type FakeHomeApp, fakeEnergySetupSetup } from '@whombat/client/home-box-app/fake';
import { expect, OUT, openApp, settle, THEMES, test } from './support/harness';

for (const theme of THEMES) {
  for (const [width, lang] of [
    [1440, 'en'],
    [390, 'nl'],
  ] as const) {
    test(`energy plan · ${width} · ${lang} · ${theme}`, async ({ page }) => {
      const w = homeEnergyPlanWords(lang);
      await page.addInitScript(() => {
        localStorage.setItem('whombat:fixture-homeboxes', 'member');
        localStorage.setItem('whombat:fixture-home-household', 'ready');
        localStorage.setItem('whombat:fixture-home-energy-setup', 'on');
      });
      await openApp(page, { path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=${lang}`, width, theme });
      const plan = page.getByRole('region', { name: w.title });
      await expect(plan).toHaveAttribute('data-home-energy-plan', 'ready');
      await expect(plan).toContainText(w.kind.ev);
      await expect(plan).toContainText(w.forecast);
      await expect(plan).toContainText(w.advice);
      await expect(plan.getByRole('button', { name: w.reviewOn })).toHaveCount(0);
      await settle(page);
      const refresh = plan.getByRole('button', { name: w.refresh });
      const target = await refresh.boundingBox();
      expect(target?.height).toBeGreaterThanOrEqual(44);
      expect(target?.width).toBeGreaterThanOrEqual(44);
      expect(await plan.evaluate((card) => card.scrollWidth - card.clientWidth)).toBeLessThanOrEqual(1);
      await plan.screenshot({ path: resolve(OUT, 'home-energy-plan', `${width}-${theme}-${lang}.png`) });
      await page.evaluate((setup) => {
        const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: FakeHomeApp };
        hub.app.tellEnergySetup(setup);
      }, fakeEnergySetupSetup('fresh'));
      await refresh.click();
      await expect(plan).toContainText(w.unavailable);
      await expect(plan.getByRole('listitem')).toHaveCount(0);
    });
  }
}

test('a narrow screen keeps the limitations, price increase and all periods readable', async ({ page }) => {
  const w = homeEnergyPlanWords('nl');
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-household', 'ready');
  });
  await openApp(page, {
    path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=nl`,
    width: 320,
    height: 1450,
    theme: 'light',
  });
  const plan = page.getByRole('region', { name: w.title });
  await expect(plan).toHaveAttribute('data-home-energy-plan', 'ready');
  // The sample home has only a car. Give this visit a longer forecast to check folding and a more costly choice.
  await page.evaluate(() => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: FakeHomeApp };
    const session = hub.app.session;
    const call = session.call.bind(session);
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    session.call = (async (name, input) => {
      if (name !== 'energy.plan') return call(name, input);
      return {
        state: 'limited',
        asOf: at(-1),
        until: at(14),
        plannedEur: 1.15,
        baselineEur: -0.15,
        reasons: ['De stroomprijzen voor morgen zijn nog niet bekend.'],
        periods: [
          {
            kind: 'ev',
            action: 'charge',
            powerW: 3600,
            start: at(1),
            end: at(2),
            reason: 'De auto moet klaar zijn voor vertrek.',
          },
          {
            kind: 'battery',
            action: 'hold',
            powerW: null,
            start: at(1),
            end: at(2),
            reason: 'De accu houdt stroom over voor vanavond.',
          },
          {
            kind: 'hot_water',
            action: 'heat',
            powerW: 1800,
            start: at(3),
            end: at(4),
            reason: 'Dan is er genoeg zonnestroom.',
          },
          {
            kind: 'heating',
            action: 'heat',
            powerW: 900,
            start: at(12),
            end: at(14),
            reason: 'Zo blijft de kamer warm.',
          },
        ],
      };
    }) as typeof session.call;
  });
  await plan.getByRole('button', { name: w.refresh }).click();
  await expect(plan).toContainText(w.limited);
  await expect(plan).not.toContainText(w.advice);
  await expect(plan).toContainText(w.stale);
  await expect(plan).toContainText('€1,30 meer');
  await expect(plan.getByRole('listitem')).toHaveCount(3);
  await plan.getByRole('button', { name: w.show(1) }).click();
  await expect(plan.getByRole('listitem')).toHaveCount(4);
  await settle(page);
  expect(await plan.evaluate((card) => card.scrollWidth - card.clientWidth)).toBeLessThanOrEqual(1);
  await plan.screenshot({ path: resolve(OUT, 'home-energy-plan', '320-limited.png') });
  await plan.getByRole('button', { name: w.fewer }).click();
  await expect(plan.getByRole('listitem')).toHaveCount(3);
});

test('the owner reviews scheduling and can still turn it off without a forecast', async ({ page }) => {
  const w = homeEnergyPlanWords('nl');
  await page.addInitScript(() => {
    localStorage.setItem('whombat:fixture-homeboxes', 'owner');
    localStorage.setItem('whombat:fixture-home-household', 'ready');
    localStorage.setItem('whombat:fixture-home-energy-setup', 'on');
  });
  await openApp(page, {
    path: `${homeBoxPath(FAKE_HOME_BOX.key)}/energy?lang=nl`,
    width: 320,
    height: 1450,
    theme: 'dark',
  });
  const plan = page.getByRole('region', { name: w.title });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  await button(w.reviewOn).click();
  await expect(plan).toContainText(w.risk);
  await expect(plan).toContainText(w.advice);
  await settle(page);
  expect(await plan.evaluate((card) => card.scrollWidth - card.clientWidth)).toBeLessThanOrEqual(1);
  await plan.screenshot({ path: resolve(OUT, 'home-energy-plan', '320-review.png') });
  await button(w.cancel).click();
  await button(w.reviewOn).click();
  await button(w.confirmOn).click();
  await expect(plan).toContainText(w.active);
  await page.evaluate((setup) => {
    const hub = window.__WHOMBAT__?.services.homeBoxes as unknown as { app: FakeHomeApp };
    hub.app.tellEnergySetup(setup);
  }, fakeEnergySetupSetup('fresh'));
  await button(w.refresh).click();
  await expect(plan).toContainText(w.unavailable);
  await button(w.reviewOff).click();
  await expect(plan).toContainText(w.stop);
  await button(w.confirmOff).click();
  await expect(plan).toContainText(w.advice);
  await expect(plan).toContainText(w.needForecast);
  await expect(button(w.reviewOn)).toHaveCount(0);
});
