/**
 * Whombat House history and energy helpers for the apps (shared by web and phone, DOM-free):
 * protocol availability check, typed refusal extraction, query invalidation, locale-aware number
 * and date formatting, and chart axis/tick models shared by web (`TimeChart`) and phone (`HostCharts`).
 *
 * React hooks live in `@whombat/client/house-history/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  classifyCapabilityStatKind,
  HOUSE_ERROR_CODES,
  type HouseCapabilityHistoryResponse,
  type HouseEnergyPeriod,
  type HouseEnergyResponse,
  type HouseErrorCode,
  type HouseHistoryImportError,
  type HouseHistoryImportJobView,
  type HouseHistoryRange,
  type ProjectedHouseCapability,
} from '@whombat/core';
import { formatLocaleNumber } from '@whombat/core/i18n';
import { HOUSE_HISTORY_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { formatHouseTime } from '../house/format';
import { ApiError } from '../http/errors';
import { queryKeys } from '../query/keys';

export const HOUSE_HISTORY_RANGE_OPTIONS: readonly Exclude<HouseHistoryRange, 'custom'>[] = [
  '24h',
  '7d',
  '30d',
  '1y',
] as const;

export const HOUSE_ENERGY_PERIOD_OPTIONS: readonly HouseEnergyPeriod[] = [
  'day',
  'week',
  'month',
  'year',
] as const;

/** Whether House history and energy ops are supported on this box's session protocol. */
export function houseHistoryAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_HISTORY_MINOR);
}

/**
 * Whether a reading can have a history page: a number with a unit House keeps history for (a temperature, power,
 * energy, humidity…), as the box decides. The box may still have nothing recorded for it; the card says so then.
 */
export function houseReadingHasHistory(cap: ProjectedHouseCapability): boolean {
  const st = cap.state;
  const numeric =
    typeof st.value === 'number' || typeof st.temperature === 'number' || typeof st.powerW === 'number';
  if (!numeric) return false;
  const unit = cap.meta.unit ?? st.unit ?? (typeof st.powerW === 'number' ? 'W' : null);
  return (
    classifyCapabilityStatKind({
      kind: cap.kind,
      meta: {
        deviceClass: cap.meta.deviceClass ?? null,
        unit,
        nameKey: cap.nameKey ?? null,
        stateClass: null,
      },
    }) !== null
  );
}

/** Whether the owner may bring a device's history over from Home Assistant: one of its readings comes from there. */
export function houseDeviceFromHomeAssistant(caps: readonly ProjectedHouseCapability[]): boolean {
  return caps.some((c) => Boolean(c.meta.haDomain));
}

/** Extracts the declared `HouseErrorCode` from an `ApiError` thrown by a House history/energy op, or null. */
export function houseHistoryRefusal(err: unknown): HouseErrorCode | null {
  if (!(err instanceof ApiError)) return null;
  const directDetails = err.details as Record<string, unknown> | undefined;
  const bodyDetails = (err.body as { error?: { details?: Record<string, unknown> } } | undefined)?.error
    ?.details;
  const code = directDetails?.code ?? bodyDetails?.code;
  if (typeof code !== 'string') return null;
  return (HOUSE_ERROR_CODES as readonly string[]).includes(code) ? (code as HouseErrorCode) : null;
}

/** Why an import brought nothing: Home Assistant away, refusing, or without history for the device. */
export type HouseHistoryImportStopReason = HouseHistoryImportError | 'nothing_to_import';

export type HouseHistoryImportStatus =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'done'; importedHours: number }
  /** Hours came over, but some sensors brought nothing (Home Assistant had no statistic for them, or not one of theirs). */
  | { kind: 'partial'; importedHours: number; missedSensors: number }
  /** No new hour: Whombat already had every hour Home Assistant offered. */
  | { kind: 'upToDate' }
  | { kind: 'failed'; reason: HouseHistoryImportStopReason | null };

/**
 * What a device's Home Assistant import shows: its newest job (`null`: none yet), or the refusal of the request that
 * would have started one. A job that ended with no hours found nothing to import, whatever its sensors said; one that
 * brought hours while some sensors brought nothing says so.
 */
export function houseHistoryImportStatus(
  job: HouseHistoryImportJobView | null | undefined,
  requestError?: unknown,
): HouseHistoryImportStatus {
  if (requestError) {
    const refusal = houseHistoryRefusal(requestError);
    return {
      kind: 'failed',
      reason: refusal === 'no_matching_sensors' || refusal === 'no_ha_source' ? 'nothing_to_import' : null,
    };
  }
  if (!job) return { kind: 'idle' };
  if (job.state === 'pending' || job.state === 'running') return { kind: 'running' };
  if (job.state === 'failed') return { kind: 'failed', reason: job.errorCode };
  if (job.importedHours === 0) {
    return job.skippedOverlapHours > 0
      ? { kind: 'upToDate' }
      : { kind: 'failed', reason: 'nothing_to_import' };
  }
  if (job.sensorErrors.length > 0) {
    return { kind: 'partial', importedHours: job.importedHours, missedSensors: job.sensorErrors.length };
  }
  return { kind: 'done', importedHours: job.importedHours };
}

/** What a Home Assistant source's imports add up to, for its row under Sources in House settings. */
export type HouseHistoryImportsSummary =
  | { kind: 'running'; sensorsDone: number; sensorCount: number }
  | { kind: 'done'; importedHours: number; at: string | null }
  | { kind: 'partial'; importedHours: number; at: string | null; missedSensors: number }
  /** Every import ended without an hour: Home Assistant had nothing to bring over. */
  | { kind: 'nothing'; at: string | null }
  /** Every import ended without a new hour, since Whombat already had them all. */
  | { kind: 'upToDate'; at: string | null }
  | { kind: 'failed'; reason: HouseHistoryImportError | null };

/**
 * A source's imports in one line: the ones still running (how far), else the newest's refusal when it stopped, else
 * every hour brought over and when the newest finished, with the sensors that brought nothing on each device's
 * newest import. Null when the source has none.
 */
export function houseHistoryImportsSummary(
  jobs: readonly HouseHistoryImportJobView[],
  sourceId: string,
): HouseHistoryImportsSummary | null {
  const own = jobs.filter((j) => j.sourceId === sourceId);
  const active = own.filter((j) => j.state === 'pending' || j.state === 'running');
  if (active.length > 0) {
    return {
      kind: 'running',
      sensorsDone: active.reduce((a, j) => a + j.sensorsDone, 0),
      sensorCount: active.reduce((a, j) => a + j.sensorCount, 0),
    };
  }
  const newest = own[0];
  if (!newest) return null;
  if (newest.state === 'failed') return { kind: 'failed', reason: newest.errorCode };
  const at = newest.completedAt ?? newest.updatedAt;
  const done = own.filter((j) => j.state === 'done');
  const importedHours = done.reduce((a, j) => a + j.importedHours, 0);
  if (importedHours === 0) {
    return done.some((j) => j.skippedOverlapHours > 0) ? { kind: 'upToDate', at } : { kind: 'nothing', at };
  }
  // Newest first: each device's first done job is its latest import, which says what is still missing.
  const seen = new Set<string>();
  let missedSensors = 0;
  for (const j of done) {
    if (seen.has(j.deviceId)) continue;
    seen.add(j.deviceId);
    missedSensors += j.sensorErrors.length;
  }
  return missedSensors > 0
    ? { kind: 'partial', importedHours, at, missedSensors }
    : { kind: 'done', importedHours, at };
}

function intlLocale(locale: string | null | undefined): string {
  return locale?.startsWith('nl') ? 'nl-NL' : 'en-GB';
}

/**
 * A count with its thousands marked as the person's other numbers are (`52,560`, `52.560`): by the region too, so
 * English with Dutch numbers writes `52.560` beside `21,4`.
 */
export function formatHistoryCount(value: number, locale?: string | null): string {
  return formatLocaleNumber(value, locale);
}

/** When an import finished: today's clock time, else the day (`3 Dec`), since an import can be months old. */
export function formatImportedAt(
  iso: string,
  locale?: string | null,
  opts: { timeZone?: string; now?: number } = {},
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const zone = opts.timeZone ? { timeZone: opts.timeZone } : {};
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { ...zone }).format(d);
  if (day(at) === day(new Date(opts.now ?? Date.now()))) {
    return formatHouseTime(iso, { locale: locale ?? null, ...zone });
  }
  return new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short', ...zone }).format(at);
}

/** Invalidates cached House capability history, energy, energy picks, and HA statistics import queries. */
export function invalidateHouseHistory(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.history') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy.picks') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy.candidates') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.history.imports') });
}

/** Formats a history or energy number with its unit in `locale` (e.g. `21.4 °C`, `12.4 kWh`, `450 W`). */
export function formatHistoryValue(
  value: number | null | undefined,
  unit: string | null | undefined,
  locale = 'en-GB',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const maxFrac = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxFrac,
    }).format(value);
  } catch {
    formatted = value.toFixed(maxFrac);
  }
  if (!unit) return formatted;
  // As House writes readings: degrees and percentages against the number (“34.2°C”), other units after a space.
  return TIGHT_HISTORY_UNITS.has(unit) ? `${formatted}${unit}` : `${formatted} ${unit}`;
}

const TIGHT_HISTORY_UNITS: ReadonlySet<string> = new Set(['%', '°', '°C', '°F']);

/** Compact Y-axis tick label without trailing zeros (unit shown once in header or tooltip). */
export function formatHistoryTick(value: number, unit: string | null | undefined, locale = 'en-GB'): string {
  const abs = Math.abs(value);
  const maxFrac = abs >= 100 ? 0 : abs >= 10 ? 1 : abs > 0 && abs < 1 ? 2 : 1;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxFrac,
    }).format(value);
  } catch {
    formatted = String(Math.round(value * 10) / 10);
  }
  if (unit === '°C' || unit === '°F') return `${formatted}°`;
  if (unit === '%') return `${formatted}%`;
  return formatted;
}

/** Computes clean rounded axis bounds and `3–4` tick values for a series. */
export function niceHistoryAxis(
  values: readonly (number | null)[],
  options: { zeroBaseline?: boolean } = {},
): { min: number; max: number; ticks: number[] } {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length === 0) return { min: 0, max: 1, ticks: [0, 0.5, 1] };

  let rawMin = Math.min(...nums);
  let rawMax = Math.max(...nums);
  if (options.zeroBaseline) rawMin = Math.min(0, rawMin);

  if (rawMin === rawMax) {
    if (rawMax === 0) return { min: 0, max: 1, ticks: [0, 0.5, 1] };
    const pad = Math.max(Math.abs(rawMax) * 0.2, 1);
    rawMin = options.zeroBaseline ? 0 : rawMin - pad;
    rawMax = rawMax + pad;
  }

  const span = rawMax - rawMin;
  const roughStep = span / 3;
  const mag = 10 ** Math.floor(Math.log10(roughStep));
  const norm = roughStep / mag;
  const niceFactor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceFactor * mag;

  const min = options.zeroBaseline ? 0 : Math.floor(rawMin / step) * step;
  const max = Math.ceil(rawMax / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step * 0.001; v += step) {
    const clean = Math.round(v * 1e6) / 1e6;
    ticks.push(Object.is(clean, -0) ? 0 : clean);
    if (ticks.length >= 6) break;
  }
  return { min, max: Math.max(max, min + step), ticks };
}

/** Shifts an anchor calendar date (`YYYY-MM-DD`) by `delta` periods (`-1` previous, `+1` next). */
export function shiftEnergyDate(period: HouseEnergyPeriod, dateStr: string, delta: -1 | 1): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return dateStr;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  let next: Date;
  if (period === 'day') {
    next = new Date(Date.UTC(y, mo - 1, d + delta));
  } else if (period === 'week') {
    next = new Date(Date.UTC(y, mo - 1, d + delta * 7));
  } else if (period === 'month') {
    next = new Date(Date.UTC(y, mo - 1 + delta, 1));
  } else {
    next = new Date(Date.UTC(y + delta, 0, 1));
  }
  return next.toISOString().slice(0, 10);
}

/** Formats an energy period heading in `locale` (e.g. `3 Dec 2026`, `Dec 2026`, `2026`). */
export function formatEnergyPeriodTitle(
  period: HouseEnergyPeriod,
  dateStr: string,
  locale = 'en-GB',
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return dateStr;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  try {
    if (period === 'day') {
      return new Intl.DateTimeFormat(locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(dt);
    }
    if (period === 'week') {
      const dow = dt.getUTCDay();
      const mon = new Date(dt.getTime() - ((dow + 6) % 7) * 86_400_000);
      const sun = new Date(mon.getTime() + 6 * 86_400_000);
      const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
      return `${fmt.format(mon)} – ${fmt.format(sun)}`;
    }
    if (period === 'month') {
      return new Intl.DateTimeFormat(locale, {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(dt);
    }
    return String(dt.getUTCFullYear());
  } catch {
    return dateStr;
  }
}

function pickEvenIndices(count: number, maxTicks = 5): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  if (count <= maxTicks) return Array.from({ length: count }, (_, i) => i);
  const out = new Set<number>([0, count - 1]);
  const step = (count - 1) / (maxTicks - 1);
  for (let i = 1; i < maxTicks - 1; i++) out.add(Math.round(i * step));
  return [...out].sort((a, b) => a - b);
}

/**
 * Which of an energy chart's columns carry a time under them: every one when they fit, else whole steps of the clock
 * or the calendar (every 6 hours, each week's first day, every other month), read from each column's own label so a
 * day with a clock change still says 06:00 under six in the morning.
 */
function energyTickIndices(
  data: Pick<HouseEnergyResponse, 'buckets' | 'bucketResolution'>,
  maxTicks: number,
): number[] {
  const count = data.buckets.length;
  if (count <= maxTicks) return Array.from({ length: count }, (_, i) => i);
  const unitOf = (labelKey: string): number | null => {
    const n =
      data.bucketResolution === 'hour'
        ? Number(labelKey.slice(11, 13))
        : data.bucketResolution === 'month'
          ? Number(labelKey.slice(5, 7)) - 1
          : Number(labelKey.slice(8, 10)) - 1;
    return Number.isInteger(n) && n >= 0 ? n : null;
  };
  const steps =
    data.bucketResolution === 'hour'
      ? [1, 2, 3, 6, 12]
      : data.bucketResolution === 'month'
        ? [1, 2, 3, 6]
        : [1, 7, 14];
  for (const step of steps) {
    const picked: number[] = [];
    data.buckets.forEach((b, i) => {
      const unit = unitOf(b.labelKey);
      if (unit !== null && unit % step === 0) picked.push(i);
    });
    if (picked.length > 0 && picked.length <= maxTicks) return picked;
  }
  return pickEvenIndices(count, maxTicks);
}

export interface CapabilityChartModel {
  isTotal: boolean;
  /** One value per time slot across the whole range (`null`: nothing recorded then, drawn as a gap). */
  values: (number | null)[];
  min: number;
  max: number;
  ticks: number[];
  /** Time labels on even times (whole hours, local midnights, month starts) in the house's time zone. */
  timeTicks: { index: number; label: string }[];
  pointLabels: string[];
  /** The last slot with a value, or -1. */
  lastIndex: number;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const SLOT_MS: Record<HouseCapabilityHistoryResponse['resolution'], number> = {
  '5m': 5 * 60_000,
  '1h': HOUR_MS,
  '1d': DAY_MS,
};
/** More slots than this (a custom range at a fine resolution) falls back to one slot per point. */
const MAX_SLOTS = 4_000;
const MAX_TIME_TICKS = 5;

interface LocalTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function localTimeReader(timeZone: string): (ms: number) => LocalTime {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
  } catch {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
  }
  return (ms) => {
    const parts = fmt.formatToParts(new Date(ms));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((p) => p.type === type)?.value ?? 0);
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: get('hour') % 24,
      minute: get('minute'),
    };
  };
}

const dayKey = (t: LocalTime) => `${t.year}-${t.month}-${t.day}`;

/**
 * The range cut into equal time slots: every 5 minutes, hour, or local day from `rangeStart` to `rangeEnd`. Each
 * point goes in its own slot, so a stretch with nothing recorded stays empty and a sensor recorded for a few hours
 * fills only those hours of a month.
 */
function historySlots(
  data: HouseCapabilityHistoryResponse,
  local: (ms: number) => LocalTime,
): { slots: number[]; slotOf: (startIso: string) => number } | null {
  const startMs = Date.parse(data.rangeStart);
  const endMs = Date.parse(data.rangeEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  if (data.resolution === '1d') {
    // Local days: the server's daily points start at the house's midnights, which DST moves by an hour.
    const keys = new Map<string, number>();
    for (let t = startMs; t < endMs; t += DAY_MS / 4) {
      const key = dayKey(local(t));
      if (!keys.has(key)) keys.set(key, t);
      if (keys.size > MAX_SLOTS) return null;
    }
    const last = dayKey(local(endMs - 1));
    if (!keys.has(last)) keys.set(last, endMs - 1);
    const order = [...keys.keys()];
    const at = new Map(order.map((k, i) => [k, i] as const));
    return {
      slots: [...keys.values()],
      slotOf: (iso) => at.get(dayKey(local(Date.parse(iso)))) ?? -1,
    };
  }
  const step = SLOT_MS[data.resolution];
  const first = Math.floor(startMs / step) * step;
  const count = Math.ceil((endMs - first) / step);
  if (count > MAX_SLOTS) return null;
  return {
    slots: Array.from({ length: count }, (_, i) => first + i * step),
    slotOf: (iso) => Math.round((Date.parse(iso) - first) / step),
  };
}

/**
 * Time labels on even times: whole hours a few apart for a day, local midnights a day or a week apart for a week or a
 * month, month starts a few apart for a year. A slot is a candidate when it is the first of its hour, day or month.
 */
function evenTimeTicks(
  slots: readonly number[],
  spanMs: number,
  local: (ms: number) => LocalTime,
  locale: string,
  timeZone: string,
): { index: number; label: string }[] {
  const times = slots.map(local);
  const fmt = (opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat(locale, { ...opts, timeZone });
    } catch {
      return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });
    }
  };
  const pick = (choices: readonly number[], amount: number) =>
    choices.find((k) => amount / k <= MAX_TIME_TICKS) ?? (choices[choices.length - 1] as number);
  const startsA = (
    i: number,
    same: (a: LocalTime, b: LocalTime) => boolean,
    onBoundary: (t: LocalTime) => boolean,
  ) => {
    const t = times[i] as LocalTime;
    return i === 0 ? onBoundary(t) : !same(times[i - 1] as LocalTime, t);
  };
  const out: { index: number; label: string }[] = [];
  if (spanMs <= 2 * DAY_MS + HOUR_MS) {
    const k = pick([1, 2, 3, 4, 6, 12], spanMs / HOUR_MS);
    times.forEach((t, i) => {
      const first = startsA(
        i,
        (a, b) => dayKey(a) === dayKey(b) && a.hour === b.hour,
        (x) => x.minute === 0,
      );
      if (first && t.hour % k === 0) out.push({ index: i, label: `${String(t.hour).padStart(2, '0')}:00` });
    });
    return out;
  }
  if (spanMs <= 62 * DAY_MS) {
    const k = pick([1, 2, 3, 7, 14], spanMs / DAY_MS);
    const label = fmt({ day: 'numeric', month: 'short' });
    times.forEach((t, i) => {
      const first = startsA(
        i,
        (a, b) => dayKey(a) === dayKey(b),
        (x) => x.hour === 0 && x.minute === 0,
      );
      const epochDay = Math.round(Date.UTC(t.year, t.month - 1, t.day) / DAY_MS);
      if (first && epochDay % k === 0)
        out.push({ index: i, label: label.format(new Date(slots[i] as number)) });
    });
    return out;
  }
  const k = pick([1, 2, 3, 6, 12], spanMs / (30 * DAY_MS));
  const month = fmt({ month: 'short' });
  const monthYear = fmt({ month: 'short', year: 'numeric' });
  times.forEach((t, i) => {
    const first = startsA(
      i,
      (a, b) => a.year === b.year && a.month === b.month,
      (x) => x.day === 1 && x.hour === 0 && x.minute === 0,
    );
    if (first && (t.month - 1) % k === 0) {
      const when = new Date(slots[i] as number);
      out.push({ index: i, label: t.month === 1 ? monthYear.format(when) : month.format(when) });
    }
  });
  return out;
}

/**
 * Builds one capability's history chart for web and phone: a value per time slot across the chosen range (so a gap
 * shows as a gap and a short stretch fills only its part), even time labels and every slot's own label, all in the
 * house's time zone.
 */
export function buildCapabilityChartModel(
  data: HouseCapabilityHistoryResponse,
  locale = 'en-GB',
  timeZone = 'UTC',
): CapabilityChartModel {
  const isTotal = data.statKind === 'total';
  const pointValue = (p: HouseCapabilityHistoryResponse['points'][number]) =>
    isTotal ? p.change : (p.mean ?? p.state);
  const local = localTimeReader(timeZone);
  const grid = historySlots(data, local);
  const slots = grid ? grid.slots : data.points.map((p) => Date.parse(p.start));
  const values: (number | null)[] = grid ? slots.map(() => null) : data.points.map(pointValue);
  if (grid) {
    for (const p of data.points) {
      const i = grid.slotOf(p.start);
      if (i >= 0 && i < values.length) values[i] = pointValue(p);
    }
  }
  const axis = niceHistoryAxis(values, { zeroBaseline: isTotal });
  const spanMs = Date.parse(data.rangeEnd) - Date.parse(data.rangeStart);

  const pointFmt = (() => {
    const opts: Intl.DateTimeFormatOptions =
      data.resolution === '1d'
        ? { day: 'numeric', month: 'short', year: 'numeric' }
        : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    try {
      return new Intl.DateTimeFormat(locale, { ...opts, timeZone });
    } catch {
      return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' });
    }
  })();
  const pointLabels = slots.map((ms) => (Number.isFinite(ms) ? pointFmt.format(new Date(ms)) : ''));
  const timeTicks = Number.isFinite(spanMs) ? evenTimeTicks(slots, spanMs, local, locale, timeZone) : [];
  let lastIndex = -1;
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i] !== null && values[i] !== undefined) {
      lastIndex = i;
      break;
    }
  }

  return {
    isTotal,
    values,
    min: axis.min,
    max: axis.max,
    ticks: axis.ticks,
    timeTicks,
    pointLabels,
    lastIndex,
  };
}

/** Pages one range's history card reads at most: a year of days or two months of hours take four. */
export const HOUSE_HISTORY_MAX_PAGES = 12;

/** One range's history pages joined into one answer, oldest point first; every page carries the range's summary. */
export function joinHistoryPages(
  pages: readonly HouseCapabilityHistoryResponse[],
): HouseCapabilityHistoryResponse | null {
  const first = pages[0];
  if (!first) return null;
  const seen = new Set<string>();
  const points = [];
  for (const page of pages) {
    for (const point of page.points) {
      if (seen.has(point.start)) continue;
      seen.add(point.start);
      points.push(point);
    }
  }
  return { ...first, points, nextCursor: pages[pages.length - 1]?.nextCursor ?? null };
}

/**
 * Reads a whole range of history, following `nextCursor` to the end, so the card shows the range up to now and not
 * only its oldest page. Stops after `maxPages`.
 */
export async function readWholeHistoryRange(
  readPage: (cursor: string | undefined) => Promise<HouseCapabilityHistoryResponse>,
  maxPages = HOUSE_HISTORY_MAX_PAGES,
): Promise<HouseCapabilityHistoryResponse> {
  const pages: HouseCapabilityHistoryResponse[] = [];
  let cursor: string | undefined;
  do {
    const page = await readPage(cursor);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < maxPages);
  const joined = joinHistoryPages(pages);
  if (!joined) throw new Error('house history read returned no page');
  return joined;
}

export interface EnergyChartModel {
  gridIn: (number | null)[];
  /** The sun's energy the home used itself: what the panels made less what went to the grid and the battery. */
  solarUsed: (number | null)[];
  solar: (number | null)[];
  gridOut: (number | null)[];
  batteryOut: (number | null)[];
  max: number;
  ticks: number[];
  timeTicks: { index: number; label: string }[];
  pointLabels: string[];
  empty: boolean;
}

/** Builds shared stacked-bar series, Y ticks, and local labels for the Technical Energy chart (web & phone). */
export function buildEnergyChartModel(data: HouseEnergyResponse, locale = 'en-GB'): EnergyChartModel {
  const gridIn = data.buckets.map((b) => b.gridInKwh);
  const solar = data.buckets.map((b) => b.solarKwh);
  const gridOut = data.buckets.map((b) => b.gridOutKwh);
  const batteryOut = data.buckets.map((b) => b.batteryOutKwh);
  // Solar that went back to the grid or into the battery was not used by the home then: only the rest is stacked.
  const solarUsed = data.buckets.map((b) =>
    b.solarKwh === null ? null : Math.max(0, b.solarKwh - (b.gridOutKwh ?? 0) - (b.batteryInKwh ?? 0)),
  );

  // The chart stacks the energy the home used, by where it came from: the grid, the sun and the battery.
  const stackTotals = data.buckets.map((b, i) => {
    const s = (b.gridInKwh ?? 0) + (solarUsed[i] ?? 0) + (b.batteryOutKwh ?? 0);
    return s > 0 ? s : null;
  });
  const empty = stackTotals.every((v) => v === null);
  const axis = niceHistoryAxis(stackTotals, { zeroBaseline: true });

  const formatBucketShort = (labelKey: string): string => {
    if (data.bucketResolution === 'hour') {
      const hr = labelKey.slice(11, 13);
      return `${hr}:00`;
    }
    if (data.bucketResolution === 'month') {
      const [y, mo] = labelKey.split('-').map(Number);
      if (y && mo) {
        try {
          return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(
            new Date(Date.UTC(y, mo - 1, 15)),
          );
        } catch {
          return labelKey;
        }
      }
      return labelKey;
    }
    const [y, mo, d] = labelKey.split('-').map(Number);
    if (y && mo && d) {
      try {
        if (data.period === 'week') {
          return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
            new Date(Date.UTC(y, mo - 1, d, 12)),
          );
        }
        return String(d);
      } catch {
        return labelKey.slice(8, 10);
      }
    }
    return labelKey;
  };

  const formatBucketFull = (labelKey: string): string => {
    if (data.bucketResolution === 'hour') {
      return `${labelKey.slice(11, 13)}:00`;
    }
    if (data.bucketResolution === 'month') {
      const [y, mo] = labelKey.split('-').map(Number);
      if (y && mo) {
        try {
          return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
            new Date(Date.UTC(y, mo - 1, 15)),
          );
        } catch {
          return labelKey;
        }
      }
      return labelKey;
    }
    const [y, mo, d] = labelKey.split('-').map(Number);
    if (y && mo && d) {
      try {
        return new Intl.DateTimeFormat(locale, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        }).format(new Date(Date.UTC(y, mo - 1, d, 12)));
      } catch {
        return labelKey;
      }
    }
    return labelKey;
  };

  const maxTicks = data.period === 'week' ? 7 : 6;
  const timeTicks = energyTickIndices(data, maxTicks).map((index) => ({
    index,
    label: formatBucketShort(data.buckets[index]?.labelKey ?? ''),
  }));
  const pointLabels = data.buckets.map((b) => formatBucketFull(b.labelKey));

  return {
    gridIn,
    solarUsed,
    solar,
    gridOut,
    batteryOut,
    max: axis.max,
    ticks: axis.ticks,
    timeTicks,
    pointLabels,
    empty,
  };
}

export * from './energy-picks';
