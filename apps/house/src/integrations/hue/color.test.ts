import { describe, expect, it } from 'vitest';
import {
  clampToGamut,
  HUE_GAMUT_A,
  HUE_GAMUT_B,
  HUE_GAMUT_C,
  hueLightLevelToLux,
  isPointInGamut,
  kelvinToMirek,
  mirekToKelvin,
  resolveHueGamut,
  rgbToXy,
  xyToRgb,
} from './color.js';

describe('Hue color temperature (mirek ↔ Kelvin)', () => {
  it('converts mirek to Kelvin and back', () => {
    expect(mirekToKelvin(500)).toBe(2000);
    expect(mirekToKelvin(250)).toBe(4000);
    expect(mirekToKelvin(153)).toBe(6536);

    expect(kelvinToMirek(2000, 153, 500)).toBe(500);
    expect(kelvinToMirek(4000, 153, 500)).toBe(250);
    expect(kelvinToMirek(6536, 153, 500)).toBe(153);
  });

  it('rejects Kelvin outside the light mirek schema', () => {
    expect(kelvinToMirek(1999, 153, 500)).toBeNull();
    expect(kelvinToMirek(6537, 153, 500)).toBeNull();
    expect(kelvinToMirek(3000, 153, 300)).toBeNull(); // minK for 300 mirek is 3333 K
    expect(kelvinToMirek(3500, 153, 300)).toBe(286);
  });
});

describe('Hue color (RGB ↔ CIE xy and gamut clamping)', () => {
  it('resolves published Gamut A, B, C and explicit light gamuts', () => {
    expect(resolveHueGamut(undefined, 'A')).toEqual(HUE_GAMUT_A);
    expect(resolveHueGamut(undefined, 'B')).toEqual(HUE_GAMUT_B);
    expect(resolveHueGamut(undefined, 'C')).toEqual(HUE_GAMUT_C);
    expect(resolveHueGamut(undefined, 'other')).toBeNull();

    const custom = {
      red: { x: 0.68, y: 0.31 },
      green: { x: 0.2, y: 0.68 },
      blue: { x: 0.16, y: 0.05 },
    };
    expect(resolveHueGamut(custom, 'C')).toEqual(custom);
  });

  it('round-trips in-gamut colors accurately', () => {
    for (const rgb of [
      [255, 255, 255],
      [255, 180, 80],
      [160, 60, 255],
    ] as const) {
      const xy = rgbToXy([rgb[0], rgb[1], rgb[2]], HUE_GAMUT_C);
      expect(isPointInGamut(xy, HUE_GAMUT_C)).toBe(true);
      const back = xyToRgb(xy, HUE_GAMUT_C);
      expect(Math.abs(back[0] - rgb[0])).toBeLessThanOrEqual(2);
      expect(Math.abs(back[1] - rgb[1])).toBeLessThanOrEqual(2);
      expect(Math.abs(back[2] - rgb[2])).toBeLessThanOrEqual(2);
    }
  });

  it('clamps out-of-gamut colors onto the closest point inside the light gamut', () => {
    // Pure green lies far outside Gamut B's narrower green vertex (0.409, 0.518).
    const xyB = rgbToXy([0, 255, 0], HUE_GAMUT_B);
    expect(isPointInGamut(xyB, HUE_GAMUT_B)).toBe(true);
    expect(xyB.x).toBeCloseTo(HUE_GAMUT_B.green.x, 3);
    expect(xyB.y).toBeCloseTo(HUE_GAMUT_B.green.y, 3);

    const clamped = clampToGamut({ x: 0.9, y: 0.9 }, HUE_GAMUT_C);
    expect(isPointInGamut(clamped, HUE_GAMUT_C)).toBe(true);
  });

  it('maps [0, 0, 0] to a valid in-gamut D65 white point', () => {
    const xy = rgbToXy([0, 0, 0], HUE_GAMUT_C);
    expect(isPointInGamut(xy, HUE_GAMUT_C)).toBe(true);
  });
});

describe('Hue light_level → lux conversion', () => {
  it('converts logarithmic light_level readings to lux', () => {
    expect(hueLightLevelToLux(0)).toBe(0);
    expect(hueLightLevelToLux(-5)).toBe(0);
    expect(hueLightLevelToLux(1)).toBe(1);
    expect(hueLightLevelToLux(10_001)).toBe(10);
    expect(hueLightLevelToLux(20_001)).toBe(100);
    expect(hueLightLevelToLux(30_001)).toBe(1000);
  });
});
