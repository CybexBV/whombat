/**
 * Writes Whombat Home's own app icons (`src/homeIcon.ts`: Home's portrait in paper on Home's wood) next to Whombat's,
 * under names of their own, so the two apps never share an icon file:
 *
 * - apps/mobile/assets: home-icon.png (the iPhone's: the wood tile), home-adaptive-icon.png (Expo's Android
 *   foreground and monochrome), home-splash-icon.png / home-splash-icon-dark.png, home-notification-icon.png, and the
 *   Android launcher icon's vector layers android/home-whombat_launcher_{foreground,monochrome}.xml;
 * - apps/web/public: home-icon-192.png and home-icon-512.png (an installable Home web app's manifest icons, `any` and
 *   `maskable`: the artwork fits the maskable safe zone) plus home-apple-touch-icon.png and home-badge-96.png (the
 *   push badge: the same picture as home-notification-icon.png).
 *
 * `export-icons.ts` writes the rest of Home's brand files (the `/brand` downloads, home-favicon.svg, the widget and
 * status-bar vectors). The same files every run: the vectors are text from the geometry, the bitmaps the repo's
 * Playwright Chromium draws from the same SVG at device scale 1.
 *
 *   pnpm --filter @whombat/brand export-home-icons
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brandColors, councilRoomColors } from '@whombat/tokens';
import { chromium } from 'playwright';
import {
  HOME_ICON_RENDERS,
  HOME_LAUNCHER_FILES,
  type HomeIconPalette,
  homeIconSvg,
  homeLauncherForegroundXml,
  homeLauncherMonochromeXml,
} from '../src/homeIcon';

const repo = resolve(import.meta.dirname, '../../..');

/** Home's wood (the room's wood tone Home's pages draw a home's mark on) with the logo's paper and ink. */
const PALETTE: HomeIconPalette = {
  tile: councilRoomColors.light.wood,
  mark: brandColors.paper,
  ink: brandColors.ink,
  paper: brandColors.paper,
};

function write(file: string, data: string | Buffer) {
  writeFileSync(join(repo, file), data);
  console.log(`wrote ${file}`);
}

write(HOME_LAUNCHER_FILES.foreground, homeLauncherForegroundXml(PALETTE));
write(HOME_LAUNCHER_FILES.monochrome, homeLauncherMonochromeXml());

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const render of HOME_ICON_RENDERS) {
    await page.setViewportSize({ width: render.size, height: render.size });
    await page.setContent(
      `<style>body{margin:0}body>svg{display:block;width:100%;height:100%}</style>${homeIconSvg(render, PALETTE)}`,
    );
    // A tile is opaque all over, so its PNG has no alpha channel; a mark on its own keeps it.
    const image = await page.screenshot({ omitBackground: !render.tile });
    for (const file of render.files) write(file, image);
  }
} finally {
  await browser.close();
}
