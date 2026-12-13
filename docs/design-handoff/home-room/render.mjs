// Render just the design reference. Each phone is a true 390 × 844 viewport at 1×.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../../tools/visual/package.json', import.meta.url))('playwright');
const out = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../.whombat/shots/', import.meta.url)));
const desktop = {width:1440, height:900};
const mobile = {width:390, height:844};
const browser = await chromium.launch();
const context = await browser.newContext({viewport:desktop, deviceScaleFactor:1, offline:true});
const page = await context.newPage();
const file = new URL('index.html', import.meta.url);
await mkdir(out, {recursive:true});

async function view(query, theme, viewport) {
  await page.setViewportSize(viewport);
  await page.goto(`${file}?shot=1&theme=${theme}&${query}`);
  await page.evaluate(() => document.fonts.ready);
}

async function phones(queries, theme) {
  const layouts = [];
  for (const q of queries) {
    await view(q, theme, mobile);
    layouts.push((await page.screenshot()).toString('base64'));
  }
  await view('screen=room', theme, desktop);
  await page.evaluate(images => {
    document.body.style.cssText = 'background:var(--side);display:flex;align-items:center;justify-content:center;gap:40px;height:900px';
    document.body.replaceChildren(...images.map(data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      img.style.cssText = 'border-radius:var(--radius-card);outline:1px solid var(--line2);box-shadow:var(--shadow-chart-tip)';
      return img;
    }));
    return Promise.all([...document.images].map(img => img.decode()));
  }, layouts);
}

try {
  for (const theme of ['light','dark']) {
    for (const [name, query] of [
      ['Room','screen=room'],
      ['Activity','screen=activity'],
      ['Good night preview','screen=preview'],
      ['One light offline','screen=results&state=offline'],
      ['Room on phone',['screen=room','screen=activity','screen=review']],
      ['Good night on phone',['screen=preview','screen=results','screen=results&state=late']],
    ]) {
      if (Array.isArray(query)) await phones(query, theme);
      else await view(query, theme, desktop);
      await page.screenshot({path:resolve(out, `${name} · ${theme}.png`)});
    }
  }
} finally {
  await browser.close();
}
