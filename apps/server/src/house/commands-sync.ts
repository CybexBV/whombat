/**
 * Registry sync command (`house.sync_source`) and batched multi-row SQL helpers for Whombat House.
 *
 * - Keeps every DB write inside the commit pipeline while batching matched device, capability, and
 *   missing/gone updates into chunked `UPDATE ... FROM (VALUES ...)` statements so unchanged rows
 *   are never touched and 6,000-entity syncs finish quickly inside the burrow lock.
 * - Matches capabilities source-wide across all buckets (`dev:<id>`, `ent:<id>`, `raw:<id>`) so moving
 *   an entity between devices or areas updates `device_id` in place (preserving capability id, paired
 *   contact, and action history) and makes unique-index violations on `(source_id, external_id)` impossible.
 */
import {
  ConnectionId,
  canonicalJson,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  type HouseDeviceClass,
  HouseDevicePlacement,
  HouseEngineKind,
  HouseHaEnergyPrefs,
  HouseIntegrationId,
  HouseNameKey,
  HouseNameNumber,
  HouseNativeInstanceId,
  HouseSourceId,
  HouseTempUnit,
  newId,
  Timestamp,
} from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  housePeopleMap,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { ApiError } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { seedHouseEnergyPicksTx } from './energy-picks';
import type { DiscoveredCapability, DiscoveredDevice, DiscoveredPerson, EngineDiscovery } from './engine';
import { type DeviceLifecycleChange, diffSourceDiscovery, initialClassForDevice } from './ha-mapper';
import { keepMovedStrictness } from './move-plan';
import { splitNativeParts } from './native-parts';
import { houseServiceFor } from './service';

export const INSERT_CHUNK_SIZE = 250;
export const UPDATE_ID_CHUNK_SIZE = 500;
const BATCH_UPDATE_CHUNK_SIZE = 500;

export const DiscoveredCapSchema = z.object({
  externalId: z.string().min(1).max(256),
  deviceExternalId: z.string().max(256).nullable(),
  entityId: z.string().max(256).nullable(),
  unregistered: z.boolean(),
  ambiguous: z.boolean(),
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  meta: HouseCapabilityMeta,
  position: z.number().int().min(0),
});

export const DiscoveredDeviceSchema = z.object({
  externalId: z.string().min(1).max(256),
  deviceExternalId: z.string().max(256).nullable(),
  entityId: z.string().max(256).nullable(),
  unregistered: z.boolean(),
  ambiguous: z.boolean(),
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.nullable().optional(),
  nameNumber: HouseNameNumber.nullable().optional(),
  externalAreaId: z.string().max(256).nullable(),
  defaultPlacement: HouseDevicePlacement,
  haIdentifiers: z.array(z.tuple([z.string().min(1).max(120), z.string().min(1).max(200)])).optional(),
  haConnections: z.array(z.tuple([z.string().min(1).max(80), z.string().min(1).max(200)])).optional(),
  haSerialNumber: z.string().max(160).nullable().optional(),
  capabilities: z.array(DiscoveredCapSchema),
});

export const DiscoverySchema = z.object({
  complete: z.boolean(),
  groups: z.array(
    z.object({
      externalFloorId: z.string().min(1).max(256),
      name: z.string().min(1).max(80),
      position: z.number().int().min(0),
    }),
  ),
  rooms: z.array(
    z.object({
      externalAreaId: z.string().min(1).max(256),
      externalFloorId: z.string().max(256).nullable(),
      name: z.string().min(1).max(80),
      icon: z.string().max(40).nullable(),
      position: z.number().int().min(0),
    }),
  ),
  devices: z.array(DiscoveredDeviceSchema),
  people: z.array(
    z.object({
      haUserId: z.string().min(1).max(128),
      haPersonEntityId: z.string().max(256).nullable(),
      haName: z.string().min(1).max(120),
    }),
  ),
  temperatureUnit: HouseTempUnit,
  weatherEntityId: z.string().max(256).nullable().optional(),
  energyPrefs: HouseHaEnergyPrefs.nullable().optional(),
});

export const SetupSourceInput = z.object({
  sourceId: HouseSourceId,
  connectionId: ConnectionId.nullable(),
  nativeInstanceId: HouseNativeInstanceId.nullable().optional(),
  nativeIntegration: HouseIntegrationId.nullable().optional(),
  engine: HouseEngineKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  discovery: DiscoverySchema,
});

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) {
    throw new ApiError('forbidden', 'Only Whombat’s smart home signer updates House from a source.', {
      details: { code: 'not_allowed' },
    });
  }
}

export async function insertChunked<T>(
  rows: readonly T[],
  size: number,
  fn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    await fn(rows.slice(i, i + size) as T[]);
  }
}

/** Inserts discovered devices and capabilities for a brand-new source in chunked multi-row batches. */
export async function insertDiscoveredDevices(
  tx: Tx,
  params: {
    houseId: string;
    sourceId: string;
    engine: z.output<typeof HouseEngineKind>;
    devices: readonly DiscoveredDevice[];
    roomByAreaId: ReadonlyMap<string, { id: string; name: string }>;
    classOverrides?: ReadonlyMap<string, z.output<typeof HouseDeviceClass>>;
    now: Date;
  },
): Promise<void> {
  const { houseId, sourceId, engine, devices, roomByAreaId, classOverrides, now } = params;
  if (devices.length === 0) return;

  const seenDeviceExts = new Set<string>();
  const seenCapExts = new Set<string>();
  const deviceValues: (typeof houseDevices.$inferInsert)[] = [];
  const capValues: (typeof houseCapabilities.$inferInsert)[] = [];

  for (const dev of devices) {
    if (seenDeviceExts.has(dev.externalId)) continue;
    seenDeviceExts.add(dev.externalId);
    const matchedRoom = dev.externalAreaId ? (roomByAreaId.get(dev.externalAreaId) ?? null) : null;
    const placement: z.output<typeof HouseDevicePlacement> =
      dev.defaultPlacement === 'technical' ? 'technical' : matchedRoom ? 'room' : 'unplaced';
    const roomId = placement === 'room' && matchedRoom ? matchedRoom.id : null;
    const override = classOverrides?.get(dev.externalId);
    const deviceClass = override ?? initialClassForDevice(dev, placement, matchedRoom?.name ?? null, engine);
    const ownerSetClass = override !== undefined;
    const deviceId = newId('houseDevice');

    deviceValues.push({
      id: deviceId,
      houseId,
      sourceId,
      engine,
      placement,
      roomId,
      position: 0,
      name: dev.name,
      nameKey: dev.nameKey ?? null,
      nameNumber: dev.nameNumber ?? null,
      ownerSetName: false,
      deviceClass,
      ownerSetClass,
      hidden: false,
      climateLimits: null,
      externalId: dev.externalId,
      deviceExternalId: dev.deviceExternalId,
      entityId: dev.entityId,
      haIdentifiers: dev.haIdentifiers ?? [],
      haConnections: dev.haConnections ?? [],
      haSerialNumber: dev.haSerialNumber ?? null,
      unregistered: dev.unregistered,
      ambiguous: dev.ambiguous,
      missingSince: null,
      goneAt: null,
      createdAt: now,
      updatedAt: now,
    });

    for (const cap of dev.capabilities) {
      if (seenCapExts.has(cap.externalId)) continue;
      seenCapExts.add(cap.externalId);
      capValues.push({
        id: newId('houseCapability'),
        houseId,
        deviceId,
        sourceId,
        kind: cap.kind,
        name: cap.name,
        externalId: cap.externalId,
        deviceExternalId: cap.deviceExternalId,
        entityId: cap.entityId,
        unregistered: cap.unregistered,
        ambiguous: cap.ambiguous,
        readOnly: cap.readOnly,
        meta: cap.meta,
        pairedContactId: null,
        position: cap.position,
        missingSince: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (deviceValues.length > 0) {
    await insertChunked(deviceValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseDevices).values(chunk));
  }
  if (capValues.length > 0) {
    await insertChunked(capValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseCapabilities).values(chunk));
  }
}

export async function upsertDiscoveredPeople(
  tx: Tx,
  houseId: string,
  sourceId: string,
  people: readonly DiscoveredPerson[],
  now: Date,
): Promise<void> {
  if (people.length === 0) return;
  const existingRows = await tx.select().from(housePeopleMap).where(eq(housePeopleMap.sourceId, sourceId));
  const byUser = new Map(existingRows.map((r) => [r.haUserId, r]));
  const toInsert: (typeof housePeopleMap.$inferInsert)[] = [];

  for (const p of people) {
    const existing = byUser.get(p.haUserId);
    if (existing) {
      if (existing.haName !== p.haName || existing.haPersonEntityId !== p.haPersonEntityId) {
        await tx
          .update(housePeopleMap)
          .set({ haName: p.haName, haPersonEntityId: p.haPersonEntityId, updatedAt: now })
          .where(eq(housePeopleMap.id, existing.id));
      }
    } else {
      toInsert.push({
        id: newId('housePersonMap'),
        houseId,
        sourceId,
        haUserId: p.haUserId,
        haPersonEntityId: p.haPersonEntityId,
        haName: p.haName,
        principalId: null,
        confirmed: false,
        updatedAt: now,
      });
    }
  }

  if (toInsert.length > 0) {
    await insertChunked(toInsert, INSERT_CHUNK_SIZE, (chunk) => tx.insert(housePeopleMap).values(chunk));
  }
}

interface DeviceUpdateRow {
  id: string;
  externalId: string;
  deviceExternalId: string | null;
  entityId: string | null;
  haIdentifiers: [string, string][];
  haConnections: [string, string][];
  haSerialNumber: string | null;
  name: string;
  nameKey: z.output<typeof HouseNameKey> | null;
  nameNumber: number | null;
  deviceClass: z.output<typeof HouseDeviceClass>;
  unregistered: boolean;
  ambiguous: boolean;
}

interface CapabilityUpdateRow {
  id: string;
  deviceId: string;
  externalId: string;
  deviceExternalId: string | null;
  entityId: string | null;
  kind: z.output<typeof HouseCapabilityKind>;
  name: string;
  readOnly: boolean;
  unregistered: boolean;
  ambiguous: boolean;
  meta: z.output<typeof HouseCapabilityMeta>;
  position: number;
}

async function batchUpdateHouseDevices(tx: Tx, rows: readonly DeviceUpdateRow[], now: Date): Promise<void> {
  const nowIso = now.toISOString();
  await insertChunked(rows, BATCH_UPDATE_CHUNK_SIZE, async (chunk) => {
    const values = sql.join(
      chunk.map(
        (r) =>
          sql`(${r.id}::text, ${r.externalId}::text, ${r.deviceExternalId}::text, ${r.entityId}::text, ${JSON.stringify(r.haIdentifiers)}::jsonb, ${JSON.stringify(r.haConnections)}::jsonb, ${r.haSerialNumber}::text, ${r.name}::text, ${r.nameKey}::text, ${r.nameNumber}::integer, ${r.deviceClass}::text, ${r.unregistered}::boolean, ${r.ambiguous}::boolean)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE house_devices AS t
      SET
        external_id = v.external_id,
        device_external_id = v.device_external_id,
        entity_id = v.entity_id,
        ha_identifiers = v.ha_identifiers,
        ha_connections = v.ha_connections,
        ha_serial_number = v.ha_serial_number,
        name = v.name,
        name_key = v.name_key,
        name_number = v.name_number,
        device_class = v.device_class,
        unregistered = v.unregistered,
        ambiguous = v.ambiguous,
        missing_since = NULL,
        gone_at = NULL,
        updated_at = ${nowIso}::timestamptz
      FROM (VALUES ${values}) AS v(id, external_id, device_external_id, entity_id, ha_identifiers, ha_connections, ha_serial_number, name, name_key, name_number, device_class, unregistered, ambiguous)
      WHERE t.id = v.id
    `);
  });
}

async function batchUpdateHouseCapabilities(
  tx: Tx,
  rows: readonly CapabilityUpdateRow[],
  now: Date,
): Promise<void> {
  const nowIso = now.toISOString();
  await insertChunked(rows, BATCH_UPDATE_CHUNK_SIZE, async (chunk) => {
    const values = sql.join(
      chunk.map(
        (r) =>
          sql`(${r.id}::text, ${r.deviceId}::text, ${r.externalId}::text, ${r.deviceExternalId}::text, ${r.entityId}::text, ${r.kind}::text, ${r.name}::text, ${r.readOnly}::boolean, ${r.unregistered}::boolean, ${r.ambiguous}::boolean, ${JSON.stringify(r.meta)}::jsonb, ${r.position}::integer)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE house_capabilities AS t
      SET
        device_id = v.device_id,
        external_id = v.external_id,
        device_external_id = v.device_external_id,
        entity_id = v.entity_id,
        kind = v.kind,
        name = v.name,
        read_only = v.read_only,
        unregistered = v.unregistered,
        ambiguous = v.ambiguous,
        meta = v.meta,
        position = v.position,
        missing_since = NULL,
        updated_at = ${nowIso}::timestamptz
      FROM (VALUES ${values}) AS v(id, device_id, external_id, device_external_id, entity_id, kind, name, read_only, unregistered, ambiguous, meta, position)
      WHERE t.id = v.id
    `);
  });
}

async function batchUpdateHouseDeviceLifecycle(
  tx: Tx,
  rows: readonly DeviceLifecycleChange[],
  now: Date,
): Promise<void> {
  const nowIso = now.toISOString();
  await insertChunked(rows, BATCH_UPDATE_CHUNK_SIZE, async (chunk) => {
    const values = sql.join(
      chunk.map(
        (r) =>
          sql`(${r.id}::text, ${r.missingSince ? r.missingSince.toISOString() : null}::timestamptz, ${r.goneAt ? r.goneAt.toISOString() : null}::timestamptz)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE house_devices AS t
      SET
        missing_since = v.missing_since,
        gone_at = v.gone_at,
        updated_at = ${nowIso}::timestamptz
      FROM (VALUES ${values}) AS v(id, missing_since, gone_at)
      WHERE t.id = v.id
    `);
  });
}

/** Commits source registry sync differences as the `smart_home` signer without text. */
export const houseSyncSource = defineCommand({
  name: 'house.sync_source',
  schema: z.object({
    sourceId: HouseSourceId,
    discovery: DiscoverySchema,
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [src] = await tx
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.id, input.sourceId), eq(houseSources.burrowId, ctx.burrow.id)));
    if (!src?.enabled) return { changed: false };
    if (!input.discovery.complete) return { changed: false };

    const [house] = await tx.select().from(houses).where(eq(houses.id, src.houseId));
    if (!house) return { changed: false };

    const [roomRows, existingDevices, allSourceCaps, hiddenBridgeRows] = await Promise.all([
      tx.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
      tx.select().from(houseDevices).where(eq(houseDevices.sourceId, src.id)),
      tx.select().from(houseCapabilities).where(eq(houseCapabilities.sourceId, src.id)),
      src.engine === 'homeassistant'
        ? tx
            .select()
            .from(houseBridgeHidden)
            .where(and(eq(houseBridgeHidden.houseId, house.id), eq(houseBridgeHidden.haSourceId, src.id)))
        : Promise.resolve([]),
    ]);

    // The bridge keeps a moved device's entities; House leaves them out while the native device is the source. By the
    // moved entities' ids and registry ids (a rename in Home Assistant keeps the registry id), not by Home Assistant's
    // device: one Home Assistant device can be several House devices (one per area), and only the moved one goes. From
    // the switch on, the moved House device's own grouping is left out whole, so an entity Home Assistant adds to that
    // device later brings no second copy back (which would also stand in Move back's way).
    let effectiveDiscovery = input.discovery as EngineDiscovery;
    if (src.engine === 'homeassistant' && hiddenBridgeRows.length > 0) {
      const hiddenEntityIds = new Set<string>();
      const hiddenRegistryIds = new Set<string>();
      const hiddenDevices = new Set<string>();
      for (const h of hiddenBridgeRows) {
        if (h.haEntityId) {
          hiddenEntityIds.add(h.haEntityId.toLowerCase());
          if (h.haExternalId) hiddenRegistryIds.add(h.haExternalId);
        } else if (h.haExternalId) hiddenDevices.add(h.haExternalId);
      }
      const hiddenCap = (c: { entityId: string | null; externalId: string }) =>
        (c.entityId !== null && hiddenEntityIds.has(c.entityId.toLowerCase())) ||
        hiddenRegistryIds.has(c.externalId);
      const filteredDevices: DiscoveredDevice[] = [];
      for (const dev of effectiveDiscovery.devices) {
        if (hiddenDevices.has(dev.externalId)) continue;
        if (dev.entityId && hiddenEntityIds.has(dev.entityId.toLowerCase())) continue;
        const keptCaps = dev.capabilities.filter((c) => !hiddenCap(c));
        if (keptCaps.length === 0) continue;
        filteredDevices.push(
          keptCaps.length === dev.capabilities.length ? dev : { ...dev, capabilities: keptCaps },
        );
      }
      effectiveDiscovery = { ...effectiveDiscovery, devices: filteredDevices };
    }
    if (src.engine === 'native')
      effectiveDiscovery = splitNativeParts(effectiveDiscovery, existingDevices, allSourceCaps);

    const roomById = new Map(roomRows.map((r) => [r.id, r]));
    const roomByAreaId = new Map<string, { id: string; name: string }>();
    const knownAreaIds = new Set<string>();
    for (const r of roomRows) {
      if (r.externalAreaId) {
        knownAreaIds.add(r.externalAreaId);
        roomByAreaId.set(r.externalAreaId, { id: r.id, name: r.name });
      }
    }

    const diff = diffSourceDiscovery({
      existingDevices,
      existingCapabilities: allSourceCaps,
      knownAreaIds,
      discovery: effectiveDiscovery,
      now: ctx.now,
    });

    // Track both initial DB owners and newly claimed externalIds in this transaction so batched
    // writes can never collide on `house_devices_source_ext_uidx` or `house_capabilities_source_ext_uidx`.
    const initialDeviceOwnerByExt = new Map(existingDevices.map((d) => [d.externalId, d.id]));
    const claimedDeviceExts = new Set<string>();
    const initialCapOwnerByExt = new Map(allSourceCaps.map((c) => [c.externalId, c.id]));
    const claimedCapExts = new Set<string>();

    const changedDeviceUpdates: DeviceUpdateRow[] = [];
    const newDeviceValues: (typeof houseDevices.$inferInsert)[] = [];
    const targetCaps: { targetDeviceId: string; cap: DiscoveredCapability }[] = [];
    const matchedExistingDeviceIds = new Set<string>();

    for (const { existing, discovered } of diff.matchedDevices) {
      matchedExistingDeviceIds.add(existing.id);
      const extCollision =
        existing.externalId !== discovered.externalId &&
        ((initialDeviceOwnerByExt.has(discovered.externalId) &&
          initialDeviceOwnerByExt.get(discovered.externalId) !== existing.id) ||
          claimedDeviceExts.has(discovered.externalId));
      const nextDevExternalId = extCollision ? existing.externalId : discovered.externalId;
      const nextDevAmbiguous = discovered.ambiguous || extCollision;
      const roomName = existing.roomId ? (roomById.get(existing.roomId)?.name ?? null) : null;
      const nextDeviceClass = existing.ownerSetClass
        ? existing.deviceClass
        : initialClassForDevice(discovered, existing.placement, roomName, src.engine);
      const nextName = existing.ownerSetName ? existing.name : discovered.name;
      const nextNameKey = existing.ownerSetName ? null : (discovered.nameKey ?? null);
      const nextNameNumber = existing.ownerSetName ? null : (discovered.nameNumber ?? null);

      // Only the Home Assistant bridge knows a device's registry identifiers; a device moved onto another source keeps
      // the ones it had, so the inventory and a later match can still name the physical device.
      const fromHa = src.engine === 'homeassistant';
      const nextDeviceExternalId = discovered.deviceExternalId;
      const nextEntityId = discovered.entityId;
      const nextHaIdentifiers = fromHa ? (discovered.haIdentifiers ?? []) : (existing.haIdentifiers ?? []);
      const nextHaConnections = fromHa ? (discovered.haConnections ?? []) : (existing.haConnections ?? []);
      const nextHaSerialNumber = fromHa
        ? (discovered.haSerialNumber ?? null)
        : (existing.haSerialNumber ?? null);

      if (
        existing.externalId !== nextDevExternalId ||
        existing.deviceExternalId !== nextDeviceExternalId ||
        existing.missingSince !== null ||
        existing.goneAt !== null ||
        existing.ambiguous !== nextDevAmbiguous ||
        existing.unregistered !== discovered.unregistered ||
        existing.entityId !== nextEntityId ||
        existing.name !== nextName ||
        (existing.nameKey ?? null) !== nextNameKey ||
        (existing.nameNumber ?? null) !== nextNameNumber ||
        existing.deviceClass !== nextDeviceClass ||
        canonicalJson(existing.haIdentifiers ?? []) !== canonicalJson(nextHaIdentifiers) ||
        canonicalJson(existing.haConnections ?? []) !== canonicalJson(nextHaConnections) ||
        (existing.haSerialNumber ?? null) !== nextHaSerialNumber
      ) {
        if (existing.externalId !== nextDevExternalId) {
          claimedDeviceExts.add(nextDevExternalId);
        }
        changedDeviceUpdates.push({
          id: existing.id,
          externalId: nextDevExternalId,
          deviceExternalId: nextDeviceExternalId,
          entityId: nextEntityId,
          haIdentifiers: nextHaIdentifiers,
          haConnections: nextHaConnections,
          haSerialNumber: nextHaSerialNumber,
          name: nextName,
          nameKey: nextNameKey,
          nameNumber: nextNameNumber,
          deviceClass: nextDeviceClass,
          unregistered: discovered.unregistered,
          ambiguous: nextDevAmbiguous,
        });
      }

      for (const cap of discovered.capabilities) {
        targetCaps.push({ targetDeviceId: existing.id, cap });
      }
    }

    // Prepare brand-new device rows (capabilities are matched source-wide below so moves never collide).
    for (const dev of diff.newDevices) {
      const existingOwner = initialDeviceOwnerByExt.get(dev.externalId);
      if (existingOwner) {
        for (const cap of dev.capabilities) targetCaps.push({ targetDeviceId: existingOwner, cap });
        continue;
      }
      if (claimedDeviceExts.has(dev.externalId)) continue;
      claimedDeviceExts.add(dev.externalId);

      const matchedRoom = dev.externalAreaId ? (roomByAreaId.get(dev.externalAreaId) ?? null) : null;
      const placement: z.output<typeof HouseDevicePlacement> =
        dev.defaultPlacement === 'technical' ? 'technical' : matchedRoom ? 'room' : 'unplaced';
      const roomId = placement === 'room' && matchedRoom ? matchedRoom.id : null;
      const deviceClass = initialClassForDevice(dev, placement, matchedRoom?.name ?? null, src.engine);
      const deviceId = newId('houseDevice');

      newDeviceValues.push({
        id: deviceId,
        houseId: house.id,
        sourceId: src.id,
        engine: src.engine,
        placement,
        roomId,
        position: 0,
        name: dev.name,
        nameKey: dev.nameKey ?? null,
        nameNumber: dev.nameNumber ?? null,
        ownerSetName: false,
        deviceClass,
        ownerSetClass: false,
        hidden: false,
        climateLimits: null,
        externalId: dev.externalId,
        deviceExternalId: dev.deviceExternalId,
        entityId: dev.entityId,
        haIdentifiers: dev.haIdentifiers ?? [],
        haConnections: dev.haConnections ?? [],
        haSerialNumber: dev.haSerialNumber ?? null,
        unregistered: dev.unregistered,
        ambiguous: dev.ambiguous,
        missingSince: null,
        goneAt: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });

      for (const cap of dev.capabilities) {
        targetCaps.push({ targetDeviceId: deviceId, cap });
      }
    }

    // Source-wide 2-pass capability matching:
    // Pass 1 matches exact `externalId` across the entire source (so moving an entity between `dev:<id>` and
    // `ent:<id>` updates `device_id` on the existing capability row, keeping its id, paired contact, and history).
    // Pass 2 falls back to unique `entityId` among remaining unmatched rows (preferring the same device).
    const sourceCapByExt = new Map(allSourceCaps.map((c) => [c.externalId, c]));
    const sourceCapsByEntityId = new Map<string, (typeof allSourceCaps)[number][]>();
    for (const c of allSourceCaps) {
      if (c.entityId) {
        const list = sourceCapsByEntityId.get(c.entityId) ?? [];
        list.push(c);
        sourceCapsByEntityId.set(c.entityId, list);
      }
    }

    const seenCapIds = new Set<string>();
    const matchedCapByIndex = new Map<number, (typeof allSourceCaps)[number]>();

    for (let i = 0; i < targetCaps.length; i += 1) {
      const entry = targetCaps[i];
      if (!entry) continue;
      const byExtMatch = sourceCapByExt.get(entry.cap.externalId);
      if (byExtMatch && !seenCapIds.has(byExtMatch.id)) {
        seenCapIds.add(byExtMatch.id);
        matchedCapByIndex.set(i, byExtMatch);
      }
    }

    for (let i = 0; i < targetCaps.length; i += 1) {
      if (matchedCapByIndex.has(i)) continue;
      const entry = targetCaps[i];
      if (!entry?.cap.entityId) continue;
      const allCandidates = (sourceCapsByEntityId.get(entry.cap.entityId) ?? []).filter(
        (c) => !seenCapIds.has(c.id),
      );
      const onSameDevice = allCandidates.filter((c) => c.deviceId === entry.targetDeviceId);
      const picked =
        onSameDevice.length === 1
          ? onSameDevice[0]
          : allCandidates.length === 1
            ? allCandidates[0]
            : undefined;
      if (picked) {
        seenCapIds.add(picked.id);
        matchedCapByIndex.set(i, picked);
      }
    }

    const changedCapUpdates: CapabilityUpdateRow[] = [];
    const newCapValues: (typeof houseCapabilities.$inferInsert)[] = [];

    for (let i = 0; i < targetCaps.length; i += 1) {
      const entry = targetCaps[i];
      if (!entry) continue;
      const { targetDeviceId, cap } = entry;
      const match = matchedCapByIndex.get(i);
      if (match) {
        const capExtCollision =
          match.externalId !== cap.externalId &&
          ((initialCapOwnerByExt.has(cap.externalId) &&
            initialCapOwnerByExt.get(cap.externalId) !== match.id) ||
            claimedCapExts.has(cap.externalId));
        const nextCapExtId = capExtCollision ? match.externalId : cap.externalId;
        const nextCapAmbiguous = cap.ambiguous || capExtCollision;
        // A capability moved off Home Assistant keeps the strictness House gave it there (a door stays a door)
        // whatever its native source says on a later read.
        const capMeta = match.originHaEntityId ? keepMovedStrictness(match.meta, cap.meta) : cap.meta;
        const metaChanged = canonicalJson(match.meta) !== canonicalJson(capMeta);
        if (
          match.deviceId !== targetDeviceId ||
          match.externalId !== nextCapExtId ||
          match.deviceExternalId !== cap.deviceExternalId ||
          match.entityId !== cap.entityId ||
          match.kind !== cap.kind ||
          match.name !== cap.name ||
          match.readOnly !== cap.readOnly ||
          match.ambiguous !== nextCapAmbiguous ||
          match.unregistered !== cap.unregistered ||
          match.position !== cap.position ||
          match.missingSince !== null ||
          metaChanged
        ) {
          if (match.externalId !== nextCapExtId) {
            claimedCapExts.add(nextCapExtId);
          }
          changedCapUpdates.push({
            id: match.id,
            deviceId: targetDeviceId,
            externalId: nextCapExtId,
            deviceExternalId: cap.deviceExternalId,
            entityId: cap.entityId,
            kind: cap.kind,
            name: cap.name,
            readOnly: cap.readOnly,
            unregistered: cap.unregistered,
            ambiguous: nextCapAmbiguous,
            meta: capMeta,
            position: cap.position,
          });
        }
      } else {
        if (initialCapOwnerByExt.has(cap.externalId) || claimedCapExts.has(cap.externalId)) continue;
        claimedCapExts.add(cap.externalId);
        newCapValues.push({
          id: newId('houseCapability'),
          houseId: house.id,
          deviceId: targetDeviceId,
          sourceId: src.id,
          kind: cap.kind,
          name: cap.name,
          externalId: cap.externalId,
          deviceExternalId: cap.deviceExternalId,
          entityId: cap.entityId,
          unregistered: cap.unregistered,
          ambiguous: cap.ambiguous,
          readOnly: cap.readOnly,
          meta: cap.meta,
          pairedContactId: null,
          position: cap.position,
          missingSince: null,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
      }
    }

    const missingCapIds: string[] = [];
    for (const oldCap of allSourceCaps) {
      if (
        matchedExistingDeviceIds.has(oldCap.deviceId) &&
        !seenCapIds.has(oldCap.id) &&
        !oldCap.missingSince
      ) {
        missingCapIds.push(oldCap.id);
      }
    }

    // Apply writes in FK-safe order: matched device updates and new devices first, then capabilities, then lifecycle.
    if (changedDeviceUpdates.length > 0) {
      await batchUpdateHouseDevices(tx, changedDeviceUpdates, ctx.now);
    }
    if (newDeviceValues.length > 0) {
      await insertChunked(newDeviceValues, INSERT_CHUNK_SIZE, (chunk) =>
        tx.insert(houseDevices).values(chunk),
      );
    }
    if (changedCapUpdates.length > 0) {
      await batchUpdateHouseCapabilities(tx, changedCapUpdates, ctx.now);
    }
    if (newCapValues.length > 0) {
      await insertChunked(newCapValues, INSERT_CHUNK_SIZE, (chunk) =>
        tx.insert(houseCapabilities).values(chunk),
      );
    }
    if (missingCapIds.length > 0) {
      await insertChunked(missingCapIds, UPDATE_ID_CHUNK_SIZE, (chunk) =>
        tx
          .update(houseCapabilities)
          .set({ missingSince: ctx.now, updatedAt: ctx.now })
          .where(inArray(houseCapabilities.id, chunk)),
      );
    }
    if (diff.missingUpdates.length > 0) {
      await batchUpdateHouseDeviceLifecycle(tx, diff.missingUpdates, ctx.now);
    }

    // Offer newly discovered HA areas in House settings and persist source temperatureUnit / weatherEntityId.
    const floorNames = new Map(input.discovery.groups.map((f) => [f.externalFloorId, f.name]));
    const discoveredAreas = diff.newAreas.map((a) => ({
      sourceId: src.id,
      externalAreaId: a.externalAreaId,
      name: a.name,
      externalFloorId: a.externalFloorId,
      floorName: a.externalFloorId ? (floorNames.get(a.externalFloorId) ?? null) : null,
    }));
    const nextWeatherId = input.discovery.weatherEntityId ?? null;
    // An energy setup that wasn't read this time stays as it was.
    const nextEnergyPrefs =
      input.discovery.energyPrefs === undefined ? (src.energyPrefs ?? null) : input.discovery.energyPrefs;
    const sourceMetaChanged =
      src.temperatureUnit !== input.discovery.temperatureUnit ||
      src.weatherEntityId !== nextWeatherId ||
      canonicalJson(src.discoveredAreas ?? []) !== canonicalJson(discoveredAreas) ||
      canonicalJson(src.energyPrefs ?? null) !== canonicalJson(nextEnergyPrefs);

    if (sourceMetaChanged) {
      await tx
        .update(houseSources)
        .set({
          discoveredAreas,
          temperatureUnit: input.discovery.temperatureUnit,
          weatherEntityId: nextWeatherId,
          energyPrefs: nextEnergyPrefs,
          updatedAt: ctx.now,
        })
        .where(eq(houseSources.id, src.id));
    }

    if (nextEnergyPrefs !== null && house.energyPicks === null) {
      await seedHouseEnergyPicksTx(tx, house.id, ctx.now);
    }

    // Upsert HA person users.
    await upsertDiscoveredPeople(tx, house.id, src.id, input.discovery.people, ctx.now);

    const anyChanged =
      diff.changed ||
      changedDeviceUpdates.length > 0 ||
      newDeviceValues.length > 0 ||
      changedCapUpdates.length > 0 ||
      newCapValues.length > 0 ||
      missingCapIds.length > 0 ||
      sourceMetaChanged;

    if (anyChanged) {
      const nextRevision = house.revision + 1;
      await tx
        .update(houses)
        .set({ revision: nextRevision, updatedAt: ctx.now })
        .where(eq(houses.id, house.id));
      await ctx.emit({
        type: 'house.source_synced',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          houseId: house.id,
          sourceId: src.id,
          added: newDeviceValues.length,
          missing: diff.missingUpdates.length,
        },
      });
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      const houseId = house.id;
      ctx.after(async () => {
        const svc = houseServiceFor(services);
        await svc.refreshBurrow(burrowId);
        svc.emitReset(burrowId, nextRevision, houseId);
      });
    }

    return { changed: anyChanged };
  },
});

/** Persists a Home Assistant source's excluded oversized entities (with timestamps) through the commit pipeline. */
export const houseSetExcludedEntities = defineCommand({
  name: 'house.set_excluded_entities',
  schema: z.object({
    sourceId: HouseSourceId,
    excludedEntities: z
      .array(
        z.object({
          entityId: z.string().min(1).max(256),
          excludedAt: Timestamp,
        }),
      )
      .max(500),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [src] = await tx
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.id, input.sourceId), eq(houseSources.burrowId, ctx.burrow.id)));
    if (!src) return { changed: false };
    const sorted = [...input.excludedEntities].sort((a, b) => a.entityId.localeCompare(b.entityId));
    if (canonicalJson(src.excludedEntities ?? []) === canonicalJson(sorted)) {
      return { changed: false };
    }
    await tx
      .update(houseSources)
      .set({ excludedEntities: sorted, updatedAt: ctx.now })
      .where(eq(houseSources.id, src.id));
    return { changed: true };
  },
});
