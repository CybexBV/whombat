import { readdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { brandColors } from '@whombat/tokens';
import { describe, expect, it } from 'vitest';
import {
  HOME_ICON_RENDERS,
  HOME_LAUNCHER_DP,
  HOME_LAUNCHER_FILES,
  HOME_TILE_FRACTION,
  homeIconSvg,
  homeLauncherForegroundXml,
  homeLauncherMonochromeXml,
} from './homeIcon.js';
import {
  HOME_SYMBOL_PATH,
  HOME_SYMBOL_SMALL_PATH,
  SYMBOL_HEIGHT,
  SYMBOL_PATH,
  SYMBOL_WIDTH,
} from './logoShapes.js';

const repoFile = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const repoDir = (path: string) => readdirSync(new URL(`../../../${path}`, import.meta.url));
const STALE = 'stale: run `pnpm --filter @whombat/brand export-home-icons`';

/** Width, height and colour type of a PNG (2: RGB, 6: RGB with alpha). */
function pngHeader(png: Buffer) {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), colorType: png[25] };
}

/** A PNG's top-left pixel as `#rrggbb`: whatever its row's filter, the first pixel of the first row is stored as is. */
function cornerColor(png: Buffer): string {
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const rgb = inflateSync(Buffer.concat(chunks)).subarray(1, 4);
  return `#${rgb.toString('hex')}`;
}

/** The portrait's outline (before its holes) as points, its curves' control points included: the outline lies inside. */
function outlinePoints(): (readonly [number, number])[] {
  const outline = HOME_SYMBOL_PATH.slice(0, HOME_SYMBOL_PATH.indexOf('Z'));
  const tokens = outline.match(/[A-Z]|-?[\d.]+/g) ?? [];
  const points: (readonly [number, number])[] = [];
  let [x, y, command] = [0, 0, 'M'];
  for (let i = 0; i < tokens.length; ) {
    if (/[A-Z]/.test(tokens[i] as string)) command = tokens[i++] as string;
    if (command === 'H') x = Number(tokens[i++]);
    else if (command === 'V') y = Number(tokens[i++]);
    else [x, y] = [Number(tokens[i++]), Number(tokens[i++])];
    points.push([x, y]);
  }
  return points;
}

describe('Whombat Home icon', () => {
  it('has its generated files committed up to date', () => {
    expect(repoFile(HOME_LAUNCHER_FILES.foreground).toString(), STALE).toBe(
      homeLauncherForegroundXml(brandColors),
    );
    expect(repoFile(HOME_LAUNCHER_FILES.monochrome).toString(), STALE).toBe(homeLauncherMonochromeXml());
    for (const render of HOME_ICON_RENDERS) {
      const [first, ...copies] = render.files.map(repoFile);
      // Tiles are opaque (the App Store refuses an icon with alpha); marks on their own are transparent.
      expect(pngHeader(first as Buffer), `${render.files[0]}: ${STALE}`).toEqual({
        width: render.size,
        height: render.size,
        colorType: render.tile ? 2 : 6,
      });
      for (const copy of copies) expect(copy.equals(first as Buffer), `${render.files}: ${STALE}`).toBe(true);
    }
  });

  it('leaves no Home icon file it no longer makes', () => {
    const made = [...HOME_ICON_RENDERS.flatMap((r) => r.files), ...Object.values(HOME_LAUNCHER_FILES)];
    const found = [
      ...repoDir('apps/web/public').map((f) => `apps/web/public/${f}`),
      ...repoDir('apps/mobile/assets').map((f) => `apps/mobile/assets/${f}`),
      ...repoDir('apps/mobile/assets/android').map((f) => `apps/mobile/assets/android/${f}`),
    ].filter((f) => /\/home-[^/]*\.(png|xml)$/.test(f));
    // The Settings card also uses the Home prefix for its wide illustration.
    const banner = 'apps/mobile/assets/home-settings.png';
    const { width, height } = pngHeader(repoFile(banner));
    expect(width / height).toBe(3.5);
    expect(found.sort(), STALE).toEqual([...made, banner].sort());
  });

  it('shows Home’s house on the same ink background as Whombat', () => {
    const tile = homeIconSvg(HOME_ICON_RENDERS[0] as (typeof HOME_ICON_RENDERS)[number], brandColors);
    expect(tile).toContain(HOME_SYMBOL_PATH);
    expect(tile).toContain(`fill="${brandColors.ink}"`);
    expect(homeLauncherForegroundXml(brandColors)).toContain(HOME_SYMBOL_PATH);
    expect(homeLauncherForegroundXml(brandColors)).not.toContain(SYMBOL_PATH);
    const whombat = cornerColor(repoFile('apps/mobile/assets/icon.png'));
    expect(whombat).toBe(brandColors.ink);
    for (const render of HOME_ICON_RENDERS) {
      if (render.tile) {
        for (const file of render.files) expect(cornerColor(repoFile(file)), file).toBe(whombat);
      }
    }
  });

  it('draws the small symbol where only the alpha counts', () => {
    const badge = HOME_ICON_RENDERS.find((r) => r.files.includes('apps/web/public/home-badge-96.png'));
    expect(badge?.files).toContain('apps/mobile/assets/home-notification-icon.png');
    const svg = homeIconSvg(badge as (typeof HOME_ICON_RENDERS)[number], brandColors);
    expect(svg).toContain(HOME_SYMBOL_SMALL_PATH);
    expect(svg).not.toContain('<rect');
    expect(homeLauncherMonochromeXml()).toContain(HOME_SYMBOL_SMALL_PATH);
  });

  it('keeps the portrait inside every mask’s safe zone', () => {
    // The symbol box's centre, in the path's own units (`buildLogo` moves the path by -16, -10).
    const [cx, cy] = [16 + SYMBOL_WIDTH / 2, 10 + SYMBOL_HEIGHT / 2];
    const reach = Math.max(...outlinePoints().map(([x, y]) => Math.hypot(x - cx, y - cy)));
    // Android keeps a 66 dp circle of the 108 dp launcher canvas under every mask.
    expect((reach * HOME_LAUNCHER_DP) / SYMBOL_WIDTH).toBeLessThanOrEqual(33);
    // A maskable web icon keeps a circle of 40% of the tile's width around its centre.
    expect((reach * HOME_TILE_FRACTION) / SYMBOL_WIDTH).toBeLessThanOrEqual(0.4);
  });
});
