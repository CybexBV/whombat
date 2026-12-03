/**
 * Importing Home Assistant's long-term statistics as a capability's history.
 *
 * - Started when a device moves off Home Assistant (`onHouseDeviceMoved`, which calls `importHaStatistics`) and on the
 *   owner's request for any matched sensor (`house.history.import`). A job is a row of `house_history_imports`, made
 *   through the commit pipeline, with one checkpoint per sensor.
 * - Reads `recorder/list_statistic_ids` and `recorder/statistics_during_period` (hourly) over a short-lived 32 MiB read
 *   socket of its own, never the live socket the triggers share, in pages of 30 days, after one monthly read that finds
 *   where the sensor's history starts.
 * - Every page is converted into the capability's own unit and written together with its checkpoint, so a restart
 *   carries on from the last page. An hour Whombat recorded itself is never replaced: overlap keeps Whombat's.
 * - One job at a time per Home Assistant source. When Home Assistant is away the job waits and tries again a few
 *   times; a refusal ends it, and asking again later carries on from its checkpoints.
 */
import {
  bucketStartMs,
  classifyCapabilityStatKind,
  describeUnit,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HouseDeviceId,
  type HouseHistoryImportBody,
  type HouseHistoryImportError,
  type HouseHistoryImportJobView,
  HouseHistoryImportSensorState,
  HouseSourceId,
  haStatisticsReplyUnit,
  newId,
  normalizeHaStatisticRows,
  type ParsedHaStatisticIdMeta,
  parseHaStatisticIdMeta,
  parseHaStatTimestampMs,
  type RawHaStatisticIdMeta,
  type RawHaStatisticRow,
  unitsCompatible,
} from '@whombat/core';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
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
import { openInventoryAdminToken } from './ha-inventory';
import { toHistoryImportJobView } from './history-reads';

/** Hours read per call: 30 days, 720 rows of one statistic, well inside the read socket's limit. */
export const HA_STATS_DEFAULT_PAGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Runs that stop on a passing error before a job fails for good. */
export const HA_STATS_MAX_ATTEMPTS = 5;
const HA_STATS_RETRY_FIRST_MS = 60_000;
const HA_STATS_RETRY_MAX_MS = 30 * 60_000;
const HA_STATS_FALLBACK_LOOKBACK_MS = 5 * 365 * 24 * 60 * 60 * 1000;
const HA_STATS_SOCKET_TIMEOUT_MS = 25_000;
const HA_STATS_CALL_TIMEOUT_MS = 20_000;
const HA_STATS_EARLIEST_PROBE_ISO = '2000-01-01T00:00:00.000Z';
const UPSERT_CHUNK_SIZE = 500;
/** Errors of the socket itself (Home Assistant away or slow), worth another try later. */
const PASSING_CODES = new Set(['timeout', 'closed', 'not_sent']);

interface ImportWorkerState {
  closed: boolean;
  activeBySource: Map<string, Promise<void>>;
  retryTimers: Map<string, NodeJS.Timeout>;
  pageSpanMs: number;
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
      retryFirstMs: HA_STATS_RETRY_FIRST_MS,
      onAfterPage: null,
    };
    workerStates.set(services, state);
  }
  return state;
}

/** Tests only: the page span, the first retry's wait, and a hook after each page (to stop midway, as a restart). */
export function setHistoryImportOptionsForTest(
  services: Services,
  options: {
    pageSpanMs?: number;
    retryFirstMs?: number;
    onAfterPage?: ImportWorkerState['onAfterPage'];
  },
): void {
  const st = workerStateFor(services);
  if (options.pageSpanMs !== undefined) st.pageSpanMs = options.pageSpanMs;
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

    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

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

    // A job already waiting or running for this device is the answer.
    const [active] = await tx
      .select()
      .from(houseHistoryImports)
      .where(and(forDevice, inArray(houseHistoryImports.state, ['pending', 'running'])))
      .orderBy(asc(houseHistoryImports.createdAt))
      .limit(1);
    if (active) return { job: toHistoryImportJobView(active), reused: true };

    // Asking again after a stopped job for the same sensors carries on from its checkpoints.
    const [lastFailed] = await tx
      .select()
      .from(houseHistoryImports)
      .where(and(forDevice, eq(houseHistoryImports.state, 'failed')))
      .orderBy(desc(houseHistoryImports.createdAt))
      .limit(1);
    if (lastFailed && sameSensors(lastFailed.mappings, input.mappings)) {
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

function matchDeviceCapabilitiesToHaEntities(
  caps: readonly (typeof houseCapabilities.$inferSelect)[],
  sourceTempUnit: 'C' | 'F',
  haEntityIds?: readonly string[],
): HouseHistoryImportSensorState[] {
  const numericCaps = caps
    .map((cap) => {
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
    lastHaSum: null,
    lastHaState: null,
    importedHours: 0,
    skippedOverlapHours: 0,
    done: false,
    error: null,
  });

  if (!haEntityIds || haEntityIds.length === 0) {
    const out: HouseHistoryImportSensorState[] = [];
    for (const item of numericCaps) {
      if (item.cap.entityId) out.push(toState(item, item.cap.entityId));
    }
    return out;
  }

  const uniqueRequested = [...new Set(haEntityIds.map((e) => e.trim()).filter(Boolean))];
  const usedCapIds = new Set<string>();
  const unmatchedEntities: string[] = [];
  const out: HouseHistoryImportSensorState[] = [];

  // Pass 1: exact `entity_id` match on the device's capabilities.
  for (const eid of uniqueRequested) {
    const exact = numericCaps.find((item) => !usedCapIds.has(item.cap.id) && item.cap.entityId === eid);
    if (exact) {
      usedCapIds.add(exact.cap.id);
      out.push(toState(exact, eid));
    } else {
      unmatchedEntities.push(eid);
    }
  }

  // Pass 2: for moved native devices where `entityId` changed or cleared, match by unit family & device class.
  for (const eid of unmatchedEntities) {
    const remaining = numericCaps.filter((item) => !usedCapIds.has(item.cap.id));
    if (remaining.length === 0) break;

    const only = remaining[0];
    if (only && remaining.length === 1 && unmatchedEntities.length === 1) {
      usedCapIds.add(only.cap.id);
      out.push(toState(only, eid));
      continue;
    }

    const hint = hintFamilyFromEntityId(eid);
    let best: (typeof numericCaps)[number] | undefined;

    if (hint.deviceClass) {
      best = remaining.find((item) => item.cap.meta.deviceClass?.toLowerCase() === hint.deviceClass);
    }
    if (!best && hint.family) {
      best = remaining.find((item) => describeUnit(item.classified.canonicalUnit)?.family === hint.family);
    }
    if (!best && hint.statKind) {
      best = remaining.find((item) => item.classified.statKind === hint.statKind);
    }

    if (best) {
      usedCapIds.add(best.cap.id);
      out.push(toState(best, eid));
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
  const mappings = matchDeviceCapabilitiesToHaEntities(
    caps,
    devSource?.temperatureUnit ?? source.temperatureUnit,
    haEntityIds,
  );
  if (mappings.length === 0) return { refused: 'no_matching_sensors' };
  return { source, mappings };
}

/**
 * Imports Home Assistant's long-term hourly statistics for `deviceId`'s sensors (all of its matched sensors, or the
 * ones named by `haEntityIds`, which may be the Home Assistant entities of a device that moved away from it). Returns
 * the job, or null when there is no Home Assistant source or no sensor to import. Never throws for a missing source.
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

  const plan = await planImport(services, dev, options.sourceId, haEntityIds);
  if ('refused' in plan) return null;

  const actorId = options.actorId ?? (await smartHomePrincipal.ensure(services, house.burrowId));
  const committed = await services.pipeline.commit(
    houseHistoryImportEnqueue,
    { sourceId: plan.source.id, deviceId: dev.id, mappings: plan.mappings },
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
  /** The Home Assistant entity ids the device had before the move. */
  haEntityIds: readonly string[];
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
  if (event.haEntityIds.length === 0) return null;
  try {
    return await importHaStatistics(services, event.deviceId, event.haEntityIds, {
      sourceId: event.sourceId,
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

type JobOutcome = 'done' | 'failed' | 'retry' | 'interrupted';

/** Runs `sourceId`'s jobs one after another, oldest first; a second kick while it runs joins it. */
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
      const [nextJob] = await services.db
        .select()
        .from(houseHistoryImports)
        .where(
          and(
            eq(houseHistoryImports.sourceId, sourceId),
            inArray(houseHistoryImports.state, ['running', 'pending']),
          ),
        )
        .orderBy(asc(houseHistoryImports.createdAt))
        .limit(1);
      if (!nextJob) break;
      const outcome = await runOneImportJob(services, st, nextJob);
      if (outcome === 'interrupted') break;
      if (outcome === 'retry') {
        // Home Assistant is away: the source's jobs wait together and try again later.
        const waitMs = Math.min(st.retryFirstMs * 2 ** Math.max(0, nextJob.attempts), HA_STATS_RETRY_MAX_MS);
        const timer = setTimeout(() => {
          st.retryTimers.delete(sourceId);
          void kickHistoryImportWorker(services, sourceId);
        }, waitMs);
        timer.unref?.();
        st.retryTimers.set(sourceId, timer);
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
    await writeJob(services, job.id, { state: 'running', startedAt: job.startedAt ?? services.clock() });
  }

  const mappings: HouseHistoryImportSensorState[] = job.mappings.map((m) => ({ ...m }));
  const cutoffMs = bucketStartMs(services.clock().getTime(), HOUSE_HISTORY_HOURLY_BUCKET_MS);
  const cutoffIso = new Date(cutoffMs).toISOString();
  const totals = () => ({
    importedHours: mappings.reduce((acc, m) => acc + m.importedHours, 0),
    skippedOverlapHours: mappings.reduce((acc, m) => acc + m.skippedOverlapHours, 0),
  });
  const saveProgress = () => writeJob(services, job.id, { state: 'running', mappings, ...totals() });

  const runOnSocket = async (ha: HaLive): Promise<'done' | 'interrupted' | 'access_denied'> => {
    const listRes = await ha.call('recorder/list_statistic_ids', {}, HA_STATS_CALL_TIMEOUT_MS);
    if (isAccessDenied(listRes)) return 'access_denied';
    ensureSuccess(listRes, 'recorder/list_statistic_ids');
    const metaById = new Map<string, ParsedHaStatisticIdMeta>();
    for (const item of Array.isArray(listRes.result) ? listRes.result : []) {
      if (!item || typeof item !== 'object') continue;
      const parsed = parseHaStatisticIdMeta(item as RawHaStatisticIdMeta);
      if (parsed) metaById.set(parsed.statisticId, parsed);
    }

    for (const mapping of mappings) {
      if (workerState.closed) return 'interrupted';
      if (mapping.done) continue;

      const haMeta = metaById.get(mapping.haEntityId);
      if (!haMeta) {
        mapping.done = true;
        mapping.error = 'not_found';
        await saveProgress();
        continue;
      }
      // A counter needs Home Assistant's sum, a reading its mean: the other kind can't become this history.
      if (mapping.statKind === 'total' ? !haMeta.hasSum : !haMeta.hasMean) {
        mapping.done = true;
        mapping.error = 'incompatible_kind';
        await saveProgress();
        continue;
      }
      const reply = haStatisticsReplyUnit(haMeta);
      const haUnit = reply.unit ?? mapping.targetUnit;
      mapping.haUnit = haUnit;
      if (!unitsCompatible(haUnit, mapping.targetUnit)) {
        mapping.done = true;
        mapping.error = 'incompatible_unit';
        await saveProgress();
        continue;
      }
      const units = reply.units ? { units: reply.units } : {};

      // One monthly read finds where the history starts, so years of it take no empty pages.
      if (!mapping.rangeStart || !mapping.rangeEnd || !mapping.cursorAt) {
        const monthRes = await ha.call(
          'recorder/statistics_during_period',
          {
            start_time: HA_STATS_EARLIEST_PROBE_ISO,
            end_time: cutoffIso,
            statistic_ids: [mapping.haEntityId],
            period: 'month',
            types: mapping.statKind === 'total' ? ['sum'] : ['mean'],
            ...units,
          },
          HA_STATS_CALL_TIMEOUT_MS,
        );
        if (isAccessDenied(monthRes)) return 'access_denied';
        let startMs: number;
        if (monthRes.success) {
          let minMs: number | null = null;
          for (const row of rowsOf(monthRes, mapping.haEntityId)) {
            const ts = parseHaStatTimestampMs(row.start);
            if (ts !== null && (minMs === null || ts < minMs)) minMs = ts;
          }
          if (minMs === null || minMs >= cutoffMs) {
            mapping.done = true;
            await saveProgress();
            continue;
          }
          startMs = minMs;
        } else if (PASSING_CODES.has(monthRes.code)) {
          throw new HaCallError(true, `recorder/statistics_during_period: ${monthRes.code}`);
        } else {
          // A Home Assistant that refuses the monthly period is read in hourly pages over the last five years.
          startMs = cutoffMs - HA_STATS_FALLBACK_LOOKBACK_MS;
        }
        mapping.rangeStart = new Date(bucketStartMs(startMs, HOUSE_HISTORY_HOURLY_BUCKET_MS)).toISOString();
        mapping.rangeEnd = cutoffIso;
        mapping.cursorAt = mapping.rangeStart;
        await saveProgress();
      }

      const rangeEndMs = Date.parse(mapping.rangeEnd);
      while (!mapping.done) {
        if (workerState.closed) return 'interrupted';
        const pageStartMs = Date.parse(mapping.cursorAt);
        if (!Number.isFinite(pageStartMs) || pageStartMs >= rangeEndMs) {
          mapping.done = true;
          await saveProgress();
          break;
        }
        const pageEndMs = Math.min(pageStartMs + workerState.pageSpanMs, rangeEndMs);
        const pageRes = await ha.call(
          'recorder/statistics_during_period',
          {
            start_time: new Date(pageStartMs).toISOString(),
            end_time: new Date(pageEndMs).toISOString(),
            statistic_ids: [mapping.haEntityId],
            period: 'hour',
            types: pageTypes(mapping.statKind),
            ...units,
          },
          HA_STATS_CALL_TIMEOUT_MS,
        );
        if (isAccessDenied(pageRes)) return 'access_denied';
        ensureSuccess(pageRes, 'recorder/statistics_during_period');

        const normalized = normalizeHaStatisticRows(rowsOf(pageRes, mapping.haEntityId), {
          statKind: mapping.statKind,
          haUnit,
          targetUnit: mapping.targetUnit,
          prevHaSum: mapping.lastHaSum,
          prevHaState: mapping.lastHaState,
        });
        if (!normalized) {
          mapping.done = true;
          mapping.error = 'incompatible_unit';
          await saveProgress();
          break;
        }
        const pageRows = normalized.rows.filter(
          (r) => r.bucketStartMs >= pageStartMs && r.bucketStartMs < pageEndMs,
        );

        // The page's hours and its checkpoint are written together, so a restart never repeats or skips one.
        await outsideCommandScope(() =>
          services.pipeline.transactAccount(async (tx) => {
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
                      houseId: job.houseId,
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
                      coveredMs: r.statKind === 'measurement' ? HOUSE_HISTORY_HOURLY_BUCKET_MS : 0,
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

            mapping.cursorAt = new Date(pageEndMs).toISOString();
            mapping.lastHaSum = normalized.lastHaSum;
            mapping.lastHaState = normalized.lastHaState;
            mapping.importedHours += written;
            mapping.skippedOverlapHours += pageRows.length - toWrite.length;
            mapping.done = pageEndMs >= rangeEndMs || !capExists;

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
