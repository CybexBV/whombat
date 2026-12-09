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
  add(`pick-desktop-${theme}`, 'pick', theme, 'desktop');
  add(`bringin-desktop-${theme}`, 'bringin', theme, 'desktop');
  add(`rooms-desktop-${theme}`, 'rooms', theme, 'desktop');
  add(`choose-desktop-${theme}`, 'choose', theme, 'desktop');
  add(`shadow-desktop-${theme}`, 'shadow', theme, 'desktop');
  add(`shadow-ready-desktop-${theme}`, 'shadow', theme, 'desktop', '&day=ready');
  add(`takeover-desktop-${theme}`, 'takeover', theme, 'desktop');
  add(`takeover-done-desktop-${theme}`, 'takeover', theme, 'desktop', '&stage=done');
  add(`handback-desktop-${theme}`, 'handback', theme, 'desktop');
  add(`home-desktop-${theme}`, 'home', theme, 'desktop');
  add(`home-member-desktop-${theme}`, 'home', theme, 'desktop', '&who=member');
  add(`settings-desktop-${theme}`, 'settings', theme, 'desktop');
  add(`states-desktop-${theme}`, 'states', theme, 'desktop');
  for (const screen of ['pick', 'bringin', 'rooms', 'choose', 'shadow', 'takeover', 'handback', 'home', 'settings'])
    add(`${screen}-app-${theme}`, screen, theme, 'native');
}
// The same in Dutch, light: every screen on the desktop, the steps that matter most in the app.
for (const screen of ['pick', 'bringin', 'rooms', 'choose', 'shadow', 'takeover', 'handback', 'home', 'settings', 'states'])
  add(`${screen}-desktop-nl`, screen, 'light', 'desktop', '&lang=nl');
add('shadow-ready-desktop-nl', 'shadow', 'light', 'desktop', '&lang=nl&day=ready');
for (const screen of ['pick', 'choose', 'shadow', 'takeover'])
  add(`${screen}-app-nl`, screen, 'light', 'native', '&lang=nl');
// The web app at phone width (the Places bar instead of the phone's own bar).
for (const screen of ['pick', 'bringin', 'rooms', 'choose', 'takeover']) add(`${screen}-phone-light`, screen, 'light', 'phone');
add('shadow-phone-dark', 'shadow', 'dark', 'phone');

const browser = await chromium.launch();
for (const shot of SHOTS) {
  if (only.length && !only.some((o) => shot.name.includes(o))) continue;
  const phone = shot.width !== 'desktop';
  const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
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
