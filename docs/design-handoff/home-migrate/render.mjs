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

const SCREENS = [
  'connect',
  'connect-manual',
  'bringin',
  'bringin-done',
  'takeover',
  'takeover-admin',
  'takeover-running',
  'takeover-done',
  'handback',
  'status',
  'status-ai',
  'startover',
  'home',
  'home-member',
  'settings',
  'old-box',
  'states',
];
const SHOTS = [];
const add = (name, screen, theme, width, extra = '') => SHOTS.push({ name, screen, theme, width, extra });
for (const theme of ['light', 'dark']) {
  // Every screen on the desktop.
  for (const screen of SCREENS) add(`${screen}-desktop-${theme}`, screen, theme, 'desktop');
  // The iPhone app: the steps and the pages a person comes back to.
  for (const screen of ['connect', 'bringin', 'bringin-done', 'takeover', 'takeover-done', 'status'])
    add(`${screen}-app-${theme}`, screen, theme, 'native');
}
// The web app at phone width (the Places bar instead of the phone's own bar; Back and Later under the step's button).
for (const screen of ['connect', 'bringin', 'takeover']) add(`${screen}-phone-light`, screen, 'light', 'phone');
// Dutch, light, on the desktop.
for (const screen of ['connect', 'bringin', 'takeover', 'status'])
  add(`${screen}-desktop-nl`, screen, 'light', 'desktop', '&lang=nl');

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
