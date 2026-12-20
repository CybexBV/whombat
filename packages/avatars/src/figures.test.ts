import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_FIGURE_URLS } from './appFigureUrls';
import { DAILY_FIGURES } from './daily';
import { DAILY_URLS } from './dailyUrls';
import { ALL_FIGURES, FIGURE_BURROW, FIGURE_MOMENTS, FIGURE_POSES, FIGURES, figurePoseAt } from './figures';
import { FIGURE_URLS, figureSrcSet } from './figureUrls';

/** A WebP file's picture size, from its VP8X (extended: a picture with transparency) header. */
function webpSize(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.toString('ascii', 0, 4)).toBe('RIFF');
  expect(b.toString('ascii', 8, 12)).toBe('WEBP');
  expect(b.toString('ascii', 12, 16)).toBe('VP8X');
  // The flags byte: bit 4 says the picture has an alpha channel.
  expect(b.readUInt8(20) & 0x10).toBe(0x10);
  return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
}

describe('Dusty standing', () => {
  it('takes the pose of the time of day, and the day pose for anything that isn’t an hour', () => {
    expect([4, 5, 10, 11, 16, 17, 21, 22, 23, 0].map(figurePoseAt)).toEqual([
      'night',
      'morning',
      'morning',
      'day',
      'day',
      'evening',
      'evening',
      'night',
      'night',
      'night',
    ]);
    // Anything that isn't an hour gets the day pose; hours wrap past midnight.
    expect(figurePoseAt(Number.NaN)).toBe('day');
    expect(figurePoseAt(24 + 12)).toBe('day');
    expect(figurePoseAt(-1)).toBe('night');
  });

  it('has both files of every figure, 2:3 with transparency, the 3× one for 3× screens', () => {
    expect(FIGURES).toEqual([...FIGURE_POSES, ...FIGURE_MOMENTS]);
    expect(ALL_FIGURES).toEqual([...FIGURES, ...FIGURE_BURROW]);
    expect(Object.keys(FIGURE_URLS)).toEqual([...ALL_FIGURES]);
    for (const figure of ALL_FIGURES) {
      expect(webpSize(fileURLToPath(FIGURE_URLS[figure].x2))).toEqual([400, 600]);
      expect(webpSize(fileURLToPath(FIGURE_URLS[figure].x3))).toEqual([600, 900]);
    }
    expect(figureSrcSet('night')).toBe(`${FIGURE_URLS.night.x2} 2x, ${FIGURE_URLS.night.x3} 3x`);
    expect(Object.keys(APP_FIGURE_URLS)).toEqual([...FIGURES]);
    for (const figure of FIGURES) {
      expect(APP_FIGURE_URLS[figure]).toEqual(FIGURE_URLS[figure]);
    }
    for (const burrow of FIGURE_BURROW) {
      expect(burrow in APP_FIGURE_URLS).toBe(false);
    }
  });

  it('has both files of every daily painting, the same size as the figures', () => {
    expect(Object.keys(DAILY_URLS).sort()).toEqual([...DAILY_FIGURES].sort());
    for (const figure of DAILY_FIGURES) {
      expect(webpSize(fileURLToPath(DAILY_URLS[figure].x2))).toEqual([400, 600]);
      expect(webpSize(fileURLToPath(DAILY_URLS[figure].x3))).toEqual([600, 900]);
    }
  });
});
