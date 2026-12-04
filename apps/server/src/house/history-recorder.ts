/**
 * The house's history recorder: live readings with a number and a unit, from every engine (the Home Assistant bridge,
 * Victron, the native house service, and any later engine through `HouseService.notifyEngineStateChanged`), rolled up
 * in memory into 5-minute buckets (`HouseHistoryAccumulator`) and written in bounded batches.
 *
 * - Only the readings that keep history (`capabilityKeepsHistory`): from Home Assistant what it keeps statistics for
 *   itself, never a diagnostic one. Nothing is recorded in read-only mode.
 * - A reading costs no database query: the capabilities of a source are cached, and total counters are hydrated from
 *   the stored history once, so a restart doesn't lose a meter's delta.
 * - Once a minute a heartbeat reads every recorded capability again, so a value that never changes still covers its
 *   buckets, a missed change is caught, and a reading that went unavailable or stale stops counting (a gap, not a
 *   carried value). Steady values are written once per 5-minute bucket; a busy sensor once per flush.
 * - Flushes run every minute, when the buffer fills, and on close, through `pipeline.transactAccount` (the pipeline's
 *   write barrier, no events); a failed flush keeps its buckets, bounded, and the next try waits for the next minute.
 * - An hourly row is written once its hour is over, made from that hour's stored 5-minute rows; at start the hours a
 *   stop left unwritten are made too. Until then reads make the hour from its 5-minute rows.
 * - 5-minute rows are pruned after ten days, in batches; hourly rows are kept for good. The history of a removed
 *   capability is deleted by housekeeping in batches, outside the removal's commit.
 */
import {
  bucketStartMs,
  capabilityKeepsHistory,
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
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { outsideCommandScope } from '../commit/scope';
import {
  houseCapabilities,
  houseDevices,
  houseHistoryForget,
  houseHistoryHourly,
  houseHistoryShort,
  houseSources,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import type { HouseEngine } from './engine';
import { rollUpHoursStatement, tsParam } from './history-sql';

export const HISTORY_FLUSH_INTERVAL_MS = 60_000;
export const HISTORY_FLUSH_THRESHOLD = 2_000;
export const HISTORY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const HISTORY_FORGET_INTERVAL_MS = 60 * 60 * 1000;
const UPSERT_CHUNK_SIZE = 500;
/** Rows one housekeeping delete takes: short enough never to hold up the box's other writes. */
export const HISTORY_DELETE_BATCH = 5_000;
/** Batches one housekeeping run takes at most; the rest waits for the next run. */
const HISTORY_DELETE_MAX_BATCHES = 400;
/** How long a forgotten capability's mark stays after its history is gone, for a write that raced its removal. */
const FORGET_GRACE = sql.raw(`interval '1 hour'`);
const HOUR_MS = HOUSE_HISTORY_HOURLY_BUCKET_MS;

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
  /** After a flush the database refused, no flush runs before this (the next minute's). */
  #flushBlockedUntilMs = 0;
  /** Hours with 5-minute rows written whose hourly row is made once they are over. */
  readonly #hoursToRollUp = new Set<number>();

  constructor(
    private readonly services: Services,
    options: { flushIntervalMs?: number; flushThreshold?: number } = {},
  ) {
    this.#flushIntervalMs = options.flushIntervalMs ?? HISTORY_FLUSH_INTERVAL_MS;
    this.#flushThreshold = options.flushThreshold ?? HISTORY_FLUSH_THRESHOLD;
  }

  /** Number of dirty 5-minute buckets currently buffered in memory. */
  get pendingCount(): number {
    return this.#acc.pendingCount;
  }

  /** Whether this box writes: nothing is recorded in read-only mode, where nothing could ever be written. */
  get #recording(): boolean {
    return !this.#closed && this.services.schemaAccess !== 'read-only';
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
      await this.flush({ force: true });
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
    if (!this.#recording) return;
    this.#acc.observe(sample);
    this.#flushIfFull();
  }

  /**
   * Reads the live states of `sourceId` from `engine` (only `changedIds` when given: external ids or Home Assistant
   * entity ids) and records the ones with a number and a unit.
   */
  recordSourceStates(sourceId: string, engine: HouseEngine | null, changedIds?: readonly string[]): void {
    if (!this.#recording || !engine) return;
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
    if (!this.#recording) return 0;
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
    if (this.#acc.pendingCount === 0 && !this.#hourDue(nowMs)) return 0;
    return this.flush();
  }

  #hourDue(nowMs: number): boolean {
    for (const h of this.#hoursToRollUp) if (h + HOUR_MS <= nowMs) return true;
    return false;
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

      const engine = src.engine;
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
        if (!capabilityKeepsHistory({ kind: c.kind, meta: c.meta, engine })) continue;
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
          // An imported hour's state is Home Assistant's counter, not the one this device counts on.
          .where(
            and(inArray(houseHistoryHourly.capabilityId, chunk), eq(houseHistoryHourly.origin, 'whombat')),
          )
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

  /**
   * Writes every dirty bucket in one `transactAccount` batch, and the hourly rows of the hours that are over; one flush
   * at a time, so merges never race. After the database refused one, flushes wait for the next minute (`force` on
   * close doesn't).
   */
  flush(options: { force?: boolean } = {}): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return Promise.resolve(0);
    if (!options.force && this.services.clock().getTime() < this.#flushBlockedUntilMs)
      return Promise.resolve(0);
    if (this.#flushing) {
      this.#flushAgain = true;
      return this.#flushing;
    }
    const run = (async (): Promise<number> => {
      let totalWritten = 0;
      do {
        this.#flushAgain = false;
        const batch = this.#acc.drain();
        const nowMs = this.services.clock().getTime();
        if (batch.short.length === 0 && !this.#hourDue(nowMs)) break;
        try {
          totalWritten += await this.#writeBatch(batch, nowMs);
        } catch (err) {
          this.#acc.requeue(batch, HOUSE_HISTORY_MAX_PENDING_BUCKETS);
          this.#flushBlockedUntilMs = nowMs + this.#flushIntervalMs;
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

  async #writeBatch(batch: DrainedHistoryBatch, nowMs: number): Promise<number> {
    const now = new Date(nowMs);
    const allCapIds = [...new Set(batch.short.map((b) => b.capabilityId))];
    const touched = new Set(batch.short.map((b) => bucketStartMs(b.bucketStartMs, HOUR_MS)));
    for (const h of this.#hoursToRollUp) touched.add(h);
    const due = [...touched].filter((h) => h + HOUR_MS <= nowMs).sort((a, b) => a - b);

    const written = await outsideCommandScope(() =>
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

        for (const chunk of chunkArray(shortRows, UPSERT_CHUNK_SIZE)) {
          await tx
            .insert(houseHistoryShort)
            .values(chunk.map((b) => toRow(b, now)))
            .onConflictDoUpdate({
              target: [houseHistoryShort.capabilityId, houseHistoryShort.bucketStart],
              set: mergeSet(houseHistoryShort, HOUSE_HISTORY_SHORT_BUCKET_MS),
            });
        }

        // An hour that is over gets its row from its 5-minute rows; Whombat's own hour replaces an imported one.
        let hours = 0;
        for (const h of due) {
          const res = await tx.execute(rollUpHoursStatement(h, h + HOUR_MS, now, false));
          hours += res.count ?? 0;
        }

        return shortRows.length + hours;
      }),
    );
    for (const h of touched) this.#hoursToRollUp.add(h);
    for (const h of due) this.#hoursToRollUp.delete(h);
    return written;
  }

  /**
   * At start: the hours a stop left without their hourly row (the hour it stopped in, and the one before it in case
   * that one wasn't written yet) are made from their 5-minute rows. An hour that has one already keeps it.
   */
  async recoverUnwrittenHours(): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const [newest] = await this.services.db
      .select({ at: sql<Date | string | null>`max(${houseHistoryShort.bucketStart})` })
      .from(houseHistoryShort);
    if (!newest?.at) return 0;
    const nowMs = this.services.clock().getTime();
    const fromMs = bucketStartMs(new Date(newest.at).getTime(), HOUR_MS) - HOUR_MS;
    const toMs = bucketStartMs(nowMs, HOUR_MS);
    if (toMs <= fromMs) return 0;
    const res = await outsideCommandScope(() =>
      this.services.pipeline.transactAccount((tx) =>
        tx.execute(rollUpHoursStatement(fromMs, toMs, new Date(nowMs), true)),
      ),
    );
    return res.count ?? 0;
  }

  /**
   * Deletes 5-minute rows older than ten days, a batch at a time outside the pipeline's lock (each batch still waits
   * for a backup's hold); hourly rows are kept for good.
   */
  async pruneShortHistory(now: Date = this.services.clock()): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const cutoff = new Date(now.getTime() - HOUSE_HISTORY_SHORT_RETENTION_MS);
    const { rows } = await this.#deleteInBatches(
      sql`DELETE FROM house_history_short WHERE ctid = ANY(ARRAY(
        SELECT ctid FROM house_history_short WHERE bucket_start < ${tsParam(cutoff)} LIMIT ${HISTORY_DELETE_BATCH}))`,
    );
    return rows;
  }

  /**
   * Housekeeping for removed houses, sources, devices and capabilities: their capabilities were marked in
   * `house_history_forget` by the removal's commit, and their history goes here, in batches. A mark is cleared an
   * hour after its history is gone, so a flush that raced the removal leaves nothing behind.
   */
  async forgetRemovedHistory(): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const marks = await this.services.db
      .select({ capabilityId: houseHistoryForget.capabilityId })
      .from(houseHistoryForget)
      .orderBy(houseHistoryForget.markedAt)
      .limit(1000);
    let deleted = 0;
    let batches = 0;
    for (const { capabilityId } of marks) {
      this.#acc.forgetCapability(capabilityId);
      for (const table of ['house_history_hourly', 'house_history_short'] as const) {
        const t = sql.raw(table);
        const n = await this.#deleteInBatches(
          sql`DELETE FROM ${t} WHERE ctid = ANY(ARRAY(
            SELECT ctid FROM ${t} WHERE capability_id = ${capabilityId} LIMIT ${HISTORY_DELETE_BATCH}))`,
          HISTORY_DELETE_MAX_BATCHES - batches,
        );
        deleted += n.rows;
        batches += n.batches;
      }
      if (batches >= HISTORY_DELETE_MAX_BATCHES) break;
      await dbWrite(this.services.db, (w) =>
        w.execute(sql`DELETE FROM house_history_forget
          WHERE capability_id = ${capabilityId} AND marked_at < now() - ${FORGET_GRACE}
            AND NOT EXISTS (SELECT 1 FROM house_history_hourly WHERE capability_id = ${capabilityId})
            AND NOT EXISTS (SELECT 1 FROM house_history_short WHERE capability_id = ${capabilityId})`),
      );
    }
    return deleted;
  }

  /** Runs a statement that deletes one batch until it deletes less than a batch, at most `maxBatches` times. */
  async #deleteInBatches(
    statement: ReturnType<typeof sql>,
    maxBatches = HISTORY_DELETE_MAX_BATCHES,
  ): Promise<{ rows: number; batches: number }> {
    let rows = 0;
    let batches = 0;
    while (batches < maxBatches) {
      const res = await dbWrite(this.services.db, (w) => w.execute(statement));
      batches += 1;
      const n = res.count ?? 0;
      rows += n;
      if (n < HISTORY_DELETE_BATCH) break;
      // Let the box's other work in between batches.
      await new Promise((resolve) => setImmediate(resolve));
    }
    return { rows, batches };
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
 * state. A row of another kind or unit is replaced whole.
 */
function mergeSet(table: typeof houseHistoryShort, bucketMs: number) {
  const same = sql`(${table.statKind} = excluded.stat_kind AND ${table.unit} = excluded.unit)`;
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
