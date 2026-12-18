import { readFileSync } from 'node:fs';
import { brandColors, councilRoomColors } from '@whombat/tokens';
import { describe, expect, it } from 'vitest';
import {
  buildHomeMark,
  HOME_LAUNCHER_MARK_DP,
  HOME_MARK_BOX,
  HOME_ROOF_PITCH,
  HOME_ROOF_POINTS,
  HOME_ROOF_STROKE,
  HOME_TILE_MARK_WIDTH,
  homeLauncherForegroundXml,
  homeLauncherMonochromeXml,
} from './homeIcon.js';
import { renderLogoSvg, SYMBOL_MASK, SYMBOL_SMALL_PATH } from './logoShapes.js';

const repoFile = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const STALE = 'stale: run `pnpm --filter @whombat/brand exec tsx scripts/export-home-icons.ts`';
const COLORS = { tile: councilRoomColors.light.wood, mark: brandColors.paper };

type Point = readonly [number, number];
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Distance from `p` to the segment `a`–`b`. */
function toSegment(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return dist(p, [a[0] + t * dx, a[1] + t * dy]);
}
const roofSegments = HOME_ROOF_POINTS.slice(1).map((b, i) => [HOME_ROOF_POINTS[i] as Point, b] as const);
const toRoof = (p: Point) => Math.min(...roofSegments.map(([a, b]) => toSegment(p, a, b)));

/** Points along the logo's head (its M and C commands). */
function headOutline(): Point[] {
  const head = SYMBOL_MASK.find((s) => s.kind === 'path' && s.keep);
  if (head?.kind !== 'path') throw new Error('no head');
  const n = (head.d.match(/-?[\d.]+/g) ?? []).map(Number);
  const out: Point[] = [];
  let [x0, y0] = [n[0], n[1]] as [number, number];
  for (let i = 2; i + 5 < n.length; i += 6) {
    const [x1, y1, x2, y2, x3, y3] = n.slice(i, i + 6) as [number, number, number, number, number, number];
    for (let t = 0; t <= 1; t += 1 / 64) {
      const u = 1 - t;
      out.push([
        u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
        u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
      ]);
    }
    [x0, y0] = [x3, y3];
  }
  return out;
}
const ears = SYMBOL_MASK.flatMap((s) =>
  s.kind === 'circle' && s.keep ? [{ c: [s.cx, s.cy] as Point, r: s.r }] : [],
);

/** Width, height and colour type of a PNG (2: RGB, 6: RGB with alpha). */
function pngHeader(path: string) {
  const b = repoFile(path);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), colorType: b[25] };
}

describe('Whombat Home icon', () => {
  it('has its generated files committed up to date', () => {
    expect(
      repoFile('apps/mobile/assets/android/home-whombat_launcher_foreground.xml').toString(),
      STALE,
    ).toBe(homeLauncherForegroundXml(COLORS));
    expect(
      repoFile('apps/mobile/assets/android/home-whombat_launcher_monochrome.xml').toString(),
      STALE,
    ).toBe(homeLauncherMonochromeXml());
    // Tiles are opaque (the App Store refuses an icon with alpha); marks on their own are transparent.
    const files: [string, number, number][] = [
      ['apps/mobile/assets/home-icon.png', 1024, 2],
      ['apps/web/public/home-icon-192.png', 192, 2],
      ['apps/web/public/home-icon-512.png', 512, 2],
      ['apps/web/public/home-apple-touch-icon.png', 180, 2],
      ['apps/mobile/assets/home-adaptive-icon.png', 1024, 6],
      ['apps/mobile/assets/home-splash-icon.png', 1024, 6],
      ['apps/mobile/assets/home-splash-icon-dark.png', 1024, 6],
      ['apps/mobile/assets/home-notification-icon.png', 96, 6],
    ];
    for (const [path, size, colorType] of files)
      expect(pngHeader(path), `${path}: ${STALE}`).toEqual({ width: size, height: size, colorType });
  });

  it('keeps the roof at Home’s house pitch, clear of the face', () => {
    const [, eaveLeft, ridge, eaveRight] = HOME_ROOF_POINTS as [Point, Point, Point, Point, Point];
    expect((eaveLeft[1] - ridge[1]) / (ridge[0] - eaveLeft[0])).toBeCloseTo(HOME_ROOF_PITCH);
    expect((eaveRight[1] - ridge[1]) / (eaveRight[0] - ridge[0])).toBeCloseTo(HOME_ROOF_PITCH);
    const half = HOME_ROOF_STROKE / 2;
    for (const ear of ears) expect(toRoof(ear.c) - ear.r - half).toBeGreaterThan(6);
    for (const p of headOutline()) expect(toRoof(p) - half).toBeGreaterThan(6);
  });

  it('fits the box it is drawn in and every mask’s safe zone', () => {
    const { x, y, width, height } = HOME_MARK_BOX;
    const half = HOME_ROOF_STROKE / 2;
    const xs = HOME_ROOF_POINTS.map((p) => p[0]);
    const ys = HOME_ROOF_POINTS.map((p) => p[1]);
    expect([x, y, x + width]).toEqual([
      Math.min(...xs) - half,
      Math.min(...ys) - half,
      Math.max(...xs) + half,
    ]);
    expect(y + height).toBe(Math.max(...headOutline().map((p) => p[1])));
    // The farthest point from the box's centre: a roof cap, an ear or the head.
    const centre: Point = [x + width / 2, y + height / 2];
    const reach = Math.max(
      ...HOME_ROOF_POINTS.map((p) => dist(p, centre) + half),
      ...ears.map((e) => dist(e.c, centre) + e.r),
      ...headOutline().map((p) => dist(p, centre)),
    );
    // Android keeps a 66 dp circle of the 108 dp launcher canvas under every mask.
    expect((reach * HOME_LAUNCHER_MARK_DP) / width).toBeLessThanOrEqual(33);
    // A maskable web icon keeps a circle of 40% of the tile's width around its centre.
    expect((reach * HOME_TILE_MARK_WIDTH) / width).toBeLessThanOrEqual(0.4);
  });

  it('draws the small face where the mark is small', () => {
    const small = renderLogoSvg(buildHomeMark({ height: 24, color: '#fff' }));
    expect(small).toContain(SYMBOL_SMALL_PATH);
    expect(small).not.toContain('<mask');
    const large = renderLogoSvg(buildHomeMark({ height: 180, color: '#fff', idPrefix: 'h' }));
    expect(large).toContain('mask="url(#h-mask)"');
    expect(large).toContain(
      `viewBox="${HOME_MARK_BOX.x} ${HOME_MARK_BOX.y} ${HOME_MARK_BOX.width} ${HOME_MARK_BOX.height}"`,
    );
  });
});
