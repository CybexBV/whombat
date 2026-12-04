/**
 * Pure parsers for Home Assistant durations, wall-clock times, weekdays, light color conversions,
 * and deterministic preview ids.
 */
import type { HouseRgb } from '../../domain/house.js';
import type { HouseWeekday } from '../automations/model.js';
import { hasTemplateSyntax } from './templates.js';

export type ParsedDuration =
  | { ok: true; seconds: number; rounded: boolean }
  | { ok: false; templated: boolean };

/**
 * Parses a Home Assistant duration (`"00:05:00"`, `"-00:30:00"`, `"+00:15:00"`, `"05:00"`,
 * `{ days, hours, minutes, seconds, milliseconds }`, or numeric seconds).
 */
export function parseHaDurationSeconds(raw: unknown, opts?: { allowNegative?: boolean }): ParsedDuration {
  const allowNeg = opts?.allowNegative === true;
  if (raw === null || raw === undefined) return { ok: false, templated: false };

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, templated: false };
    if (!allowNeg && raw < 0) return { ok: false, templated: false };
    const rounded = !Number.isInteger(raw);
    const seconds = raw > 0 && raw < 1 ? 1 : Math.round(raw);
    return { ok: true, seconds, rounded };
  }

  if (typeof raw === 'string') {
    if (hasTemplateSyntax(raw)) return { ok: false, templated: true };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: false, templated: false };

    // Plain numeric string (e.g. "30" or "-15").
    if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || (!allowNeg && n < 0)) return { ok: false, templated: false };
      const rounded = !Number.isInteger(n);
      const seconds = n > 0 && n < 1 ? 1 : Math.round(n);
      return { ok: true, seconds, rounded };
    }

    // `[+|-][DD ]HH:MM[:SS[.fff]]`
    const m = /^([+-])?(?:(\d+)\s+)?(\d{1,3}):([0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?$/.exec(trimmed);
    if (!m) return { ok: false, templated: false };
    const sign = m[1] === '-' ? -1 : 1;
    if (!allowNeg && sign < 0) return { ok: false, templated: false };
    const days = m[2] ? Number(m[2]) : 0;
    const hours = Number(m[3]);
    const minutes = Number(m[4]);
    const secs = m[5] ? Number(m[5]) : 0;
    const frac = m[6] ? Number(`0.${m[6]}`) : 0;
    const total = days * 86_400 + hours * 3600 + minutes * 60 + secs + frac;
    const rounded = frac > 0;
    const mag = total > 0 && total < 1 ? 1 : Math.round(total);
    return { ok: true, seconds: sign * mag, rounded };
  }

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    let anyField = false;
    let total = 0;
    const fields: readonly [string, number][] = [
      ['days', 86_400],
      ['hours', 3600],
      ['minutes', 60],
      ['seconds', 1],
      ['milliseconds', 0.001],
    ];
    for (const [k, mult] of fields) {
      if (!(k in rec) || rec[k] === undefined || rec[k] === null) continue;
      anyField = true;
      const v = rec[k];
      if (typeof v === 'string' && hasTemplateSyntax(v)) return { ok: false, templated: true };
      const num = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
      if (!Number.isFinite(num)) return { ok: false, templated: false };
      total += num * mult;
    }
    if (!anyField) return { ok: false, templated: false };
    if (!allowNeg && total < 0) return { ok: false, templated: false };
    const rounded = !Number.isInteger(total);
    const mag = Math.abs(total);
    const seconds = total > 0 && mag < 1 ? 1 : Math.round(total);
    return { ok: true, seconds, rounded };
  }

  return { ok: false, templated: false };
}

export type ParsedClockTime =
  | { ok: true; hhmm: string; hour: number; minute: number; hadNonZeroSeconds: boolean }
  | { ok: false; dynamic: boolean; templated: boolean };

/** Parses a static Home Assistant wall-clock time (`"07:30:00"`, `"7:05"`, `"22:15:30"`). */
export function parseHaClockTime(raw: unknown): ParsedClockTime {
  if (typeof raw !== 'string') {
    if (raw && typeof raw === 'object') return { ok: false, dynamic: true, templated: false };
    return { ok: false, dynamic: false, templated: false };
  }
  if (hasTemplateSyntax(raw)) return { ok: false, dynamic: false, templated: true };
  const trimmed = raw.trim();
  // Entity reference such as `input_datetime.morning` or `sensor.alarm_time`.
  if (/^[a-z0-9_]+\.[a-z0-9_]+$/i.test(trimmed)) {
    return { ok: false, dynamic: true, templated: false };
  }
  const m = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(trimmed);
  if (!m) return { ok: false, dynamic: false, templated: false };
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] ? Number(m[3]) : 0;
  if (hour < 0 || hour > 23) return { ok: false, dynamic: false, templated: false };
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { ok: true, hhmm, hour, minute, hadNonZeroSeconds: second !== 0 };
}

const WEEKDAY_MAP: Readonly<Record<string, HouseWeekday>> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

/** Parses Home Assistant weekday lists (`['mon', 'tue', 'wed']` or numbers `0..6`) into `HouseWeekday[]`. */
export function parseHaWeekdays(raw: unknown): HouseWeekday[] | null {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
  if (!list || list.length === 0) return null;
  const seen = new Set<HouseWeekday>();
  for (const item of list) {
    if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 6) {
      seen.add(item as HouseWeekday);
      continue;
    }
    if (typeof item === 'string') {
      const mapped = WEEKDAY_MAP[item.trim().toLowerCase()];
      if (mapped === undefined) return null;
      seen.add(mapped);
      continue;
    }
    return null;
  }
  return [...seen].sort((a, b) => a - b);
}

/** Converts Home Assistant HS color (`[hue 0..360, sat 0..100]`) to sRGB `[0..255, 0..255, 0..255]`. */
export function hsToRgb(hue: number, satPct: number): HouseRgb {
  const h = ((hue % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, satPct)) / 100;
  const c = s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = 1 - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Converts CIE 1931 xy chromaticity coordinates to sRGB `[0..255, 0..255, 0..255]`. */
export function xyToRgb(x: number, y: number): HouseRgb {
  const safeY = Math.max(0.0001, y);
  const Y = 1;
  const X = (Y / safeY) * x;
  const Z = (Y / safeY) * (1 - x - safeY);
  let r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
  let g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
  let b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;
  const max = Math.max(r, g, b, 1);
  r /= max;
  g /= max;
  b /= max;
  const gamma = (u: number) => {
    const clamped = Math.max(0, Math.min(1, u));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  };
  return [Math.round(gamma(r) * 255), Math.round(gamma(g) * 255), Math.round(gamma(b) * 255)];
}

const COLOR_NAMES: Readonly<Record<string, HouseRgb>> = {
  white: [255, 255, 255],
  warmwhite: [255, 224, 178],
  red: [255, 0, 0],
  green: [0, 128, 0],
  lime: [0, 255, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
  purple: [128, 0, 128],
  pink: [255, 192, 203],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  gold: [255, 215, 0],
  amber: [255, 191, 0],
};

export function colorNameToRgb(name: string): HouseRgb | null {
  const key = name
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  return COLOR_NAMES[key] ?? null;
}

/** Deterministic valid Whombat id (`<prefix>_<body <= 64 chars>`) for previewing translations before import. */
export function stablePreviewId<P extends 'hhp' | 'hsq' | 'hsc' | 'aut'>(
  prefix: P,
  haEntityId: string,
): string {
  const clean = haEntityId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  // Short FNV-1a 32-bit hex suffix prevents collisions when two entity ids normalize similarly or get truncated.
  let h = 2166136261;
  for (let i = 0; i < haEntityId.length; i++) {
    h ^= haEntityId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hash = (h >>> 0).toString(16).padStart(8, '0');
  const head = (clean || 'item').slice(0, 50);
  return `${prefix}_${head}_${hash}`;
}
