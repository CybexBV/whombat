import { describe, expect, it } from 'vitest';
import type { HouseHistoryPoint } from '../domain/house-history.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  advanceTotalCounter,
  computeHistorySummary,
  convertHistoryPointForDisplay,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HOUSE_HISTORY_MAX_BYTES,
  HOUSE_HISTORY_SHORT_BUCKET_MS,
  HouseHistoryAccumulator,
  haStatisticsReplyUnit,
  normalizeHaStatisticRows,
  type PendingHistoryBucket,
  parseHaStatisticIdMeta,
  parseHaStatTimestampMs,
  pendingBucketMean,
  rollUpBuckets,
  trimHistoryPointsToByteBudget,
} from './history-rollup.js';

const HOUR = HOUSE_HISTORY_HOURLY_BUCKET_MS;
const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 2, 10, 0, 0); // a whole hour

const power = (value: number, atMs: number) => ({
  houseId: 'hse_a',
  capabilityId: 'hcp_power',
  statKind: 'measurement' as const,
  unit: 'W',
  value,
  atMs,
});
const meter = (value: number, atMs: number) => ({
  houseId: 'hse_a',
  capabilityId: 'hcp_meter',
  statKind: 'total' as const,
  unit: 'kWh',
  value,
  atMs,
});

/** The hour as the server rolls it up from the stored 5-minute rows. */
function hourOf(batch: { short: PendingHistoryBucket[] }, capabilityId: string, startMs: number) {
  return rollUpBuckets(batch.short).find(
    (b) => b.capabilityId === capabilityId && b.bucketStartMs === startMs,
  );
}

describe('house history roll-up from a stream of states', () => {
  it('weights a busy sensor by time, not by how often it reports', () => {
    const acc = new HouseHistoryAccumulator();
    // Idle at 0 W for 50 minutes (one reading), then 2000 W for 10 minutes reported every second.
    acc.observe(power(0, T0));
    for (let s = 0; s < 600; s++) acc.observe(power(2000, T0 + 50 * MIN + s * 1000));
    acc.advance(T0 + HOUR);
    const hour = hourOf(acc.drain(), 'hcp_power', T0);
    expect(hour).toBeDefined();
    if (!hour) return;
    expect(hour.coveredMs).toBe(HOUR);
    expect(pendingBucketMean(hour)).toBeCloseTo(2000 / 6, 6);
    expect(hour.min).toBe(0);
    expect(hour.max).toBe(2000);
    expect(hour.samples).toBe(601);
  });

  it('stays bounded: a reading every second for an hour leaves 12 five-minute buckets, one hour rolled up', () => {
    const acc = new HouseHistoryAccumulator();
    for (let s = 0; s < 3600; s++) acc.observe(power(100 + (s % 7), T0 + s * 1000));
    expect(acc.pendingCount).toBe(12);
    const batch = acc.drain();
    expect(batch.short).toHaveLength(12);
    expect(rollUpBuckets(batch.short)).toHaveLength(1);
    expect(acc.pendingCount).toBe(0);
  });

  it('carries a steady value through the buckets it holds, and leaves a gap once it ends', () => {
    const acc = new HouseHistoryAccumulator();
    acc.observe(power(21, T0));
    acc.advance(T0 + 20 * MIN);
    acc.end('hcp_power', T0 + 20 * MIN);
    acc.advance(T0 + HOUR);
    const batch = acc.drain();
    expect(batch.short.map((b) => b.bucketStartMs)).toEqual(
      [0, 1, 2, 3].map((i) => T0 + i * HOUSE_HISTORY_SHORT_BUCKET_MS),
    );
    const hour = hourOf(batch, 'hcp_power', T0);
    expect(hour?.coveredMs).toBe(20 * MIN);
    expect(hour && pendingBucketMean(hour)).toBe(21);
  });

  it('never carries a value across a stall longer than an hour', () => {
    const acc = new HouseHistoryAccumulator();
    acc.observe(power(5, T0));
    acc.advance(T0 + 5 * HOUR);
    const covered = acc.drain().short.reduce((n, b) => n + b.coveredMs, 0);
    expect(covered).toBe(HOUR);
  });

  it('adds a meter’s increase per bucket, ignores jitter and counts a reset', () => {
    const acc = new HouseHistoryAccumulator();
    acc.observe(meter(100, T0));
    acc.observe(meter(101.5, T0 + 10 * MIN));
    acc.observe(meter(101.4, T0 + 20 * MIN)); // jitter: held at 101.5
    acc.observe(meter(102, T0 + 30 * MIN));
    acc.observe(meter(0.25, T0 + 40 * MIN)); // the meter was replaced
    const hour = hourOf(acc.drain(), 'hcp_meter', T0);
    expect(hour?.change).toBeCloseTo(1.5 + 0.5 + 0.25, 9);
    expect(hour?.state).toBe(0.25);
    expect(hour?.sum).toBeCloseTo(2.25, 9);
  });

  it('stores a counter’s high mark, so a downward blip is never where it counts on from', () => {
    const acc = new HouseHistoryAccumulator();
    acc.observe(meter(100, T0));
    acc.observe(meter(99.5, T0 + 10 * MIN)); // a blip, not a reset
    const stored = hourOf(acc.drain(), 'hcp_meter', T0);
    expect(stored?.state).toBe(100);
    // After a restart the counter carries on from what was stored: 100.2 adds 0.2, not 0.7.
    const restarted = new HouseHistoryAccumulator();
    restarted.hydrateTotal('hcp_meter', stored?.state ?? 0, stored?.sum ?? 0);
    restarted.observe(meter(100.2, T0 + 30 * MIN));
    expect(hourOf(restarted.drain(), 'hcp_meter', T0)?.change).toBeCloseTo(0.2, 9);
  });

  it('continues a meter from its stored baseline after a restart', () => {
    const acc = new HouseHistoryAccumulator();
    acc.hydrateTotal('hcp_meter', 102, 2);
    acc.observe(meter(103, T0));
    const hour = hourOf(acc.drain(), 'hcp_meter', T0);
    expect(hour?.change).toBe(1);
    expect(hour?.sum).toBe(3);
    // A live reading that came first wins over a later hydration.
    acc.hydrateTotal('hcp_meter', 1, 1);
    expect(acc.lastValue('hcp_meter')).toBe(103);
  });

  it('keeps the newer state when a failed batch is merged back behind newer readings', () => {
    const acc = new HouseHistoryAccumulator();
    acc.observe(power(10, T0));
    const failed = acc.drain();
    acc.observe(power(30, T0 + MIN));
    acc.requeue(failed);
    const hour = hourOf(acc.drain(), 'hcp_power', T0);
    expect(hour?.state).toBe(30);
    expect(hour?.samples).toBe(2);
  });

  it('drops the oldest buckets when a failing database leaves too many', () => {
    const acc = new HouseHistoryAccumulator();
    for (let i = 0; i < 30; i++) acc.observe(power(i, T0 + i * HOUSE_HISTORY_SHORT_BUCKET_MS));
    const batch = acc.drain();
    acc.requeue(batch, 10);
    const kept = acc.drain();
    expect(kept.short).toHaveLength(10);
    expect(Math.min(...kept.short.map((b) => b.bucketStartMs))).toBe(T0 + 20 * HOUSE_HISTORY_SHORT_BUCKET_MS);
  });

  it('counts a counter as a reset only on a deep drop', () => {
    expect(advanceTotalCounter(undefined, 5)).toEqual({ next: { lastState: 5, runningSum: 0 }, delta: 0 });
    expect(advanceTotalCounter({ lastState: 10, runningSum: 4 }, 9.5).delta).toBe(0);
    expect(advanceTotalCounter({ lastState: 10, runningSum: 4 }, 2).delta).toBe(2);
  });
});

describe('Home Assistant statistics', () => {
  it('reads list_statistic_ids old and new', () => {
    const old = parseHaStatisticIdMeta({
      statistic_id: 'sensor.p1_import',
      statistics_unit_of_measurement: 'kWh',
      display_unit_of_measurement: 'Wh',
      has_mean: false,
      has_sum: true,
      unit_class: 'energy',
    });
    expect(old).toMatchObject({ statisticsUnit: 'kWh', displayUnit: 'Wh', hasSum: true, hasMean: false });
    const fresh = parseHaStatisticIdMeta({
      statistic_id: 'sensor.temp',
      mean_type: 1,
      unit_class: 'temperature',
    });
    expect(fresh?.hasMean).toBe(true);
    expect(parseHaStatisticIdMeta({ statistic_id: '  ' })).toBeNull();
  });

  it('asks for Whombat’s unit when the class allows it, else takes the unit Home Assistant answers in', () => {
    const base = { statisticId: 'x', hasMean: true, hasSum: false, name: null };
    expect(
      haStatisticsReplyUnit({ ...base, unitClass: 'energy', statisticsUnit: 'Wh', displayUnit: 'MWh' }),
    ).toEqual({ unit: 'kWh', units: { energy: 'kWh' } });
    // A class Whombat doesn't ask for: Home Assistant converts into the entity's current unit.
    expect(
      haStatisticsReplyUnit({ ...base, unitClass: 'current', statisticsUnit: 'A', displayUnit: 'mA' }),
    ).toEqual({
      unit: 'mA',
      units: null,
    });
    // Without a class it answers in the stored unit.
    expect(
      haStatisticsReplyUnit({ ...base, unitClass: null, statisticsUnit: 'lx', displayUnit: 'klx' }),
    ).toEqual({
      unit: 'lx',
      units: null,
    });
  });

  it('reads timestamps in seconds, milliseconds and ISO', () => {
    expect(parseHaStatTimestampMs(1_790_000_000)).toBe(1_790_000_000_000);
    expect(parseHaStatTimestampMs(1_790_000_000_000)).toBe(1_790_000_000_000);
    expect(parseHaStatTimestampMs('2026-11-02T10:00:00+00:00')).toBe(T0);
    expect(parseHaStatTimestampMs('later')).toBeNull();
  });

  it('converts a page of totals and carries the sum across pages', () => {
    const page1 = normalizeHaStatisticRows(
      [
        { start: T0, sum: 1000, state: 51_000, change: 1000 },
        { start: T0 + HOUR, sum: 2500, state: 52_500, change: 1500 },
      ],
      { statKind: 'total', haUnit: 'Wh', targetUnit: 'kWh', prevHaSum: null, prevHaState: null },
    );
    expect(page1?.rows.map((r) => r.change)).toEqual([1, 1.5]);
    expect(page1?.rows[1]?.sum).toBe(2.5);
    expect(page1?.lastHaSum).toBe(2.5);
    // An older Home Assistant without `change`: the first row of the next page still counts from the last sum.
    const page2 = normalizeHaStatisticRows([{ start: T0 + 2 * HOUR, sum: 4000, state: 54_000 }], {
      statKind: 'total',
      haUnit: 'Wh',
      targetUnit: 'kWh',
      prevHaSum: page1?.lastHaSum ?? null,
      prevHaState: page1?.lastHaState ?? null,
    });
    expect(page2?.rows[0]?.change).toBeCloseTo(1.5, 9);
  });

  it('converts readings and refuses a unit that can’t be converted', () => {
    const page = normalizeHaStatisticRows([{ start: T0, mean: 68, min: 50, max: 86 }], {
      statKind: 'measurement',
      haUnit: '°F',
      targetUnit: '°C',
      prevHaSum: null,
      prevHaState: null,
    });
    expect(page?.rows[0]?.mean).toBeCloseTo(20, 6);
    expect(page?.rows[0]?.min).toBeCloseTo(10, 6);
    expect(page?.rows[0]?.max).toBeCloseTo(30, 6);
    expect(
      normalizeHaStatisticRows([{ start: T0, mean: 1 }], {
        statKind: 'measurement',
        haUnit: 'W',
        targetUnit: '°C',
        prevHaSum: null,
        prevHaState: null,
      }),
    ).toBeNull();
  });
});

describe('history replies', () => {
  const point = (i: number, mean: number): HouseHistoryPoint => ({
    start: new Date(T0 + i * HOUR).toISOString(),
    end: new Date(T0 + (i + 1) * HOUR).toISOString(),
    mean,
    min: mean,
    max: mean,
    sum: null,
    state: mean,
    change: null,
    samples: i === 0 ? 1000 : 1,
    origin: 'whombat',
  });

  it('summarises by time, whatever the number of readings', () => {
    const summary = computeHistorySummary([point(0, 10), point(1, 20)], 'measurement');
    expect(summary.mean).toBe(15);
    expect(summary.min).toBe(10);
    expect(summary.max).toBe(20);
    expect(summary.latestState).toBe(20);
  });

  it('shows a stored Celsius point in Fahrenheit', () => {
    const shown = convertHistoryPointForDisplay(point(0, 20), '°C', 'F');
    expect(shown.mean).toBe(68);
  });

  it('keeps a reply under its byte budget and names where the next page starts', () => {
    const many = Array.from({ length: 2000 }, (_, i) => point(i, 1000 + i / 3));
    const base = {
      houseId: 'hse_a',
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      name: 'Heat pump',
      statKind: 'measurement' as const,
      unit: 'W',
      resolution: '1h' as const,
      rangeStart: many[0]?.start ?? '',
      rangeEnd: many.at(-1)?.end ?? '',
      summary: computeHistorySummary(many, 'measurement'),
    };
    const page = trimHistoryPointsToByteBudget(base, many, false);
    expect(page.points.length).toBeLessThan(many.length);
    expect(page.nextCursor).toBe(page.points.at(-1)?.start);
    const bytes = utf8ByteLength(
      JSON.stringify({ ...base, points: page.points, nextCursor: page.nextCursor }),
    );
    expect(bytes).toBeLessThanOrEqual(HOUSE_HISTORY_MAX_BYTES);
  });
});
