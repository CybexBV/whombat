/**
 * Writes Whombat Home's own icons (`src/homeIcon.ts`: the Whombat face under a roof, on Home's wood tone), next to
 * Whombat's and under names of their own, so the two apps never share an icon file:
 *
 * - apps/mobile/assets: home-icon.png (the iPhone's: the wood tile), home-adaptive-icon.png (Expo's Android
 *   foreground and monochrome), home-splash-icon.png / home-splash-icon-dark.png, home-notification-icon.png, and the
 *   Android launcher icon's vector layers android/home-whombat_launcher_{foreground,monochrome}.xml;
 * - apps/web/public: home-icon-192.png and home-icon-512.png (an installable Home web app's manifest icons, `any` and
 *   `maskable`: the mark fits the maskable safe zone) plus home-apple-touch-icon.png and home-badge-96.png.
 *
 * The same files every run: the vectors are text from the geometry, the bitmaps the repo's Playwright Chromium draws
 * from the same SVG at device scale 1.
 *
 *   pnpm --filter @whombat/brand exec tsx scripts/export-home-icons.ts
 */
import { writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { brandColors, councilRoomColors } from '@whombat/tokens';
import { chromium } from 'playwright';
import {
  buildHomeMark,
  HOME_LAUNCHER_MARK_DP,
  HOME_TILE_MARK_WIDTH,
  type HomeIconColors,
  homeLauncherForegroundXml,
  homeLauncherMonochromeXml,
} from '../src/homeIcon';
import { renderLogoSvg } from '../src/index';

const brand = resolve(import.meta.dirname, '..');
const repo = resolve(brand, '../..');
const web = join(repo, 'apps/web/public');
const mobile = join(repo, 'apps/mobile/assets');

/** Home's wood (the room's wood tone the Home pages draw on) with the paper of Whombat's own icon. */
const HOME_ICON_COLORS: HomeIconColors = { tile: councilRoomColors.light.wood, mark: brandColors.paper };

const say = (file: string) => console.log(`wrote ${relative(repo, file)}`);
function write(to: string, text: string) {
  writeFileSync(to, text);
  say(to);
}

// The Android launcher icon's layers, vectors a build puts in its resources under Home's own name.
write(
  join(mobile, 'android/home-whombat_launcher_foreground.xml'),
  homeLauncherForegroundXml(HOME_ICON_COLORS),
);
write(join(mobile, 'android/home-whombat_launcher_monochrome.xml'), homeLauncherMonochromeXml());

interface Render {
  file: string;
  /** Square canvas, px. */
  size: number;
  /** The mark's width as a share of the canvas. */
  width: number;
  /** The mark's colour. */
  color: string;
  /** A solid ground (the iPhone's icon has no transparency); transparent without. */
  ground?: string;
  /** The size the mark is seen at, px or dp: it decides the face's variant (`buildHomeMark`). The canvas without. */
  seenAt?: number;
}

const tile = (file: string, size: number): Render => ({
  file,
  size,
  width: HOME_TILE_MARK_WIDTH,
  color: HOME_ICON_COLORS.mark,
  ground: HOME_ICON_COLORS.tile,
});

const renders: Render[] = [
  // The app icon (the iPhone's, and Android's before adaptive icons) and the web's: the wood tile, full-bleed.
  tile(join(mobile, 'home-icon.png'), 1024),
  tile(join(web, 'home-icon-192.png'), 192),
  tile(join(web, 'home-icon-512.png'), 512),
  tile(join(web, 'home-apple-touch-icon.png'), 180),
  // Expo's own adaptive icon, as wide as the launcher vectors' mark (HOME_LAUNCHER_MARK_DP of 108 dp); transparent,
  // so Android 13's themed icon can use its alpha.
  {
    file: join(mobile, 'home-adaptive-icon.png'),
    size: 1024,
    width: HOME_LAUNCHER_MARK_DP / 108,
    color: HOME_ICON_COLORS.mark,
  },
  // Splash: on the theme's `bg`, ink on light and paper on dark, as Whombat's logo.
  { file: join(mobile, 'home-splash-icon.png'), size: 1024, width: 0.56, color: brandColors.ink },
  { file: join(mobile, 'home-splash-icon-dark.png'), size: 1024, width: 0.56, color: brandColors.paper },
  // Notification icon: white on transparent (Android uses the alpha only); at 24 dp the face is the small symbol. The
  // mark fills 22 of the 24 dp, Android's live area, so the face keeps the logo's 16 px minimum.
  { file: join(mobile, 'home-notification-icon.png'), size: 96, width: 0.9, color: '#ffffff', seenAt: 24 },
  { file: join(web, 'home-badge-96.png'), size: 96, width: 0.9, color: '#ffffff', seenAt: 24 },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const r of renders) {
    const mark = buildHomeMark({ height: r.seenAt ?? r.size, color: r.color });
    const svg = renderLogoSvg(mark)
      .replace(/ width="[\d.]+" height="[\d.]+"/, '')
      .replace('<svg ', '<svg width="100%" ');
    await page.setViewportSize({ width: r.size, height: r.size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;width:${r.size}px;height:${r.size}px;display:flex;align-items:center;justify-content:center;background:${r.ground ?? 'transparent'}">
<div style="width:${Math.round(r.size * r.width)}px;line-height:0">${svg}</div></body></html>`,
    );
    await page.screenshot({ path: r.file, omitBackground: !r.ground });
    say(r.file);
  }
} finally {
  await browser.close();
}
