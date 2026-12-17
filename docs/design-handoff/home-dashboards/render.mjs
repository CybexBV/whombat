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
// Every dashboard screen at 1440, on the web at 390 and in the iPhone app, light and dark.
const DASH = ['start', 'all-off', 'all-off-any', 'all-off-failed', 'room', 'scene-partly', 'lights', 'energy', 'charger',
  'dashboards', 'edit', 'edit-pick', 'edit-chips'];
for (const theme of ['light', 'dark']) {
  for (const screen of DASH) {
    add(`${screen}-desktop-${theme}`, screen, theme, 'desktop');
    add(`${screen}-phone-${theme}`, screen, theme, 'phone');
    add(`${screen}-app-${theme}`, screen, theme, 'native');
  }
}
// Dutch, light: the screens a person meets most.
for (const screen of ['start', 'all-off', 'all-off-any', 'room', 'scene-partly', 'lights', 'energy', 'charger', 'dashboards', 'edit', 'edit-chips'])
  add(`${screen}-desktop-nl`, screen, 'light', 'desktop', '&lang=nl');
for (const screen of ['start', 'all-off', 'room', 'scene-partly', 'lights']) add(`${screen}-app-nl`, screen, 'light', 'native', '&lang=nl');
// Who looks: a member edits only their own dashboards.
add('start-member-desktop-light', 'start', 'light', 'desktop', '&who=member');
add('dashboards-member-desktop-light', 'dashboards', 'light', 'desktop', '&who=member');

const browser = await chromium.launch();
for (const shot of SHOTS) {
  if (only.length && !only.some((o) => shot.name.includes(o))) continue;
  const phone = shot.width !== 'desktop';
  const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const url = `${pathToFileURL(join(here, 'index.html')).href}?screen=${shot.screen}&theme=${shot.theme}&width=${shot.width}&shot=1${shot.extra}`;
  await p.goto(url, { waitUntil: 'networkidle' });
  // Load the faces the mock uses before the picture: fonts.ready alone can resolve before a face is asked for.
  await p.evaluate(() => Promise.all(['400 16px "Bricolage Grotesque"', '500 16px "Bricolage Grotesque"', '600 16px "Bricolage Grotesque"',
    '700 16px "Bricolage Grotesque"', '400 16px "DM Mono"', '500 16px "DM Mono"'].map((f) => document.fonts.load(f))).then(() => document.fonts.ready));
  // The frame grows with the screen, so a long screen is taken whole; a dialog at the frame's own size.
  await p.locator('#app').screenshot({ path: join(out, `${shot.name}.png`) });
  await ctx.close();
  process.stdout.write(`${shot.name}\n`);
}
await browser.close();
