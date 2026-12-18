/** pnpm --filter @whombat/brand export-icons. Every product asset comes from the same outlined paths. */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brandColors, themeColors } from '@whombat/tokens';
import { chromium } from 'playwright';
import {
  androidLauncherForegroundXml,
  androidLauncherMonochromeXml,
  androidSmallIconXml,
  faviconSvg,
  ICON_FRACTION,
  LAUNCHER_FACE_DP,
  webManifest,
} from '../src/files';
import {
  buildLogo,
  isSmallSymbol,
  type LogoProduct,
  renderLogoSvg,
  SYMBOL_HEIGHT,
  SYMBOL_WIDTH,
} from '../src/logoShapes';

const assets = resolve(import.meta.dirname, '../assets');
const apps = resolve(assets, '../../../apps');
const web = join(apps, 'web/public');
const mobile = join(apps, 'mobile/assets');
const drawable = join(apps, 'mobile/modules/whombat-live/android/src/main/res/drawable');
const { ink, paper } = brandColors;

function svg(width: number, height: number, body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

function square(
  product: LogoProduct,
  color: string,
  fraction: number,
  ground?: string,
  rounded = false,
  small = false,
) {
  const size = 1024;
  const scale = (size * fraction) / SYMBOL_WIDTH;
  const mark = buildLogo({ product, height: small ? 32 : SYMBOL_HEIGHT, color });
  const tile = ground
    ? `<rect width="${size}" height="${size}" rx="${rounded ? 236 : 0}" fill="${ground}"/>`
    : '';
  return svg(
    size,
    size,
    `${tile}<g transform="translate(${(size - SYMBOL_WIDTH * scale) / 2} ${(size - SYMBOL_HEIGHT * scale) / 2}) scale(${scale})">${mark.children.map(renderLogoSvg).join('')}</g>`,
  );
}

// ICO entries can hold PNGs directly. Keep each size sharp instead of scaling a larger icon in the browser.
function ico(images: Buffer[]) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [i, png] of images.entries()) {
    const entry = 6 + i * 16;
    header[entry] = png.readUInt32BE(16);
    header[entry + 1] = png.readUInt32BE(20);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...images]);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  async function png(source: string, width: number, height = width) {
    await page.setViewportSize({ width, height });
    await page.setContent(
      `<style>body{margin:0}body>svg{display:block;width:100%;height:100%}</style>${source}`,
    );
    return page.screenshot({ omitBackground: true });
  }
  for (const product of ['whombat', 'home'] as const) {
    const home = product === 'home';
    const name = home ? 'whombat-home' : 'whombat';
    for (const tone of ['ink', 'paper'] as const) {
      const color = brandColors[tone];
      const lockup = buildLogo({ product, variant: 'lockup', color, height: 112.5 });
      const wordWidth = home ? 685.8 : 414.3;
      const words = lockup.children.slice(1).map(renderLogoSvg).join('');
      const wordmark = svg(wordWidth, 71.4, `<g transform="translate(-168.5 -25)">${words}</g>`);
      const symbol = renderLogoSvg(buildLogo({ product, height: SYMBOL_HEIGHT, color }));
      // The approved stacked pair has the same symbol and type sizes, including the longer name.
      const stacked = svg(
        270,
        205,
        `<g transform="translate(61 21.8) scale(1.15625)">${symbol}</g><g transform="translate(${135 - wordWidth * 0.14} 153) scale(.28)">${wordmark}</g>`,
      );
      for (const [stem, source, width, ratio] of [
        ['symbol', symbol, 1024, SYMBOL_WIDTH / SYMBOL_HEIGHT],
        ['symbol-small', renderLogoSvg(buildLogo({ product, height: 32, color })), 0, 1],
        ['logo-horizontal', renderLogoSvg(lockup), 2000, Number(lockup.attrs.width) / 112.5],
        ['logo-stacked', stacked, 1200, 270 / 205],
        ['wordmark', wordmark, 2000, wordWidth / 71.4],
      ] as const) {
        const base = `${name}-${stem}-${tone}`;
        writeFileSync(join(assets, `svg/${base}.svg`), source);
        if (width)
          writeFileSync(
            join(assets, `png/${base}-${width}.png`),
            await png(source, width, Math.round(width / ratio)),
          );
      }
    }
    for (const tone of ['ink', 'cocoa', 'paper'] as const) {
      const color = tone === 'paper' ? ink : paper;
      const base = join(assets, `app-icon/${name}-app-icon-${tone}`);
      const tile = square(product, color, ICON_FRACTION, brandColors[tone]);
      writeFileSync(`${base}.svg`, tile);
      writeFileSync(`${base}-rounded.svg`, square(product, color, ICON_FRACTION, brandColors[tone], true));
      for (const size of [512, 1024]) writeFileSync(`${base}-${size}.png`, await png(tile, size));
    }
    // Home's app and web install icons and its push badge are its own app's: `export-home-icons.ts` writes them.
    if (!home) {
      writeFileSync(join(web, 'icon-192.png'), await png(square(product, paper, ICON_FRACTION, ink), 192));
      writeFileSync(
        join(web, 'badge-96.png'),
        await png(square(product, '#fff', 0.84, undefined, false, true), 96),
      );
    }
    writeFileSync(join(web, home ? 'home-favicon.svg' : 'favicon.svg'), faviconSvg(brandColors, product));
    writeFileSync(
      join(drawable, home ? 'whombat_home_widget_logo.xml' : 'whombat_widget_logo.xml'),
      androidSmallIconXml(product, true),
    );
    writeFileSync(
      join(drawable, home ? 'whombat_home_small.xml' : 'whombat_live_small.xml'),
      androidSmallIconXml(product),
    );
  }
  const tile = square('whombat', paper, ICON_FRACTION, ink);
  writeFileSync(join(web, 'apple-touch-icon.png'), await png(tile, 180));
  copyFileSync(join(web, 'apple-touch-icon.png'), join(assets, 'app-icon/apple-touch-icon-180.png'));
  copyFileSync(join(web, 'icon-192.png'), join(assets, 'app-icon/android-chrome-192.png'));
  copyFileSync(join(assets, 'app-icon/whombat-app-icon-ink-512.png'), join(web, 'icon-512.png'));
  copyFileSync(join(web, 'favicon.svg'), join(assets, 'favicon/favicon.svg'));
  const icons = [];
  for (const size of [16, 32, 48]) {
    const image = await png(square('whombat', paper, ICON_FRACTION, ink, false, isSmallSymbol(size)), size);
    icons.push(image);
    writeFileSync(join(assets, `favicon/favicon-${size}.png`), image);
  }
  writeFileSync(join(web, 'favicon.ico'), ico(icons));
  copyFileSync(join(web, 'favicon.ico'), join(assets, 'favicon/favicon.ico'));
  writeFileSync(join(web, 'manifest.webmanifest'), webManifest({ background: themeColors.light.bg }));
  const logo = renderLogoSvg(buildLogo({ variant: 'lockup', height: 139, color: paper }));
  const social = svg(
    1200,
    630,
    `<rect width="1200" height="630" fill="${ink}"/><g transform="translate(240 245.5)">${logo}</g>`,
  );
  writeFileSync(join(assets, 'social/whombat-og-1200x630.svg'), social);
  writeFileSync(join(web, 'whombat-og-1200x630.png'), await png(social, 1200, 630));
  copyFileSync(join(web, 'whombat-og-1200x630.png'), join(assets, 'social/whombat-og-1200x630.png'));
  const mail = join(apps, 'server/src/mail/logo.ts');
  const inline = (await png(logo, 420, 81)).toString('base64');
  writeFileSync(mail, readFileSync(mail, 'utf8').replace(/'iVBOR[^']+'/, `'${inline}'`));
  copyFileSync(join(assets, 'app-icon/whombat-app-icon-ink-1024.png'), join(mobile, 'icon.png'));
  copyFileSync(join(web, 'badge-96.png'), join(mobile, 'notification-icon.png'));
  writeFileSync(
    join(mobile, 'adaptive-icon.png'),
    await png(square('whombat', paper, LAUNCHER_FACE_DP / 108), 1024),
  );
  for (const dark of [false, true])
    writeFileSync(
      join(mobile, dark ? 'splash-icon-dark.png' : 'splash-icon.png'),
      await png(square('whombat', dark ? paper : ink, 0.56), 1024),
    );
  writeFileSync(
    join(mobile, 'android/whombat_launcher_foreground.xml'),
    androidLauncherForegroundXml(brandColors),
  );
  writeFileSync(join(mobile, 'android/whombat_launcher_monochrome.xml'), androidLauncherMonochromeXml());
} finally {
  await browser.close();
}
