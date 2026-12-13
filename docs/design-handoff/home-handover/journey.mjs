// Run the design directly off disk. No Home session, storage or network.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../../tools/visual/package.json',import.meta.url))('playwright');
const { AxeBuilder } = createRequire(new URL('../../../apps/widget/package.json',import.meta.url))('@axe-core/playwright');
const url = new URL('index.html',import.meta.url);
const browser = await chromium.launch();
const failures = [];
let layouts = 0;
let audits = 0;
async function walkthrough(lang,theme,width) {
  const nl = lang === 'nl';
  const touch = width === 390;
  const context = await browser.newContext({offline:true,hasTouch:touch,viewport:{width,height:touch ? 844 : 900}});
  const tab = await context.newPage();
  tab.setDefaultTimeout(4500);
  let privateLoads = 0;
  tab.on('pageerror',err => failures.push(err.message));
  tab.on('request',req => {
    if (!req.url().startsWith('file:')) failures.push(req.url());
    if (req.url().endsWith('/owner.js')) privateLoads++;
  });
  const button = key => tab.locator(`[data-do="${key}"]:visible`).first();
  const shown = async id => assert.ok(await button(id).isVisible(),`${id} at ${tab.url()}`);
  const absent = async (...keys) => {
    for (const id of keys) assert.equal(await button(id).count(),0,`${id} at ${tab.url()}`);
  };
  const press = async (...keys) => {
    for (const key of keys) {
      await shown(key);
      if (touch) await button(key).tap();
      else await button(key).click();
    }
  };
  const main = tab.locator('main');
  const dialog = tab.getByRole('dialog');
  const content = async (target=main) => target.innerText();
  const privateText = /Home Assistant|Motion|Beweging|Comfort|garage|[0-9] °C|168 |23:|UTC|Energy and climate|Energie en klimaat/i;
  const paused = nl ? /gepauzeerd/i : /paused/i;
  const verified = nl ? /teruggave bevestigd/i : /handback confirmed/i;
  const recover = ['review','confirm','result'];
  async function visit(query='',role='owner') {
    await tab.goto(`${url}?shot&lang=${lang}&theme=${theme}&as=${role}&${query}`);
    await tab.evaluate(()=>document.fonts.ready);
    assert.equal(await tab.locator('h1').count(),1);
    assert.equal(await tab.locator('html').getAttribute('lang'),nl ? 'nl-NL':'en-GB');
    assert.equal(await tab.locator('html').getAttribute('data-theme'),theme);
  }
  async function layout(label) {
    layouts++;
    const issues = await tab.evaluate(() => {
      const area = document.querySelector('dialog[open]') || document.body;
      const out = [];
      const min = innerWidth <= 760 ? 48:44;
      for (const el of [area,...area.querySelectorAll('h1,h2,button,.row,.card,.results,.kicker,p,.actions,.dates')]) {
        const {left,right,width,height} = el.getBoundingClientRect();
        if (!width) continue;
        if (el.scrollWidth > el.clientWidth+1 || left < -1 || right > innerWidth+1 ||
          (el.matches('button') && (width < min || height < min))) {
          out.push([el.tagName,el.textContent.slice(0,20),left,right,width,height,el.scrollWidth]);
        }
      }
      return out;
    });
    if (issues.length) failures.push([lang,theme,label,issues.slice(0,4)]);
  }
  async function audit(label) {
    audits++;
    const check = await new AxeBuilder({page:tab}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
    for (const v of check.violations)
      failures.push([label,lang,theme,width,v.id,v.nodes.slice(0,2).map(n=>[n.target,n.failureSummary])]);
  }
  await visit('view=settings');
  await press('open');
  await layout('proposal');
  await audit('proposal');
  await absent('review','result','confirm','transfer','migrate');
  assert.match(await content(),/Home Assistant/);
  assert.match(await content(),nl ? /Lezen/ : /Reading/);
  assert.match(await content(),/168/);
  assert.match(await content(),nl ? /niet beschikbaar/i : /unavailable/i);
  for (const [id,hours,triples] of [
    ['lights',2,[nl ? ['Aan','Uit','Uit']:['On','Off','Off']]],
    ['blinds',2,[['0%','80%','80%']]],
    ['energy',5,[nl ? ['Aan','Uit','Uit']:['On','Off','Off'],['20 °C','23 °C','23 °C'],['100%','0%','0%']]],
  ]) {
    await press('group-'+id);
    await layout(id);
    if (id === 'energy') await audit('linked equipment');
    assert.equal(await tab.locator('.difference time').count(),hours);
    assert.deepEqual(await tab.locator('.results strong').allTextContents(), triples.flat());
    if (id !== 'lights') await absent('pause','review');
  }
  await press('group-lights','pause');
  assert.match(await content(),paused);
  await absent(...recover,'pause');
  await press('settings','open');
  assert.match(await content(),paused);
  await press('check');
  await shown('review');
  assert.match(await content(),paused);
  await press('review');
  await layout('confirm');
  await audit('confirm');
  await tab.keyboard.press('Escape');
  assert.equal(await tab.evaluate(()=>document.activeElement.dataset.do),'review');
  await tab.keyboard.press('Enter');
  assert.equal(await tab.evaluate(()=>document.activeElement.dataset.do),'close');
  await tab.keyboard.press('Tab');
  assert.equal(await tab.evaluate(()=>document.activeElement.dataset.do),'confirm');
  await tab.keyboard.press('Enter');
  await absent('review','confirm','pause');
  assert.doesNotMatch(await content(),verified);
  await press('result');
  assert.match(await content(),verified);
  assert.match(await content(),nl ? /timer blijft uit/ : /timer stays off/);
  await absent('pause',...recover);
  for (const reason of ['interrupted','returning','recorded']) {
    await visit('state='+reason);
    if (reason === 'recorded') {
      await absent('review','result');
      await press('pause');
    }
    await layout(reason);
    assert.match(await content(),paused);
    await absent(...recover);
    await press('check','review','close');
    assert.match(await content(),paused);
    await press(...recover);
    assert.match(await content(),verified);
  }
  await visit('state=active');
  await press('group-lights');
  await absent('review');
  for (const group of ['energy','blinds','lights']) {
    await press('group-'+group,'review');
    assert.equal(await dialog.locator('.row').count(),group === 'energy' ? 3 : 1);
    await press('confirm','result');
    assert.match(await content(),verified);
    await absent(...recover);
  }
  for (const reason of ['outside','restore','uncertain','permission','hold','protection','changed']) {
    await visit('state='+reason);
    await press('check','check');
    await absent(...recover,'pause');
    assert.match(await content(),paused);
    await layout(reason);
  }
  for (const reason of ['stale','revoking','lost']) {
    await visit('state='+reason);
    await press('check','review','confirm');
    if (reason === 'lost') await press('result');
    if (reason === 'revoking') {
      assert.doesNotMatch(await content(tab.locator('body')),privateText);
      assert.equal(await tab.locator('dialog').innerHTML(),'');
      await absent('check');
    } else {
      assert.match(await content(),paused);
      if (reason === 'stale') assert.match(await content(),nl ? /verouderd/ : /out of date/);
      await press('check');
    }
    await absent(...recover);
  }
  // A delayed press from another view cannot run a missing action, even in a fixture.
  await visit('state=outside');
  const blocked = await content();
  await tab.evaluate(() => {
    for (const action of ['review','confirm','result','pause']) {
      const delayed = document.createElement('button');
      delayed.dataset.do = action;
      document.body.append(delayed);
      delayed.click();
      delayed.remove();
    }
  });
  assert.equal(await content(),blocked);
  assert.equal(await dialog.count(),0);
  for (const reason of ['gap','proof','unsafe','invalid','loading']) {
    await visit('state='+reason);
    await absent(...recover,'pause');
    await layout(reason);
  }
  for (const reason of ['error','offline','empty']) {
    await visit('state='+reason);
    await absent(...recover,'pause');
    assert.doesNotMatch(await content(),privateText);
    await press('retry');
    await shown('pause');
    await absent(...recover);
  }
  const priorLoads = privateLoads;
  for (const role of ['member','admin','guest','installer','screen','voice','unknown']) {
    await visit('state=interrupted',role);
    await absent(...recover,'pause','check','open');
    if (['member','admin'].includes(role)) {
      await press('read');
      assert.match(await content(),paused);
    }
    assert.doesNotMatch(await content(tab.locator('body')),privateText);
  }
  for (const q of ['older','state=unsupported','state=denied','state=closed','view=wall','view=widgets']) {
    await visit(q);
    await absent(...recover,'open','check','pause');
    assert.doesNotMatch(await content(tab.locator('body')),privateText);
  }
  await visit('state=normal','member');
  assert.doesNotMatch(await content(),paused);
  await visit('state=outside','member');
  assert.match(await content(),paused);
  await layout('room');
  await audit('room');
  assert.equal(privateLoads,priorLoads);
  await tab.setViewportSize({width:320,height:740});
  for (const [q,role] of [['state=active&long','owner'],['state=interrupted&long','owner'],['long','member']]) {
    await visit(q,role);
    await layout(q+' 320');
    await tab.addStyleTag({content:'html {font-size:200%}'});
    await layout(q+' 320 double size');
    if (q.includes('active')) {
      await press('review');
      await layout('long confirmation');
    }
  }
  await context.close();
  console.log(lang,theme,width,'complete');
}
try {
  for (const lang of ['en','nl']) for (const theme of ['light','dark'])
    for (const width of [1440,390]) await walkthrough(lang,theme,width);
  if (failures.length) console.error(JSON.stringify(failures.slice(0,10),null,2));
  assert.equal(failures.length,0);
  console.log(`${layouts} layout checks and ${audits} accessibility scans passed offline`);
} finally {
  await browser.close();
}
