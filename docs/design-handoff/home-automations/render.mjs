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
  add(`automations-desktop-${theme}`, 'automations', theme, 'desktop');
  add(`automations-member-paused-desktop-${theme}`, 'automations', theme, 'desktop', '&paused=yes&who=member');
  add(`automations-admin-desktop-${theme}`, 'automations', theme, 'desktop', '&who=admin');
  add(`switchover-member-desktop-${theme}`, 'switchover', theme, 'desktop', '&who=member');
  add(`automation-desktop-${theme}`, 'automation', theme, 'desktop');
  add(`automation-energy-desktop-${theme}`, 'automation', theme, 'desktop', '&rule=energy');
  add(`switchover-desktop-${theme}`, 'switchover', theme, 'desktop');
  add(`chat-desktop-${theme}`, 'chat', theme, 'desktop');
  add(`room-desktop-${theme}`, 'room', theme, 'desktop');
  add(`rooms-desktop-${theme}`, 'rooms', theme, 'desktop');
  add(`editor-desktop-${theme}`, 'editor', theme, 'desktop');
  add(`states-desktop-${theme}`, 'states', theme, 'desktop');
  add(`automations-app-${theme}`, 'automations', theme, 'native');
  add(`automation-app-${theme}`, 'automation', theme, 'native');
  add(`switchover-app-${theme}`, 'switchover', theme, 'native');
  add(`chat-app-${theme}`, 'chat', theme, 'native');
  add(`room-app-${theme}`, 'room', theme, 'native');
}
// Screens are always dark.
add('wall', 'wall', 'dark', 'desktop');
add('wall-paused', 'wall', 'dark', 'desktop', '&paused=yes');

const browser = await chromium.launch();
for (const shot of SHOTS) {
  if (only.length && !only.some((o) => shot.name.includes(o))) continue;
  const phone = shot.width !== 'desktop';
  const viewport = shot.screen === 'wall' ? { width: 1280, height: 752 } : phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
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
