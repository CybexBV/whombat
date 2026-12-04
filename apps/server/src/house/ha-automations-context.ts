/**
 * Loads what the pure Home Assistant automation translator needs to know about one house: every live device and
 * capability with its safety classification (as the allowlist sees it), rooms and floors with their Home Assistant
 * area and floor ids, the owner-confirmed people mapping, the climate limits and the box's time zone.
 *
 * A device moved off Home Assistant keeps its Home Assistant entity id on its Whombat row, so an automation naming
 * that entity translates the same before and after the move. Whombat's alarm is in it while switched on, under the
 * Home Assistant alarm panel the owner said it stands in for (`ha-alarm-panels.ts`).
 */
import {
  classifyCapability,
  type HouseClimateLimits,
  type HouseHaCapabilityInfo,
  type HouseHaDeviceMapping,
  type HouseHaImportRecord,
  type HouseHaTranslationContext,
  type HouseTempUnit,
  parseTempUnit,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  burrows,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHaAutomationImports,
  houseHelpers,
  housePeopleMap,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { notFound } from '../lib/errors';
import { addWhombatAlarmForTranslation } from './ha-alarm-panels';

function withUnit(
  limits: HouseClimateLimits | null | undefined,
  unit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit };
}

/** Builds the translator's view of one house from the database (inside a commit or for a read). */
export async function loadHaTranslationContext(
  db: Db | Tx,
  burrowId: string,
  nowMs: number,
): Promise<{ houseId: string; ctx: HouseHaTranslationContext }> {
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');

  const [burrowRow, sources, devices, caps, rooms, groups, people] = await Promise.all([
    db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId)),
    db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    db.select().from(houseGroups).where(eq(houseGroups.houseId, house.id)),
    db
      .select({
        haUserId: housePeopleMap.haUserId,
        haPersonEntityId: housePeopleMap.haPersonEntityId,
        haName: housePeopleMap.haName,
        principalId: housePeopleMap.principalId,
        confirmed: housePeopleMap.confirmed,
        principalName: principals.name,
      })
      .from(housePeopleMap)
      .leftJoin(principals, eq(principals.id, housePeopleMap.principalId))
      .where(eq(housePeopleMap.houseId, house.id)),
  ]);

  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const liveDevices = new Map(devices.filter((d) => d.goneAt === null).map((d) => [d.id, d]));

  const capabilities: HouseHaCapabilityInfo[] = [];
  for (const cap of caps) {
    const dev = liveDevices.get(cap.deviceId);
    if (!dev) continue;
    const src = sourceById.get(dev.sourceId);
    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const sourceReadOnly = src ? src.readOnly || !src.enabled : true;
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
      readOnly: cap.readOnly || sourceReadOnly,
      needsCode: cap.meta.needsCode,
      entityCategory: cap.meta.entityCategory,
    });
    const sourceTempUnit = parseTempUnit(cap.meta.unit) ?? src?.temperatureUnit ?? house.temperatureUnit;
    capabilities.push({
      deviceId: dev.id,
      capabilityId: cap.id,
      deviceName: dev.name.slice(0, 120),
      capabilityName: cap.name.slice(0, 120),
      roomName: roomName?.slice(0, 80) ?? null,
      entityId: cap.entityId ?? cap.originHaEntityId,
      originHaEntityId: cap.originHaEntityId,
      engine: dev.engine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      available: !dev.ambiguous && dev.missingSince === null && !cap.ambiguous && cap.missingSince === null,
      readOnly: classification.readOnly,
      kind: cap.kind,
      seenWith: classification.seenWith,
      actedWith: classification.actedWith,
      meta: {
        ...cap.meta,
        doorKind: classification.doorKind,
        ...(classification.isContact ? { isContact: true } : {}),
      },
      deviceClimateLimits: withUnit(dev.climateLimits, house.temperatureUnit),
      sourceTempUnit,
    });
  }

  const deviceMappings: HouseHaDeviceMapping[] = [...liveDevices.values()].map((d) => ({
    deviceId: d.id,
    roomId: d.roomId,
    deviceExternalId: d.deviceExternalId,
    entityId: d.entityId,
    originHaDeviceId: d.originHaDeviceId,
    originHaExternalId: d.originHaExternalId,
    originHaEntityIds: d.originHaEntityIds,
  }));
  await addWhombatAlarmForTranslation(db, house.id, capabilities, deviceMappings);

  return {
    houseId: house.id,
    ctx: {
      capabilities,
      devices: deviceMappings,
      rooms: rooms.map((r) => ({
        id: r.id,
        groupId: r.groupId,
        name: r.name,
        externalAreaId: r.externalAreaId,
      })),
      groups: groups.map((g) => ({ id: g.id, name: g.name, externalFloorId: g.externalFloorId })),
      people: people.map((p) => ({
        haUserId: p.haUserId,
        haPersonEntityId: p.haPersonEntityId,
        haName: p.haName,
        principalId: p.principalId,
        principalName: p.principalName,
        confirmed: p.confirmed,
      })),
      houseClimateLimits: withUnit(house.climateLimits, house.temperatureUnit),
      houseTempUnit: house.temperatureUnit,
      timeZone: burrowRow[0]?.timeZone ?? 'UTC',
      nowMs,
      runtimeSupportsScenes: true,
    },
  };
}

type ImportRow = typeof houseHaAutomationImports.$inferSelect;

/** The import record the apps see: both on means the Whombat copy is on while Home Assistant's still is. */
export function importRecordOf(row: ImportRow): HouseHaImportRecord {
  const haStillEnabled =
    row.itemKind === 'automation' && row.haEnabledLastSeen && row.haSwitchedOffAt === null;
  return {
    whombatId: row.id,
    itemKind: row.itemKind,
    haEntityId: row.haEntityId,
    haSourceId: row.haSourceId,
    name: row.name,
    enabled: row.enabled,
    revision: row.revision,
    haStillEnabled,
    bothOn: row.enabled && haStillEnabled,
    bothOnSince: row.bothOnSince ? row.bothOnSince.toISOString() : null,
    haSwitchedOffAt: row.haSwitchedOffAt ? row.haSwitchedOffAt.toISOString() : null,
    importedAt: row.importedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Every item brought over from one Home Assistant source, as import records. */
export async function loadImportRows(db: Db | Tx, houseId: string, sourceId?: string): Promise<ImportRow[]> {
  const rows = await db
    .select()
    .from(houseHaAutomationImports)
    .where(eq(houseHaAutomationImports.houseId, houseId));
  return sourceId ? rows.filter((r) => r.sourceId === sourceId) : rows;
}

/**
 * Import records as the apps see them: for helpers, scripts and scenes, `enabled` reflects whether the row
 * currently exists in Whombat's own tables (`house_helpers`, `house_sequences`, `house_scenes`) in either
 * direction (promoted pre-existing rows read `true`; rows whose Whombat copy was deleted while another
 * brought-over item still references them read `false`).
 */
export async function loadImportRecords(
  db: Db | Tx,
  houseId: string,
  sourceId?: string,
): Promise<HouseHaImportRecord[]> {
  const rows = await loadImportRows(db, houseId, sourceId);
  const nonAuto = rows.filter((r) => r.itemKind !== 'automation');
  if (nonAuto.length === 0) return rows.map(importRecordOf);
  const [helperIds, seqIds, sceneIds] = await Promise.all([
    nonAuto.some((r) => r.itemKind === 'helper')
      ? db.select({ id: houseHelpers.id }).from(houseHelpers).where(eq(houseHelpers.houseId, houseId))
      : Promise.resolve([]),
    nonAuto.some((r) => r.itemKind === 'script')
      ? db.select({ id: houseSequences.id }).from(houseSequences).where(eq(houseSequences.houseId, houseId))
      : Promise.resolve([]),
    nonAuto.some((r) => r.itemKind === 'scene')
      ? db.select({ id: houseScenes.id }).from(houseScenes).where(eq(houseScenes.houseId, houseId))
      : Promise.resolve([]),
  ]);
  const adopted = new Set([...helperIds, ...seqIds, ...sceneIds].map((r) => r.id));
  return rows.map((row) => {
    if (row.itemKind === 'automation') return importRecordOf(row);
    const liveAdopted = adopted.has(row.id);
    return row.enabled === liveAdopted
      ? importRecordOf(row)
      : importRecordOf({ ...row, enabled: liveAdopted });
  });
}

/** The entity ids of Home Assistant's own copies of the automations brought over from one source: followed live. */
export async function haOriginalEntityIds(db: Db | Tx, houseId: string, sourceId: string): Promise<string[]> {
  const rows = await db
    .select({ haEntityId: houseHaAutomationImports.haEntityId })
    .from(houseHaAutomationImports)
    .where(
      and(
        eq(houseHaAutomationImports.houseId, houseId),
        eq(houseHaAutomationImports.sourceId, sourceId),
        eq(houseHaAutomationImports.itemKind, 'automation'),
      ),
    );
  return rows.map((r) => r.haEntityId.toLowerCase());
}
