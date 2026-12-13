// Exercises the offline mock. Existing contract and app tests cover the shipping clients.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const { chromium } = createRequire(new URL('../../../tools/visual/package.json',import.meta.url))('playwright');
const { AxeBuilder } = createRequire(new URL('../../../apps/widget/package.json',import.meta.url))('@axe-core/playwright');
const file = new URL('index.html',import.meta.url);
const browser = await chromium.launch();
const problems = [];
let audits = 0;
let layouts = 0;
async function journey(lang,theme,width) {
  const nl = lang === 'nl';
  const phone = width === 390;
  const context = await browser.newContext({offline:true,viewport:{width,height:phone ? 844:900},hasTouch:phone});
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror',err=>problems.push(err.message));
  page.on('request',req=>{ if (!req.url().startsWith('file:')) problems.push(req.url()); });
  const button = id => page.locator(`button[data-do="${id}"]:visible`).first();
  const press = async (...ids) => {
    for (const id of ids) await (phone ? button(id).tap() : button(id).click());
  };
  const absent = async (...ids) => {
    for (const id of ids) assert.equal(await button(id).count(),0,`${id} present at ${page.url()}`);
  };
  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const text = async (target=main) => target.innerText();
  const now = page.locator('.choice');
  const on = nl ? 'Aan':'On';
  const off = nl ? 'Uit':'Off';
  const unsaved = nl ? 'Niets opgeslagen':'Nothing saved';
  const noPrivate = /Teo|Mara|Linden Lane|22:00:25|living room|woonkamer|presence|aanwezig|activity|activiteit|motion|beweging|reading lamp|leeslamp|Home Assistant|diagnos|10\.83/i;
  async function visit(query) {
    await page.goto(`${file}?shot&lang=${lang}&theme=${theme}&view=${query}`);
    await page.evaluate(()=>document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('lang'),nl ? 'nl-NL':'en-GB');
    assert.equal(await page.locator('h1').count(),1);
  }
  async function layout(view) {
    layouts++;
    const errors = await page.evaluate(() => {
      const area = document.querySelector('dialog[open]') || document.body;
      const min = document.querySelector('.wall') ? 64 : innerWidth < 760 ? 48:44;
      const issues = [];
      for (const item of [area,...area.querySelectorAll('h1,h2,h3,button,summary,p,.card,.row,.actions,.kicker')]) {
        const {left,right,width,height} = item.getBoundingClientRect();
        if (!width) continue;
        if (item.scrollWidth > item.clientWidth + 1 || left < -1 || right > innerWidth + 1 ||
          (item.matches('button,summary') && (width < min || height < min))) {
          issues.push([item.textContent.slice(0,30),left,right,width,height,item.scrollWidth]);
        }
      }
      return issues;
    });
    if (errors.length) problems.push([view,theme,lang,errors]);
  }
  async function audit(view) {
    audits++;
    const report = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
    for (const v of report.violations)
      problems.push([view,theme,lang,width,v.id,v.nodes.slice(0,3).map(n=>[n.target,n.failureSummary])]);
  }
  const views = ['home','rooms','routines','energy','activity','settings&as=owner','wall','widgets'];
  for (const view of views) {
    await visit(view);
    await layout(view);
    await audit(view);
    if (view === 'home') {
      assert.equal(await page.locator('.brand:visible').count(),1);
      assert.equal(await page.locator('.person:visible').count(),phone ? 0 : 1);
    }
    if (view === 'home') {
      assert.equal(await page.evaluate(()=>document.fonts.check('700 36px "Bricolage Grotesque"') &&
        document.fonts.check('400 13px "DM Mono"')),true);
    }
  }
  await visit('home');
  assert.match(await text(), nl ? /1,17 van 12/:/1\.17 of 12/);
  assert.doesNotMatch(await text(),/Quiet evening|Rustige avond/);
  await press('energy');
  for (const fact of ['7 A','3 A','9%',nl?'10,83':'10.83',nl?'€0,36':'€0.36',nl?'€0,31':'€0.31'])
    assert.ok((await text()).includes(fact),fact);
  await press('charge');
  await layout('charging advice');
  await press('close');
  await visit('energy&state=stale');
  assert.doesNotMatch(await text(),/€|10[.,]83/);
  await press('retry');
  assert.match(await text(),/€0[.,]36/);
  await visit('rooms');
  if (!phone) {
    for (let i=0;i<18 && !await button('switch').evaluate(b=>b===document.activeElement);i++)
      await page.keyboard.press('Tab');
    assert.equal(await button('switch').evaluate(b=>b===document.activeElement && getComputedStyle(b).outlineStyle==='solid'),true);
    await page.keyboard.press('Enter');
    assert.match(await text(dialog),/22:02.*22:31/);
    await page.keyboard.press('Escape');
    assert.equal(await button('switch').evaluate(b=>b===document.activeElement),true);
  }
  await press('extend','accept-extend');
  assert.match(await text(now),/22:32/);
  await press('resume','accept-resume');
  assert.ok((await text(now)).includes(`· ${on}`));
  await absent('resume','extend');
  await press('switch','accept-switch');
  assert.ok((await text(now)).includes(`· ${on}`));
  await absent('switch');
  await press('read');
  assert.ok((await text(now)).includes(`· ${off}`));
  await press('blind','accept-blind');
  assert.doesNotMatch(await text(now),/Waiting|Wachten/);
  await press('read-blind');
  assert.match(await text(),/\b0% open/);
  await visit('rooms&state=lost');
  await press('switch','accept-switch','read');
  assert.match(await text(now),/22:02/);
  await visit('rooms&state=another');
  await press('switch');
  assert.match(await text(dialog),/Another resident|andere bewoner/);
  await press('close');
  assert.match(await text(now),/22:02/);
  await press('blind','accept-blind','switch','accept-switch','read-blind');
  assert.ok((await text(now)).includes(`· ${on}`));
  await press('read');
  assert.ok((await text(now)).includes(`· ${off}`));
  await visit('activity&state=waiting');
  await press('later');
  assert.match(await text(),/22:00:25/);
  assert.match(await text(),/21[.,]1.+21[.,]2.+0[.,]2.+18/);
  assert.ok((await text(now)).includes(`· ${on}`));
  for (const state of ['missing','private']) {
    await visit('activity&state='+state);
    assert.doesNotMatch(await text(),/21[.,]2/);
  }
  await visit('routines&as=owner');
  await press('routine');
  assert.ok((await text(dialog)).includes(unsaved));
  await absent('save','undo','enable');
  await press('close');
  await visit('routines&editing');
  await press('routine');
  await absent('save');
  await press('close','preference','plus','preview');
  assert.match(await text(dialog),/23 °C/);
  assert.match(await text(dialog),/20–22 °C/);
  await press('save');
  assert.match(await text(),/23 °C/);
  await press('undo','restore-edit');
  assert.doesNotMatch(await text(),/23 °C/);
  await absent('undo');
  await visit('routines&as=owner&editing');
  await press('goal','preview','save','energy');
  assert.match(await text(),/21–22 °C/);
  await press('activity');
  assert.match(await text(),/21[.,]2/);
  await visit('routines&as=owner&editing&panel=routine');
  await page.evaluate(()=>transition('offline'));
  await absent('save','undo');
  await press('retry');
  await absent('save','undo','enable');
  for (const state of ['unverified','changed','timeout','superseded','ready']) {
    await visit(`routines&as=owner&editing&state=${state}`);
    await press('routine');
    await layout(state);
    if (state === 'unverified') {
      await absent('save');
      continue;
    }
    assert.ok((await text(dialog)).includes(unsaved));
    if (state === 'ready') await audit('routine preview');
    await press('save');
    if (state === 'changed' || state === 'timeout') {
      await absent('undo','enable');
      assert.ok((await text()).includes(unsaved));
    } else if (state === 'superseded') {
      await press('undo','restore-edit');
      await absent('undo');
      assert.match(await text(),/Someone|Iemand/);
    } else {
      assert.equal(await page.locator('.schedule .tag').innerText(),off);
      await press('home');
      assert.doesNotMatch(await text(),/Quiet evening|Rustige avond/);
      await press('routines','enable','activate');
      await absent('undo','enable');
      await press('home');
      assert.match(await text(),/Quiet evening|Rustige avond/);
    }
  }
  await visit('settings');
  await absent('setup','impact','diagnostics');
  await press('withdraw');
  await absent('withdraw');
  await visit('settings&as=owner');
  for (const id of ['setup','impact','diagnostics']) {
    await press(id);
    await layout(id);
    if (id === 'impact') assert.match(await text(dialog),/socket|stopcontact/);
    if (id === 'diagnostics') assert.match(await text(dialog),/L1.*L2.*L3/);
    await press('close');
  }
  for (const state of ['paused','restore','offline','denied','loading','error','empty','older']) {
    await visit('rooms&'+(state === 'older' ? 'older':'state='+state));
    await absent('switch','blind','resume','extend');
    if (state === 'offline') assert.match(await text(),/12 [Dd]ec.*22:01/);
    if (state === 'denied') assert.doesNotMatch(await text(),noPrivate);
    if (['offline','error','empty'].includes(state)) {
      await press('retry');
      assert.equal(await button('switch').count(),1);
    }
  }
  for (const view of ['wall','guest','installer','widgets']) {
    await visit(view+'&as=owner&editing');
    assert.doesNotMatch(await text(),noPrivate);
    await absent('settings','activity','impact','diagnostics','tile-0');
    if (view === 'guest' || view === 'installer') await absent('tile-1','tile-2');
    if (view === 'wall') {
      assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
      await press('tile-1','confirm-1','check-tile');
      assert.equal(await page.locator('.tile strong').nth(1).innerText(),on);
    }
    if (view === 'widgets') {
      assert.equal(await page.evaluate(()=>hasWidget(signedExample) &&
        !hasWidget({...signedExample,enabled:false}) && !hasWidget({...signedExample,appGroup:null}) &&
        !hasWidget({...signedExample,extensionGroup:'different'}) &&
        !hasWidget({...signedExample,signedDeviceChecked:false})),true);
      assert.equal(await page.locator('[data-widget="iphone-disabled"] time').count(),0);
      assert.equal(await page.locator('[data-widget="iphone-verified"] time').count(),2);
      assert.equal(await page.locator('[data-widget="android-empty"] time').count(),0);
      assert.match(await text(),/12 [Dd]ec.*22:01/);
      await press('launch');
      await absent('switch','save');
      await press('close');
    }
    await page.evaluate(()=>transition('withdrawn'));
    assert.equal(await page.locator('time,.tile,.snapshot').count(),0);
  }
  await visit('guest&state=free');
  await press('tile-0','confirm-0');
  await page.evaluate(()=>transition('expired'));
  await absent('check-tile','tile-0');
  await visit('wall&state=offline');
  await absent('tile-0','tile-1','tile-2');
  await press('retry','tile-2','confirm-2','check-tile');
  assert.match(await text(),/Closed|Dicht/);
  await press('tile-2','confirm-2','check-tile');
  assert.match(await text(),/Open/);
  await visit('activity');
  await page.evaluate(()=>transition('closed'));
  assert.doesNotMatch(await page.locator('body').innerText(),noPrivate);
  await visit('routines&editing&as=owner&panel=routine');
  await page.evaluate(()=>transition('denied'));
  await absent('save','undo','settings');
  assert.doesNotMatch(await page.locator('body').innerText(),noPrivate);
  if (phone) {
    await page.setViewportSize({width:320,height:740});
    for (const view of [...views,'routines&as=owner&editing&panel=routine','rooms&panel=switch','settings&as=owner&panel=impact']) {
      await visit(view+'&long');
      await layout(view+' 320');
      await page.evaluate(()=>document.documentElement.style.fontSize='200%');
      await layout(view+' 320 at 200%');
    }
  }
  await context.close();
  console.log(lang,theme,width,'complete');
}
try {
  assert.match(readFileSync(new URL('../../../apps/mobile/app.config.cjs',import.meta.url),'utf8'),/const IOS_APP_GROUP_ENABLED = false;/);
  for (const lang of ['en','nl']) for (const theme of ['light','dark']) for (const width of [1440,390]) {
    await journey(lang,theme,width);
  }
  assert.deepEqual(problems,[]);
  console.log(`${audits} accessibility scans, ${layouts} layout checks. All journeys offline.`);
} finally {
  await browser.close();
}
