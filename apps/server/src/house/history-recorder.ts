/**
 * The house's history recorder: live readings with a number and a unit, from every engine (the Home Assistant bridge,
 * Victron, the native house service, and any later engine through `HouseService.notifyEngineStateChanged`), rolled up
 * in memory into 5-minute and hourly buckets (`HouseHistoryAccumulator`) and written in bounded batches.
 *
 * - A reading costs no database query: the capabilities of a source are cached, and total counters are hydrated from
 *   the stored history once, so a restart doesn't lose a meter's delta.
 * - Once a minute a heartbeat reads every recorded capability again, so a value that never changes still covers its
 *   buckets, a missed change is caught, and a reading that went unavailable or stale stops counting (a gap, not a
 *   carried value). Steady values are written once per 5-minute bucket; a busy sensor once per flush.
 * - Flushes run every minute, when the buffer fills, and on close, through `pipeline.transactAccount` (the pipeline's
 *   write barrier, no events), never in read-only mode; a failed flush keeps its buckets, bounded.
 * - 5-minute rows are pruned after ten days; hourly rows are kept for good.
 */
import {
  bucketStartMs,
  classifyCapabilityStatKind,
  type DrainedHistoryBatch,
  extractNumericCapabilityReading,
  type HistorySampleInput,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HOUSE_HISTORY_MAX_PENDING_BUCKETS,
  HOUSE_HISTORY_SHORT_BUCKET_MS,
  HOUSE_HISTORY_SHORT_RETENTION_MS,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseEngineKind,
  HouseHistoryAccumulator,
  type HouseTempUnit,
  type PendingHistoryBucket,
  pendingBucketMean,
} from '@whombat/core';
import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { outsideCommandScope } from '../commit/scope';
import {
  houseCapabilities,
  houseDevices,
  houseHistoryHourly,
  houseHistoryShort,
  houseSources,
} from '../db/schema/index';
import type { Services } from '../services';
import type { HouseEngine } from './engine';

export const HISTORY_FLUSH_INTERVAL_MS = 60_000;
export const HISTORY_FLUSH_THRESHOLD = 2_000;
export const HISTORY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPSERT_CHUNK_SIZE = 500;

interface CachedCap {
  capabilityId: string;
  externalId: string;
  entityId: string | null;
  kind: HouseCapabilityKind;
  meta: HouseCapabilityMeta;
}

interface CachedSource {
  sourceId: string;
  houseId: string;
  engine: HouseEngineKind;
  temperatureUnit: HouseTempUnit;
  caps: CachedCap[];
  byEntityId: Map<string, CachedCap[]>;
  byExternalId: Map<string, CachedCap>;
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export class HouseHistoryRecorder {
  readonly #acc = new HouseHistoryAccumulator();
  readonly #sources = new Map<string, CachedSource | null>();
  readonly #loading = new Map<string, Promise<CachedSource | null>>();
  /** The engine that last reported each source, for the heartbeat. */
  readonly #engines = new Map<string, HouseEngine>();
  #flushTimer: NodeJS.Timeout | null = null;
  #flushing: Promise<number> | null = null;
  #flushAgain = false;
  readonly #flushIntervalMs: number;
  readonly #flushThreshold: number;
  #closed = false;

  constructor(
    private readonly services: Services,
    options: { flushIntervalMs?: number; flushThreshold?: number } = {},
  ) {
    this.#flushIntervalMs = options.flushIntervalMs ?? HISTORY_FLUSH_INTERVAL_MS;
    this.#flushThreshold = options.flushThreshold ?? HISTORY_FLUSH_THRESHOLD;
  }

  /** Number of dirty 5-minute + 1-hour buckets currently buffered in memory. */
  get pendingCount(): number {
    return this.#acc.pendingCount;
  }

  /** Starts the minute's heartbeat and flush. */
  start(): void {
    this.#closed = false;
    if (this.#flushTimer) return;
    this.#flushTimer = setInterval(() => {
      if (this.#closed) return;
      void this.tick().catch((err) => {
        this.services.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'house history flush failed',
        );
      });
    }, this.#flushIntervalMs);
    this.#flushTimer.unref?.();
  }

  /** Stops the timer and writes what is buffered, best effort. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#flushTimer) {
      clearInterval(this.#flushTimer);
      this.#flushTimer = null;
    }
    try {
      await this.flush();
    } catch {
      // Shutdown flush is best-effort; the database may already be closing.
    }
    this.#sources.clear();
    this.#loading.clear();
    this.#engines.clear();
  }

  /** Drops a source's cached capabilities after a registry sync or a house change; the next reading reloads them. */
  invalidateSource(sourceId: string): void {
    this.#sources.delete(sourceId);
  }

  /** Forgets a source that left the house: its cache, its engine and what it held. */
  forgetSource(sourceId: string): void {
    const cached = this.#sources.get(sourceId);
    if (cached) {
      for (const cap of cached.caps) this.#acc.forgetCapability(cap.capabilityId);
    }
    this.#sources.delete(sourceId);
    this.#engines.delete(sourceId);
  }

  /** Records one canonical reading directly (an engine that hands readings over itself, and tests). */
  recordSample(sample: HistorySampleInput): void {
    if (this.#closed) return;
    this.#acc.observe(sample);
    this.#flushIfFull();
  }

  /**
   * Reads the live states of `sourceId` from `engine` (only `changedIds` when given: external ids or Home Assistant
   * entity ids) and records the ones with a number and a unit.
   */
  recordSourceStates(sourceId: string, engine: HouseEngine | null, changedIds?: readonly string[]): void {
    if (this.#closed || !engine) return;
    this.#engines.set(sourceId, engine);
    const cached = this.#sources.get(sourceId);
    if (cached === undefined) {
      void this.#loadSourceCache(sourceId)
        .then((loaded) => {
          if (loaded && !this.#closed) this.#sample(loaded, engine, changedIds, false);
        })
        .catch(() => undefined);
      return;
    }
    if (cached) this.#sample(cached, engine, changedIds, false);
  }

  /**
   * The minute's heartbeat: reads every recorded capability of every known source again, records what changed
   * without an event and ends what went unavailable, then carries steady values forward to the current 5-minute
   * bucket and flushes.
   */
  async tick(): Promise<number> {
    if (this.#closed) return 0;
    const nowMs = this.services.clock().getTime();
    for (const [sourceId, engine] of this.#engines) {
      let cached = this.#sources.get(sourceId);
      if (cached === undefined) {
        try {
          cached = await this.#loadSourceCache(sourceId);
        } catch {
          continue;
        }
      }
      if (cached) this.#sample(cached, engine, undefined, true);
    }
    this.#acc.advance(bucketStartMs(nowMs, HOUSE_HISTORY_SHORT_BUCKET_MS));
    if (this.#acc.pendingCount === 0) return 0;
    return this.flush();
  }

  async #loadSourceCache(sourceId: string): Promise<CachedSource | null> {
    const existing = this.#loading.get(sourceId);
    if (existing) return existing;

    const promise = (async (): Promise<CachedSource | null> => {
      const [src] = await this.services.db
        .select({
          id: houseSources.id,
          houseId: houseSources.houseId,
          engine: houseSources.engine,
          enabled: houseSources.enabled,
          temperatureUnit: houseSources.temperatureUnit,
        })
        .from(houseSources)
        .where(eq(houseSources.id, sourceId));
      if (!src?.enabled) {
        this.#sources.set(sourceId, null);
        return null;
      }

      const [devRows, capRows] = await Promise.all([
        this.services.db
          .select({ id: houseDevices.id, hidden: houseDevices.hidden })
          .from(houseDevices)
          .where(and(eq(houseDevices.sourceId, sourceId), isNull(houseDevices.goneAt))),
        this.services.db
          .select({
            id: houseCapabilities.id,
            deviceId: houseCapabilities.deviceId,
            externalId: houseCapabilities.externalId,
            entityId: houseCapabilities.entityId,
            kind: houseCapabilities.kind,
            meta: houseCapabilities.meta,
          })
          .from(houseCapabilities)
          .where(eq(houseCapabilities.sourceId, sourceId)),
      ]);

      // Hidden devices are ones the owner put away: nothing of theirs is recorded.
      const activeDeviceIds = new Set(devRows.filter((d) => !d.hidden).map((d) => d.id));
      const caps: CachedCap[] = [];
      const byEntityId = new Map<string, CachedCap[]>();
      const byExternalId = new Map<string, CachedCap>();
      const totalCapIds: string[] = [];

      for (const c of capRows) {
        if (!activeDeviceIds.has(c.deviceId)) continue;
        const classified = classifyCapabilityStatKind({
          kind: c.kind,
          meta: c.meta,
          sourceTempUnit: src.temperatureUnit,
        });
        // Units can arrive with the state (a sensor whose unit isn't in its registry entry), so sensors stay.
        if (!classified && c.kind !== 'sensor' && c.kind !== 'energy') continue;
        const entry: CachedCap = {
          capabilityId: c.id,
          externalId: c.externalId,
          entityId: c.entityId,
          kind: c.kind,
          meta: c.meta,
        };
        caps.push(entry);
        byExternalId.set(c.externalId, entry);
        if (c.entityId) {
          const list = byEntityId.get(c.entityId) ?? [];
          list.push(entry);
          byEntityId.set(c.entityId, list);
        }
        if (classified?.statKind === 'total' && !this.#acc.hasTotal(c.id)) totalCapIds.push(c.id);
      }

      if (totalCapIds.length > 0) await this.#hydrateTotalBaselines(totalCapIds);

      const cached: CachedSource = {
        sourceId: src.id,
        houseId: src.houseId,
        engine: src.engine,
        temperatureUnit: src.temperatureUnit,
        caps,
        byEntityId,
        byExternalId,
      };
      this.#sources.set(sourceId, cached);
      return cached;
    })().finally(() => {
      this.#loading.delete(sourceId);
    });

    this.#loading.set(sourceId, promise);
    return promise;
  }

  /** The newest stored state and running sum of each counter, so the first reading after a restart has a baseline. */
  async #hydrateTotalBaselines(capabilityIds: readonly string[]): Promise<void> {
    const latest = new Map<string, { bucketMs: number; state: number; sum: number }>();

    for (const chunk of chunkArray(capabilityIds, UPSERT_CHUNK_SIZE)) {
      const [shortRows, hourlyRows] = await Promise.all([
        this.services.db
          .selectDistinctOn([houseHistoryShort.capabilityId], {
            capabilityId: houseHistoryShort.capabilityId,
            bucketStart: houseHistoryShort.bucketStart,
            statKind: houseHistoryShort.statKind,
            state: houseHistoryShort.state,
            sum: houseHistoryShort.sum,
          })
          .from(houseHistoryShort)
          .where(inArray(houseHistoryShort.capabilityId, chunk))
          .orderBy(houseHistoryShort.capabilityId, desc(houseHistoryShort.bucketStart)),
        this.services.db
          .selectDistinctOn([houseHistoryHourly.capabilityId], {
            capabilityId: houseHistoryHourly.capabilityId,
            bucketStart: houseHistoryHourly.bucketStart,
            statKind: houseHistoryHourly.statKind,
            state: houseHistoryHourly.state,
            sum: houseHistoryHourly.sum,
          })
          .from(houseHistoryHourly)
          .where(inArray(houseHistoryHourly.capabilityId, chunk))
          .orderBy(houseHistoryHourly.capabilityId, desc(houseHistoryHourly.bucketStart)),
      ]);

      for (const row of [...hourlyRows, ...shortRows]) {
        if (row.statKind !== 'total' || row.state === null || !Number.isFinite(row.state)) continue;
        const ms = row.bucketStart.getTime();
        const prev = latest.get(row.capabilityId);
        if (!prev || ms >= prev.bucketMs) {
          latest.set(row.capabilityId, {
            bucketMs: ms,
            state: row.state,
            sum: row.sum !== null && Number.isFinite(row.sum) ? row.sum : 0,
          });
        }
      }
    }

    for (const [capId, info] of latest.entries()) this.#acc.hydrateTotal(capId, info.state, info.sum);
  }

  /**
   * Records the readings of `cached`'s capabilities (or only `changedIds`). A reading that is gone ends its held value.
   * In a heartbeat (`onlyChanges`) an unchanged value records nothing: carrying it forward is `advance`'s work.
   */
  #sample(
    cached: CachedSource,
    engine: HouseEngine,
    changedIds: readonly string[] | undefined,
    onlyChanges: boolean,
  ): void {
    const nowMs = this.services.clock().getTime();
    let targets: readonly CachedCap[] = cached.caps;
    if (changedIds && changedIds.length > 0) {
      const seen = new Set<string>();
      const matched: CachedCap[] = [];
      for (const id of changedIds) {
        const found = [cached.byExternalId.get(id), ...(cached.byEntityId.get(id) ?? [])];
        for (const cap of found) {
          if (cap && !seen.has(cap.capabilityId)) {
            seen.add(cap.capabilityId);
            matched.push(cap);
          }
        }
      }
      targets = matched;
    }

    for (const cap of targets) {
      const live = engine.stateOf(cached.sourceId, {
        externalId: cap.externalId,
        entityId: cap.entityId,
        kind: cap.kind,
        meta: cap.meta,
      });
      const reading = live
        ? extractNumericCapabilityReading({
            kind: cap.kind,
            meta: cap.meta,
            state: live.state,
            sourceTempUnit: cached.temperatureUnit,
          })
        : null;
      if (!reading) {
        this.#acc.end(cap.capabilityId, nowMs);
        continue;
      }
      if (onlyChanges && this.#acc.lastValue(cap.capabilityId) === reading.canonicalValue) continue;
      this.#acc.observe({
        houseId: cached.houseId,
        capabilityId: cap.capabilityId,
        statKind: reading.statKind,
        unit: reading.canonicalUnit,
        value: reading.canonicalValue,
        atMs: nowMs,
      });
    }

    this.#flushIfFull();
  }

  #flushIfFull(): void {
    if (this.#acc.pendingCount >= this.#flushThreshold) {
      void this.flush().catch(() => undefined);
    }
  }

  /** Writes every dirty bucket in one `transactAccount` batch; one flush at a time, so merges never race. */
  flush(): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return Promise.resolve(0);
    if (this.#flushing) {
      this.#flushAgain = true;
      return this.#flushing;
    }
    const run = (async (): Promise<number> => {
      let totalWritten = 0;
      do {
        this.#flushAgain = false;
        const batch = this.#acc.drain();
        if (batch.short.length === 0 && batch.hourly.length === 0) break;
        try {
          totalWritten += await this.#writeBatch(batch);
        } catch (err) {
          this.#acc.requeue(batch, HOUSE_HISTORY_MAX_PENDING_BUCKETS);
          throw err;
        }
      } while (this.#flushAgain && !this.#closed);
      return totalWritten;
    })().finally(() => {
      this.#flushing = null;
    });
    this.#flushing = run;
    return run;
  }

  async #writeBatch(batch: DrainedHistoryBatch): Promise<number> {
    const now = this.services.clock();
    const allCapIds = [
      ...new Set([...batch.short.map((b) => b.capabilityId), ...batch.hourly.map((b) => b.capabilityId)]),
    ];
    if (allCapIds.length === 0) return 0;

    return outsideCommandScope(() =>
      this.services.pipeline.transactAccount(async (tx) => {
        // A capability removed meanwhile is skipped, so one deleted device never fails the batch.
        const existingCapIds = new Set<string>();
        for (const chunk of chunkArray(allCapIds, UPSERT_CHUNK_SIZE)) {
          const rows = await tx
            .select({ id: houseCapabilities.id })
            .from(houseCapabilities)
            .where(inArray(houseCapabilities.id, chunk));
          for (const r of rows) existingCapIds.add(r.id);
        }

        const shortRows = batch.short.filter((b) => existingCapIds.has(b.capabilityId));
        const hourlyRows = batch.hourly.filter((b) => existingCapIds.has(b.capabilityId));

        for (const chunk of chunkArray(shortRows, UPSERT_CHUNK_SIZE)) {
          await tx
            .insert(houseHistoryShort)
            .values(chunk.map((b) => toRow(b, now)))
            .onConflictDoUpdate({
              target: [houseHistoryShort.capabilityId, houseHistoryShort.bucketStart],
              set: mergeSet(houseHistoryShort, HOUSE_HISTORY_SHORT_BUCKET_MS, sql`true`),
            });
        }

        for (const chunk of chunkArray(hourlyRows, UPSERT_CHUNK_SIZE)) {
          await tx
            .insert(houseHistoryHourly)
            .values(chunk.map((b) => ({ ...toRow(b, now), origin: 'whombat' as const })))
            .onConflictDoUpdate({
              target: [houseHistoryHourly.capabilityId, houseHistoryHourly.bucketStart],
              // Whombat's own hour replaces an imported one: overlap keeps Whombat's.
              set: {
                ...mergeSet(
                  houseHistoryHourly,
                  HOUSE_HISTORY_HOURLY_BUCKET_MS,
                  sql`${houseHistoryHourly.origin} = 'whombat'`,
                ),
                origin: sql`'whombat'`,
              },
            });
        }

        return shortRows.length + hourlyRows.length;
      }),
    );
  }

  /** Deletes 5-minute rows older than ten days; hourly rows are kept for good. */
  async pruneShortHistory(now: Date = this.services.clock()): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const cutoff = new Date(now.getTime() - HOUSE_HISTORY_SHORT_RETENTION_MS);
    return outsideCommandScope(() =>
      this.services.pipeline.transactAccount(async (tx) => {
        const deleted = await tx
          .delete(houseHistoryShort)
          .where(lt(houseHistoryShort.bucketStart, cutoff))
          .returning({ cap: houseHistoryShort.capabilityId });
        return deleted.length;
      }),
    );
  }
}

function toRow(b: PendingHistoryBucket, now: Date) {
  const isMeasurement = b.statKind === 'measurement';
  return {
    houseId: b.houseId,
    capabilityId: b.capabilityId,
    bucketStart: new Date(b.bucketStartMs),
    statKind: b.statKind,
    unit: b.unit,
    mean: pendingBucketMean(b),
    min: isMeasurement ? b.min : null,
    max: isMeasurement ? b.max : null,
    sum: isMeasurement ? null : b.sum,
    state: b.state,
    change: isMeasurement ? null : b.change,
    samples: b.samples,
    coveredMs: Math.round(b.coveredMs),
    updatedAt: now,
  };
}

/**
 * How a flushed bucket merges into the stored one: the time-weighted mean over both parts' covered time (or their
 * readings when neither covers any time yet), the wider min and max, the added change and covered time, the newer
 * state. A row of another kind or unit, or one that `mergeable` rejects, is replaced whole.
 */
function mergeSet(
  table: typeof houseHistoryShort | typeof houseHistoryHourly,
  bucketMs: number,
  mergeable: ReturnType<typeof sql>,
) {
  const same = sql`(${mergeable} AND ${table.statKind} = excluded.stat_kind AND ${table.unit} = excluded.unit)`;
  return {
    statKind: sql`excluded.stat_kind`,
    unit: sql`excluded.unit`,
    mean: sql`CASE
      WHEN ${same} AND ${table.mean} IS NOT NULL AND excluded.mean IS NOT NULL THEN
        CASE WHEN ${table.coveredMs} + excluded.covered_ms > 0
          THEN (${table.mean} * ${table.coveredMs} + excluded.mean * excluded.covered_ms) / (${table.coveredMs} + excluded.covered_ms)
          ELSE (${table.mean} * ${table.samples} + excluded.mean * excluded.samples) / NULLIF(${table.samples} + excluded.samples, 0)
        END
      WHEN ${same} AND excluded.mean IS NULL THEN ${table.mean}
      ELSE excluded.mean END`,
    min: sql`CASE WHEN ${same} AND ${table.min} IS NOT NULL AND excluded.min IS NOT NULL THEN LEAST(${table.min}, excluded.min) WHEN ${same} AND excluded.min IS NULL THEN ${table.min} ELSE excluded.min END`,
    max: sql`CASE WHEN ${same} AND ${table.max} IS NOT NULL AND excluded.max IS NOT NULL THEN GREATEST(${table.max}, excluded.max) WHEN ${same} AND excluded.max IS NULL THEN ${table.max} ELSE excluded.max END`,
    sum: sql`CASE WHEN ${same} AND excluded.sum IS NULL THEN ${table.sum} ELSE excluded.sum END`,
    state: sql`excluded.state`,
    change: sql`CASE WHEN ${same} AND excluded.stat_kind = 'total' THEN COALESCE(${table.change}, 0) + COALESCE(excluded.change, 0) ELSE excluded.change END`,
    samples: sql`CASE WHEN ${same} THEN ${table.samples} + excluded.samples ELSE excluded.samples END`,
    coveredMs: sql`CASE WHEN ${same} THEN LEAST(${table.coveredMs} + excluded.covered_ms, ${bucketMs}) ELSE excluded.covered_ms END`,
    updatedAt: sql`excluded.updated_at`,
  };
}

const recorders = new WeakMap<Services, HouseHistoryRecorder>();

export function houseHistoryRecorderFor(
  services: Services,
  options?: { flushIntervalMs?: number; flushThreshold?: number },
): HouseHistoryRecorder {
  let rec = recorders.get(services);
  if (!rec) {
    rec = new HouseHistoryRecorder(services, options);
    recorders.set(services, rec);
  }
  return rec;
}
