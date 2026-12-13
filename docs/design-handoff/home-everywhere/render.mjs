// Twelve 1440 × 900 review pictures. The three phones on a sheet are unscaled 390 × 844 captures.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(new URL('../../../tools/visual/package.json',import.meta.url))('playwright');
const out = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../.whombat/shots/',import.meta.url)));
const browser = await chromium.launch();
const desktop = {width:1440,height:900};
const phone = {width:390,height:844};
const page = await browser.newPage({offline:true,viewport:desktop,deviceScaleFactor:1});
const source = new URL('index.html',import.meta.url);
await mkdir(out,{recursive:true});
async function open(view,theme,viewport) {
  await page.setViewportSize(viewport);
  await page.goto(`${source}?shot&view=${view}&theme=${theme}`);
  await page.evaluate(()=>document.fonts.ready);
  await page.locator('h1').waitFor();
}
async function capture(name,view,theme) {
  if (Array.isArray(view)) {
    const images = [];
    for (const screen of view) {
      await open(screen,theme,phone);
      images.push((await page.screenshot()).toString('base64'));
    }
    await open('home',theme,desktop);
    await page.evaluate(async data => {
      document.body.style.cssText = 'background:var(--side);display:flex;align-items:center;justify-content:center;gap:40px;height:900px';
      const screens = data.map(bytes=>{
        const img = new Image();
        img.src = 'data:image/png;base64,'+bytes;
        img.style.cssText = 'border-radius:var(--radius-card-large);outline:1px solid var(--line2);box-shadow:var(--shadow-chart-tip)';
        return img;
      });
      await Promise.all(screens.map(img=>img.decode()));
      document.body.replaceChildren(...screens);
    },images);
  } else {
    await open(view,theme,desktop);
  }
  await page.screenshot({path:resolve(out,name+'.png')});
}
try {
  for (const theme of ['light','dark']) {
    for (const [name,view] of [
      ['Home','home'],
      ['Rooms and Activity',['home','rooms','activity']],
      ['Routines','routines&as=owner&editing'],
      ['Energy','energy'],
      ['Owner tools',['settings&as=owner','settings&as=owner&panel=impact','settings&as=owner&panel=diagnostics']],
    ]) await capture(`${name} · ${theme}`,view,theme);
  }
  await capture('Wall display · dark','wall','dark');
  await capture('Phone widgets','widgets','light');
} finally {
  await browser.close();
}
