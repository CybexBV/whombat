/** A value of the home as the dashboard editor's picker knows it: what it is to a widget, its unit and a gauge's range. */
import type { Reading } from '@whombat/home-api';

/** A value the picker offers: from the home's devices, with its room and reading now. */
export interface DashPickValue {
  value: string;
  /** What the editor's chip calls it. */
  name: string;
  device: string;
  deviceName: string;
  deviceKind: string;
  room: string | null;
  roomName: string | null;
  reading: Reading | null;
  writable: boolean;
  range: { kind: string; unit?: string; states?: readonly string[]; min?: number; max?: number } | null;
}

/** The word of a value after its device's id (`humidity` of `bath-fan.humidity`). */
export const dashValueWord = (v: Pick<DashPickValue, 'value' | 'device'>) =>
  v.value.startsWith(`${v.device}.`) ? v.value.slice(v.device.length + 1) : v.value;

/** What a value is to an air widget: its temperature, its humidity or its fan; null for anything else. */
export function dashAirSlot(v: DashPickValue): 'temperature' | 'humidity' | 'fan' | null {
  const r = v.reading;
  const word = dashValueWord(v).toLowerCase();
  const unit = r?.kind === 'number' ? r.unit : v.range?.unit;
  if (unit === '°C' && !v.writable) return 'temperature';
  if (/humid/.test(word) && unit === '%' && !v.writable) return 'humidity';
  if (
    v.deviceKind === 'ventilation' &&
    !/battery|filter|humid/.test(word) &&
    (r?.kind === 'on' ||
      r?.kind === 'state' ||
      unit === '%' ||
      (!r && (v.range?.kind === 'on' || v.range?.kind === 'state')))
  )
    return 'fan';
  return null;
}

/** The unit of a number a value reads, or would read; null for anything else. */
export function dashPickUnit(v: DashPickValue): string | null {
  return v.reading?.kind === 'number' ? v.reading.unit : v.reading === null ? (v.range?.unit ?? null) : null;
}

/** A round number at or above `x`: 1, 2 or 5 times a power of ten. */
function roundUp(x: number): number {
  if (x <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(x));
  return ([1, 2, 5, 10].find((m) => m * p >= x) ?? 10) * p;
}

/**
 * A gauge's first range for a reading: its own range where it has one, 0 to 100 for a percentage, 0 to 40 °C, else 0
 * to a round number past twice its reading now. The person sets it after.
 */
export function dashGaugeRange(v: DashPickValue): { min: number; max: number } {
  const range = v.range;
  if (range?.min !== undefined && range.max !== undefined && range.min < range.max)
    return { min: range.min, max: range.max };
  const unit = dashPickUnit(v);
  if (unit === '%') return { min: 0, max: 100 };
  if (unit === '°C') return { min: 0, max: 40 };
  const now = v.reading?.kind === 'number' ? v.reading.value : 0;
  if (now < 0) return { min: -roundUp(-now * 2), max: roundUp(Math.max(1, -now)) };
  return { min: 0, max: roundUp(Math.max(1, now * 2)) };
}
