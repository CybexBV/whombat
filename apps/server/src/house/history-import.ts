/**
 * Importing Home Assistant's long-term statistics as a capability's history.
 *
 * - Started when a device moves off Home Assistant (`onHouseDeviceMoved`, which calls `importHaStatistics` with the
 *   old entity → capability pairs the move recorded) and on the owner's request for any matched sensor
 *   (`house.history.import`). A job is a row of `house_history_imports`, made through the commit pipeline, with one
 *   checkpoint per sensor.
 * - Reads `recorder/list_statistic_ids` and `recorder/statistics_during_period` (hourly) over a short-lived 32 MiB read
 *   socket of its own, never the live socket the triggers share. It reads back in time in pages of 30 days, newest
 *   first, with a short pause between pages, so no read goes back further than the sensor's history: an empty page
 *   ends it after one monthly read of what lies before (which finds a gap of a month or more, and costs Home Assistant
 *   nothing when there is no older history).
 * - Every page is converted into the capability's own unit and written together with its checkpoint, so a restart
 *   carries on from the last page. An hour Whombat recorded itself is never replaced: overlap keeps Whombat's.
 * - For a device that moved, the part of the move's hour before the move comes over once Home Assistant has written
 *   that hour, added to what Whombat recorded after it.
 * - One job at a time per Home Assistant source. When Home Assistant is away the job waits and tries again a few
 *   times; a refusal ends it, and asking again later carries on from its checkpoints.
 */
import {
  bucketStartMs,
  capabilityKeepsHistory,
  classifyCapabilityStatKind,
  describeUnit,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HOUSE_HISTORY_SHORT_BUCKET_MS,
  HouseDeviceId,
  type HouseEngineKind,
  type HouseHistoryImportBody,
  type HouseHistoryImportError,
  type HouseHistoryImportJobView,
  HouseHistoryImportSensorState,
  HouseSourceId,
  haStatisticsReplyUnit,
  type NormalizedHaHourRow,
  newId,
  normalizeHaStatisticRows,
  type ParsedHaStatisticIdMeta,
  parseHaStatisticIdMeta,
  parseHaStatTimestampMs,
  type RawHaStatisticIdMeta,
  type RawHaStatisticRow,
  Timestamp,
  unitsCompatible,
} from '@whombat/core';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import { outsideCommandScope } from '../commit/scope';
import { defineCommand } from '../commit/types';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseHistoryHourly,
  houseHistoryImports,
  houseHistoryShort,
  houseInventories,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import type { HaLive, HaResult } from '../things/kinds/ha-socket';
import { protocolKnowsHouseHistory, requireHouseOwner } from './access';
import { seedHouseEnergyPicksTx } from './energy-picks';
import { openInventoryAdminToken } from './ha-inventory';
import { toHistoryImportJobView } from './history-reads';
import { rollUpHoursStatement, tsParam } from './history-sql';

/** Hours read per call: 30 days, 720 rows of one statistic, well inside the read socket's limit. */
export const HA_STATS_DEFAULT_PAGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Runs that stop on a passing error before a job fails for good. */
export const HA_STATS_MAX_ATTEMPTS = 5;
const HA_STATS_RETRY_FIRST_MS = 60_000;
const HA_STATS_RETRY_MAX_MS = 30 * 60_000;
const HA_STATS_SOCKET_TIMEOUT_MS = 25_000;
const HA_STATS_CALL_TIMEOUT_MS = 20_000;
/** Before this nothing is looked for: Home Assistant's long-term statistics are younger. */
const HA_STATS_EARLIEST_PROBE_ISO = '2000-01-01T00:00:00.000Z';
/** The pause between two pages, so a long import never keeps Home Assistant's database busy. */
const HA_STATS_PAGE_PAUSE_MS = 250;
/** Pages one sensor reads at most (some 160 years), so no answer can keep a job going for ever. */
const HA_STATS_MAX_PAGES = 2_000;
/** How long after an hour ends Home Assistant has surely written its statistics. */
const HA_STATS_HOUR_COMPILED_MS = 10 * 60_000;
const UPSERT_CHUNK_SIZE = 500;
const HOUR_MS = HOUSE_HISTORY_HOURLY_BUCKET_MS;
/** Errors of the socket itself (Home Assistant away or slow), worth another try later. */
const PASSING_CODES = new Set(['timeout', 'closed', 'not_sent']);

interface ImportWorkerState {
  closed: boolean;
  activeBySource: Map<string, Promise<void>>;
  retryTimers: Map<string, NodeJS.Timeout>;
  pageSpanMs: number;
  pagePauseMs: number;
  retryFirstMs: number;
  onAfterPage:
    | ((info: {
        jobId: string;
        capabilityId: string;
        pageStartMs: number;
        pageEndMs: number;
      }) => void | Promise<void>)
    | null;
}

const workerStates = new WeakMap<Services, ImportWorkerState>();

function workerStateFor(services: Services): ImportWorkerState {
  let state = workerStates.get(services);
  if (!state) {
    state = {
      closed: false,
      activeBySource: new Map(),
      retryTimers: new Map(),
      pageSpanMs: HA_STATS_DEFAULT_PAGE_MS,
      pagePauseMs: HA_STATS_PAGE_PAUSE_MS,
      retryFirstMs: HA_STATS_RETRY_FIRST_MS,
      onAfterPage: null,
    };
    workerStates.set(services, state);
  }
  return state;
}

/**
 * Tests only: the page span, the pause between pages, the first retry's wait, and a hook after each page (to stop
 * midway, as a restart).
 */
export function setHistoryImportOptionsForTest(
  services: Services,
  options: {
    pageSpanMs?: number;
    pagePauseMs?: number;
    retryFirstMs?: number;
    onAfterPage?: ImportWorkerState['onAfterPage'];
  },
): void {
  const st = workerStateFor(services);
  if (options.pageSpanMs !== undefined) st.pageSpanMs = options.pageSpanMs;
  if (options.pagePauseMs !== undefined) st.pagePauseMs = options.pagePauseMs;
  if (options.retryFirstMs !== undefined) st.retryFirstMs = options.retryFirstMs;
  if (options.onAfterPage !== undefined) st.onAfterPage = options.onAfterPage;
}

/** Tests only: waits for the running import workers (or one source's). */
export async function waitForHistoryImportsForTest(services: Services, sourceId?: string): Promise<void> {
  const st = workerStates.get(services);
  if (!st) return;
  if (sourceId) {
    await st.activeBySource.get(sourceId);
    return;
  }
  await Promise.all([...st.activeBySource.values()]);
}

/** Stops the workers between pages; their jobs stay resumable for the next start. */
export function closeHistoryImportWorkers(services: Services): void {
  const st = workerStates.get(services);
  if (!st) return;
  st.closed = true;
  for (const t of st.retryTimers.values()) clearTimeout(t);
  st.retryTimers.clear();
}

/** Opens the workers again (at start, or after a stop in tests). */
export function reopenHistoryImportWorkers(services: Services): void {
  workerStateFor(services).closed = false;
}

function sameSensors(
  a: readonly HouseHistoryImportSensorState[],
  b: readonly HouseHistoryImportSensorState[],
): boolean {
  const key = (list: readonly HouseHistoryImportSensorState[]) =>
    list
      .map((m) => `${m.capabilityId}\u0000${m.haEntityId}`)
      .sort()
      .join('\u0001');
  return key(a) === key(b);
}

// ---------------------------------------------------------------------------------------------------------------
// Commit-Pipeline Command: Enqueue Import Job
// ---------------------------------------------------------------------------------------------------------------

export const houseHistoryImportEnqueue = defineCommand({
  name: 'house.history.import_enqueue',
  schema: z.object({
    sourceId: HouseSourceId,
    deviceId: HouseDeviceId,
    mappings: z.array(HouseHistoryImportSensorState).min(1).max(100),
    /** When the device moved off Home Assistant, for an import that follows a move. */
    moveAt: Timestamp.nullable().optional(),
  }),
  async apply(tx, ctx, input) {
    const owner = await thePerson(tx, ctx.burrow.id);
    const isOwner = Boolean(owner && ctx.actor.kind === 'person' && ctx.actor.id === owner.id);
    let isSmartHome = false;
    if (!isOwner) {
      const [actorRow] = await tx
        .select({ system: principals.system })
        .from(principals)
        .where(eq(principals.id, ctx.actor.id));
      isSmartHome = actorRow?.system === 'smart_home';
    }
    if (!isOwner && !isSmartHome) {
      throw ownerOnlyError('Importing Home Assistant history is for the owner of this Whombat only.');
    }

    const [house] = await tx
      .select({ id: houses.id, energyPicks: houses.energyPicks })
      .from(houses)
      .where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    if (house.energyPicks === null) {
      await seedHouseEnergyPicksTx(tx, house.id, ctx.now);
    }

    const [src] = await tx
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(and(eq(houseSources.id, input.sourceId), eq(houseSources.houseId, house.id)));
    if (src?.engine !== 'homeassistant') throw notFound('Home Assistant source');

    const [dev] = await tx
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(and(eq(houseDevices.id, input.deviceId), eq(houseDevices.houseId, house.id)));
    if (!dev) throw notFound('Device');

    const forDevice = and(
      eq(houseHistoryImports.houseId, house.id),
      eq(houseHistoryImports.sourceId, src.id),
      eq(houseHistoryImports.deviceId, dev.id),
    );

    // The same job is one for the same sensors and the same move. A move's own pairs and the part of its hour before
    // it need a job of their own, even while the owner's import of the device waits or runs.
    const moveAtMs = input.moveAt ? Date.parse(input.moveAt) : null;
    const sameJob = (job: typeof houseHistoryImports.$inferSelect) =>
      (job.moveAt?.getTime() ?? null) === moveAtMs && sameSensors(job.mappings, input.mappings);

    // A job already waiting or running for it is the answer.
    const actives = await tx
      .select()
      .from(houseHistoryImports)
      .where(and(forDevice, inArray(houseHistoryImports.state, ['pending', 'running'])))
      .orderBy(asc(houseHistoryImports.createdAt));
    const active = actives.find(sameJob);
    if (active) return { job: toHistoryImportJobView(active), reused: true };

    // Asking again after a stopped job for it carries on from its checkpoints.
    const [lastFailed] = await tx
      .select()
      .from(houseHistoryImports)
      .where(and(forDevice, eq(houseHistoryImports.state, 'failed')))
      .orderBy(desc(houseHistoryImports.createdAt))
      .limit(1);
    if (lastFailed && sameJob(lastFailed)) {
      const [resumed] = await tx
        .update(houseHistoryImports)
        .set({
          state: 'pending',
          attempts: 0,
          errorCode: null,
          errorDetail: null,
          completedAt: null,
          updatedAt: ctx.now,
        })
        .where(eq(houseHistoryImports.id, lastFailed.id))
        .returning();
      return { job: toHistoryImportJobView(resumed ?? lastFailed), reused: true };
    }

    const id = newId('houseHistoryImport');
    const [inserted] = await tx
      .insert(houseHistoryImports)
      .values({
        id,
        houseId: house.id,
        burrowId: ctx.burrow.id,
        sourceId: src.id,
        deviceId: dev.id,
        state: 'pending',
        mappings: input.mappings,
        importedHours: 0,
        skippedOverlapHours: 0,
        attempts: 0,
        errorCode: null,
        errorDetail: null,
        moveAt: moveAtMs === null ? null : new Date(moveAtMs),
        notBefore: null,
        startedAt: null,
        completedAt: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!inserted) throw new Error('house history import row was not written');

    await ctx.emit({
      type: 'house.history_import_started',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId: house.id,
        sourceId: src.id,
        deviceId: dev.id,
        importId: id,
        sensorCount: input.mappings.length,
      },
    });

    return { job: toHistoryImportJobView(inserted), reused: false };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Capability ↔ HA Entity Matching
// ---------------------------------------------------------------------------------------------------------------

function hintFamilyFromEntityId(entityId: string): {
  family?: string;
  statKind?: 'measurement' | 'total';
  deviceClass?: string;
} {
  const lower = entityId.toLowerCase();
  if (
    lower.startsWith('climate.') ||
    /\b(temp|temperature|temperatuur)\b/.test(lower.replace(/[._]/g, ' '))
  ) {
    return { family: 'temperature', statKind: 'measurement', deviceClass: 'temperature' };
  }
  if (/\b(humidity|vochtigheid|luchtvochtigheid)\b/.test(lower.replace(/[._]/g, ' '))) {
    return { statKind: 'measurement', deviceClass: 'humidity' };
  }
  if (/\b(energy|kwh|wh|yield|verbruik|opbrengst)\b/.test(lower.replace(/[._]/g, ' '))) {
    return { family: 'energy', statKind: 'total', deviceClass: 'energy' };
  }
  if (/\b(power|watt|vermogen)\b/.test(lower.replace(/[._]/g, ' '))) {
    return { family: 'power', statKind: 'measurement', deviceClass: 'power' };
  }
  if (/\b(water|gas|volume|liter|m3)\b/.test(lower.replace(/[._]/g, ' '))) {
    return { family: 'volume', statKind: 'total' };
  }
  return {};
}

/** An old Home Assistant entity and the capability that carries its reading now, as a device's move matched them. */
export interface HouseHistoryImportPair {
  haEntityId: string;
  capabilityId: string;
}

/**
 * The sensors to import for a device: the `pairs` a move recorded, as they are; each of `haEntityIds` on the
 * capability with that entity id, else on the one capability of the right kind when exactly one fits (a meter with six
 * counters gets none guessed: one meter's history must never land on another); with neither, every capability with
 * an entity id.
 */
function matchDeviceCapabilitiesToHaEntities(
  caps: readonly (typeof houseCapabilities.$inferSelect)[],
  sourceTempUnit: 'C' | 'F',
  engineOf: (sourceId: string) => HouseEngineKind | undefined,
  haEntityIds?: readonly string[],
  pairs?: readonly HouseHistoryImportPair[],
): HouseHistoryImportSensorState[] {
  const numericCaps = caps
    .map((cap) => {
      // What House keeps no history for (a diagnostic, a reading Home Assistant keeps no statistics for) gets none.
      const engine = engineOf(cap.sourceId);
      if (!engine || !capabilityKeepsHistory({ kind: cap.kind, meta: cap.meta, engine })) return null;
      const classified = classifyCapabilityStatKind({
        kind: cap.kind,
        meta: cap.meta,
        sourceTempUnit,
      });
      if (!classified) return null;
      return { cap, classified };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (numericCaps.length === 0) return [];

  const toState = (
    item: (typeof numericCaps)[number],
    haEntityId: string,
  ): HouseHistoryImportSensorState => ({
    capabilityId: item.cap.id,
    haEntityId,
    statKind: item.classified.statKind,
    targetUnit: item.classified.canonicalUnit,
    haUnit: null,
    rangeStart: null,
    rangeEnd: null,
    cursorAt: null,
    importedHours: 0,
    skippedOverlapHours: 0,
    done: false,
    error: null,
  });

  const usedCapIds = new Set<string>();
  const usedEntities = new Set<string>();
  const out: HouseHistoryImportSensorState[] = [];

  for (const pair of pairs ?? []) {
    const eid = pair.haEntityId.trim();
    const item = numericCaps.find((x) => x.cap.id === pair.capabilityId);
    if (!eid || !item || usedCapIds.has(item.cap.id) || usedEntities.has(eid)) continue;
    usedCapIds.add(item.cap.id);
    usedEntities.add(eid);
    out.push(toState(item, eid));
  }

  if ((!haEntityIds || haEntityIds.length === 0) && (!pairs || pairs.length === 0)) {
    for (const item of numericCaps) {
      if (item.cap.entityId) out.push(toState(item, item.cap.entityId));
    }
    return out;
  }

  const requested = [...new Set((haEntityIds ?? []).map((e) => e.trim()).filter(Boolean))].filter(
    (eid) => !usedEntities.has(eid),
  );

  // Pass 1: the capability that still has the entity id.
  const unmatched: string[] = [];
  for (const eid of requested) {
    const exact = numericCaps.find((item) => !usedCapIds.has(item.cap.id) && item.cap.entityId === eid);
    if (exact) {
      usedCapIds.add(exact.cap.id);
      out.push(toState(exact, eid));
    } else {
      unmatched.push(eid);
    }
  }

  // Pass 2: an entity whose id changed goes to the one capability that fits it, never to one of several.
  for (const eid of unmatched) {
    const remaining = numericCaps.filter((item) => !usedCapIds.has(item.cap.id));
    if (remaining.length === 0) break;
    const hint = hintFamilyFromEntityId(eid);
    let fitting = remaining;
    if (hint.deviceClass) {
      fitting = remaining.filter((item) => item.cap.meta.deviceClass?.toLowerCase() === hint.deviceClass);
    } else if (hint.family) {
      fitting = remaining.filter(
        (item) => describeUnit(item.classified.canonicalUnit)?.family === hint.family,
      );
    } else if (hint.statKind) {
      fitting = remaining.filter((item) => item.classified.statKind === hint.statKind);
    } else if (unmatched.length > 1) {
      fitting = [];
    }
    const only = fitting.length === 1 ? fitting[0] : undefined;
    if (only) {
      usedCapIds.add(only.cap.id);
      out.push(toState(only, eid));
    }
  }

  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Public Entrypoints & Move Hook
// ---------------------------------------------------------------------------------------------------------------

export interface ImportHaStatisticsOptions {
  /** Explicit Home Assistant source id; defaults to the device's own source when it is Home Assistant, else the first. */
  sourceId?: string;
  /** Principal to commit as; defaults to the smart-home signer. */
  actorId?: string;
  /** Old entities and the capabilities that carry their readings now, as a device's move matched them. */
  pairs?: readonly HouseHistoryImportPair[];
  /** When the device moved off Home Assistant: the import ends there, and the move's hour comes over later. */
  moveAt?: Date;
  /** Waits until the source's worker has run this job (tests and callers that must know the outcome). */
  waitForCompletion?: boolean;
}

type DeviceRow = typeof houseDevices.$inferSelect;
type SourceRow = typeof houseSources.$inferSelect;

/** The Home Assistant source to read and the sensors to import for `dev`, or why not. */
async function planImport(
  services: Services,
  dev: DeviceRow,
  sourceId: string | undefined,
  haEntityIds: readonly string[] | undefined,
  pairs?: readonly HouseHistoryImportPair[],
): Promise<
  | { source: SourceRow; mappings: HouseHistoryImportSensorState[] }
  | { refused: 'no_ha_source' | 'no_matching_sensors' }
> {
  const allSources = await services.db
    .select()
    .from(houseSources)
    .where(eq(houseSources.houseId, dev.houseId));
  const haSources = allSources
    .filter((s) => s.engine === 'homeassistant' && s.enabled)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const source = sourceId
    ? haSources.find((s) => s.id === sourceId)
    : (haSources.find((s) => s.id === dev.sourceId) ?? haSources[0]);
  if (!source) return { refused: 'no_ha_source' };

  const caps = await services.db
    .select()
    .from(houseCapabilities)
    .where(eq(houseCapabilities.deviceId, dev.id))
    .orderBy(asc(houseCapabilities.position));
  const devSource = allSources.find((s) => s.id === dev.sourceId);
  const engineBySource = new Map(allSources.map((s) => [s.id, s.engine]));
  const mappings = matchDeviceCapabilitiesToHaEntities(
    caps,
    devSource?.temperatureUnit ?? source.temperatureUnit,
    (id) => engineBySource.get(id),
    haEntityIds,
    pairs,
  );
  if (mappings.length === 0) return { refused: 'no_matching_sensors' };
  return { source, mappings };
}

/**
 * Imports Home Assistant's long-term hourly statistics for `deviceId`'s sensors (all of its matched sensors, the
 * `pairs` a move recorded, or the ones named by `haEntityIds`, which may be the Home Assistant entities of a device
 * that moved away from it). Returns the job, or null when there is no Home Assistant source or no sensor to import.
 * Never throws for a missing source.
 */
export async function importHaStatistics(
  services: Services,
  deviceId: string,
  haEntityIds?: readonly string[],
  options: ImportHaStatisticsOptions = {},
): Promise<HouseHistoryImportJobView | null> {
  if (services.schemaAccess === 'read-only') return null;

  const [dev] = await services.db.select().from(houseDevices).where(eq(houseDevices.id, deviceId));
  if (!dev) return null;
  const [house] = await services.db
    .select({ id: houses.id, burrowId: houses.burrowId })
    .from(houses)
    .where(eq(houses.id, dev.houseId));
  if (!house) return null;

  const plan = await planImport(services, dev, options.sourceId, haEntityIds, options.pairs);
  if ('refused' in plan) return null;

  const actorId = options.actorId ?? (await smartHomePrincipal.ensure(services, house.burrowId));
  const committed = await services.pipeline.commit(
    houseHistoryImportEnqueue,
    {
      sourceId: plan.source.id,
      deviceId: dev.id,
      mappings: plan.mappings,
      moveAt: options.moveAt ? options.moveAt.toISOString() : null,
    },
    { burrowId: house.burrowId, actorId },
  );
  if (committed.status !== 'ok') return null;

  const job = committed.result.job;
  const worker = kickHistoryImportWorker(services, plan.source.id);
  if (!options.waitForCompletion) return job;
  await worker;
  const [fresh] = await services.db
    .select()
    .from(houseHistoryImports)
    .where(eq(houseHistoryImports.id, job.id));
  return fresh ? toHistoryImportJobView(fresh) : job;
}

export interface HouseDeviceMovedEvent {
  /** The Whombat device, which keeps its id when it moves. */
  deviceId: string;
  /** Each old Home Assistant entity with the capability that carries its reading now, as the move matched them. */
  pairs?: readonly HouseHistoryImportPair[];
  /**
   * Old Home Assistant entity ids the move left unpaired: one comes along only when exactly one capability fits it.
   */
  haEntityIds?: readonly string[];
  /** When the device started running on its new source; the part of that hour before it comes from Home Assistant. */
  movedAt?: Date;
  /** The Home Assistant source it moved away from, when the house has more than one. */
  sourceId?: string;
}

/**
 * The hook the device move calls once a device runs on its new source: its Home Assistant history comes along.
 * Never throws; a device without Home Assistant sensors imports nothing.
 */
export async function onHouseDeviceMoved(
  services: Services,
  event: HouseDeviceMovedEvent,
): Promise<HouseHistoryImportJobView | null> {
  const pairs = event.pairs ?? [];
  const haEntityIds = event.haEntityIds ?? [];
  if (pairs.length === 0 && haEntityIds.length === 0) return null;
  try {
    return await importHaStatistics(services, event.deviceId, haEntityIds, {
      sourceId: event.sourceId,
      pairs,
      moveAt: event.movedAt ?? services.clock(),
    });
  } catch (err) {
    services.log.warn(
      { deviceId: event.deviceId, err: err instanceof Error ? err.message : String(err) },
      'house history import after a device move did not start',
    );
    return null;
  }
}

/** `house.history.import`: the owner asks for a device's Home Assistant history. */
export async function requestHouseHistoryImport(
  services: Services,
  access: BurrowAccess,
  body: HouseHistoryImportBody,
  protocolMinor?: number,
): Promise<HouseHistoryImportJobView> {
  if (!protocolKnowsHouseHistory(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const [dev] = await services.db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, body.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev) throw notFound('Device');

  const plan = await planImport(services, dev, body.sourceId, body.haEntityIds);
  if ('refused' in plan) {
    throw new ApiError('bad_request', 'Nothing to import for this device.', {
      details: { code: plan.refused },
    });
  }

  const res = ok(
    await services.pipeline.commit(
      houseHistoryImportEnqueue,
      { sourceId: plan.source.id, deviceId: dev.id, mappings: plan.mappings },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  kickHistoryImportWorker(services, plan.source.id);
  return res.job;
}

/** At start: carries on with every job left waiting or running, from its last written page. */
export async function resumePendingHistoryImports(services: Services): Promise<number> {
  if (services.schemaAccess === 'read-only') return 0;
  reopenHistoryImportWorkers(services);
  const pendingSources = await services.db
    .selectDistinct({ sourceId: houseHistoryImports.sourceId })
    .from(houseHistoryImports)
    .where(inArray(houseHistoryImports.state, ['pending', 'running']));
  for (const row of pendingSources) kickHistoryImportWorker(services, row.sourceId);
  return pendingSources.length;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-Source Serialized Worker
// ---------------------------------------------------------------------------------------------------------------

type JobOutcome = 'done' | 'failed' | 'retry' | 'later' | 'interrupted';

/** Wakes `sourceId`'s worker after `waitMs`, replacing a wake-up already set. */
function wakeWorkerLater(services: Services, st: ImportWorkerState, sourceId: string, waitMs: number): void {
  const before = st.retryTimers.get(sourceId);
  if (before) clearTimeout(before);
  const timer = setTimeout(
    () => {
      st.retryTimers.delete(sourceId);
      void kickHistoryImportWorker(services, sourceId);
    },
    Math.max(0, waitMs),
  );
  timer.unref?.();
  st.retryTimers.set(sourceId, timer);
}

/**
 * Runs `sourceId`'s jobs one after another, oldest first; a second kick while it runs joins it. A job that waits for
 * Home Assistant to write an hour (`not_before`) is left until then.
 */
function kickHistoryImportWorker(services: Services, sourceId: string): Promise<void> {
  const st = workerStateFor(services);
  if (st.closed || services.schemaAccess === 'read-only') return Promise.resolve();
  const running = st.activeBySource.get(sourceId);
  if (running) return running;
  const waiting = st.retryTimers.get(sourceId);
  if (waiting) {
    clearTimeout(waiting);
    st.retryTimers.delete(sourceId);
  }

  const loop = (async () => {
    while (!st.closed && services.schemaAccess !== 'read-only') {
      const now = services.clock();
      const open = and(
        eq(houseHistoryImports.sourceId, sourceId),
        inArray(houseHistoryImports.state, ['running', 'pending']),
      );
      const [nextJob] = await services.db
        .select()
        .from(houseHistoryImports)
        .where(and(open, or(isNull(houseHistoryImports.notBefore), lte(houseHistoryImports.notBefore, now))))
        .orderBy(asc(houseHistoryImports.createdAt))
        .limit(1);
      if (!nextJob) {
        const [later] = await services.db
          .select({ notBefore: houseHistoryImports.notBefore })
          .from(houseHistoryImports)
          .where(open)
          .orderBy(asc(houseHistoryImports.notBefore))
          .limit(1);
        if (later?.notBefore) {
          wakeWorkerLater(services, st, sourceId, later.notBefore.getTime() - services.clock().getTime());
        }
        break;
      }
      const outcome = await runOneImportJob(services, st, nextJob);
      if (outcome === 'interrupted') break;
      if (outcome === 'retry') {
        // Home Assistant is away: the source's jobs wait together and try again later.
        const waitMs = Math.min(st.retryFirstMs * 2 ** Math.max(0, nextJob.attempts), HA_STATS_RETRY_MAX_MS);
        wakeWorkerLater(services, st, sourceId, waitMs);
        break;
      }
    }
  })()
    .catch((err) => {
      services.log.warn(
        { sourceId, err: err instanceof Error ? err.message : String(err) },
        'house history import worker stopped',
      );
    })
    .finally(() => {
      st.activeBySource.delete(sourceId);
    });

  st.activeBySource.set(sourceId, loop);
  return loop;
}

function isAccessDenied(res: HaResult): boolean {
  if (res.success) return false;
  const code = res.code.toLowerCase();
  return code === 'unauthorized' || code === 'forbidden' || code === 'admin_required';
}

/** A call that didn't succeed: passing ones are retried later, Home Assistant's own refusals end the job. */
class HaCallError extends Error {
  constructor(
    readonly passing: boolean,
    message: string,
  ) {
    super(message);
  }
}

function ensureSuccess(res: HaResult, what: string): asserts res is { success: true; result: unknown } {
  if (!res.success) throw new HaCallError(PASSING_CODES.has(res.code), `${what}: ${res.code} ${res.message}`);
}

async function resolveOptionalAdminToken(
  services: Services,
  houseId: string,
  sourceId: string,
): Promise<string | null> {
  const [inv] = await services.db
    .select({
      adminTokenEnc: houseInventories.adminTokenEnc,
      adminTokenExpiresAt: houseInventories.adminTokenExpiresAt,
    })
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, sourceId)));
  if (!inv?.adminTokenEnc || !inv.adminTokenExpiresAt) return null;
  if (inv.adminTokenExpiresAt.getTime() <= services.clock().getTime()) return null;
  return openInventoryAdminToken(services.custody, houseId, sourceId, inv.adminTokenEnc);
}

async function writeJob(
  services: Services,
  jobId: string,
  patch: Partial<typeof houseHistoryImports.$inferInsert>,
): Promise<void> {
  await outsideCommandScope(() =>
    services.pipeline.transactAccount(async (tx) => {
      await tx
        .update(houseHistoryImports)
        .set({ ...patch, updatedAt: services.clock() })
        .where(eq(houseHistoryImports.id, jobId));
    }),
  );
}

async function failJob(
  services: Services,
  jobId: string,
  errorCode: HouseHistoryImportError,
  errorDetail: string,
): Promise<'failed'> {
  await writeJob(services, jobId, {
    state: 'failed',
    errorCode,
    errorDetail: errorDetail.slice(0, 300),
    completedAt: services.clock(),
  });
  return 'failed';
}

/** The statistic types a page asks for: a measurement's mean, min and max, a total's sum, state and change. */
function pageTypes(statKind: HouseHistoryImportSensorState['statKind']): string[] {
  return statKind === 'total' ? ['sum', 'state', 'change'] : ['mean', 'min', 'max'];
}

function rowsOf(res: { result: unknown }, statisticId: string): RawHaStatisticRow[] {
  const byId = res.result && typeof res.result === 'object' ? (res.result as Record<string, unknown>) : {};
  const rows = byId[statisticId];
  return Array.isArray(rows) ? (rows as RawHaStatisticRow[]) : [];
}

function pause(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

/**
 * How an older part of a bucket merges into the stored, newer one: the mean weighted by the time each part covered,
 * the wider min and max, the change and covered time added up; the stored row keeps its own sum and state.
 */
function mergeOlderPartSet(table: typeof houseHistoryShort | typeof houseHistoryHourly) {
  return {
    mean: sql`CASE
      WHEN ${table.mean} IS NOT NULL AND excluded.mean IS NOT NULL THEN
        (${table.mean} * GREATEST(${table.coveredMs}, 1) + excluded.mean * GREATEST(excluded.covered_ms, 1))
          / (GREATEST(${table.coveredMs}, 1) + GREATEST(excluded.covered_ms, 1))
      ELSE COALESCE(${table.mean}, excluded.mean) END`,
    min: sql`LEAST(${table.min}, excluded.min)`,
    max: sql`GREATEST(${table.max}, excluded.max)`,
    sum: sql`COALESCE(${table.sum}, excluded.sum)`,
    state: sql`COALESCE(${table.state}, excluded.state)`,
    change: sql`CASE WHEN ${table.change} IS NULL AND excluded.change IS NULL THEN NULL
      ELSE COALESCE(${table.change}, 0) + COALESCE(excluded.change, 0) END`,
    samples: sql`${table.samples} + excluded.samples`,
    coveredMs: sql`LEAST(${table.coveredMs} + excluded.covered_ms, ${HOUR_MS})`,
    updatedAt: sql`excluded.updated_at`,
  };
}

/**
 * The part of the move's hour before the move, from Home Assistant's row for that hour (`haRow`), added to what
 * Whombat recorded after it. Nothing changes when Whombat already has a reading from before the move.
 */
async function mergeMoveHour(
  tx: Parameters<Parameters<Services['pipeline']['transactAccount']>[0]>[0],
  services: Services,
  mapping: HouseHistoryImportSensorState,
  moveAtMs: number,
  haRow: NormalizedHaHourRow,
): Promise<boolean> {
  const hourStartMs = bucketStartMs(moveAtMs, HOUR_MS);
  const hourStart = new Date(hourStartMs);
  const hourEnd = new Date(hourStartMs + HOUR_MS);
  const beforeMoveBucket = new Date(bucketStartMs(moveAtMs, HOUSE_HISTORY_SHORT_BUCKET_MS));
  const haCoveredMs = Math.max(0, moveAtMs - hourStartMs);
  if (haCoveredMs === 0) return false;

  const [counts] = await tx
    .select({
      before: sql<number>`count(*) FILTER (WHERE ${houseHistoryShort.bucketStart} < ${tsParam(beforeMoveBucket)})::int`,
      all: sql<number>`count(*)::int`,
    })
    .from(houseHistoryShort)
    .where(
      and(
        eq(houseHistoryShort.capabilityId, mapping.capabilityId),
        gte(houseHistoryShort.bucketStart, hourStart),
        lt(houseHistoryShort.bucketStart, hourEnd),
      ),
    );
  if ((counts?.before ?? 0) > 0) return false;

  const now = services.clock();
  const part = {
    capabilityId: mapping.capabilityId,
    bucketStart: hourStart,
    statKind: haRow.statKind,
    unit: haRow.unit,
    mean: haRow.mean,
    min: haRow.min,
    max: haRow.max,
    // Home Assistant's counter is not the one the device counts on now: only how much it went up comes along.
    sum: null,
    state: null,
    change: haRow.change,
    samples: 0,
    coveredMs: haCoveredMs,
    updatedAt: now,
  };

  if ((counts?.all ?? 0) > 0) {
    // Whombat's 5-minute rows of the hour are still kept: the older part joins them and the hour is made again.
    await tx
      .insert(houseHistoryShort)
      .values(part)
      .onConflictDoUpdate({
        target: [houseHistoryShort.capabilityId, houseHistoryShort.bucketStart],
        set: mergeOlderPartSet(houseHistoryShort),
        setWhere: sql`${houseHistoryShort.statKind} = excluded.stat_kind AND ${houseHistoryShort.unit} = excluded.unit`,
      });
    await tx.execute(rollUpHoursStatement(hourStartMs, hourStartMs + HOUR_MS, now, false));
    return true;
  }

  const [stored] = await tx
    .select({ origin: houseHistoryHourly.origin })
    .from(houseHistoryHourly)
    .where(
      and(
        eq(houseHistoryHourly.capabilityId, mapping.capabilityId),
        eq(houseHistoryHourly.bucketStart, hourStart),
      ),
    );
  if (stored?.origin === 'ha_import') return false;
  await tx
    .insert(houseHistoryHourly)
    .values({ ...part, origin: stored ? ('whombat' as const) : ('ha_import' as const) })
    .onConflictDoUpdate({
      target: [houseHistoryHourly.capabilityId, houseHistoryHourly.bucketStart],
      set: mergeOlderPartSet(houseHistoryHourly),
      setWhere: sql`${houseHistoryHourly.statKind} = excluded.stat_kind AND ${houseHistoryHourly.unit} = excluded.unit`,
    });
  return true;
}

async function runOneImportJob(
  services: Services,
  workerState: ImportWorkerState,
  job: typeof houseHistoryImports.$inferSelect,
): Promise<JobOutcome> {
  const [src] = await services.db.select().from(houseSources).where(eq(houseSources.id, job.sourceId));
  if (!src?.enabled || src.engine !== 'homeassistant' || !src.connectionId) {
    return failJob(services, job.id, 'source_unavailable', 'The Home Assistant source is off or gone.');
  }
  const [conn] = await services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, src.connectionId));
  if (conn?.catalogId !== 'homeassistant' || conn.status !== 'active') {
    return failJob(services, job.id, 'source_unavailable', 'The Home Assistant connection is not active.');
  }

  if (job.state === 'pending') {
    await writeJob(services, job.id, {
      state: 'running',
      notBefore: null,
      startedAt: job.startedAt ?? services.clock(),
    });
  }

  const mappings: HouseHistoryImportSensorState[] = job.mappings.map((m) => ({ ...m }));
  const moveAtMs = job.moveAt ? job.moveAt.getTime() : null;
  // A moved device's own history starts in the hour it moved; the hours before it are Home Assistant's.
  const importEndMs = bucketStartMs(moveAtMs ?? services.clock().getTime(), HOUR_MS);
  const earliestMs = Date.parse(HA_STATS_EARLIEST_PROBE_ISO);
  const totals = () => ({
    importedHours: mappings.reduce((acc, m) => acc + m.importedHours, 0),
    skippedOverlapHours: mappings.reduce((acc, m) => acc + m.skippedOverlapHours, 0),
  });
  const saveProgress = () => writeJob(services, job.id, { state: 'running', mappings, ...totals() });

  const runOnSocket = async (ha: HaLive): Promise<'done' | 'later' | 'interrupted' | 'access_denied'> => {
    const listRes = await ha.call('recorder/list_statistic_ids', {}, HA_STATS_CALL_TIMEOUT_MS);
    if (isAccessDenied(listRes)) return 'access_denied';
    ensureSuccess(listRes, 'recorder/list_statistic_ids');
    const metaById = new Map<string, ParsedHaStatisticIdMeta>();
    for (const item of Array.isArray(listRes.result) ? listRes.result : []) {
      if (!item || typeof item !== 'object') continue;
      const parsed = parseHaStatisticIdMeta(item as RawHaStatisticIdMeta);
      if (parsed) metaById.set(parsed.statisticId, parsed);
    }

    /** The sensor's reply unit and the `units` to ask for, or why it can't come over. */
    const unitsFor = (
      mapping: HouseHistoryImportSensorState,
    ): { haUnit: string; units: Record<string, unknown> } | HouseHistoryImportSensorState['error'] => {
      const haMeta = metaById.get(mapping.haEntityId);
      if (!haMeta) return 'not_found';
      // A counter needs Home Assistant's sum, a reading its mean: the other kind can't become this history.
      if (mapping.statKind === 'total' ? !haMeta.hasSum : !haMeta.hasMean) return 'incompatible_kind';
      const reply = haStatisticsReplyUnit(haMeta);
      const haUnit = reply.unit ?? mapping.targetUnit;
      if (!unitsCompatible(haUnit, mapping.targetUnit)) return 'incompatible_unit';
      return { haUnit, units: reply.units ? { units: reply.units } : {} };
    };

    /** Hourly rows of `mapping` in `[startMs, endMs)`, with the hour before for a counter's previous sum. */
    const readHours = async (
      mapping: HouseHistoryImportSensorState,
      how: { haUnit: string; units: Record<string, unknown> },
      startMs: number,
      endMs: number,
    ): Promise<{ all: NormalizedHaHourRow[]; inRange: NormalizedHaHourRow[] } | 'access_denied' | null> => {
      const res = await ha.call(
        'recorder/statistics_during_period',
        {
          start_time: new Date(startMs - HOUR_MS).toISOString(),
          end_time: new Date(endMs).toISOString(),
          statistic_ids: [mapping.haEntityId],
          period: 'hour',
          types: pageTypes(mapping.statKind),
          ...how.units,
        },
        HA_STATS_CALL_TIMEOUT_MS,
      );
      if (isAccessDenied(res)) return 'access_denied';
      ensureSuccess(res, 'recorder/statistics_during_period');
      const normalized = normalizeHaStatisticRows(rowsOf(res, mapping.haEntityId), {
        statKind: mapping.statKind,
        haUnit: how.haUnit,
        targetUnit: mapping.targetUnit,
        prevHaSum: null,
        prevHaState: null,
      });
      if (!normalized) return null;
      return {
        all: normalized.rows,
        inRange: normalized.rows.filter((r) => r.bucketStartMs >= startMs && r.bucketStartMs < endMs),
      };
    };

    /**
     * After an empty page: where older history ends, from one monthly read of everything before `beforeMs` (null:
     * there is none). Home Assistant answers it from the rows it has, so it costs nothing when there are none.
     */
    const olderHistoryEndMs = async (
      mapping: HouseHistoryImportSensorState,
      how: { units: Record<string, unknown> },
      beforeMs: number,
    ): Promise<number | null | 'access_denied'> => {
      const res = await ha.call(
        'recorder/statistics_during_period',
        {
          start_time: HA_STATS_EARLIEST_PROBE_ISO,
          end_time: new Date(beforeMs).toISOString(),
          statistic_ids: [mapping.haEntityId],
          period: 'month',
          types: mapping.statKind === 'total' ? ['sum'] : ['mean'],
          ...how.units,
        },
        HA_STATS_CALL_TIMEOUT_MS,
      );
      if (isAccessDenied(res)) return 'access_denied';
      if (!res.success) {
        if (PASSING_CODES.has(res.code))
          throw new HaCallError(true, `recorder/statistics_during_period: ${res.code}`);
        // A Home Assistant that refuses the monthly period has shown all it will.
        return null;
      }
      let newestEndMs: number | null = null;
      for (const row of rowsOf(res, mapping.haEntityId)) {
        const startMs = parseHaStatTimestampMs(row.start);
        if (startMs === null) continue;
        const endMs = parseHaStatTimestampMs(row.end) ?? startMs + 31 * 24 * HOUR_MS;
        if (newestEndMs === null || endMs > newestEndMs) newestEndMs = endMs;
      }
      return newestEndMs === null ? null : Math.min(bucketStartMs(newestEndMs, HOUR_MS) + HOUR_MS, beforeMs);
    };

    for (const mapping of mappings) {
      if (workerState.closed) return 'interrupted';
      if (mapping.done) continue;

      const how = unitsFor(mapping);
      if (how === null || typeof how === 'string') {
        mapping.done = true;
        mapping.moveHourDone = true;
        mapping.error = how;
        await saveProgress();
        continue;
      }
      mapping.haUnit = how.haUnit;

      if (!mapping.rangeEnd || !mapping.cursorAt) {
        mapping.rangeEnd = new Date(importEndMs).toISOString();
        mapping.cursorAt = mapping.rangeEnd;
        await saveProgress();
      }

      // Newest page first, back to where Home Assistant's history starts.
      let pages = 0;
      while (!mapping.done) {
        if (workerState.closed) return 'interrupted';
        const pageEndMs = Date.parse(mapping.cursorAt ?? '');
        if (!Number.isFinite(pageEndMs) || pageEndMs <= earliestMs || pages >= HA_STATS_MAX_PAGES) {
          mapping.done = true;
          await saveProgress();
          break;
        }
        const pageStartMs = Math.max(pageEndMs - workerState.pageSpanMs, earliestMs);
        const page = await readHours(mapping, how, pageStartMs, pageEndMs);
        if (page === 'access_denied') return 'access_denied';
        if (page === null) {
          mapping.done = true;
          mapping.error = 'incompatible_unit';
          await saveProgress();
          break;
        }
        pages += 1;

        let nextCursorMs: number | null = pageStartMs;
        if (page.all.length === 0) {
          const older = await olderHistoryEndMs(mapping, how, pageStartMs);
          if (older === 'access_denied') return 'access_denied';
          nextCursorMs = older;
        }

        // The page's hours and its checkpoint are written together, so a restart never repeats or skips one.
        await outsideCommandScope(() =>
          services.pipeline.transactAccount(async (tx) => {
            const pageRows = page.inRange;
            const ownHours =
              pageRows.length > 0
                ? await tx
                    .select({ bucketStart: houseHistoryHourly.bucketStart })
                    .from(houseHistoryHourly)
                    .where(
                      and(
                        eq(houseHistoryHourly.capabilityId, mapping.capabilityId),
                        eq(houseHistoryHourly.origin, 'whombat'),
                        gte(houseHistoryHourly.bucketStart, new Date(pageStartMs)),
                        lt(houseHistoryHourly.bucketStart, new Date(pageEndMs)),
                      ),
                    )
                : [];
            const own = new Set(ownHours.map((r) => r.bucketStart.getTime()));
            const toWrite = pageRows.filter((r) => !own.has(r.bucketStartMs));

            const [capExists] = await tx
              .select({ id: houseCapabilities.id })
              .from(houseCapabilities)
              .where(eq(houseCapabilities.id, mapping.capabilityId));

            let written = 0;
            if (capExists) {
              const now = services.clock();
              for (let i = 0; i < toWrite.length; i += UPSERT_CHUNK_SIZE) {
                const chunk = toWrite.slice(i, i + UPSERT_CHUNK_SIZE);
                await tx
                  .insert(houseHistoryHourly)
                  .values(
                    chunk.map((r) => ({
                      capabilityId: mapping.capabilityId,
                      bucketStart: new Date(r.bucketStartMs),
                      statKind: r.statKind,
                      unit: r.unit,
                      mean: r.mean,
                      min: r.min,
                      max: r.max,
                      sum: r.sum,
                      state: r.state,
                      change: r.change,
                      samples: 0,
                      // Home Assistant's hourly mean covers its whole hour.
                      coveredMs: r.statKind === 'measurement' ? HOUR_MS : 0,
                      origin: 'ha_import' as const,
                      updatedAt: now,
                    })),
                  )
                  .onConflictDoUpdate({
                    target: [houseHistoryHourly.capabilityId, houseHistoryHourly.bucketStart],
                    set: {
                      statKind: sql`excluded.stat_kind`,
                      unit: sql`excluded.unit`,
                      mean: sql`excluded.mean`,
                      min: sql`excluded.min`,
                      max: sql`excluded.max`,
                      sum: sql`excluded.sum`,
                      state: sql`excluded.state`,
                      change: sql`excluded.change`,
                      coveredMs: sql`excluded.covered_ms`,
                      updatedAt: sql`excluded.updated_at`,
                    },
                    // An hour Whombat wrote meanwhile stays Whombat's.
                    setWhere: sql`${houseHistoryHourly.origin} = 'ha_import'`,
                  });
                written += chunk.length;
              }
            }

            const oldest = pageRows[0]?.bucketStartMs;
            if (oldest !== undefined) {
              const known = mapping.rangeStart ? Date.parse(mapping.rangeStart) : Number.POSITIVE_INFINITY;
              if (oldest < known) mapping.rangeStart = new Date(oldest).toISOString();
            }
            mapping.cursorAt =
              nextCursorMs === null ? mapping.cursorAt : new Date(nextCursorMs).toISOString();
            mapping.importedHours += written;
            mapping.skippedOverlapHours += pageRows.length - toWrite.length;
            mapping.done = nextCursorMs === null || nextCursorMs <= earliestMs || !capExists;
            if (!capExists) mapping.moveHourDone = true;

            await tx
              .update(houseHistoryImports)
              .set({ state: 'running', mappings, ...totals(), updatedAt: services.clock() })
              .where(eq(houseHistoryImports.id, job.id));
          }),
        );

        if (workerState.onAfterPage) {
          await workerState.onAfterPage({
            jobId: job.id,
            capabilityId: mapping.capabilityId,
            pageStartMs,
            pageEndMs,
          });
        }
        if (!mapping.done) await pause(workerState.pagePauseMs);
      }
    }

    // A device that moved: the part of its move's hour before the move, once Home Assistant has written that hour.
    if (moveAtMs !== null && mappings.some((m) => !m.moveHourDone)) {
      const moveHourStartMs = bucketStartMs(moveAtMs, HOUR_MS);
      const readyAtMs = moveHourStartMs + HOUR_MS + HA_STATS_HOUR_COMPILED_MS;
      if (services.clock().getTime() < readyAtMs) {
        await writeJob(services, job.id, {
          state: 'pending',
          mappings,
          ...totals(),
          notBefore: new Date(readyAtMs),
        });
        return 'later';
      }
      for (const mapping of mappings) {
        if (workerState.closed) return 'interrupted';
        if (mapping.moveHourDone) continue;
        const how = unitsFor(mapping);
        let haRow: NormalizedHaHourRow | undefined;
        if (how !== null && typeof how !== 'string') {
          const hour = await readHours(mapping, how, moveHourStartMs, moveHourStartMs + HOUR_MS);
          if (hour === 'access_denied') return 'access_denied';
          haRow = hour?.inRange[0];
        }
        await outsideCommandScope(() =>
          services.pipeline.transactAccount(async (tx) => {
            if (haRow) {
              const [capExists] = await tx
                .select({ id: houseCapabilities.id })
                .from(houseCapabilities)
                .where(eq(houseCapabilities.id, mapping.capabilityId));
              if (capExists && (await mergeMoveHour(tx, services, mapping, moveAtMs, haRow))) {
                mapping.importedHours += 1;
              }
            }
            mapping.moveHourDone = true;
            await tx
              .update(houseHistoryImports)
              .set({ state: 'running', mappings, ...totals(), updatedAt: services.clock() })
              .where(eq(houseHistoryImports.id, job.id));
          }),
        );
      }
    }

    if (workerState.closed) return 'interrupted';
    await writeJob(services, job.id, {
      state: 'done',
      mappings,
      ...totals(),
      attempts: 0,
      errorCode: null,
      errorDetail: null,
      notBefore: null,
      completedAt: services.clock(),
    });
    return 'done';
  };

  try {
    const pool = haLivePoolFor(services);
    let outcome = await pool.withReadSocket(conn, HA_STATS_SOCKET_TIMEOUT_MS, runOnSocket);
    if (outcome === 'access_denied') {
      // Statistics are readable by any user; a Home Assistant that limits them may still answer the inventory's token.
      const adminToken = await resolveOptionalAdminToken(services, job.houseId, job.sourceId);
      if (adminToken) {
        outcome = await pool.withReadSocket(conn, HA_STATS_SOCKET_TIMEOUT_MS, runOnSocket, {
          accessToken: adminToken,
        });
      }
    }
    if (outcome === 'access_denied') {
      return failJob(services, job.id, 'access_denied', 'Home Assistant refused to share its statistics.');
    }
    return outcome;
  } catch (err) {
    if (workerState.closed) return 'interrupted';
    const message = err instanceof Error ? err.message : String(err);
    const passing = !(err instanceof HaCallError) || err.passing;
    if (passing && job.attempts + 1 < HA_STATS_MAX_ATTEMPTS) {
      await writeJob(services, job.id, {
        state: 'pending',
        attempts: job.attempts + 1,
        errorCode: 'source_unavailable',
        errorDetail: message.slice(0, 300),
      });
      return 'retry';
    }
    return failJob(services, job.id, passing ? 'source_unavailable' : 'source_refused', message);
  }
}
