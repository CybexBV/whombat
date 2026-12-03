/**
 * Reads of House history and energy (provisional session minor 53):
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
  buildEnergyPeriodSpec,
  classifyCapability,
  classifyCapabilityStatKind,
  computeHistorySummary,
  convertHistoryPointForDisplay,
  detectVictronFlowPowerFallback,
  displayUnitForHistory,
  type EnergyCapabilityCandidate,
  type EnergyRow,
  energyGroupFormat,
  HOUSE_HISTORY_HOURLY_BUCKET_MS,
  HOUSE_HISTORY_SHORT_BUCKET_MS,
  HOUSE_HISTORY_SHORT_RETENTION_MS,
  type HouseCapabilityHistoryResponse,
  type HouseEnergyPeriod,
  type HouseEnergyResponse,
  type HouseHistoryImportJobView,
  type HouseHistoryImportsResponse,
  type HouseHistoryPoint,
  type HouseHistoryRange,
  type HouseHistoryResolution,
  type HouseHistoryResolutionQuery,
  type HouseHistoryStatKind,
  type HouseViewer,
  houseTimeZoneOrUtc,
  selectEnergyCapabilities,
  trimHistoryPointsToByteBudget,
  viewerCanSeeCapability,
} from '@whombat/core';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db } from '../db/client';
import {
  burrows,
  houseCapabilities,
  houseDevices,
  houseHistoryHourly,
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
  if (!src?.enabled) return null;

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

type HistoryRow = {
  bucketStart: Date;
  statKind: HouseHistoryStatKind;
  unit: string;
  mean: number | null;
  min: number | null;
  max: number | null;
  sum: number | null;
  state: number | null;
  change: number | null;
  samples: number;
};

function toPoint(r: HistoryRow, widthMs: number, origin: HouseHistoryPoint['origin']): HouseHistoryPoint {
  return {
    start: r.bucketStart.toISOString(),
    end: new Date(r.bucketStart.getTime() + widthMs).toISOString(),
    mean: r.mean,
    min: r.min,
    max: r.max,
    sum: r.sum,
    state: r.state,
    change: r.change,
    samples: r.samples,
    origin,
  };
}

/**
 * Local days of the hourly rows in `[from, to)`, after `cursor` (a point's start), at most `limit + 1`, rolled up by
 * Postgres: the mean weighted by the time each hour covered, the day's min and max, the change added up, the last state
 * and sum of the day. A day's start and end are its local midnights.
 */
async function readDailyPoints(
  db: Db,
  capabilityId: string,
  from: Date,
  to: Date,
  cursor: Date | null,
  limit: number,
  timeZone: string,
): Promise<{ points: HouseHistoryPoint[]; statKind: HouseHistoryStatKind | null; unit: string | null }> {
  const t = houseHistoryHourly;
  const zone = groupingLiteral(timeZone);
  const day = sql`date_trunc('day', ${t.bucketStart} AT TIME ZONE ${zone})`;
  const weight = sql`GREATEST(${t.coveredMs}, 1)`;
  const conds = [eq(t.capabilityId, capabilityId), gte(t.bucketStart, from), lt(t.bucketStart, to)];
  if (cursor) conds.push(sql`${day} > date_trunc('day', ${cursor} AT TIME ZONE ${zone})`);
  const rows = await db
    .select({
      start: sql<Date>`(${day}) AT TIME ZONE ${zone}`.mapWith((v: string | Date) => new Date(v)),
      end: sql<Date>`(${day} + interval '1 day') AT TIME ZONE ${zone}`.mapWith(
        (v: string | Date) => new Date(v),
      ),
      statKind: sql<HouseHistoryStatKind>`(array_agg(${t.statKind} ORDER BY ${t.bucketStart} DESC))[1]`,
      unit: sql<string>`(array_agg(${t.unit} ORDER BY ${t.bucketStart} DESC))[1]`,
      mean: sql<
        number | null
      >`sum(${t.mean} * ${weight}) FILTER (WHERE ${t.mean} IS NOT NULL) / NULLIF(sum(${weight}) FILTER (WHERE ${t.mean} IS NOT NULL), 0)`.mapWith(
        Number,
      ),
      min: sql<number | null>`min(${t.min})`.mapWith(Number),
      max: sql<number | null>`max(${t.max})`.mapWith(Number),
      sum: sql<
        number | null
      >`(array_agg(${t.sum} ORDER BY ${t.bucketStart} DESC) FILTER (WHERE ${t.sum} IS NOT NULL))[1]`.mapWith(
        Number,
      ),
      state: sql<
        number | null
      >`(array_agg(${t.state} ORDER BY ${t.bucketStart} DESC) FILTER (WHERE ${t.state} IS NOT NULL))[1]`.mapWith(
        Number,
      ),
      change: sql<number | null>`sum(${t.change})`.mapWith(Number),
      samples: sql<number>`sum(${t.samples})`.mapWith(Number),
      origins: sql<string>`string_agg(DISTINCT ${t.origin}, ',')`,
    })
    .from(t)
    .where(and(...conds))
    .groupBy(day)
    .orderBy(day)
    .limit(limit + 1);

  const last = rows.at(-1);
  const nullable = (v: number | null) => (v === null || Number.isNaN(v) ? null : v);
  return {
    statKind: last?.statKind ?? null,
    unit: last?.unit ?? null,
    points: rows.map((r) => ({
      start: r.start.toISOString(),
      end: r.end.toISOString(),
      mean: nullable(r.mean),
      min: nullable(r.min),
      max: nullable(r.max),
      sum: nullable(r.sum),
      state: nullable(r.state),
      change: nullable(r.change),
      samples: r.samples,
      origin: r.origins.includes(',') ? 'mixed' : r.origins === 'ha_import' ? 'ha_import' : 'whombat',
    })),
  };
}

/** `house.history`: a capability's history for a range, in pages. */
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

  let storedUnit: string | null = classifiedStat?.canonicalUnit ?? null;
  let statKind: HouseHistoryStatKind = classifiedStat?.statKind ?? 'measurement';
  let rawPoints: HouseHistoryPoint[];
  let hasMore: boolean;

  if (resolution === '1d') {
    const daily = await readDailyPoints(
      services.db,
      cap.id,
      from,
      to,
      cursorDate,
      query.limit,
      await houseTimeZone(services.db, access.burrow.id),
    );
    hasMore = daily.points.length > query.limit;
    rawPoints = daily.points.slice(0, query.limit);
    if (daily.unit) storedUnit = daily.unit;
    if (daily.statKind) statKind = daily.statKind;
  } else {
    const short = resolution === '5m';
    const t = short ? houseHistoryShort : houseHistoryHourly;
    const conds = [eq(t.capabilityId, cap.id), gte(t.bucketStart, from), lt(t.bucketStart, to)];
    if (cursorDate) conds.push(gt(t.bucketStart, cursorDate));
    const rows: (HistoryRow & { origin?: 'whombat' | 'ha_import' })[] = short
      ? await services.db
          .select()
          .from(houseHistoryShort)
          .where(and(...conds))
          .orderBy(asc(houseHistoryShort.bucketStart))
          .limit(query.limit + 1)
      : await services.db
          .select()
          .from(houseHistoryHourly)
          .where(and(...conds))
          .orderBy(asc(houseHistoryHourly.bucketStart))
          .limit(query.limit + 1);
    hasMore = rows.length > query.limit;
    const page = rows.slice(0, query.limit);
    const newest = page.at(-1);
    if (newest) {
      storedUnit = newest.unit;
      statKind = newest.statKind;
    }
    // After a unit or kind change the newest rows decide; older rows of the other unit don't belong in this chart.
    rawPoints = page
      .filter((r) => r.unit === storedUnit && r.statKind === statKind)
      .map((r) => toPoint(r, short ? HOUSE_HISTORY_SHORT_BUCKET_MS : HOUR_MS, r.origin ?? 'whombat'));
  }

  if (!classifiedStat && rawPoints.length === 0) {
    throw new ApiError('bad_request', 'This capability keeps no history.', {
      details: { code: 'invalid_target' },
    });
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
    summary: computeHistorySummary(converted, statKind),
  };
  const trimmed = trimHistoryPointsToByteBudget(base, converted, hasMore);
  return {
    ...base,
    summary:
      trimmed.points.length === converted.length
        ? base.summary
        : computeHistorySummary(trimmed.points, statKind),
    points: trimmed.points,
    nextCursor: trimmed.nextCursor,
  };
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

  const enabledSourceById = new Map(sourceRows.filter((s) => s.enabled).map((s) => [s.id, s]));
  const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));
  const hasHouseFlow = viewer.role === 'owner' || viewer.permissions.technical;

  const candidates: EnergyCapabilityCandidate[] = [];
  for (const cap of capRows) {
    const dev = deviceById.get(cap.deviceId);
    const src = dev ? enabledSourceById.get(dev.sourceId) : undefined;
    if (!dev || !src) continue;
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
    });
    candidates.push({
      capabilityId: cap.id,
      deviceId: dev.id,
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
      deviceClass: cap.meta.deviceClass,
      statKind: classifiedStat.statKind,
      canonicalUnit: classifiedStat.canonicalUnit,
      visibleToViewer:
        viewer.role === 'owner' ||
        (!dev.hidden && !dev.ambiguous && viewerCanSeeCapability(viewer, classification)),
    });
  }

  const selected = selectEnergyCapabilities(candidates);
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
    const t = houseHistoryHourly;
    const format = energyGroupFormat(spec.bucketResolution);
    // A day's hours stay apart (a DST day has an hour twice); longer periods are grouped by local day or month.
    const group = format
      ? sql`to_char(${t.bucketStart} AT TIME ZONE ${groupingLiteral(spec.timeZone)}, ${groupingLiteral(format)})`
      : sql`${t.bucketStart}`;
    const dbRows = await services.db
      .select({
        capabilityId: t.capabilityId,
        group: sql<string | Date>`${group}`,
        change: sql<number | null>`sum(${t.change})`.mapWith(Number),
        positiveMeanSum: sql<number | null>`sum(GREATEST(${t.mean}, 0))`.mapWith(Number),
        negativeMeanSum: sql<number | null>`sum(LEAST(${t.mean}, 0))`.mapWith(Number),
      })
      .from(t)
      .where(
        and(
          eq(t.houseId, house.id),
          inArray(t.capabilityId, queryCapIds),
          gte(t.bucketStart, new Date(spec.rangeStartMs)),
          lt(t.bucketStart, new Date(spec.rangeEndMs)),
        ),
      )
      .groupBy(t.capabilityId, group);
    const nullable = (v: number | null) => (v === null || Number.isNaN(v) ? null : v);
    for (const r of dbRows) {
      rows.push({
        capabilityId: r.capabilityId,
        labelKey: format ? String(r.group) : null,
        bucketStartMs: format ? null : new Date(r.group).getTime(),
        change: nullable(r.change),
        positiveMeanSum: nullable(r.positiveMeanSum),
        negativeMeanSum: nullable(r.negativeMeanSum),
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

/** `house.history.imports`: the owner's imports, newest first. */
export async function readHouseHistoryImports(
  services: Services,
  access: BurrowAccess,
  query: { deviceId?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseHistoryImportsResponse> {
  if (!protocolKnowsHouseHistory(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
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
    .orderBy(desc(houseHistoryImports.createdAt))
    .limit(query.limit);
  return { imports: rows.map(toHistoryImportJobView) };
}
