// Takes the mock's pictures with Playwright's Chromium: node render.mjs [out-dir] [only-name …]
// Set PLAYWRIGHT to a playwright module when it isn't resolvable from here (a Whombat checkout with its packages has one).
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const out = resolve(process.argv[2] ?? join(here, 'pictures'));
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });

const SHOTS = [];
const add = (name, screen, theme, width, extra = '') => SHOTS.push({ name, screen, theme, width, extra });
for (const theme of ['light', 'dark']) {
  add(`room-desktop-${theme}`, 'room', theme, 'desktop');
  add(`room-paused-desktop-${theme}`, 'room', theme, 'desktop', '&paused=yes');
  add(`rooms-paused-desktop-${theme}`, 'rooms', theme, 'desktop', '&paused=yes&who=member');
  add(`device-desktop-${theme}`, 'device', theme, 'desktop');
  add(`energy-desktop-${theme}`, 'energy', theme, 'desktop');
  add(`settings-desktop-${theme}`, 'settings', theme, 'desktop');
  add(`settings-paused-desktop-${theme}`, 'settings', theme, 'desktop', '&paused=yes');
  add(`states-desktop-${theme}`, 'states', theme, 'desktop');
  add(`room-app-${theme}`, 'room', theme, 'native');
  add(`room-paused-app-${theme}`, 'room', theme, 'native', '&paused=yes&who=member');
  add(`energy-app-${theme}`, 'energy', theme, 'native');
  add(`settings-paused-app-${theme}`, 'settings', theme, 'native', '&paused=yes');
  add(`room-phone-${theme}`, 'room', theme, 'phone');
}

const browser = await chromium.launch();
for (const shot of SHOTS) {
  if (only.length && !only.some((o) => shot.name.includes(o))) continue;
  const phone = shot.width !== 'desktop';
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const url = `${pathToFileURL(join(here, 'index.html')).href}?screen=${shot.screen}&theme=${shot.theme}&width=${shot.width}&shot=1${shot.extra}`;
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  // The frame grows with the screen, so a long screen is taken whole.
  await p.locator('#app').screenshot({ path: join(out, `${shot.name}.png`) });
  await ctx.close();
  process.stdout.write(`${shot.name}\n`);
}
await browser.close();
