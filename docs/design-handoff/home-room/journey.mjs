// Design checks only. Run with pnpm exec tsx from the checkout after installing Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LightResults } from '../../../packages/home-api/src/v2/index.ts';

const { chromium } = createRequire(new URL('../../../tools/visual/package.json', import.meta.url))('playwright');
const { AxeBuilder } = createRequire(new URL('../../../apps/widget/package.json', import.meta.url))('@axe-core/playwright');
const browser = await chromium.launch();
const problems = [];
const file = new URL('index.html', import.meta.url);
const themes = ['light', 'dark'];
const languages = ['en', 'nl'];
async function visit(width, theme, lang) {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: {width, height: phone ? 844 : 900}, hasTouch: phone, offline: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror', err => problems.push(String(err)));
  page.on('request', request => {
    if (!request.url().startsWith('file:')) problems.push(request.url());
  });
  const t = (en, nl) => lang === 'nl' ? nl : en;
  const lamp = t('Reading lamp', 'Leeslamp');
  const on = t('On', 'Aan');
  const off = t('Off', 'Uit');
  const body = page.locator('main');
  const hero = page.locator('.hero');
  const dialog = page.getByRole('dialog');
  const action = id => page.locator(`[data-action="${id}"]`).first();
  const press = async id => phone ? action(id).tap() : action(id).click();
  const text = locator => locator.innerText();
  const has = async (target, word) => assert.ok((await text(target)).includes(word), `${word} missing from ${await text(target)}`);
  async function open(query = '') {
    await page.goto(`${file}?theme=${theme}&lang=${lang}&shot=1&${query}`);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    assert.equal(await page.locator('html').getAttribute('lang'), t('en-GB', 'nl-NL'));
    // Empty states have no timestamps, so the browser won't fetch DM Mono by itself.
    assert.equal(await page.evaluate(async () => {
      const fonts = ['700 18px "Bricolage Grotesque"', '500 12px "DM Mono"'];
      const loaded = await Promise.all(fonts.map(font => document.fonts.load(font)));
      return loaded.every(faces => faces.length > 0 && faces.every(face => face.status === 'loaded'));
    }), true);
  }
  async function layout(tag) {
    const issues = await page.evaluate(min => {
      const area = document.querySelector('dialog[open]') || document.body;
      const issues = [];
      for (const el of [area, ...area.querySelectorAll('button, h1, h2, p, .device, .actions, .name, .copy, .sheet-body')]) {
        const {width, height, left, right} = el.getBoundingClientRect();
        if (!width) continue;
        if (el.scrollWidth > el.clientWidth + 1 || left < -1 || right > innerWidth + 1)
          issues.push(['overflow', el.className, el.textContent.trim().slice(0, 25), el.scrollWidth, el.clientWidth]);
        if (el.matches('button') && (width < min || height < min))
          issues.push(['size', el.dataset.action, width, height]);
      }
      return issues;
    }, phone ? 48 : 44);
    if (issues.length) problems.push([width, theme, lang, tag, issues]);
  }
  async function access(tag) {
    const report = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
    for (const v of report.violations)
      problems.push([width, theme, lang, tag, v.id, v.nodes.map(n => [n.target, n.failureSummary])]);
  }
  async function keyTo(id) {
    for (let i = 0; i < 20; i++) {
      if (await action(id).evaluate(el => el === document.activeElement)) {
        assert.match(await action(id).evaluate(el => getComputedStyle(el).outlineStyle), /solid/);
        return;
      }
      await page.keyboard.press('Tab');
    }
    assert.fail('Tab could not reach ' + id);
  }

  await open('screen=entry');
  await dialog.getByRole('button', {name: t('Living room', 'Woonkamer')}).click();
  await layout('Room');
  await access('Room');
  await has(hero, lamp);
  await has(hero, t('wall switch', 'wandschakelaar'));
  await has(hero, '22:02');
  assert.equal(await page.getByRole('switch', {name:lamp, checked:true}).count(), 1);
  assert.equal(await page.getByRole('switch', {checked:false}).count(), 2);
  assert.equal(await page.getByRole('button', {name: t('Resume','Hervatten') + ' · ' + lamp}).count(), 1);
  assert.equal(await page.getByRole('button', {name: t('Extend','Verlengen') + ' · ' + lamp}).count(), 1);
  assert.doesNotMatch(await text(body), /installer|diagnos|hp_|ht_|bridge\.|Teo|Mara/i);
  await keyTo('activity');
  await page.keyboard.press('Enter');
  await layout('Activity');
  await access('Activity');
  await has(page.locator('ol'), '22:00:25');
  await has(page.locator('li').first(), t('wall switch','wandschakelaar'));
  await keyTo('results');
  await page.keyboard.press('Space');
  await has(dialog, t('On now','Nu aan'));
  await page.keyboard.press('Escape');
  assert.equal(await action('results').evaluate(b => b === document.activeElement), true);
  await keyTo('set');
  await page.keyboard.press('Enter');
  await layout('Review');
  await access('Review');
  await has(dialog, '22:02');
  await has(dialog, '22:31');
  await keyTo('confirm');
  await page.keyboard.press('Enter');
  await has(hero.locator('h2'), on);
  await has(hero, t('Waiting','wachten'));
  assert.equal(await action('confirm').count(), 0);
  await press('check');
  await has(hero.locator('h2'), off);
  await has(hero, '22:31');
  await has(page.locator('#announcement'), lamp);
  await press('room');
  assert.equal(await page.getByRole('switch', {checked:false}).count(), 3);

  // Two independent lights can have outstanding choices. Checking one leaves the other alone.
  await open('state=wall');
  await press('light-0');
  await press('confirm');
  assert.equal(await page.getByRole('switch').count(), 2);
  await press('light-2');
  await press('confirm');
  await press('check');
  await has(hero.locator('h2'), on);
  await press('focus-0');
  await has(hero.locator('h2'), on);
  await has(hero, t('Waiting','wachten'));
  await press('check');
  assert.equal(await page.getByRole('switch', {name:lamp, checked:false}).count(), 1);
  assert.equal(await page.getByRole('switch', {name:t('Desk lamp','Bureaulamp'), checked:true}).count(), 1);

  await open('state=another');
  await press('extend');
  await has(dialog, '22:32');
  await press('close');
  await has(hero, '22:02');
  await press('extend');
  await press('confirm');
  await has(hero, '22:32');
  await press('resume');
  await has(dialog, '22:32');
  await press('confirm');
  assert.equal(await action('extend').count(), 0);
  await has(hero.locator('h2'), on);

  await open('state=ready');
  await press('night');
  await layout('Good night preview');
  await access('Good night preview');
  const reports = page.locator('.report .device');
  assert.equal(await reports.count(), 3);
  assert.deepEqual(await reports.locator('strong').allTextContents(), [on,on,off]);
  await press('start');
  await layout('Good night results');
  await access('Good night results');
  const data = await page.evaluate(() => JSON.parse(document.querySelector('#replay').textContent));
  const pending = LightResults.parse(data.pending);
  const late = LightResults.parse(data.late);
  assert.equal(late.batch, pending.batch);
  assert.deepEqual(pending.results.map(r => r.status), ['already_off','pending','confirmed']);
  assert.deepEqual(late.results.map(r => r.status), ['already_off','confirmed','confirmed']);
  assert.deepEqual(late.results.map(({status,...r}) => r), pending.results.map(({status,...r}) => r));
  assert.deepEqual(await reports.locator('strong').allTextContents(), [off,t('Pending','In afwachting'),off]);
  assert.equal(await action('start').count(), 0);
  await press('refresh');
  assert.deepEqual(await reports.locator('strong').allTextContents(), [off,off,off]);
  await has(reports.nth(1),'25');
  assert.equal(await action('refresh').count(), 0);
  await press('close');
  await has(page.locator('.log'), '22:00:25');
  assert.equal(await page.getByRole('switch', {checked:false}).count(), 3);
  await open('state=ordinary');
  await press('night');
  await press('start');
  assert.deepEqual(await reports.locator('strong').allTextContents(), [off,off,off]);
  assert.doesNotMatch(await text(dialog), /25/);

  await open('state=offline&screen=results');
  await layout('Offline');
  await access('Offline');
  assert.deepEqual(await reports.locator('strong').allTextContents(), ['Offline',off,off]);
  assert.doesNotMatch(await text(dialog), /25/);
  await press('refresh');
  await has(dialog.getByRole('status'), t('No new','geen nieuwe'));
  await press('close');
  assert.equal(await page.getByRole('switch', {name: lamp}).count(), 0);
  await open('state=timeout&screen=results');
  await has(reports.nth(1), t('Unconfirmed','Onbevestigd'));
  await open('state=unknown');
  await has(hero, t('Origin unknown','Oorzaak onbekend'));
  assert.doesNotMatch(await text(body), /wall switch|wandschakelaar/i);
  await press('check');
  assert.doesNotMatch(await text(body), /wall switch|wandschakelaar/i);
  await open('state=paused');
  assert.equal(await page.getByRole('switch').count(), 0);
  for (const id of ['night','set','resume','extend']) assert.equal(await action(id).count(), 0);
  await open('state=stale');
  assert.equal(await action('set').count(), 0);
  await has(hero, '22:02');
  await press('check');
  await has(hero, '22:02');
  for (const [story, end] of [['failed','22:02'], ['conflict','22:15']]) {
    await open('state=' + story);
    await press('extend');
    await press('confirm');
    assert.equal(await page.locator('.notice').count(), 1);
    await has(hero, end);
    await has(hero.locator('h2'), on);
    await press('extend');
    await has(dialog, end);
  }
  for (const state of ['empty','loading','error']) {
    await open('state=' + state);
    assert.equal(await page.getByRole('switch').count(), 0);
    assert.equal(await action('night').count(), 0);
    await layout(state);
  }
  await press('retry');
  await has(hero, lamp);
  if (phone) {
    await page.setViewportSize({width:320,height:640});
    for (const screen of ['room','activity','preview','results','review']) {
      await open('long=1&screen=' + screen);
      await layout(screen + ' 320');
      await page.evaluate(() => {document.documentElement.style.fontSize = '200%';});
      await layout(screen + ' 200%');
    }
  }
  await page.goto(`${file}?lang=${lang}&theme=${theme}`);
  await page.getByRole('link', {name: t('Good night','Welterusten'), exact:true}).click();
  await has(dialog, t('Good night','Welterusten'));
  await context.close();
  console.log(`Completed ${width} · ${lang} · ${theme}`);
}
try {
  for (const width of [1440,390]) for (const theme of themes) for (const lang of languages)
    await visit(width, theme, lang);
  assert.deepEqual(problems, []);
  console.log('Resident journeys, per-light reports, accessibility and layout passed offline.');
} finally {
  await browser.close();
}
