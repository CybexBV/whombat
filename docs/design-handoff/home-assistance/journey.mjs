// Run from the checkout with Node 24. Chromium can read only the local designs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../../tools/visual/package.json',import.meta.url))('playwright');
const { AxeBuilder } = createRequire(new URL('../../../apps/widget/package.json',import.meta.url))('@axe-core/playwright');
const source = new URL('index.html',import.meta.url);
const browser = await chromium.launch();
const failures = [];
let layouts = 0;
let audits = 0;
async function walk(theme,lang,width) {
  const nl = lang === 'nl';
  const touch = width === 390;
  const context = await browser.newContext({offline:true,hasTouch:touch,locale:nl ? 'nl-NL':'en-GB',
    viewport:{width,height:touch ? 844:900}});
  const tab = await context.newPage();
  tab.setDefaultTimeout(4500);
  tab.on('pageerror',error => failures.push(error.message));
  let privateLoads = 0;
  tab.on('request',req => {
    if (!req.url().startsWith('file:')) failures.push(req.url());
    if (req.url().endsWith('/help.js')) privateLoads++;
  });
  const button = action => tab.locator(`[data-do="${action}"]:visible`).first();
  const content = () => tab.locator('main').innerText();
  const heading = () => tab.locator('h1').innerText();
  const focus = () => tab.evaluate(()=>document.activeElement.dataset.do);
  const permission = ['allow','no','withdraw','edit','decline','save','enable','disable','manual','confirm'];
  const privateWords = /21:15|21:30|19 dec|128 |21:00|schedule|tijdschema|permission|toestemming|Teo|Mara|Reading lamp|Leeslamp/i;
  async function shown(...keys) {
    for (const key of keys) assert.ok(await button(key).isVisible(),`Missing ${key} in ${tab.url()}`);
  }
  async function absent(...keys) {
    for (const key of keys) assert.equal(await button(key).count(),0,`Unexpected ${key} in ${tab.url()}`);
  }
  async function press(...keys) {
    for (const key of keys) {
      await shown(key);
      if (touch) await button(key).tap();
      else await button(key).click();
    }
  }
  async function visit(state='ready',role='owner',extra='') {
    await tab.goto(`${source}?shot&lang=${lang}&theme=${theme}&as=${role}&state=${state}&${extra}`);
    await tab.locator('h1').waitFor();
    await tab.evaluate(()=>document.fonts.ready);
    assert.equal(await tab.locator('html').getAttribute('lang'),nl ? 'nl-NL':'en-GB');
  }
  async function layout(label) {
    layouts++;
    const bad = await tab.evaluate(() => {
      const area = document.querySelector('dialog[open]') || document.body;
      const issues = [];
      const min = innerWidth <= 760 ? 48:44;
      for (const el of [area,...area.querySelectorAll('h1,h2,.row,button,input,select,.card,label,p,.timing,.facts,.actions')]) {
        const {left,right,width,height} = el.getBoundingClientRect();
        if (width && (left < -1 || right > innerWidth+1 || el.scrollWidth > el.clientWidth+1 ||
            (el.matches('button,input,select') && (width < min || height < min)))) {
          issues.push([el.tagName,el.textContent.slice(0,20),left,right,width,height,el.scrollWidth]);
        }
      }
      return issues;
    });
    if (bad.length) failures.push([theme,lang,width,label,bad.slice(0,3)]);
  }
  async function audit(label) {
    audits++;
    const results = await new AxeBuilder({page:tab})
      .withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
    for (const {id,nodes} of results.violations)
      failures.push([theme,lang,width,label,id,nodes.slice(0,2).map(n=>[n.target,n.failureSummary])]);
  }
  const ordinary = nl ? /Leeslamp/:/Reading lamp/;
  const off = nl ? /en uit/i:/and off/i;
  const grant = nl ? /19 dec/i:/19 Dec/;
  const pending = nl ? /Wacht op antwoord/:/Waiting for reply/;
  const confirmed = nl ? /Aan bevestigd/:/Confirmed on/;
  await visit('ready','owner','view=routines');
  await press('open');
  await layout('consent');
  await audit('consent');
  assert.match(await content(),/128/);
  assert.match(await content(),/7 /);
  assert.match(await content(),ordinary);
  await absent('save','enable','withdraw');
  await press('no');
  await shown('manual','rooms');
  await absent('withdraw','save');
  await press('manual');
  assert.equal(await tab.locator('input').inputValue(),'20:00');
  await tab.locator('select[name=power]').selectOption('1');
  await tab.locator('select[name=days]').selectOption('2');
  await press('preview');
  assert.match(await content(),/weekend/i);
  await absent('withdraw','enable');
  await press('save');
  assert.match(await heading(),off);
  await press('enable','confirm','disable','confirm','remove','confirm');
  await absent('detail','enable','withdraw');
  await press('rooms');
  await tab.waitForURL('**/home-everywhere/index.html?**');
  await press('switch','accept-switch','read');
  await shown('switch');

  await visit();
  await press('allow','check');
  assert.match(await content(),grant);
  assert.match(await content(),nl ? /kwartier/:/15 minutes/);
  await absent('save','enable');
  await press('withdraw','routines','open','allow');
  assert.doesNotMatch(await content(),/21:00|21:15/);
  await visit('proposal');
  await layout('proposal');
  await audit('proposal');
  assert.match(await content(),/21:00/);
  assert.match(await content(),/21:15/);
  assert.match(await content(),/10 /);
  assert.match(await content(),confirmed);
  await shown('decline','edit','save','withdraw');
  await absent('enable','switch');
  await press('decline');
  await shown('withdraw');
  await absent('save','edit');
  await press('withdraw');
  assert.doesNotMatch(await content(),privateWords);
  await visit('proposal','admin');
  await press('edit');
  await layout('edit');
  await audit('edit');
  assert.equal(await tab.locator('input').inputValue(),'21:00');
  await tab.locator('input').fill('21:30');
  await press('preview');
  assert.match(await content(),/21:30/);
  assert.doesNotMatch(await content(),/21:00|21:15/);
  await absent('enable');
  await press('edit','preview','save');
  await shown('enable','withdraw');
  await press('withdraw','detail');
  assert.match(await content(),/21:30/);
  await absent('withdraw');

  await visit('proposal');
  await press('save');
  assert.match(await heading(),off);
  assert.doesNotMatch(await content(),/21:15|19 dec/i);
  await absent('confirm','disable','withdraw','save');
  await press('enable');
  await layout('activation');
  await audit('activation');
  assert.equal(await focus(),'close');
  await tab.keyboard.press('Escape');
  await absent('confirm','disable');
  if (!touch) {
    assert.equal(await focus(),'enable');
    await tab.keyboard.press('Enter');
    assert.equal(await focus(),'close');
    await tab.keyboard.press('Tab');
    assert.equal(await focus(),'confirm');
    await tab.keyboard.press('Enter');
  } else await press('enable','confirm');
  await shown('disable');
  await absent('enable','remove','save');
  await press('disable','close');
  await shown('disable');
  await visit('waiting','member');
  assert.match(await content(),pending);
  assert.doesNotMatch(await content(),confirmed);
  await layout('pending');
  await audit('pending');
  await press('check');
  assert.match(await content(),confirmed);
  await absent('edit','manual','save','enable');
  await visit('proposal','member');
  await shown('withdraw','check');
  await absent('edit','manual','save','enable','decline');
  assert.doesNotMatch(await content(),/21:00|21:15/);
  await visit('private');
  assert.match(await content(),nl ? /Onbekend/:/Unknown/);
  assert.equal(await tab.locator('.facts').count(),0);
  await visit('held');
  assert.match(await content(),nl ? /Overgeslagen/:/Skipped/);
  await absent('save','enable');

  for (const name of ['conflict','inconsistent','empty']) {
    await visit(name);
    await press('check');
    await shown('withdraw');
    await absent('edit','save','enable');
  }
  for (const name of ['paused','restore','competing']) {
    await visit(name);
    await press('check');
    await absent('enable','confirm','save');
    await shown('rooms');
    await press('routines');
    if (name === 'restore') {
      await absent('open','manual','remove','allow');
      await press('detail');
    } else {
      await press('open','allow');
      assert.equal(await tab.locator('.facts').count(),0);
      await press('withdraw','detail');
    }
    await absent('enable','confirm','save');
    await press('rooms');
    await tab.waitForURL('**/home-everywhere/index.html?**');
    if (name !== 'competing') await absent('switch','resume','extend');
  }
  for (const name of ['closed','denied','revoked','refused','revoking']) {
    await visit(name);
    if (name === 'refused') await press('save');
    if (name === 'revoking') await press('enable','confirm');
    await absent(...permission);
    assert.doesNotMatch(await tab.locator('body').textContent(),privateWords);
  }
  for (const name of ['lost','unknown']) {
    await visit(name);
    if (name === 'lost') await press('save');
    else await press('enable','confirm');
    await absent('save','enable','confirm');
    await press('routines');
    await absent('manual','edit','save','enable');
    await press('readRules');
    assert.match(await heading(),off);
  }
  await visit('late');
  await press('withdraw');
  assert.doesNotMatch(await content(),privateWords);
  await press('readStatus');
  await absent('save','withdraw','enable');
  await visit('changed');
  await press('save','check');
  await absent('edit','save');
  await press('routines');
  await absent('manual','edit','save');
  await visit('expiredGrant');
  await press('save');
  await absent('withdraw','save','enable');
  for (const name of ['offline','error']) {
    await visit(name);
    await absent(...permission);
    await press('retry');
    await shown('allow');
  }
  for (const name of ['loading','unverified']) {
    await visit(name);
    await absent(...permission);
  }
  const before = privateLoads;
  for (const name of ['unsupported','invalid','remote','older']) {
    await visit(name,'owner',name === 'older' ? 'older':'');
    await absent(...permission);
    await shown('rooms');
  }
  for (const role of ['guest','agent','screen','unknown']) {
    await visit('proposal',role);
    await absent(...permission);
    assert.doesNotMatch(await content(),privateWords);
  }
  for (const view of ['wall','guest','installer','widgets']) {
    await visit('proposal','owner','view='+view);
    await tab.waitForURL('**/home-everywhere/index.html?**');
    await absent(...permission);
    assert.doesNotMatch(await tab.locator('body').innerText(),privateWords);
  }
  assert.equal(privateLoads,before);
  await tab.clock.install();
  for (const [name,act] of [['ready','allow'],['proposal','save'],['manual','save']]) {
    await visit(name);
    if (name === 'manual') await press('manual','preview');
    await button(act).focus();
    await tab.clock.fastForward(30001);
    await absent(act);
    assert.equal(await focus(),'check');
    await press('check');
    await shown(act);
  }
  await tab.setViewportSize({width:320,height:740});
  for (const zoom of ['100%','200%']) {
    for (const [name,...steps] of [['ready'],['proposal'],['proposal','edit'],['waiting'],['saved','enable']]) {
      await visit(name,'owner','long');
      await tab.evaluate(size => { document.documentElement.style.fontSize = size; },zoom);
      await press(...steps);
      await layout([zoom,name,...steps]);
    }
  }
  await context.close();
}
try {
  for (const theme of ['light','dark']) {
    for (const [width,lang] of [[1440,'en'],[390,'nl'],[1440,'nl'],[390,'en']]) await walk(theme,lang,width);
  }
  assert.deepEqual(failures,[]);
  console.log(`Offline walkthrough passed · ${layouts} layouts · ${audits} accessibility scans`);
} finally {
  await browser.close();
}
