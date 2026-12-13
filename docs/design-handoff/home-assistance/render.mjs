// Six views per theme, matching the household reference's desktop and phone sizes.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const { chromium } = createRequire(new URL('../../../tools/visual/package.json',import.meta.url))('playwright');
const source = new URL('index.html',import.meta.url);
const out = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../.whombat/shots/',import.meta.url)));
const desktop = {width:1440,height:900};
const phone = {width:390,height:844};
const browser = await chromium.launch();
const page = await browser.newPage({offline:true,locale:'en-GB',viewport:desktop,deviceScaleFactor:1});
page.setDefaultTimeout(5000);
page.on('pageerror',error => { throw error; });
await mkdir(out,{recursive:true});
async function open(theme,viewport,[params,...steps]) {
  await page.setViewportSize(viewport);
  await page.goto(`${source}?shot&theme=${theme}&${params}`);
  await page.locator('h1').waitFor();
  for (const step of steps) {
    if (step === 'later') {
      await page.locator('input').fill('21:30');
      await page.locator('input').blur();
    }
    else await page.locator(`[data-do="${step}"]:visible`).first().click();
  }
  await page.mouse.move(0,0);
  await page.evaluate(()=>document.fonts.ready);
}
async function sheet(theme,views) {
  const images = [];
  for (const view of views) {
    await open(theme,phone,view);
    images.push((await page.screenshot()).toString('base64'));
  }
  await open(theme,desktop,['as=owner']);
  await page.evaluate(async data => {
    document.body.style.cssText = 'background:var(--side);display:flex;align-items:center;justify-content:center;gap:40px;height:900px';
    const screens = data.map(bytes => {
      const img = new Image();
      img.src = 'data:image/png;base64,'+bytes;
      img.style.cssText = 'border-radius:var(--radius-card-large);outline:1px solid var(--line2);box-shadow:var(--shadow-chart-tip)';
      return img;
    });
    await Promise.all(screens.map(img=>img.decode()));
    document.body.replaceChildren(...screens);
  },images);
}
try {
  const proposal = 'as=owner&state=proposal';
  const edit = [proposal,'edit','later'];
  const saved = [proposal,'save'];
  for (const theme of ['light','dark']) {
    for (const [name,views] of [
      ['Before you agree',['as=owner']],
      ['Review a suggestion',[proposal]],
      ['Last decision',['as=member&state=waiting']],
      ['Edit the time',[edit,[...edit,'preview'],[...edit,'preview','save']]],
      ['Turn on separately',[saved,[...saved,'enable'],[...saved,'enable','confirm']]],
      ['Decline or stop',[['as=owner&view=routines'],[proposal,'decline'],[proposal,'decline','withdraw']]],
    ]) {
      if (Array.isArray(views[0])) await sheet(theme,views);
      else await open(theme,desktop,views);
      await page.screenshot({path:resolve(out,`${name} · ${theme}.png`)});
    }
  }
} finally {
  await browser.close();
}
