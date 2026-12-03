// Philips Hue color, color-temperature, gamut, and illuminance conversions.
// Formulas follow Signify's Philips Hue developer documentation (Wide RGB D65 matrix, CIE 1931 gamut triangles,
// mirek/Kelvin reciprocal scale, and logarithmic light_level to lux scale).
import type { HouseRgb } from '@whombat/core';
import type { HueGamut, HueXy } from './types.js';

export const DEFAULT_MIREK_MIN = 153; // ~6536 K
export const DEFAULT_MIREK_MAX = 500; // 2000 K

/** Standard Philips Hue CIE 1931 gamut triangles published in Signify's developer documentation. */
export const HUE_GAMUT_A: HueGamut = {
  red: { x: 0.704, y: 0.296 },
  green: { x: 0.2151, y: 0.7106 },
  blue: { x: 0.138, y: 0.08 },
};

export const HUE_GAMUT_B: HueGamut = {
  red: { x: 0.675, y: 0.322 },
  green: { x: 0.409, y: 0.518 },
  blue: { x: 0.167, y: 0.04 },
};

export const HUE_GAMUT_C: HueGamut = {
  red: { x: 0.6915, y: 0.3083 },
  green: { x: 0.17, y: 0.7 },
  blue: { x: 0.1532, y: 0.0475 },
};

/** Resolves a light's gamut triangle from its explicit coordinates or published gamut type. */
export function resolveHueGamut(gamut?: HueGamut | null, gamutType?: string | null): HueGamut | null {
  if (gamut && isValidGamut(gamut)) return gamut;
  switch (gamutType) {
    case 'A':
      return HUE_GAMUT_A;
    case 'B':
      return HUE_GAMUT_B;
    case 'C':
      return HUE_GAMUT_C;
    default:
      return null;
  }
}

function isValidXy(p: HueXy | undefined): p is HueXy {
  return Boolean(
    p &&
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      p.x >= 0 &&
      p.x <= 1 &&
      p.y >= 0 &&
      p.y <= 1,
  );
}

function isValidGamut(g: HueGamut): boolean {
  return isValidXy(g.red) && isValidXy(g.green) && isValidXy(g.blue);
}

/** Converts Hue color temperature in mirek (mireds) to Kelvin, rounded down to stay inside the bulb's bounds. */
export function mirekToKelvin(mirek: number): number {
  return Math.floor(1_000_000 / mirek);
}

/**
 * Converts Kelvin to Hue mirek within `[minMirek, maxMirek]`.
 * Returns null if `kelvin` is outside the light's supported Kelvin range `[mirekToKelvin(maxMirek), mirekToKelvin(minMirek)]`.
 */
export function kelvinToMirek(
  kelvin: number,
  minMirek: number = DEFAULT_MIREK_MIN,
  maxMirek: number = DEFAULT_MIREK_MAX,
): number | null {
  if (!Number.isFinite(kelvin) || kelvin <= 0) return null;
  const minK = mirekToKelvin(maxMirek);
  const maxK = mirekToKelvin(minMirek);
  if (kelvin < minK || kelvin > maxK) return null;
  const mirek = Math.round(1_000_000 / kelvin);
  return Math.min(maxMirek, Math.max(minMirek, mirek));
}

function cross(a: HueXy, b: HueXy): number {
  return a.x * b.y - a.y * b.x;
}

/** True when point `p` lies inside or on the boundary of triangle `(red, green, blue)`. */
export function isPointInGamut(p: HueXy, gamut: HueGamut): boolean {
  const v1 = { x: gamut.green.x - gamut.red.x, y: gamut.green.y - gamut.red.y };
  const v2 = { x: gamut.blue.x - gamut.red.x, y: gamut.blue.y - gamut.red.y };
  const denom = cross(v1, v2);
  if (Math.abs(denom) < 1e-12) return false;
  const q = { x: p.x - gamut.red.x, y: p.y - gamut.red.y };
  const s = cross(q, v2) / denom;
  const t = cross(v1, q) / denom;
  return s >= -1e-9 && t >= -1e-9 && s + t <= 1 + 1e-9;
}

function closestPointOnSegment(a: HueXy, b: HueXy, p: HueXy): HueXy {
  const apX = p.x - a.x;
  const apY = p.y - a.y;
  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const ab2 = abX * abX + abY * abY;
  const t = ab2 === 0 ? 0 : Math.min(1, Math.max(0, (apX * abX + apY * abY) / ab2));
  return { x: a.x + abX * t, y: a.y + abY * t };
}

/** Projects a CIE `xy` point onto the closest reachable point inside `gamut` if it lies outside. */
export function clampToGamut(point: HueXy, gamut: HueGamut | null): HueXy {
  if (!gamut || isPointInGamut(point, gamut)) return point;
  const candidates = [
    closestPointOnSegment(gamut.red, gamut.green, point),
    closestPointOnSegment(gamut.green, gamut.blue, point),
    closestPointOnSegment(gamut.blue, gamut.red, point),
  ];
  let best = candidates[0] as HueXy;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const dx = point.x - c.x;
    const dy = point.y - c.y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Converts sRGB `[r, g, b]` (0–255) to CIE 1931 `xy` using Signify's Wide RGB D65 matrix,
 * clamped to the light's gamut triangle when provided.
 */
export function rgbToXy(rgb: HouseRgb, gamut: HueGamut | null = null): HueXy {
  const [r8, g8, b8] = rgb;
  if (r8 === 0 && g8 === 0 && b8 === 0) {
    // Black has no chromaticity; map to D65 white inside the gamut so callers sending [0,0,0] get a valid point.
    const d65 = clampToGamut({ x: 0.3127, y: 0.329 }, gamut);
    return { x: round4(d65.x), y: round4(d65.y) };
  }

  const linearize = (channel: number): number => {
    const v = Math.min(1, Math.max(0, channel / 255));
    return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
  };
  const r = linearize(r8);
  const g = linearize(g8);
  const b = linearize(b8);

  const X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  const Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  const Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
  const sum = X + Y + Z;

  const raw: HueXy = sum > 0 ? { x: X / sum, y: Y / sum } : { x: 0.3127, y: 0.329 };
  const clamped = clampToGamut(raw, gamut);
  return {
    x: round4(Math.min(1, Math.max(0, clamped.x))),
    y: round4(Math.min(1, Math.max(0, clamped.y))),
  };
}

/**
 * Converts CIE 1931 `xy` to brightness-independent sRGB `[r, g, b]` (0–255) using Signify's Wide RGB D65 inverse matrix.
 * Applies sRGB gamma first, then scales channels to peak intensity so RGB stays brightness-independent and matches
 * Home Assistant's Hue color mapping.
 */
export function xyToRgb(xy: HueXy, gamut: HueGamut | null = null): HouseRgb {
  const point = clampToGamut(xy, gamut);
  const safeY = point.y > 0.0001 ? point.y : 0.0001;
  const Y = 1;
  const X = (Y / safeY) * point.x;
  const Z = (Y / safeY) * (1 - point.x - safeY);

  const gamma = (c: number): number => {
    if (c <= 0) return 0;
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };

  let r = gamma(X * 1.656492 - Y * 0.354851 - Z * 0.255038);
  let g = gamma(-X * 0.707196 + Y * 1.655397 + Z * 0.036152);
  let b = gamma(X * 0.051713 - Y * 0.121364 + Z * 1.01153);

  const peak = Math.max(r, g, b);
  if (peak > 0) {
    r /= peak;
    g /= peak;
    b /= peak;
  }

  return [
    Math.min(255, Math.max(0, Math.round(r * 255))),
    Math.min(255, Math.max(0, Math.round(g * 255))),
    Math.min(255, Math.max(0, Math.round(b * 255))),
  ];
}

/**
 * Converts Hue's logarithmic `light_level` (`10000 * log10(lux) + 1`) to illuminance in lux.
 * A reading of `0` represents darkness (0 lx).
 */
export function hueLightLevelToLux(lightLevel: number): number {
  if (!Number.isFinite(lightLevel) || lightLevel <= 0) return 0;
  const lux = 10 ** ((lightLevel - 1) / 10_000);
  return Math.round(lux * 10) / 10;
}
