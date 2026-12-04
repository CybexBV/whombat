/**
 * A light's brightness, colour temperature and colour from Home Assistant's settings, the way Whombat sets them.
 * Whombat sets brightness in whole percent: a value in between is rounded and named, and any brightness above zero
 * stays at least 1 %, because 0 turns the light off. A value Home Assistant itself refuses is refused here too,
 * never dropped: the light would end up different.
 */
import { colorNameToRgb, hsToRgb, xyToRgb } from './duration.js';

export interface HaLightValues {
  brightness?: number;
  /** Set when Whombat's whole percent ends up at another brightness than Home Assistant's value does. */
  rounded?: { from: string; to: string };
  colorTempK?: number;
  rgb?: [number, number, number];
  white?: number;
  /** True when the colour came from `rgbww_color` (warm + cold white collapsed to one white level). */
  fromRgbww?: boolean;
}

export type HaLightRead = { ok: true; values: HaLightValues } | { ok: false; detail: string };

/** Home Assistant's settings that pick a colour; a call may carry only one of them. */
const COLOR_KEYS = [
  'color_name',
  'color_temp',
  'color_temp_kelvin',
  'kelvin',
  'hs_color',
  'rgb_color',
  'rgbw_color',
  'rgbww_color',
  'xy_color',
  'white',
  'profile',
] as const;

const MIN_KELVIN = 1000;
const MAX_KELVIN = 20000;

/** Python's `round`, which Home Assistant uses: halves go to the even neighbour. */
function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Whombat's percent for a brightness on Home Assistant's 0–255 scale, as a light's reading is shown. */
export function haBrightnessPct(b255: number): number {
  return b255 <= 0 ? 0 : Math.max(1, Math.round((b255 / 255) * 100));
}

/** The 0–255 brightness Home Assistant sets for a percent (`brightness_pct`). */
function pctToHaBrightness(pct: number): number {
  return roundHalfEven((pct * 255) / 100);
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null;
}

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** A whole number the way Home Assistant's settings read one: a fraction is cut off, text must be a whole number. */
function haInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^\s*[-+]?\d+\s*$/.test(v)) return Number(v);
  return null;
}

/** Exactly `count` numbers, each within its range, or null. */
function numberList(
  raw: unknown,
  ranges: ReadonlyArray<readonly [number, number]>,
  whole: boolean,
): number[] | null {
  if (!Array.isArray(raw) || raw.length !== ranges.length) return null;
  const out: number[] = [];
  for (const [i, [lo, hi]] of ranges.entries()) {
    const n = whole ? haInt(raw[i]) : finiteNum(raw[i]);
    if (n === null || n < lo || n > hi) return null;
    out.push(n);
  }
  return out;
}

function readBrightness(
  data: Record<string, unknown>,
  exclusive: boolean,
): { ok: true; b255?: number; from?: string } | { ok: false; detail: string } {
  const hasPct = present(data.brightness_pct);
  const has255 = present(data.brightness);
  if (exclusive && hasPct && has255) return { ok: false, detail: 'brightness' };
  if (hasPct) {
    const pct = finiteNum(data.brightness_pct);
    if (pct === null || pct < 0 || pct > 100) return { ok: false, detail: 'brightness_pct' };
    return { ok: true, b255: pctToHaBrightness(pct), from: `${pct} %` };
  }
  if (has255) {
    const n = haInt(data.brightness);
    if (n === null) return { ok: false, detail: 'brightness' };
    // Home Assistant brings a brightness outside 0–255 back within it.
    const b255 = Math.max(0, Math.min(255, n));
    return { ok: true, b255, from: `${n}/255` };
  }
  return { ok: true };
}

function readColorTemp(
  data: Record<string, unknown>,
): { ok: true; k?: number } | { ok: false; detail: string } {
  for (const key of ['color_temp_kelvin', 'kelvin'] as const) {
    if (!present(data[key])) continue;
    const k = haInt(data[key]);
    if (k === null || k < MIN_KELVIN || k > MAX_KELVIN) return { ok: false, detail: key };
    return { ok: true, k };
  }
  if (present(data.color_temp)) {
    const mireds = haInt(data.color_temp);
    const k = mireds !== null && mireds > 0 ? Math.round(1_000_000 / mireds) : null;
    if (k === null || k < MIN_KELVIN || k > MAX_KELVIN) return { ok: false, detail: 'color_temp' };
    return { ok: true, k };
  }
  return { ok: true };
}

function readColor(
  data: Record<string, unknown>,
  allowRgbww: boolean,
):
  | { ok: true; rgb?: [number, number, number]; white?: number; fromRgbww?: boolean }
  | { ok: false; detail: string } {
  if (present(data.rgbw_color)) {
    const rgbw = numberList(
      data.rgbw_color,
      [
        [0, 255],
        [0, 255],
        [0, 255],
        [0, 255],
      ],
      true,
    );
    return rgbw
      ? { ok: true, rgb: [rgbw[0] as number, rgbw[1] as number, rgbw[2] as number], white: rgbw[3] as number }
      : { ok: false, detail: 'rgbw_color' };
  }
  if (present(data.rgbww_color)) {
    if (!allowRgbww) return { ok: false, detail: 'rgbww_color' };
    const rgbww = numberList(
      data.rgbww_color,
      [
        [0, 255],
        [0, 255],
        [0, 255],
        [0, 255],
        [0, 255],
      ],
      true,
    );
    // Only bring rgbww_color over when cold white and warm white are equal; otherwise Whombat's single
    // white channel would change the colour temperature and brightness.
    if (!rgbww || rgbww[3] !== rgbww[4]) return { ok: false, detail: 'rgbww_color' };
    return {
      ok: true,
      rgb: [rgbww[0] as number, rgbww[1] as number, rgbww[2] as number],
      white: rgbww[3] as number,
      fromRgbww: true,
    };
  }
  if (present(data.rgb_color)) {
    const rgb = numberList(
      data.rgb_color,
      [
        [0, 255],
        [0, 255],
        [0, 255],
      ],
      true,
    );
    return rgb ? { ok: true, rgb: rgb as [number, number, number] } : { ok: false, detail: 'rgb_color' };
  }
  if (present(data.hs_color)) {
    const hs = numberList(
      data.hs_color,
      [
        [0, 360],
        [0, 100],
      ],
      false,
    );
    return hs
      ? { ok: true, rgb: hsToRgb(hs[0] as number, hs[1] as number) }
      : { ok: false, detail: 'hs_color' };
  }
  if (present(data.xy_color)) {
    const xy = numberList(
      data.xy_color,
      [
        [0, 1],
        [0, 1],
      ],
      false,
    );
    return xy
      ? { ok: true, rgb: xyToRgb(xy[0] as number, xy[1] as number) }
      : { ok: false, detail: 'xy_color' };
  }
  if (present(data.color_name)) {
    const named = typeof data.color_name === 'string' ? colorNameToRgb(data.color_name) : null;
    return named
      ? { ok: true, rgb: named }
      : { ok: false, detail: `color_name:${String(data.color_name).slice(0, 40)}` };
  }
  return { ok: true };
}

/**
 * Reads a light's settings: a `light.turn_on` call's data (`call`: Home Assistant refuses a call with two colours or
 * two brightnesses) or a scene's stored light (which keeps every form of its colour side by side).
 */
export function readHaLightValues(
  data: Record<string, unknown>,
  from: 'call' | 'scene',
  opts?: { allowRgbww?: boolean },
): HaLightRead {
  const call = from === 'call';
  if (call && COLOR_KEYS.filter((key) => present(data[key])).length > 1)
    return { ok: false, detail: 'color' };

  const values: HaLightValues = {};
  const bright = readBrightness(data, call);
  if (!bright.ok) return bright;
  if (bright.b255 !== undefined) {
    const pct = haBrightnessPct(bright.b255);
    values.brightness = pct;
    if (pctToHaBrightness(pct) !== bright.b255) values.rounded = { from: bright.from ?? '', to: `${pct} %` };
  }

  const temp = readColorTemp(data);
  if (!temp.ok) return temp;
  if (temp.k !== undefined) values.colorTempK = temp.k;

  const color = readColor(data, opts?.allowRgbww ?? true);
  if (!color.ok) return color;
  if (color.rgb) values.rgb = color.rgb;
  if (color.white !== undefined) values.white = color.white;
  if (color.fromRgbww) values.fromRgbww = true;
  return { ok: true, values };
}

/**
 * The percent limit that splits a light's brightness readings the way Home Assistant's 0–255 limit splits its
 * values (`above` and `below` are both strict there and here). `exact` is false when two values on either side of
 * the limit read as the same percent, so the nearest percent limit treats one of them differently.
 */
export function haBrightnessLimit(limit: number, side: 'above' | 'below'): { pct: number; exact: boolean } {
  if (side === 'below') {
    // In Home Assistant the values 0…firstOut−1 are below the limit.
    const firstOut = Math.ceil(limit);
    if (firstOut <= 0) return { pct: 0, exact: true };
    if (firstOut > 255) return { pct: 101, exact: true };
    const pct = haBrightnessPct(firstOut);
    return { pct, exact: haBrightnessPct(firstOut - 1) < pct };
  }
  // In Home Assistant the values lastOut+1…255 are above the limit.
  const lastOut = Math.floor(limit);
  if (lastOut < 0) return { pct: -1, exact: true };
  if (lastOut >= 255) return { pct: 100, exact: true };
  const pct = haBrightnessPct(lastOut);
  return { pct, exact: haBrightnessPct(lastOut + 1) > pct };
}
