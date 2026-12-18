/**
 * Whombat Home's own app icons: Home's portrait (`logoShapes.ts`'s house, its doorway the wombat's muzzle) in paper on
 * Home's wood, the tone Home's pages draw a home's mark on. Whombat's icon is the wombat in paper on burrow ink, so the
 * two apps read as a pair and apart at a glance: the artwork has the size of Whombat's on every tile, the shape and the
 * tile's colour differ. Pure, no I/O: `scripts/export-home-icons.ts` writes the files from `HOME_ICON_RENDERS`, and a
 * test fails when a committed file is stale or no longer made.
 */
import { ICON_FRACTION, LAUNCHER_FACE_DP } from './files.js';
import {
  buildLogo,
  HOME_SYMBOL_PATH,
  HOME_SYMBOL_SMALL_PATH,
  renderLogoSvg,
  SMALL_SYMBOL_MAX,
  SYMBOL_HEIGHT,
  SYMBOL_WIDTH,
} from './logoShapes.js';

/** The colours Home's icons are drawn in. */
export interface HomeIconPalette {
  /** The app icon's tile: Home's wood. */
  tile: string;
  /** The artwork on the tile: the logo's paper. */
  mark: string;
  /** The logo on light grounds (the light splash). */
  ink: string;
  /** The logo on dark grounds (the dark splash). */
  paper: string;
}

/** One picture the export renders, written to each of `files` (paths from the repository's root). */
export interface HomeIconRender {
  files: readonly string[];
  /** Square canvas, px. */
  size: number;
  /** The artwork's width as a share of the canvas. */
  fraction: number;
  /** The artwork's colour: the palette's, or white where only the alpha counts (alerts). */
  color: 'mark' | 'ink' | 'paper' | 'white';
  /** On the opaque wood tile (the App Store refuses an icon with alpha); transparent without. */
  tile?: boolean;
  /** The small symbol (the round window), for a picture seen at 32 px and below. */
  small?: boolean;
}

/** The artwork's width on a full-bleed tile (iPhone icon, web icons), as on Whombat's. */
export const HOME_TILE_FRACTION = ICON_FRACTION;
/** The artwork's width on Android's 108 dp launcher canvas, as Whombat's face: 68% of the 72 dp a launcher shows. */
export const HOME_LAUNCHER_DP = LAUNCHER_FACE_DP;
/** The splash's artwork, as Whombat's. */
export const HOME_SPLASH_FRACTION = 0.56;
/**
 * The alert badge's artwork, as Whombat's: it fills 20 of a 24 dp status-bar icon, inside Android's 22 dp live area,
 * so the small symbol stays above the logo's 16 px minimum.
 */
export const HOME_BADGE_FRACTION = 0.84;

const mobile = (file: string) => `apps/mobile/assets/${file}`;
const web = (file: string) => `apps/web/public/${file}`;

/** Every bitmap Home's apps and web install use, beside Whombat's and under names of their own. */
export const HOME_ICON_RENDERS: readonly HomeIconRender[] = [
  // The app icon (the iPhone's, and Android's before adaptive icons) and the web install's, full-bleed.
  { files: [mobile('home-icon.png')], size: 1024, fraction: HOME_TILE_FRACTION, color: 'mark', tile: true },
  { files: [web('home-icon-512.png')], size: 512, fraction: HOME_TILE_FRACTION, color: 'mark', tile: true },
  // A browser still running the previous push worker requests home-192.png.
  {
    files: [web('home-icon-192.png'), web('home-192.png')],
    size: 192,
    fraction: HOME_TILE_FRACTION,
    color: 'mark',
    tile: true,
  },
  {
    files: [web('home-apple-touch-icon.png')],
    size: 180,
    fraction: HOME_TILE_FRACTION,
    color: 'mark',
    tile: true,
  },
  // Expo's own adaptive icon, as wide as the launcher vectors' artwork; transparent, so Android 13's themed icon can
  // use its alpha.
  { files: [mobile('home-adaptive-icon.png')], size: 1024, fraction: HOME_LAUNCHER_DP / 108, color: 'mark' },
  // Splash: on the theme's `bg`, ink on light and paper on dark, as Whombat's.
  { files: [mobile('home-splash-icon.png')], size: 1024, fraction: HOME_SPLASH_FRACTION, color: 'ink' },
  {
    files: [mobile('home-splash-icon-dark.png')],
    size: 1024,
    fraction: HOME_SPLASH_FRACTION,
    color: 'paper',
  },
  // Alerts: white on transparent (Android and a browser's badge use the alpha only). One picture for the phone's
  // notifications and the web's push badge, so a home's alert looks the same wherever it shows.
  {
    files: [web('home-badge-96.png'), mobile('home-notification-icon.png')],
    size: 96,
    fraction: HOME_BADGE_FRACTION,
    color: 'white',
    small: true,
  },
];

/** The Android launcher icon's vector layers, by repository path. */
export const HOME_LAUNCHER_FILES = {
  foreground: mobile('android/home-whombat_launcher_foreground.xml'),
  monochrome: mobile('android/home-whombat_launcher_monochrome.xml'),
} as const;

/** A render as an SVG on its canvas: the symbol centred, `fraction` of the width, on the tile when it has one. */
export function homeIconSvg(render: HomeIconRender, palette: HomeIconPalette): string {
  const { size, fraction, color, tile, small = false } = render;
  const fill = color === 'white' ? '#ffffff' : palette[color];
  const scale = (size * fraction) / SYMBOL_WIDTH;
  // The symbol's variant goes by its own height (`buildLogo`'s size rule), not the canvas's.
  const symbol = buildLogo({
    product: 'home',
    height: small ? SMALL_SYMBOL_MAX : SYMBOL_HEIGHT,
    color: fill,
  });
  const ground = tile ? `<rect width="${size}" height="${size}" fill="${palette.tile}"/>` : '';
  const x = (size - SYMBOL_WIDTH * scale) / 2;
  const y = (size - SYMBOL_HEIGHT * scale) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${ground}<g transform="translate(${x} ${y}) scale(${scale})">${symbol.children.map(renderLogoSvg).join('')}</g></svg>`;
}

const argb = (hex: string) => `#FF${hex.replace('#', '').toUpperCase()}`;

/** The symbol centred on the 108 dp canvas, `HOME_LAUNCHER_DP` wide: one even-odd path, its holes the tile. */
function launcherVector(comment: string, color: string, d: string): string {
  const scale = HOME_LAUNCHER_DP / SYMBOL_WIDTH;
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${comment} Generated by
     packages/brand/scripts/export-home-icons.ts from @whombat/brand; do not edit. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
  <group
      android:scaleX="${scale}"
      android:scaleY="${scale}"
      android:translateX="${(108 - HOME_LAUNCHER_DP) / 2}"
      android:translateY="${(108 - SYMBOL_HEIGHT * scale) / 2}">
    <group android:translateX="-16" android:translateY="-10">
      <path android:fillColor="${color}" android:fillType="evenOdd"
          android:pathData="${d}" />
    </group>
  </group>
</vector>
`;
}

/** Whombat Home's Android launcher foreground (adaptive icon), over the wood tile: the portrait in paper. */
export function homeLauncherForegroundXml(palette: Pick<HomeIconPalette, 'mark'>): string {
  return launcherVector(
    'Whombat Home launcher icon foreground: Home’s portrait over the wood tile.',
    argb(palette.mark),
    HOME_SYMBOL_PATH,
  );
}

/** Its Android 13 themed-icon layer: the small symbol, white, as Whombat's. */
export function homeLauncherMonochromeXml(): string {
  return launcherVector(
    'Whombat Home launcher icon, themed: Home’s small symbol, white.',
    '#FFFFFFFF',
    HOME_SYMBOL_SMALL_PATH,
  );
}
