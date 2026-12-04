/**
 * Reads of House history and energy (session minor 59):
 * - `house.history`: one capability's history over a range, in 5-minute, hourly or daily points (daily ones are rolled
 *   up from the hourly rows in the house's time zone by Postgres), paged by the start of the last point and kept under
 *   48 KiB.
 * - `house.energy`: the house's energy for a local day, week, month or year from the hourly rows, grouped by Postgres
 *   into the period's buckets; devices paged.
 * - `house.history.imports`: the owner's Home Assistant statistics imports.
 *
 * The owner sees everything; a member with `see` sees the history of what House shows them and nothing else
 * ("not found"), and the house's grid, solar and battery figures only with `technical`.
 */
import {
  aggregateHouseEnergy,
  allEnergyPickIds,
  bucketStartMs,
  buildEnergyPeriodSpec,
  classifyCapability,
  classifyCapabilityStatKind,
  convertHistoryPointForDisplay,
  detectVictronFlowPowerFallback,
  displayUnitForHistory,
  type EnergyCapabilityCandidate,
  type EnergyRow,
  energyGroupFormat,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HOUSE_HISTORY_MAX_BYTES,
  HOUSE_HISTORY_SHORT_BUCKET_MS,
  HOUSE_HISTORY_SHORT_RETENTION_MS,
  type HouseCapabilityHistoryResponse,
  type HouseEnergyPeriod,
  type HouseEnergyResponse,
  type HouseHaEnergyPrefs,
  type HouseHistoryImportJobView,
  type HouseHistoryImportsResponse,
  type HouseHistoryPoint,
  type HouseHistoryRange,
  type HouseHistoryResolution,
  type HouseHistoryResolutionQuery,
  type HouseHistoryStatKind,
  type HouseHistorySummary,
  type HouseTempUnit,
  type HouseViewer,
  houseTimeZoneOrUtc,
  selectEnergyCapabilities,
  trimHistoryPointsToByteBudget,
  viewerCanSeeCapability,
} from '@whombat/core';
import { utf8ByteLength } from '@whombat/core/text/utf8';
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db } from '../db/client';
import {
  burrows,
  houseCapabilities,
  houseDevices,
  houseHistoryImports,
  houseHistoryShort,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import type { MemberSession } from '../managed/trust';
import type { Services } from '../services';
import { houseHistoryViewerFor, protocolKnowsHouseHistory, requireHouseOwner } from './access';
import { ensureHouseEnergyPicksSeeded } from './energy-picks';
import { hourlyWithLiveRows, tsParam } from './history-sql';

const HOUR_MS = HOUSE_HISTORY_HOURLY_BUCKET_MS;
const DAY_MS = 24 * HOUR_MS;
const AUTO_SHORT_MAX_SPAN_MS = 48 * HOUR_MS;
const AUTO_HOURLY_MAX_SPAN_MS = 60 * DAY_MS;
const MAX_CUSTOM_SPAN_MS = 10 * 366 * DAY_MS;

function invalidRange(): ApiError {
  return new ApiError('bad_request', 'Invalid history range.', { details: { code: 'invalid_range' } });
}

function invalidCursor(): ApiError {
  return new ApiError('bad_request', 'Invalid cursor.', { details: { code: 'invalid_cursor' } });
}

function resolveHistoryRange(
  query: { range: HouseHistoryRange; from?: string; to?: string },
  now: Date,
): { from: Date; to: Date } {
  const toMs = query.to ? Date.parse(query.to) : now.getTime();
  if (!Number.isFinite(toMs)) throw invalidRange();
  const spans: Partial<Record<HouseHistoryRange, number>> = {
    '24h': DAY_MS,
    '7d': 7 * DAY_MS,
    '30d': 30 * DAY_MS,
    '1y': 365 * DAY_MS,
  };
  const span = spans[query.range];
  const fromMs = query.from ? Date.parse(query.from) : span !== undefined ? toMs - span : Number.NaN;
  if (!Number.isFinite(fromMs) || fromMs >= toMs || toMs - fromMs > MAX_CUSTOM_SPAN_MS) throw invalidRange();
  return { from: new Date(fromMs), to: new Date(toMs) };
}

function parseTimestampCursor(cursor: string | undefined): Date | null {
  if (cursor === undefined) return null;
  const ms = Date.parse(cursor);
  if (!Number.isFinite(ms)) throw invalidCursor();
  return new Date(ms);
}

function parseOffsetCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,6}$/.test(cursor)) throw invalidCursor();
  return Number.parseInt(cursor, 10);
}

type CapabilityRow = typeof houseCapabilities.$inferSelect;
type DeviceRow = typeof houseDevices.$inferSelect;
type SourceRow = typeof houseSources.$inferSelect;

/**
 * The capability with its device and source when `viewer` may see it in House; null otherwise (the caller answers
 * "not found"). The same judgement as House's own reads: the capability's class against the viewer's permissions,
 * and for members never a hidden, gone or ambiguous device.
 */
async function visibleCapability(
  db: Db,
  viewer: HouseViewer,
  burrowId: string,
  capabilityId: string,
): Promise<{ house: typeof houses.$inferSelect; cap: CapabilityRow; dev: DeviceRow; src: SourceRow } | null> {
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;
  const [cap] = await db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.id, capabilityId), eq(houseCapabilities.houseId, house.id)));
  if (!cap) return null;
  const [dev] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, cap.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev) return null;
  if (viewer.role !== 'owner' && (dev.hidden || dev.goneAt !== null || dev.ambiguous)) return null;
  const [src] = await db.select().from(houseSources).where(eq(houseSources.id, dev.sourceId));
  if (!src) return null;
  // What Home Assistant recorded stays readable for the owner while it is paused, and after it is removed for the
  // devices that never moved.
  const keptForOwner = viewer.role === 'owner' && (src.pausedAt !== null || src.retiredAt !== null);
  if (!src.enabled && !keptForOwner) return null;

  let roomName: string | null = null;
  if (dev.roomId) {
    const [room] = await db
      .select({ name: houseRooms.name })
      .from(houseRooms)
      .where(eq(houseRooms.id, dev.roomId));
    roomName = room?.name ?? null;
  }
  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    doorKind: cap.meta.doorKind,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || src.readOnly,
    needsCode: cap.meta.needsCode,
    entityCategory: cap.meta.entityCategory,
  });
  return viewerCanSeeCapability(viewer, classification) ? { house, cap, dev, src } : null;
}

function memberSubject(member: MemberSession) {
  return {
    burrow: { id: member.burrowId },
    principal: {
      id: member.principalId,
      kind: 'person' as const,
      memberAccess: 'talk' as const,
      system: null,
    },
  };
}

/** For the members' guard on `house.energy`: the member has House's `see`. */
export async function canMemberSeeHouseHistory(services: Services, member: MemberSession): Promise<boolean> {
  return (await houseHistoryViewerFor(services.db, memberSubject(member))) !== null;
}

/** For the members' guard on `house.history`: the member may see this capability in House. */
export async function canMemberSeeHouseCapability(
  services: Services,
  member: MemberSession,
  capabilityId: string,
): Promise<boolean> {
  const viewer = await houseHistoryViewerFor(services.db, memberSubject(member));
  if (!viewer) return false;
  return (await visibleCapability(services.db, viewer, member.burrowId, capabilityId)) !== null;
}

async function houseTimeZone(db: Db, burrowId: string): Promise<string> {
  const [burrow] = await db
    .select({ timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  return houseTimeZoneOrUtc(burrow?.timeZone);
}

/**
 * A time zone or a date format as an SQL literal. Grouping by an expression needs the same text in the select list and
 * in GROUP BY, which two bound parameters are not; the values are a checked IANA zone and fixed formats.
 */
function groupingLiteral(value: string) {
  if (!/^[A-Za-z0-9_+\-/]+$/.test(value)) throw new Error(`unexpected grouping literal ${value}`);
  return sql.raw(`'${value}'`);
}

type RawPointRow = {
  bucket_start?: Date | string;
  start?: Date | string;
  end?: Date | string;
  mean: number | null;
  min: number | null;
  max: number | null;
  sum: number | null;
  state: number | null;
  change: number | null;
  samples: number;
  origin?: string;
  origins?: string;
};

const nullable = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * The rows a chart reads, as a subquery with the columns of `house_history_hourly`: the 5-minute rows, or the hourly
 * ones with the hours not written yet made from their 5-minute rows (so a chart always reaches now).
 */
function historySource(short: boolean, capabilityId: string, from: Date, to: Date, liveFrom: Date) {
  if (!short) return hourlyWithLiveRows([capabilityId], from, to, liveFrom);
  return sql`(
    SELECT capability_id, bucket_start, stat_kind, unit, mean, min, max, sum, state, change, samples, covered_ms,
           'whombat'::text AS origin
      FROM house_history_short
     WHERE capability_id = ${capabilityId} AND bucket_start >= ${tsParam(from)} AND bucket_start < ${tsParam(to)}
  )`;
}

/**
 * Figures over a whole range, whatever page is shown: the mean weighted by the time each row covered, the lowest and
 * highest, the change added up, the newest state, and how many points the range has at its resolution.
 */
async function readRangeSummary(
  db: Db,
  src: ReturnType<typeof sql>,
  statKind: HouseHistoryStatKind,
  unit: string,
  daily: ReturnType<typeof sql> | null,
): Promise<HouseHistorySummary> {
  const rows = await db.execute<{
    mean: number | null;
    min: number | null;
    max: number | null;
    total_change: number | null;
    latest_state: number | null;
    points: number;
  }>(sql`
    SELECT sum(r.mean * GREATEST(r.covered_ms, 1)) FILTER (WHERE r.mean IS NOT NULL)
             / NULLIF(sum(GREATEST(r.covered_ms, 1)) FILTER (WHERE r.mean IS NOT NULL), 0) AS mean,
           min(r.min) AS min,
           max(r.max) AS max,
           sum(r.change) AS total_change,
           (array_agg(r.state ORDER BY r.bucket_start DESC) FILTER (WHERE r.state IS NOT NULL))[1] AS latest_state,
           ${daily ? sql`count(DISTINCT ${daily})::int` : sql`count(*)::int`} AS points
      FROM ${src} r
     WHERE r.stat_kind = ${statKind} AND r.unit = ${unit}`);
  const r = rows[0];
  const measurement = statKind === 'measurement';
  return {
    mean: measurement ? nullable(r?.mean) : null,
    min: measurement ? nullable(r?.min) : null,
    max: measurement ? nullable(r?.max) : null,
    totalChange: measurement ? null : nullable(r?.total_change),
    latestState: nullable(r?.latest_state),
    pointCount: Number(r?.points ?? 0),
  };
}

/** A summary in the unit the house shows (a stored °C mean in °F), rounded like the points. */
function summaryForDisplay(
  summary: HouseHistorySummary,
  storedUnit: string | null,
  houseTempUnit: HouseTempUnit,
): HouseHistorySummary {
  const p = convertHistoryPointForDisplay(
    {
      start: new Date(0).toISOString(),
      end: new Date(0).toISOString(),
      mean: summary.mean,
      min: summary.min,
      max: summary.max,
      sum: null,
      state: summary.latestState,
      change: summary.totalChange,
      samples: 0,
      origin: 'whombat',
    },
    storedUnit,
    houseTempUnit,
  );
  return {
    mean: p.mean,
    min: p.min,
    max: p.max,
    totalChange: p.change,
    latestState: p.state,
    pointCount: summary.pointCount,
  };
}

function originOf(r: RawPointRow): HouseHistoryPoint['origin'] {
  if (r.origins !== undefined) {
    return r.origins.includes(',') ? 'mixed' : r.origins === 'ha_import' ? 'ha_import' : 'whombat';
  }
  return r.origin === 'ha_import' ? 'ha_import' : 'whombat';
}

function toPoint(r: RawPointRow, widthMs: number): HouseHistoryPoint {
  const startMs = new Date(r.start ?? r.bucket_start ?? 0).getTime();
  const endMs = r.end !== undefined ? new Date(r.end).getTime() : startMs + widthMs;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    mean: nullable(r.mean),
    min: nullable(r.min),
    max: nullable(r.max),
    sum: nullable(r.sum),
    state: nullable(r.state),
    change: nullable(r.change),
    samples: Number(r.samples ?? 0),
    origin: originOf(r),
  };
}

/** `house.history`: a capability's history for a range, in pages, with figures over the whole range. */
export async function readHouseCapabilityHistory(
  services: Services,
  access: BurrowAccess,
  capabilityId: string,
  query: {
    range: HouseHistoryRange;
    from?: string;
    to?: string;
    resolution: HouseHistoryResolutionQuery;
    cursor?: string;
    limit: number;
  },
  protocolMinor?: number,
): Promise<HouseCapabilityHistoryResponse> {
  const viewer = await houseHistoryViewerFor(services.db, access, protocolMinor);
  if (!viewer) throw notFound('Capability');
  const found = await visibleCapability(services.db, viewer, access.burrow.id, capabilityId);
  if (!found) throw notFound('Capability');
  const { house, cap, dev, src } = found;

  const cursorDate = parseTimestampCursor(query.cursor);
  const now = services.clock();
  const { from, to } = resolveHistoryRange(query, now);
  const liveFrom = new Date(bucketStartMs(now.getTime(), HOUR_MS) - HOUR_MS);
  const classifiedStat = classifyCapabilityStatKind({
    kind: cap.kind,
    meta: cap.meta,
    sourceTempUnit: src.temperatureUnit,
  });

  const spanMs = to.getTime() - from.getTime();
  let resolution: HouseHistoryResolution;
  if (query.resolution !== 'auto') {
    resolution = query.resolution;
  } else if (
    spanMs <= AUTO_SHORT_MAX_SPAN_MS &&
    from.getTime() >= now.getTime() - HOUSE_HISTORY_SHORT_RETENTION_MS
  ) {
    // Five-minute points when Whombat recorded some in the range; imported history is hourly only.
    const [probe] = await services.db
      .select({ bucketStart: houseHistoryShort.bucketStart })
      .from(houseHistoryShort)
      .where(
        and(
          eq(houseHistoryShort.capabilityId, cap.id),
          gte(houseHistoryShort.bucketStart, from),
          lt(houseHistoryShort.bucketStart, to),
        ),
      )
      .limit(1);
    resolution = probe ? '5m' : '1h';
  } else {
    resolution = spanMs <= AUTO_HOURLY_MAX_SPAN_MS ? '1h' : '1d';
  }

  const source = historySource(resolution === '5m', cap.id, from, to, liveFrom);
  // After a unit or kind change the newest rows decide; older rows of the other unit don't belong in this chart.
  const [newest] = await services.db.execute<{ stat_kind: HouseHistoryStatKind; unit: string }>(
    sql`SELECT r.stat_kind, r.unit FROM ${source} r ORDER BY r.bucket_start DESC LIMIT 1`,
  );
  const storedUnit: string | null = newest?.unit ?? classifiedStat?.canonicalUnit ?? null;
  const statKind: HouseHistoryStatKind = newest?.stat_kind ?? classifiedStat?.statKind ?? 'measurement';
  if (!classifiedStat && !newest) {
    throw new ApiError('bad_request', 'This capability keeps no history.', {
      details: { code: 'invalid_target' },
    });
  }

  let rawPoints: HouseHistoryPoint[] = [];
  let hasMore = false;
  let summary: HouseHistorySummary = {
    mean: null,
    min: null,
    max: null,
    totalChange: null,
    latestState: null,
    pointCount: 0,
  };
  if (newest) {
    const kindUnit = sql`r.stat_kind = ${statKind} AND r.unit = ${newest.unit}`;
    if (resolution === '1d') {
      // Local days, rolled up by Postgres: the mean weighted by covered time, the day's min and max, the change added
      // up, the last state and sum of the day. A day's start and end are its local midnights.
      const zone = groupingLiteral(await houseTimeZone(services.db, access.burrow.id));
      const day = sql`date_trunc('day', r.bucket_start AT TIME ZONE ${zone})`;
      const after = cursorDate
        ? sql`AND ${day} > date_trunc('day', ${tsParam(cursorDate)} AT TIME ZONE ${zone})`
        : sql``;
      const rows = await services.db.execute<RawPointRow>(sql`
        SELECT (${day}) AT TIME ZONE ${zone} AS start,
               (${day} + interval '1 day') AT TIME ZONE ${zone} AS "end",
               sum(r.mean * GREATEST(r.covered_ms, 1)) FILTER (WHERE r.mean IS NOT NULL)
                 / NULLIF(sum(GREATEST(r.covered_ms, 1)) FILTER (WHERE r.mean IS NOT NULL), 0) AS mean,
               min(r.min) AS min,
               max(r.max) AS max,
               (array_agg(r.sum ORDER BY r.bucket_start DESC) FILTER (WHERE r.sum IS NOT NULL))[1] AS sum,
               (array_agg(r.state ORDER BY r.bucket_start DESC) FILTER (WHERE r.state IS NOT NULL))[1] AS state,
               sum(r.change) AS change,
               sum(r.samples)::int AS samples,
               string_agg(DISTINCT r.origin, ',') AS origins
          FROM ${source} r
         WHERE ${kindUnit} ${after}
         GROUP BY ${day}
         ORDER BY ${day}
         LIMIT ${query.limit + 1}`);
      hasMore = rows.length > query.limit;
      rawPoints = [...rows].slice(0, query.limit).map((r) => toPoint(r, DAY_MS));
      summary = await readRangeSummary(services.db, source, statKind, newest.unit, day);
    } else {
      const widthMs = resolution === '5m' ? HOUSE_HISTORY_SHORT_BUCKET_MS : HOUR_MS;
      const after = cursorDate ? sql`AND r.bucket_start > ${tsParam(cursorDate)}` : sql``;
      const rows = await services.db.execute<RawPointRow>(sql`
        SELECT r.bucket_start, r.mean, r.min, r.max, r.sum, r.state, r.change, r.samples, r.origin
          FROM ${source} r
         WHERE ${kindUnit} ${after}
         ORDER BY r.bucket_start
         LIMIT ${query.limit + 1}`);
      hasMore = rows.length > query.limit;
      rawPoints = [...rows].slice(0, query.limit).map((r) => toPoint(r, widthMs));
      summary = await readRangeSummary(services.db, source, statKind, newest.unit, null);
    }
  }

  const converted = rawPoints.map((p) => convertHistoryPointForDisplay(p, storedUnit, house.temperatureUnit));
  const base = {
    houseId: house.id,
    deviceId: dev.id,
    capabilityId: cap.id,
    name: cap.name,
    ...(cap.meta.nameKey ? { nameKey: cap.meta.nameKey } : {}),
    ...(cap.meta.nameNumber != null ? { nameNumber: cap.meta.nameNumber } : {}),
    statKind,
    unit: displayUnitForHistory(storedUnit, house.temperatureUnit),
    resolution,
    rangeStart: from.toISOString(),
    rangeEnd: to.toISOString(),
    summary: summaryForDisplay(summary, storedUnit, house.temperatureUnit),
  };
  const trimmed = trimHistoryPointsToByteBudget(base, converted, hasMore);
  return { ...base, points: trimmed.points, nextCursor: trimmed.nextCursor };
}

/** `house.energy`: the house's energy for a local day, week, month or year. */
export async function readHouseEnergy(
  services: Services,
  access: BurrowAccess,
  query: { period: HouseEnergyPeriod; date?: string; cursor?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseEnergyResponse> {
  const viewer = await houseHistoryViewerFor(services.db, access, protocolMinor);
  if (!viewer) throw notFound('House');
  const offset = parseOffsetCursor(query.cursor);

  const [house] = await services.db.select().from(houses).where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const timeZone = await houseTimeZone(services.db, access.burrow.id);
  const spec = buildEnergyPeriodSpec(query.period, query.date ?? null, timeZone, services.clock());
  if (!spec) throw invalidRange();

  const [sourceRows, roomRows, deviceRows, capRows] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), isNull(houseDevices.goneAt))),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
  ]);

  const energyPicksSetting = await ensureHouseEnergyPicksSeeded(
    services,
    access.burrow.id,
    house,
    sourceRows,
    deviceRows,
    capRows,
  );
  const pickedIds = new Set(energyPicksSetting ? allEnergyPickIds(energyPicksSetting.picks) : []);

  const sourceById = new Map(sourceRows.map((s) => [s.id, s]));
  // Home Assistant sources that hold an energy setup (used as fallback when picks are not saved yet and to tell
  // mixed-source `ha_seed` selection which sources already have an HA setup).
  const prefsBySource = new Map<string, HouseHaEnergyPrefs>();
  for (const s of sourceRows) {
    if (s.engine === 'homeassistant' && s.energyPrefs) prefsBySource.set(s.id, s.energyPrefs);
  }
  const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));
  const hasHouseFlow = viewer.role === 'owner' || viewer.permissions.technical;

  const candidates: EnergyCapabilityCandidate[] = [];
  for (const cap of capRows) {
    const dev = deviceById.get(cap.deviceId);
    const src = dev ? sourceById.get(dev.sourceId) : undefined;
    if (!dev || !src) continue;
    // Keep explicitly picked capabilities readable while their source is paused; unpicked ones need an enabled source.
    if (!src.enabled && !pickedIds.has(cap.id)) continue;
    const classifiedStat = classifyCapabilityStatKind({
      kind: cap.kind,
      meta: cap.meta,
      sourceTempUnit: src.temperatureUnit,
    });
    if (!classifiedStat) continue;
    const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
    const classification = classifyCapability({
      kind: cap.kind,
      engine: dev.engine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      entityDeviceClass: cap.meta.deviceClass,
      doorKind: cap.meta.doorKind,
      haDomain: cap.meta.haDomain,
      name: cap.name,
      entityId: cap.entityId,
      roomName,
      readOnly: cap.readOnly || src.readOnly,
      needsCode: cap.meta.needsCode,
      entityCategory: cap.meta.entityCategory,
    });
    candidates.push({
      capabilityId: cap.id,
      deviceId: dev.id,
      sourceId: dev.sourceId,
      deviceName: dev.name,
      deviceNameKey: dev.ownerSetName ? null : (dev.nameKey ?? null),
      deviceNameNumber: dev.ownerSetName ? null : (dev.nameNumber ?? null),
      devicePlacement: dev.placement,
      roomId: dev.roomId,
      roomName,
      capName: cap.name,
      capNameKey: cap.meta.nameKey ?? null,
      capPhase: cap.meta.phase ?? null,
      externalId: cap.externalId,
      entityId: cap.entityId,
      originHaSourceId: dev.originHaSourceId ?? null,
      originHaEntityId: cap.originHaEntityId ?? null,
      deviceClass: cap.meta.deviceClass,
      statKind: classifiedStat.statKind,
      canonicalUnit: classifiedStat.canonicalUnit,
      visibleToViewer:
        viewer.role === 'owner' ||
        (src.enabled && !dev.hidden && !dev.ambiguous && viewerCanSeeCapability(viewer, classification)),
    });
  }

  const selected = selectEnergyCapabilities(candidates, prefsBySource, energyPicksSetting);
  const powerFallbacks = hasHouseFlow ? detectVictronFlowPowerFallback(candidates) : [];
  const queryCapIds = [
    ...new Set([
      ...selected
        .filter((c) => (c.role === 'device' ? c.visibleToViewer : hasHouseFlow))
        .map((c) => c.capabilityId),
      ...powerFallbacks.map((p) => p.capabilityId),
    ]),
  ];

  const rows: EnergyRow[] = [];
  if (queryCapIds.length > 0) {
    const format = energyGroupFormat(spec.bucketResolution);
    const nowMs = services.clock().getTime();
    const src = hourlyWithLiveRows(
      queryCapIds,
      new Date(spec.rangeStartMs),
      new Date(spec.rangeEndMs),
      new Date(bucketStartMs(nowMs, HOUR_MS) - HOUR_MS),
    );
    // A day's hours stay apart (a DST day has an hour twice); longer periods are grouped by local day or month.
    const group = format
      ? sql`to_char(r.bucket_start AT TIME ZONE ${groupingLiteral(spec.timeZone)}, ${groupingLiteral(format)})`
      : sql`r.bucket_start`;
    const dbRows = await services.db.execute<{
      capability_id: string;
      grp: string | Date;
      change: number | null;
      positive_wh: number | null;
      negative_wh: number | null;
    }>(sql`
      SELECT r.capability_id, ${group} AS grp,
             sum(r.change) AS change,
             -- A power reading's energy is its mean times the time it covered, whatever part of the hour that was.
             sum(GREATEST(r.mean, 0) * r.covered_ms) / 3600000.0 AS positive_wh,
             sum(LEAST(r.mean, 0) * r.covered_ms) / 3600000.0 AS negative_wh
        FROM ${src} r
       GROUP BY r.capability_id, ${group}`);
    for (const r of dbRows) {
      rows.push({
        capabilityId: r.capability_id,
        labelKey: format ? String(r.grp) : null,
        bucketStartMs: format ? null : new Date(r.grp).getTime(),
        change: nullable(r.change),
        positiveWh: nullable(r.positive_wh),
        negativeWh: nullable(r.negative_wh),
      });
    }
  }

  return aggregateHouseEnergy({
    houseId: house.id,
    spec,
    hasHouseFlow,
    selected,
    powerFallbacks,
    rows,
    offset,
    limit: query.limit,
  });
}

export function toHistoryImportJobView(
  row: typeof houseHistoryImports.$inferSelect,
): HouseHistoryImportJobView {
  const mappings = row.mappings ?? [];
  return {
    id: row.id,
    houseId: row.houseId,
    sourceId: row.sourceId,
    deviceId: row.deviceId,
    state: row.state,
    sensorCount: mappings.length,
    sensorsDone: mappings.filter((m) => m.done).length,
    importedHours: row.importedHours,
    skippedOverlapHours: row.skippedOverlapHours,
    errorCode: row.errorCode,
    sensorErrors: mappings.flatMap((m) =>
      m.error ? [{ capabilityId: m.capabilityId, error: m.error }] : [],
    ),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `house.history.imports`: the owner's imports, newest first, in pages under 48 KiB. */
export async function readHouseHistoryImports(
  services: Services,
  access: BurrowAccess,
  query: { deviceId?: string; cursor?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseHistoryImportsResponse> {
  if (!protocolKnowsHouseHistory(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const offset = parseOffsetCursor(query.cursor);
  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const conds = [eq(houseHistoryImports.houseId, house.id)];
  if (query.deviceId) conds.push(eq(houseHistoryImports.deviceId, query.deviceId));
  const rows = await services.db
    .select()
    .from(houseHistoryImports)
    .where(and(...conds))
    .orderBy(desc(houseHistoryImports.createdAt), desc(houseHistoryImports.id))
    .offset(offset)
    .limit(query.limit + 1);
  const imports: HouseHistoryImportJobView[] = [];
  let used = utf8ByteLength(JSON.stringify({ imports: [], nextCursor: '999999' }));
  let truncated = false;
  for (const row of rows.slice(0, query.limit)) {
    const view = toHistoryImportJobView(row);
    const bytes = utf8ByteLength(JSON.stringify(view)) + (imports.length > 0 ? 1 : 0);
    if (imports.length > 0 && used + bytes > HOUSE_HISTORY_MAX_BYTES) {
      truncated = true;
      break;
    }
    imports.push(view);
    used += bytes;
  }
  const more = truncated || rows.length > query.limit;
  return { imports, nextCursor: more ? String(offset + imports.length) : null };
}
