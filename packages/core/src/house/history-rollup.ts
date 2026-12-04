/**
 * Pure stream roll-up, Home Assistant long-term statistics normalization, display conversion, summaries and
 * byte-budget paging for Whombat House history.
 *
 * Pure ES2023 (no I/O, no Node-only APIs).
 */
import type { HouseTempUnit } from '../domain/house.js';
import type {
  HouseCapabilityHistoryResponse,
  HouseHistoryPoint,
  HouseHistoryStatKind,
  HouseHistorySummary,
} from '../domain/house-history.js';
import { utf8ByteLength } from '../text/utf8.js';
import { convertUnitDelta, convertUnitValue, displayUnitForHistory } from './history-units.js';

/** Short-term bucket width: 5 minutes. */
export const HOUSE_HISTORY_SHORT_BUCKET_MS = 5 * 60 * 1000;
/** Long-term bucket width: 1 hour. */
export const HOUSE_HISTORY_HOURLY_BUCKET_MS = 60 * 60 * 1000;
/** Short-term retention: 10 days. Hourly history is kept for good. */
export const HOUSE_HISTORY_SHORT_RETENTION_MS = 10 * 24 * 60 * 60 * 1000;
/** Safe payload ceiling for history and energy reads (safely under the 64 KiB session limit). */
export const HOUSE_HISTORY_MAX_BYTES = 48 * 1024;
/** Maximum dirty buckets retained in memory if Postgres is unreachable. */
export const HOUSE_HISTORY_MAX_PENDING_BUCKETS = 10_000;
/** A downward drop of at least 10% on a non-negative total counter counts as a meter reset; smaller dips are noise. */
const RESET_DROP_RATIO = 0.9;

/** Longest stretch a held value is carried forward without a fresh reading (a stalled process proves nothing). */
export const HOUSE_HISTORY_MAX_HOLD_MS = 60 * 60 * 1000;

export function bucketStartMs(atMs: number, bucketWidthMs: number): number {
  return Math.floor(atMs / bucketWidthMs) * bucketWidthMs;
}

export interface PendingHistoryBucket {
  houseId: string;
  capabilityId: string;
  bucketStartMs: number;
  statKind: HouseHistoryStatKind;
  unit: string;
  /** Sum of the readings seen in the bucket (the mean's fallback when no time is covered yet). */
  valueSum: number;
  /** Held value times the milliseconds it was held (measurements): the time-weighted mean's numerator. */
  weightedSum: number;
  /** Milliseconds of the bucket covered by a known value (measurements). */
  coveredMs: number;
  min: number | null;
  max: number | null;
  /** Latest cumulative sum for totals (null for measurements). */
  sum: number | null;
  /** Last observed state in this bucket. */
  state: number;
  /** When `state` was seen, so merging an older retried batch never replaces a newer state. */
  stateAtMs: number;
  /** Non-negative delta accumulated since last flush (totals only). */
  change: number;
  samples: number;
}

/** The bucket's mean: time-weighted over the covered time, else the plain mean of its readings. */
export function pendingBucketMean(b: PendingHistoryBucket): number | null {
  if (b.statKind !== 'measurement') return null;
  if (b.coveredMs > 0) return b.weightedSum / b.coveredMs;
  return b.samples > 0 ? b.valueSum / b.samples : null;
}

export interface TotalTrackerState {
  lastState: number;
  runningSum: number;
}

export interface HistorySampleInput {
  houseId: string;
  capabilityId: string;
  statKind: HouseHistoryStatKind;
  unit: string;
  /** Value already converted to `unit` (canonical storage unit). */
  value: number;
  atMs: number;
}

export interface DrainedHistoryBatch {
  short: PendingHistoryBucket[];
}

function mergeBucket(target: Map<string, PendingHistoryBucket>, incoming: PendingHistoryBucket): void {
  const key = `${incoming.capabilityId}:${incoming.bucketStartMs}`;
  const prev = target.get(key);
  if (!prev) {
    target.set(key, { ...incoming });
    return;
  }
  const incomingIsNewer = incoming.stateAtMs >= prev.stateAtMs;
  if (prev.statKind !== incoming.statKind || prev.unit !== incoming.unit) {
    // The capability changed unit or kind: keep the newer bucket whole rather than mixing units.
    if (incomingIsNewer) target.set(key, { ...incoming });
    return;
  }
  prev.samples += incoming.samples;
  prev.valueSum += incoming.valueSum;
  prev.weightedSum += incoming.weightedSum;
  prev.coveredMs += incoming.coveredMs;
  prev.change += incoming.change;
  prev.min =
    prev.min === null ? incoming.min : incoming.min === null ? prev.min : Math.min(prev.min, incoming.min);
  prev.max =
    prev.max === null ? incoming.max : incoming.max === null ? prev.max : Math.max(prev.max, incoming.max);
  if (incomingIsNewer) {
    prev.state = incoming.state;
    prev.stateAtMs = incoming.stateAtMs;
    if (incoming.sum !== null) prev.sum = incoming.sum;
  } else if (prev.sum === null) {
    prev.sum = incoming.sum;
  }
}

/**
 * Computes the non-negative delta for a monotonic/resetting total counter (energy, water, gas).
 * Tiny downward dips (< 10%) are suppressed as sensor noise while keeping the previous high-water mark;
 * deeper drops to a non-negative value count as a meter reset (`inc = value`).
 */
export function advanceTotalCounter(
  prev: TotalTrackerState | undefined,
  value: number,
): { next: TotalTrackerState; delta: number } {
  if (!prev) {
    return {
      next: { lastState: value, runningSum: 0 },
      delta: 0,
    };
  }
  if (value >= prev.lastState) {
    const delta = value - prev.lastState;
    return {
      next: { lastState: value, runningSum: prev.runningSum + delta },
      delta,
    };
  }
  if (value >= 0 && prev.lastState > 0 && value < prev.lastState * RESET_DROP_RATIO) {
    // Counter reset (for example a daily yield resetting at midnight or a rebooted meter).
    const delta = value;
    return {
      next: { lastState: value, runningSum: prev.runningSum + delta },
      delta,
    };
  }
  // Small downward jitter or negative glitch: ignore delta and hold the high-water mark.
  return {
    next: prev,
    delta: 0,
  };
}

/**
 * Rolls stored 5-minute buckets up into buckets of `widthMs` (an hour), the way the server's SQL does it when an hour is
 * over: the mean weighted by covered time, the widest min and max, the added change, samples and covered time, and the
 * newest state and sum.
 */
export function rollUpBuckets(
  buckets: readonly PendingHistoryBucket[],
  widthMs: number = HOUSE_HISTORY_HOURLY_BUCKET_MS,
): PendingHistoryBucket[] {
  const out = new Map<string, PendingHistoryBucket>();
  const sorted = [...buckets].sort((a, b) => a.bucketStartMs - b.bucketStartMs);
  for (const b of sorted) mergeBucket(out, { ...b, bucketStartMs: bucketStartMs(b.bucketStartMs, widthMs) });
  return [...out.values()];
}

interface HeldMeasurement {
  houseId: string;
  unit: string;
  value: number;
  sinceMs: number;
}

/**
 * Bounded in-memory roll-up of live readings into 5-minute buckets, drained in batches for writing. The hourly rows are
 * made from the stored 5-minute rows once an hour is over (`rollUpBuckets` says how), so they survive a crash.
 *
 * Measurements are time-weighted, the way Home Assistant's statistics are: a reading counts for as long as it holds,
 * so a power sensor that reports every second while busy and never while idle still gets an honest mean, and a value
 * that doesn't change keeps covering the buckets it holds through (`advance`). Totals track a running counter whose
 * per-bucket `change` survives meter resets. Each reading touches a few map entries and never the database.
 */
export class HouseHistoryAccumulator {
  readonly #short = new Map<string, PendingHistoryBucket>();
  readonly #totals = new Map<string, TotalTrackerState>();
  readonly #held = new Map<string, HeldMeasurement>();

  /** Hydrates a `total` capability's baseline from Postgres after startup (ignored if live state already arrived). */
  hydrateTotal(capabilityId: string, lastState: number, runningSum: number): void {
    if (this.#totals.has(capabilityId)) return;
    if (!Number.isFinite(lastState) || !Number.isFinite(runningSum)) return;
    this.#totals.set(capabilityId, { lastState, runningSum });
  }

  /** True when a capability already has an in-memory total tracker. */
  hasTotal(capabilityId: string): boolean {
    return this.#totals.has(capabilityId);
  }

  /** The last value known for a capability (held measurement or counter state), when it has one. */
  lastValue(capabilityId: string): number | undefined {
    return this.#held.get(capabilityId)?.value ?? this.#totals.get(capabilityId)?.lastState;
  }

  /** Forgets everything about a capability (its device or house went away). */
  forgetCapability(capabilityId: string): void {
    this.#totals.delete(capabilityId);
    this.#held.delete(capabilityId);
  }

  /** Number of dirty 5-minute buckets awaiting flush. */
  get pendingCount(): number {
    return this.#short.size;
  }

  /** Records one live canonical reading into its 5-minute bucket. */
  observe(sample: HistorySampleInput): void {
    if (!Number.isFinite(sample.value) || !Number.isFinite(sample.atMs)) return;

    let delta = 0;
    let runningSum: number | null = null;
    // A counter's stored state is the reading it counts on from, so a downward blip is never a restart's baseline.
    let state = sample.value;
    if (sample.statKind === 'total') {
      this.#held.delete(sample.capabilityId);
      const advanced = advanceTotalCounter(this.#totals.get(sample.capabilityId), sample.value);
      this.#totals.set(sample.capabilityId, advanced.next);
      delta = advanced.delta;
      runningSum = advanced.next.runningSum;
      state = advanced.next.lastState;
    } else {
      this.#totals.delete(sample.capabilityId);
      const held = this.#held.get(sample.capabilityId);
      if (held && held.unit === sample.unit) this.#integrate(sample.capabilityId, held, sample.atMs);
      this.#held.set(sample.capabilityId, {
        houseId: sample.houseId,
        unit: sample.unit,
        value: sample.value,
        sinceMs: held && held.unit === sample.unit ? Math.max(held.sinceMs, sample.atMs) : sample.atMs,
      });
    }

    const isMeasurement = sample.statKind === 'measurement';
    const base: Omit<PendingHistoryBucket, 'bucketStartMs'> = {
      houseId: sample.houseId,
      capabilityId: sample.capabilityId,
      statKind: sample.statKind,
      unit: sample.unit,
      valueSum: isMeasurement ? sample.value : 0,
      weightedSum: 0,
      coveredMs: 0,
      min: isMeasurement ? sample.value : null,
      max: isMeasurement ? sample.value : null,
      sum: runningSum,
      state,
      stateAtMs: sample.atMs,
      change: delta,
      samples: 1,
    };
    mergeBucket(this.#short, {
      ...base,
      bucketStartMs: bucketStartMs(sample.atMs, HOUSE_HISTORY_SHORT_BUCKET_MS),
    });
  }

  /** Carries every held measurement forward to `untilMs`, so steady values cover the buckets they hold through. */
  advance(untilMs: number): void {
    for (const [capabilityId, held] of this.#held) this.#integrate(capabilityId, held, untilMs);
  }

  /** Stops holding a measurement at `atMs` (its reading went unavailable or stale): the gap stays uncovered. */
  end(capabilityId: string, atMs: number): void {
    const held = this.#held.get(capabilityId);
    if (!held) return;
    this.#integrate(capabilityId, held, atMs);
    this.#held.delete(capabilityId);
  }

  /** Adds the held value's time between `held.sinceMs` and `untilMs` to each 5-minute bucket it spans. */
  #integrate(capabilityId: string, held: HeldMeasurement, untilMs: number): void {
    if (!Number.isFinite(untilMs) || untilMs <= held.sinceMs) return;
    // A value isn't carried across a stall longer than an hour: nothing proves it held.
    const end = Math.min(untilMs, held.sinceMs + HOUSE_HISTORY_MAX_HOLD_MS);
    let t = held.sinceMs;
    while (t < end) {
      const shortStart = bucketStartMs(t, HOUSE_HISTORY_SHORT_BUCKET_MS);
      const segEnd = Math.min(end, shortStart + HOUSE_HISTORY_SHORT_BUCKET_MS);
      const dur = segEnd - t;
      const part: Omit<PendingHistoryBucket, 'bucketStartMs'> = {
        houseId: held.houseId,
        capabilityId,
        statKind: 'measurement',
        unit: held.unit,
        valueSum: 0,
        weightedSum: held.value * dur,
        coveredMs: dur,
        min: held.value,
        max: held.value,
        sum: null,
        state: held.value,
        stateAtMs: segEnd,
        change: 0,
        samples: 0,
      };
      mergeBucket(this.#short, { ...part, bucketStartMs: shortStart });
      t = segEnd;
    }
    held.sinceMs = untilMs;
  }

  /** Atomically extracts all dirty buckets for persistence and resets the pending map. */
  drain(): DrainedHistoryBatch {
    const short = [...this.#short.values()];
    this.#short.clear();
    return { short };
  }

  /** Re-queues a failed flush batch, evicting oldest buckets if the memory cap is exceeded. */
  requeue(batch: DrainedHistoryBatch, maxBuckets = HOUSE_HISTORY_MAX_PENDING_BUCKETS): void {
    for (const b of batch.short) mergeBucket(this.#short, b);
    this.#trimMap(this.#short, maxBuckets);
  }

  #trimMap(map: Map<string, PendingHistoryBucket>, max: number): void {
    if (map.size <= max) return;
    const sorted = [...map.entries()].sort((a, b) => a[1].bucketStartMs - b[1].bucketStartMs);
    const drop = sorted.length - max;
    for (let i = 0; i < drop; i++) {
      const entry = sorted[i];
      if (entry) map.delete(entry[0]);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant Long-Term Statistics Normalization
// ---------------------------------------------------------------------------------------------------------------

export interface RawHaStatisticIdMeta {
  statistic_id?: unknown;
  display_unit_of_measurement?: unknown;
  statistics_unit_of_measurement?: unknown;
  unit_of_measurement?: unknown;
  has_mean?: unknown;
  has_sum?: unknown;
  mean_type?: unknown;
  unit_class?: unknown;
  name?: unknown;
  source?: unknown;
}

export interface ParsedHaStatisticIdMeta {
  statisticId: string;
  /** The unit Home Assistant stores the statistic in. */
  statisticsUnit: string | null;
  /** The entity's current unit, which Home Assistant converts replies into when the statistic has a unit class. */
  displayUnit: string | null;
  hasMean: boolean;
  hasSum: boolean;
  unitClass: string | null;
  name: string | null;
}

function trimmedOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function parseHaStatisticIdMeta(raw: RawHaStatisticIdMeta): ParsedHaStatisticIdMeta | null {
  const statisticId = trimmedOrNull(raw.statistic_id);
  if (!statisticId) return null;
  const statisticsUnit =
    trimmedOrNull(raw.statistics_unit_of_measurement) ?? trimmedOrNull(raw.unit_of_measurement);
  const displayUnit = trimmedOrNull(raw.display_unit_of_measurement);
  // Home Assistant 2025.x replaced `has_mean` with `mean_type` (0 none, 1 arithmetic, 2 circular).
  const meanType = typeof raw.mean_type === 'number' ? raw.mean_type : null;
  const hasMean = meanType !== null ? meanType !== 0 : raw.has_mean === true;
  return {
    statisticId,
    statisticsUnit,
    displayUnit,
    hasMean,
    hasSum: raw.has_sum === true,
    unitClass: trimmedOrNull(raw.unit_class),
    name: trimmedOrNull(raw.name),
  };
}

/**
 * Units Whombat asks Home Assistant to answer in, by unit class (classes its `statistics_during_period` has accepted
 * for years). Asking makes the reply's unit certain; for another class Home Assistant answers in the entity's current
 * unit, and without a class in the stored one.
 */
export const HA_STATISTICS_REQUEST_UNITS: Readonly<Record<string, string>> = {
  energy: 'kWh',
  power: 'W',
  temperature: '°C',
  volume: 'm³',
  pressure: 'hPa',
  speed: 'km/h',
};

/** The unit a `statistics_during_period` reply comes in, and the `units` to ask for (null: ask nothing). */
export function haStatisticsReplyUnit(meta: ParsedHaStatisticIdMeta): {
  unit: string | null;
  units: Record<string, string> | null;
} {
  const requested = meta.unitClass ? HA_STATISTICS_REQUEST_UNITS[meta.unitClass] : undefined;
  if (meta.unitClass && requested) return { unit: requested, units: { [meta.unitClass]: requested } };
  if (meta.unitClass) return { unit: meta.displayUnit ?? meta.statisticsUnit, units: null };
  return { unit: meta.statisticsUnit ?? meta.displayUnit, units: null };
}

export interface RawHaStatisticRow {
  start?: unknown;
  end?: unknown;
  mean?: unknown;
  min?: unknown;
  max?: unknown;
  sum?: unknown;
  state?: unknown;
  change?: unknown;
}

export interface NormalizedHaHourRow {
  bucketStartMs: number;
  statKind: HouseHistoryStatKind;
  unit: string;
  mean: number | null;
  min: number | null;
  max: number | null;
  sum: number | null;
  state: number | null;
  change: number | null;
}

/** Parses a Home Assistant statistic timestamp (epoch ms, epoch seconds, or ISO-8601 string) to epoch ms. */
export function parseHaStatTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Epoch seconds (< 1e11, before year 5138 in seconds / year 1973 in ms) vs epoch milliseconds.
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Normalizes and unit-converts a chronological page of Home Assistant `recorder/statistics_during_period`
 * hourly rows into canonical Whombat hourly rows, preserving `lastHaSum` / `lastHaState` across page breaks.
 */
export function normalizeHaStatisticRows(
  rawRows: readonly RawHaStatisticRow[],
  opts: {
    statKind: HouseHistoryStatKind;
    haUnit: string;
    targetUnit: string;
    prevHaSum: number | null;
    prevHaState: number | null;
  },
): { rows: NormalizedHaHourRow[]; lastHaSum: number | null; lastHaState: number | null } | null {
  // Verify units are compatible before processing the page.
  if (convertUnitValue(0, opts.haUnit, opts.targetUnit) === null) return null;

  const parsed: { startMs: number; raw: RawHaStatisticRow }[] = [];
  for (const raw of rawRows) {
    const startMs = parseHaStatTimestampMs(raw.start);
    if (startMs === null) continue;
    parsed.push({ startMs: bucketStartMs(startMs, HOUSE_HISTORY_HOURLY_BUCKET_MS), raw });
  }
  parsed.sort((a, b) => a.startMs - b.startMs);

  let prevSum = opts.prevHaSum;
  let prevState = opts.prevHaState;
  const byBucket = new Map<number, NormalizedHaHourRow>();

  for (const { startMs, raw } of parsed) {
    const convVal = (v: unknown): number | null => {
      const n = finiteOrNull(v);
      return n === null ? null : convertUnitValue(n, opts.haUnit, opts.targetUnit);
    };
    const convDelta = (v: unknown): number | null => {
      const n = finiteOrNull(v);
      return n === null ? null : convertUnitDelta(n, opts.haUnit, opts.targetUnit);
    };

    if (opts.statKind === 'measurement') {
      const mean = convVal(raw.mean);
      const min = convVal(raw.min);
      const max = convVal(raw.max);
      const state = convVal(raw.state) ?? mean;
      if (mean === null && min === null && max === null && state === null) continue;
      const effectiveMean = mean ?? state;
      const effectiveMin = min ?? effectiveMean;
      const effectiveMax = max ?? effectiveMean;
      byBucket.set(startMs, {
        bucketStartMs: startMs,
        statKind: 'measurement',
        unit: opts.targetUnit,
        mean: effectiveMean,
        min: effectiveMin,
        max: effectiveMax,
        sum: null,
        state,
        change: null,
      });
    } else {
      const sum = convDelta(raw.sum);
      const state = convVal(raw.state);
      const explicitChange = convDelta(raw.change);

      if (sum === null && state === null && explicitChange === null) continue;

      let change: number;
      if (explicitChange !== null) {
        change = Math.max(0, explicitChange);
      } else if (sum !== null && prevSum !== null) {
        change = Math.max(0, sum - prevSum);
      } else if (state !== null && prevState !== null) {
        const adv = advanceTotalCounter({ lastState: prevState, runningSum: 0 }, state);
        change = adv.delta;
      } else {
        change = 0;
      }

      if (sum !== null) prevSum = sum;
      if (state !== null) prevState = state;

      byBucket.set(startMs, {
        bucketStartMs: startMs,
        statKind: 'total',
        unit: opts.targetUnit,
        mean: null,
        min: null,
        max: null,
        sum,
        state,
        change,
      });
    }
  }

  const rows = [...byBucket.values()].sort((a, b) => a.bucketStartMs - b.bucketStartMs);
  return { rows, lastHaSum: prevSum, lastHaState: prevState };
}

// ---------------------------------------------------------------------------------------------------------------
// Display Conversion, Daily Roll-Up, Summary & Byte-Budget Paging
// ---------------------------------------------------------------------------------------------------------------

export function roundStat(value: number | null, digits = 3): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Converts a stored history point to the display unit (e.g. `°C` → `°F` when the house uses Fahrenheit). */
export function convertHistoryPointForDisplay(
  point: HouseHistoryPoint,
  storedUnit: string | null,
  houseTempUnit: HouseTempUnit,
): HouseHistoryPoint {
  const targetUnit = displayUnitForHistory(storedUnit, houseTempUnit);
  if (!storedUnit || !targetUnit || storedUnit === targetUnit) {
    return {
      ...point,
      mean: roundStat(point.mean),
      min: roundStat(point.min),
      max: roundStat(point.max),
      sum: roundStat(point.sum),
      state: roundStat(point.state),
      change: roundStat(point.change),
    };
  }
  const convVal = (v: number | null) =>
    v === null ? null : roundStat(convertUnitValue(v, storedUnit, targetUnit));
  const convDelta = (v: number | null) =>
    v === null ? null : roundStat(convertUnitDelta(v, storedUnit, targetUnit));
  return {
    ...point,
    mean: convVal(point.mean),
    min: convVal(point.min),
    max: convVal(point.max),
    sum: convDelta(point.sum),
    state: convVal(point.state),
    change: convDelta(point.change),
  };
}

/** Formats a UTC timestamp into `YYYY-MM-DD` in `timeZone` (falls back to UTC for invalid zones). */
export function localDateKeyInZone(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fall through to UTC.
  }
  return date.toISOString().slice(0, 10);
}

function pointSpanMs(p: HouseHistoryPoint): number {
  const span = Date.parse(p.end) - Date.parse(p.start);
  return Number.isFinite(span) && span > 0 ? span : 1;
}

/** Computes summary figures over a list of points (measurements time-weighted by each point's span). */
export function computeHistorySummary(
  points: readonly HouseHistoryPoint[],
  statKind: HouseHistoryStatKind,
): HouseHistorySummary {
  if (points.length === 0) {
    return {
      mean: null,
      min: null,
      max: null,
      totalChange: null,
      latestState: null,
      pointCount: 0,
    };
  }
  let weightedSum = 0;
  let weightTotal = 0;
  let min: number | null = null;
  let max: number | null = null;
  let totalChange = 0;
  let hasChange = false;
  let latestState: number | null = null;

  for (const p of points) {
    if (p.state !== null) latestState = p.state;
    if (statKind === 'measurement') {
      const w = pointSpanMs(p);
      if (p.mean !== null) {
        weightedSum += p.mean * w;
        weightTotal += w;
      }
      if (p.min !== null) min = min === null ? p.min : Math.min(min, p.min);
      if (p.max !== null) max = max === null ? p.max : Math.max(max, p.max);
    } else if (p.change !== null) {
      totalChange += p.change;
      hasChange = true;
    }
  }

  return {
    mean: statKind === 'measurement' && weightTotal > 0 ? roundStat(weightedSum / weightTotal) : null,
    min: statKind === 'measurement' ? roundStat(min) : null,
    max: statKind === 'measurement' ? roundStat(max) : null,
    totalChange: statKind === 'total' && hasChange ? roundStat(totalChange) : null,
    latestState: roundStat(latestState),
    pointCount: points.length,
  };
}

/** Trims a page of points so the serialized `HouseCapabilityHistoryResponse` stays strictly under `maxBytes`. */
export function trimHistoryPointsToByteBudget(
  base: Omit<HouseCapabilityHistoryResponse, 'points' | 'nextCursor'>,
  candidates: readonly HouseHistoryPoint[],
  hasMoreAfterCandidates: boolean,
  maxBytes = HOUSE_HISTORY_MAX_BYTES,
): { points: HouseHistoryPoint[]; nextCursor: string | null } {
  const out: HouseHistoryPoint[] = [];
  let truncated = false;

  // Incremental JSON byte accounting keeps worst-case trimming O(N) instead of O(N^2).
  const envelopeBytes = utf8ByteLength(
    JSON.stringify({ ...base, points: [], nextCursor: '9999-12-31T23:59:59.999Z' }),
  );
  let used = envelopeBytes;

  for (const pt of candidates) {
    const ptBytes = utf8ByteLength(JSON.stringify(pt)) + (out.length > 0 ? 1 : 0);
    if (out.length > 0 && used + ptBytes > maxBytes) {
      truncated = true;
      break;
    }
    out.push(pt);
    used += ptBytes;
  }

  const hasMore = truncated || hasMoreAfterCandidates;
  const last = out.at(-1);
  return {
    points: out,
    nextCursor: hasMore && last ? last.start : null,
  };
}
