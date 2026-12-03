/**
 * Owner read builder for `house.alarm.get` (provisional session minor 52).
 *
 * Returns the house's alarm configuration, live runtime state, all available binary sensors
 * (with safety class & live active status), writable siren options, and household recipient options.
 */
import {
  defaultHouseAlarmConfig,
  type HouseAlarmRecipientOption,
  type HouseAlarmRuntimeState,
  type HouseAlarmSensorOption,
  type HouseAlarmSettingsResponse,
  type HouseAlarmSirenOption,
  initialHouseAlarmRuntimeState,
  isAlarmSirenCapability,
  isBinarySensorActive,
  normalizeHousePermissions,
  safetyKindForCapability,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import {
  houseAlarms,
  houseCapabilities,
  houseDevices,
  housePermissions,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';
import { shortName } from '../read/principals';
import type { Services } from '../services';
import { protocolKnowsHouseAlarm, requireHouseOwner } from './access';
import { houseServiceFor } from './service';

export async function readHouseAlarmSettings(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseAlarmSettingsResponse> {
  if (!protocolKnowsHouseAlarm(protocolMinor)) throw notFound('Alarm');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');

  const [alarmRow] = await services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id));

  const [sourceRows, roomRows, deviceRows, capRows, personRows, permRows, owner] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    services.db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    services.db
      .select({
        id: principals.id,
        kind: principals.kind,
        name: principals.name,
        shortName: principals.shortName,
        memberAccess: principals.memberAccess,
        system: principals.system,
      })
      .from(principals)
      .where(and(eq(principals.burrowId, access.burrow.id), eq(principals.kind, 'person'))),
    services.db.select().from(housePermissions).where(eq(housePermissions.houseId, house.id)),
    thePerson(services.db, access.burrow.id),
  ]);

  const svc = houseServiceFor(services);
  const enabledSources = new Map(sourceRows.filter((s) => s.enabled).map((s) => [s.id, s]));
  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));

  const sensorOptions: HouseAlarmSensorOption[] = [];
  const sirenOptions: HouseAlarmSirenOption[] = [];

  for (const cap of capRows) {
    const dev = deviceById.get(cap.deviceId);
    if (!dev || dev.hidden || dev.goneAt !== null) continue;
    const src = enabledSources.get(dev.sourceId);
    if (!src) continue;

    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const engine = svc.engineFor(dev.engine);
    const live = engine?.stateOf(dev.sourceId, {
      externalId: cap.externalId,
      entityId: cap.entityId,
      kind: cap.kind,
      meta: cap.meta,
    });
    const capAvailable =
      !dev.ambiguous &&
      dev.missingSince === null &&
      !cap.ambiguous &&
      cap.missingSince === null &&
      (live?.state.available ?? true);

    if (cap.kind === 'binary') {
      sensorOptions.push({
        deviceId: dev.id,
        capabilityId: cap.id,
        name: cap.name,
        deviceName: dev.name,
        roomId: dev.roomId,
        roomName,
        deviceClass: cap.meta.deviceClass ?? null,
        engine: dev.engine,
        safetyKind: safetyKindForCapability({ kind: cap.kind, deviceClass: cap.meta.deviceClass }),
        available: capAvailable,
        active: isBinarySensorActive(live?.state),
      });
    } else if (
      !cap.readOnly &&
      !src.readOnly &&
      isAlarmSirenCapability({ entityId: cap.entityId, meta: cap.meta })
    ) {
      sirenOptions.push({
        deviceId: dev.id,
        capabilityId: cap.id,
        name: cap.name,
        deviceName: dev.name,
        roomId: dev.roomId,
        roomName,
        engine: dev.engine,
        available: capAvailable,
      });
    }
  }

  sensorOptions.sort(
    (a, b) =>
      (a.roomName ?? '').localeCompare(b.roomName ?? '') ||
      a.name.localeCompare(b.name) ||
      a.capabilityId.localeCompare(b.capabilityId),
  );
  sirenOptions.sort(
    (a, b) =>
      (a.roomName ?? '').localeCompare(b.roomName ?? '') ||
      a.name.localeCompare(b.name) ||
      a.capabilityId.localeCompare(b.capabilityId),
  );

  const permByPrincipal = new Map(
    permRows.map((r) => [r.principalId, normalizeHousePermissions(r.permissions)]),
  );
  const recipientOptions: HouseAlarmRecipientOption[] = [];
  for (const p of personRows) {
    if (p.system !== null) continue;
    const isOwner = owner?.id === p.id && p.memberAccess === null;
    if (!isOwner && p.memberAccess === null) continue;
    const perms = permByPrincipal.get(p.id);
    recipientOptions.push({
      principalId: p.id,
      name: shortName(p),
      role: isOwner ? 'owner' : 'member',
      hasAlerts: isOwner ? true : Boolean(perms?.see && perms.alerts),
    });
  }
  recipientOptions.sort((a, b) =>
    a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'owner' ? -1 : 1,
  );

  const liveRuntime = svc.alarm.runtimeStateFor(access.burrow.id);
  const runtime: HouseAlarmRuntimeState =
    liveRuntime ??
    (alarmRow
      ? {
          state: alarmRow.state,
          targetMode: alarmRow.targetMode,
          previousArmedMode: alarmRow.previousArmedMode,
          stateChangedAt: alarmRow.stateChangedAt.toISOString(),
          deadlineAt: alarmRow.deadlineAt?.toISOString() ?? null,
          bypassedSensors: alarmRow.bypassedSensors,
          trigger: alarmRow.triggerInfo,
          changedBy: alarmRow.changedBy,
        }
      : initialHouseAlarmRuntimeState(services.clock().toISOString()));

  return {
    houseId: house.id,
    deviceId: alarmRow?.deviceId ?? null,
    capabilityId: alarmRow?.capabilityId ?? null,
    revision: alarmRow?.revision ?? 0,
    config: alarmRow?.config ?? defaultHouseAlarmConfig(),
    runtime,
    sensorOptions,
    sirenOptions,
    recipientOptions,
  };
}
