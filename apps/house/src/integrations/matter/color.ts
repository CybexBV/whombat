// Pure color-space conversions for the Matter Color Control cluster (mireds <-> Kelvin, Matter Hue/Sat <-> sRGB,
// and CIE 1931 XY <-> sRGB).
import type { HouseRgb } from '@whombat/core';

const MATTER_XY_MAX = 65279;
const MATTER_XY_SCALE = 65536;
const MATTER_HS_MAX = 254;

/** Converts Matter mireds (micro reciprocal degrees) to Kelvin, or null for non-positive values. */
export function miredsToKelvin(mireds: number): number | null {
  if (!Number.isFinite(mireds) || mireds <= 0) return null;
  return Math.round(1_000_000 / mireds);
}

/** Converts Kelvin to Matter mireds, clamped to the light's physical min/max mireds when given. */
export function kelvinToMireds(kelvin: number, minMireds?: number | null, maxMireds?: number | null): number {
  const safeK = Math.max(1000, Math.min(25000, kelvin));
  let mireds = Math.round(1_000_000 / safeK);
  if (typeof minMireds === 'number' && Number.isFinite(minMireds) && minMireds > 0) {
    mireds = Math.max(minMireds, mireds);
  }
  if (typeof maxMireds === 'number' && Number.isFinite(maxMireds) && maxMireds > 0) {
    mireds = Math.min(maxMireds, mireds);
  }
  return Math.max(1, Math.min(65279, mireds));
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** Converts Matter hue (`0..254`, or enhanced `0..65535`) and saturation (`0..254`) to sRGB `[r, g, b]`. */
export function matterHueSatToRgb(hue: number, saturation: number, enhanced = false): HouseRgb {
  const hDeg = enhanced ? ((hue % 65536) / 65536) * 360 : ((hue % 254) / 254) * 360;
  const s = Math.max(0, Math.min(1, saturation / MATTER_HS_MAX));
  const c = s;
  const x = c * (1 - Math.abs(((hDeg / 60) % 2) - 1));
  const m = 1 - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hDeg < 60) [r1, g1, b1] = [c, x, 0];
  else if (hDeg < 120) [r1, g1, b1] = [x, c, 0];
  else if (hDeg < 180) [r1, g1, b1] = [0, c, x];
  else if (hDeg < 240) [r1, g1, b1] = [0, x, c];
  else if (hDeg < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)];
}

/** Converts sRGB `[r, g, b]` to Matter hue (`0..254`) and saturation (`0..254`). */
export function rgbToMatterHueSat(rgb: HouseRgb): { hue: number; saturation: number } {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let hDeg = 0;
  if (delta > 0) {
    if (max === r) hDeg = 60 * (((g - b) / delta) % 6);
    else if (max === g) hDeg = 60 * ((b - r) / delta + 2);
    else hDeg = 60 * ((r - g) / delta + 4);
    if (hDeg < 0) hDeg += 360;
  }

  const s = max === 0 ? 0 : delta / max;
  return {
    hue: Math.max(0, Math.min(MATTER_HS_MAX, Math.round((hDeg / 360) * MATTER_HS_MAX))),
    saturation: Math.max(0, Math.min(MATTER_HS_MAX, Math.round(s * MATTER_HS_MAX))),
  };
}

function srgbGammaDecode(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function srgbGammaEncode(linear: number): number {
  const c = Math.max(0, linear);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** Converts sRGB `[r, g, b]` to Matter CIE 1931 `colorX`/`colorY` (`0..65279`). */
export function rgbToMatterXy(rgb: HouseRgb): { colorX: number; colorY: number } {
  const r = srgbGammaDecode(rgb[0] / 255);
  const g = srgbGammaDecode(rgb[1] / 255);
  const b = srgbGammaDecode(rgb[2] / 255);

  // IEC 61966-2-1 sRGB (D65) -> CIE XYZ.
  const X = r * 0.4124564 + g * 0.3575761 + b * 0.1804375;
  const Y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const Z = r * 0.0193339 + g * 0.119192 + b * 0.9503041;
  const sum = X + Y + Z;

  // D65 white point fallback when black (0, 0, 0).
  const x = sum > 0 ? X / sum : 0.3127;
  const y = sum > 0 ? Y / sum : 0.329;

  return {
    colorX: Math.max(0, Math.min(MATTER_XY_MAX, Math.round(x * MATTER_XY_SCALE))),
    colorY: Math.max(0, Math.min(MATTER_XY_MAX, Math.round(y * MATTER_XY_SCALE))),
  };
}

/** Converts Matter CIE 1931 `currentX`/`currentY` (`0..65279`) to sRGB `[r, g, b]`. */
export function matterXyToRgb(currentX: number, currentY: number): HouseRgb {
  const x = Math.max(0, Math.min(1, currentX / MATTER_XY_SCALE));
  const y = Math.max(0.0001, Math.min(1, currentY / MATTER_XY_SCALE));
  const z = Math.max(0, 1 - x - y);

  const Y = 1;
  const X = (Y / y) * x;
  const Z = (Y / y) * z;

  // CIE XYZ -> linear sRGB (D65).
  let r = X * 3.2404542 - Y * 1.5371385 - Z * 0.4985314;
  let g = -X * 0.969266 + Y * 1.8760108 + Z * 0.041556;
  let b = X * 0.0556434 - Y * 0.2040259 + Z * 1.0572252;

  const maxChannel = Math.max(r, g, b, 1);
  r /= maxChannel;
  g /= maxChannel;
  b /= maxChannel;

  return [
    clampByte(srgbGammaEncode(r) * 255),
    clampByte(srgbGammaEncode(g) * 255),
    clampByte(srgbGammaEncode(b) * 255),
  ];
}
