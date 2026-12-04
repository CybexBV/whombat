import type { HouseRgb } from '../domain/house.js';

/**
 * Blends an optional white channel (0–255) into an RGB colour for lights and integrations without a separate white
 * channel, matching Home Assistant's `color_rgbw_to_rgb` luminance-preserving mix.
 */
export function mixRgbWhite(rgb: HouseRgb, white: number): HouseRgb {
  const w = Math.max(0, Math.min(255, Math.round(white)));
  if (w <= 0) return [rgb[0], rgb[1], rgb[2]];
  const r = rgb[0] + w;
  const g = rgb[1] + w;
  const b = rgb[2] + w;
  const maxIn = Math.max(rgb[0], rgb[1], rgb[2], w);
  const maxOut = Math.max(r, g, b);
  if (maxOut <= 0) return [0, 0, 0];
  const factor = maxIn / maxOut;
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n * factor)));
  return [clamp(r), clamp(g), clamp(b)];
}
