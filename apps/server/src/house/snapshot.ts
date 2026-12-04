/**
 * Builds an assembled `HouseSnapshot` from the server's household tables combined with live state from
 * each engine (never storing device state in Postgres).
 *
 * When `resolveCausesForRoomId` is supplied (an open room sheet), resolves "why it's on" for lit lights
 * in that room: Home Assistant lights from exact HA context id action records or cached HA logbook
 * entries, and native lights from Whombat's own action records and house automation runs.
 */
import {
  alarmRuntimeToCapabilityState,
  classifyCapability,
  evaluateHouseAlerts,
  type HouseCapability,
  type HouseCapabilityState,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseGroup,
  type HouseRoom,
  type HouseScene,
  type HouseSceneAction,
  type HouseSnapshot,
  type HouseSourceNotAnswering,
  type HouseTempUnit,
  type PlaceInput,
} from '@whombat/core';
import { and, eq, gte, inArray, isNull, lte, ne, or } from 'drizzle-orm';
import {
  automationRunSteps,
  automationRuns,
  automations,
  burrows,
  catalogConnections,
  houseActions,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseGroups,
  housePeopleMap,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import type { Services } from '../services';
import { alarmRuntimeOfRow } from './alarm-runtime';
import { filterHouseAlertsByWatch } from './alerts';
import { loadHousePeoplePresence } from './presence';
import { houseServiceFor } from './service';
import { outsideWeatherForHouse } from './weather';
import {
  houseProgramTopLevelLightOnKinds,
  NATIVE_CAUSE_AFTER_MS,
  NATIVE_CAUSE_BEFORE_MS,
  type NativeAutomationRunCandidate,
  type NativeWhombatActionCandidate,
  resolveLightCause,
  resolveNativeLightCause,
  stepOutputLightOnMatch,
  type WhombatActionCause,
} from './why-on';

function normalizeStoredLimits(
  limits: HouseClimateLimits | null | undefined,
  fallbackUnit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit: fallbackUnit };
}

export async function loadHouseSnapshot(
  services: Services,
  burrowId: string,
  options: {
    resolveCausesForRoomId?: string | null;
    resolveCausesForRoomIds?: readonly string[];
    includeAlerts?: boolean;
    /**
     * Only these devices, without the outside weather: for a reader that needs a few devices, such as Apple Home,
     * which follows the picked devices on every change and checks one device for each write.
     */
    deviceIds?: readonly string[];
  } = {},
): Promise<HouseSnapshot | null> {
  const [house] = await services.db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  const [burrow] = await services.db
    .select({ place: burrows.place, timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));

  const only = options.deviceIds ? [...new Set(options.deviceIds)] : null;
  const [sources, groupRows, roomRows, deviceRows, capRows, sceneRows, people, alarmRows] = await Promise.all(
    [
      services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
      services.db.select().from(houseGroups).where(eq(houseGroups.houseId, house.id)),
      services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
      only?.length === 0
        ? []
        : services.db
            .select()
            .from(houseDevices)
            .where(
              and(eq(houseDevices.houseId, house.id), only ? inArray(houseDevices.id, only) : undefined),
            ),
      only?.length === 0
        ? []
        : services.db
            .select()
            .from(houseCapabilities)
            .where(
              and(
                eq(houseCapabilities.houseId, house.id),
                only ? inArray(houseCapabilities.deviceId, only) : undefined,
              ),
            ),
      services.db.select().from(houseScenes).where(eq(houseScenes.houseId, house.id)),
      loadHousePeoplePresence(services.db, burrowId, house.id),
      services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id)),
    ],
  );

  const svc = houseServiceFor(services);
  const enabledSources = sources.filter((s) => s.enabled);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const roomById = new Map(roomRows.map((r) => [r.id, r]));

  const connIds = [
    ...new Set(
      enabledSources
        .filter((s) => s.engine === 'homeassistant' || s.engine === 'victron' || s.engine === 'protect')
        .map((s) => s.connectionId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const connRows =
    connIds.length > 0
      ? await services.db
          .select({ id: catalogConnections.id, status: catalogConnections.status })
          .from(catalogConnections)
          .where(inArray(catalogConnections.id, connIds))
      : [];
  const connStatusById = new Map(connRows.map((c) => [c.id, c.status]));

  // Capture the monotonic live version and synchronous engine state (devices, health, grid power) together
  // before awaiting async light causes or weather, so any later live change gets a strictly higher version.
  const liveVersion = svc.nextLiveVersion(burrowId);
  const gridPower = svc.gridPowerFor(enabledSources);

  // Source outage lines (includes removed or switched-off connections for HA, Victron, and Protect).
  // Sources still awaiting their first connect since server start (`downSince === null`) are tracked
  // separately in `startingSourceIds` so they never raise a false outage on startup.
  const sourcesNotAnswering: HouseSourceNotAnswering[] = [];
  const downSourceIds = new Set<string>();
  const startingSourceIds: string[] = [];
  for (const src of enabledSources) {
    const h = svc.sourceHealthFor(src.id, src.engine);
    const needsConn = src.engine === 'homeassistant' || src.engine === 'victron' || src.engine === 'protect';
    const connInactive =
      needsConn && (!src.connectionId || connStatusById.get(src.connectionId) !== 'active');
    if (connInactive) {
      downSourceIds.add(src.id);
      sourcesNotAnswering.push({
        sourceId: src.id,
        engine: src.engine,
        connectionId: src.connectionId,
        name: src.name,
        since: (h?.downSince ?? services.clock()).toISOString(),
      });
    } else if (h && !h.answering) {
      if (h.downSince === null) {
        startingSourceIds.push(src.id);
      } else {
        downSourceIds.add(src.id);
        sourcesNotAnswering.push({
          sourceId: src.id,
          engine: src.engine,
          connectionId: src.connectionId,
          name: src.name,
          since: h.downSince.toISOString(),
          // Why it stopped, when the source says (a native integration whose sign-in was taken back).
          ...(h.reason ? { reason: h.reason } : {}),
        });
      }
    }
  }

  const causeRoomIds = new Set<string>();
  if (options.resolveCausesForRoomId) causeRoomIds.add(options.resolveCausesForRoomId);
  if (options.resolveCausesForRoomIds) {
    for (const rid of options.resolveCausesForRoomIds) causeRoomIds.add(rid);
  }

  // Group capabilities by deviceId.
  const capsByDevice = new Map<string, (typeof capRows)[number][]>();
  for (const cap of capRows) {
    const list = capsByDevice.get(cap.deviceId) ?? [];
    list.push(cap);
    capsByDevice.set(cap.deviceId, list);
  }

  // Track lit lights in the open room that need "why it's on" resolution.
  interface PendingHaLightCause {
    capability: HouseCapability;
    sourceId: string;
    connectionId: string;
    entityId: string;
    lastChanged: string;
    contextId: string | null;
  }
  interface PendingNativeLightCause {
    capability: HouseCapability;
    deviceId: string;
    capabilityId: string;
    lastChanged: string;
  }
  const pendingHaCauses: PendingHaLightCause[] = [];
  const pendingNativeCauses: PendingNativeLightCause[] = [];

  const assembledDevices: HouseDevice[] = [];
  for (const dev of deviceRows) {
    const src = sourceById.get(dev.sourceId);
    if (!src?.enabled) continue;
    const engine = svc.engineFor(dev.engine);
    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const sourceDown = downSourceIds.has(dev.sourceId);
    const deviceUnavailable = dev.ambiguous || dev.missingSince !== null || dev.goneAt !== null;

    const rawCaps = (capsByDevice.get(dev.id) ?? []).sort((a, b) => a.position - b.position);
    const builtCaps: HouseCapability[] = [];

    for (const cap of rawCaps) {
      const live = engine?.stateOf(dev.sourceId, {
        externalId: cap.externalId,
        entityId: cap.entityId,
        kind: cap.kind,
        meta: cap.meta,
      });

      const state: HouseCapabilityState = live?.state ?? {
        available: false,
        stale: sourceDown,
        lastChanged: null,
      };
      if (sourceDown) state.stale = true;

      const capAvailable =
        !deviceUnavailable && !cap.ambiguous && cap.missingSince === null && state.available;
      state.available = capAvailable;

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

      // Home Assistant's unique id and integration only pair entities when a device moves; the apps never need them.
      // A mark a moved control once waited for no longer counts: nothing waits for the owner's word now.
      const {
        haUniqueId: _haUniqueId,
        haPlatform: _haPlatform,
        needsClass: _needsClass,
        ...sentMeta
      } = cap.meta;
      const meta = {
        ...sentMeta,
        doorKind: classification.doorKind,
        isContact: classification.isContact,
        pairedContactId: cap.pairedContactId ?? cap.meta.pairedContactId ?? null,
        ...(cap.coldWatch ? { coldWatch: cap.coldWatch } : {}),
      };

      const built: HouseCapability = {
        id: cap.id,
        deviceId: dev.id,
        kind: cap.kind,
        name: cap.name,
        available: capAvailable,
        readOnly: classification.readOnly,
        seenWith: classification.seenWith,
        ...(classification.alsoSeenWith?.length ? { alsoSeenWith: classification.alsoSeenWith } : {}),
        actedWith: classification.actedWith,
        ...(classification.modeActedWith ? { modeActedWith: classification.modeActedWith } : {}),
        meta,
        source: {
          engine: dev.engine,
          sourceId: dev.sourceId,
          externalId: cap.externalId,
          deviceExternalId: cap.deviceExternalId,
          entityId: cap.entityId,
          unregistered: cap.unregistered,
          ambiguous: cap.ambiguous,
          temperatureUnit: src.temperatureUnit,
        },
        state,
      };

      if (
        causeRoomIds.size > 0 &&
        dev.placement === 'room' &&
        dev.roomId &&
        causeRoomIds.has(dev.roomId) &&
        cap.kind === 'light' &&
        built.state.on === true &&
        built.state.lastChanged
      ) {
        if (dev.engine === 'homeassistant' && src.connectionId && cap.entityId) {
          pendingHaCauses.push({
            capability: built,
            sourceId: src.id,
            connectionId: src.connectionId,
            entityId: cap.entityId,
            lastChanged: built.state.lastChanged,
            contextId: live?.contextId ?? null,
          });
        } else if (dev.engine !== 'homeassistant') {
          pendingNativeCauses.push({
            capability: built,
            deviceId: dev.id,
            capabilityId: cap.id,
            lastChanged: built.state.lastChanged,
          });
        }
      }

      builtCaps.push(built);
    }

    const anyAvailable = builtCaps.some((c) => c.available);
    assembledDevices.push({
      id: dev.id,
      placement: dev.placement,
      roomId: dev.roomId,
      position: dev.position,
      name: dev.name,
      ...(dev.ownerSetName
        ? {}
        : {
            ...(dev.nameKey ? { nameKey: dev.nameKey } : {}),
            ...(dev.nameNumber != null ? { nameNumber: dev.nameNumber } : {}),
          }),
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      hidden: dev.hidden,
      available: !deviceUnavailable && (builtCaps.length === 0 || anyAvailable),
      stale: sourceDown,
      ambiguous: dev.ambiguous,
      missingSince: dev.missingSince?.toISOString() ?? null,
      gone: dev.goneAt !== null,
      climateLimits: normalizeStoredLimits(dev.climateLimits, house.temperatureUnit),
      source: {
        engine: dev.engine,
        sourceId: dev.sourceId,
        externalId: dev.externalId,
        deviceExternalId: dev.deviceExternalId,
        entityId: dev.entityId,
        unregistered: dev.unregistered,
        ambiguous: dev.ambiguous,
        temperatureUnit: src.temperatureUnit,
      },
      capabilities: builtCaps,
    });
  }

  // Append Whombat's built-in house alarm mode as a door-gated `alarm` capability when enabled.
  const alarmRow = alarmRows[0];
  if (alarmRow?.config.enabled && (!only || only.includes(alarmRow.deviceId))) {
    const liveAlarm = svc.alarm.runtimeStateFor(burrowId) ?? alarmRuntimeOfRow(alarmRow);
    const alarmSource = {
      engine: 'native' as const,
      sourceId: alarmRow.sourceId,
      externalId: 'whombat:alarm',
      deviceExternalId: 'whombat:alarm',
      entityId: null,
      unregistered: false,
      ambiguous: false,
    };
    assembledDevices.push({
      id: alarmRow.deviceId,
      placement: 'room',
      roomId: null,
      position: 0,
      name: alarmRow.config.name,
      deviceClass: 'door',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: alarmSource,
      capabilities: [
        {
          id: alarmRow.capabilityId,
          deviceId: alarmRow.deviceId,
          kind: 'alarm',
          name: alarmRow.config.name,
          available: true,
          readOnly: false,
          seenWith: 'doors',
          actedWith: 'doors',
          meta: {
            deviceClass: 'alarm',
            unit: null,
            min: null,
            max: null,
            step: null,
            doorKind: 'alarm',
            needsCode: false,
            supportsArmNight: true,
            isWhombatAlarm: true,
            matter: true,
          },
          source: alarmSource,
          state: alarmRuntimeToCapabilityState(liveAlarm),
        },
      ],
    });
  }

  // Resolve "Why it's on" for lit lights in the currently requested open room only.
  if (pendingHaCauses.length > 0 || pendingNativeCauses.length > 0) {
    await Promise.all([
      pendingHaCauses.length > 0 ? attachLightCauses(services, house.id, pendingHaCauses) : Promise.resolve(),
      pendingNativeCauses.length > 0
        ? attachNativeLightCauses(services, burrowId, house.id, sceneRows, pendingNativeCauses)
        : Promise.resolve(),
    ]);
  }

  const outsideWeather = only
    ? null
    : await outsideWeatherForHouse(
        services,
        {
          place: (burrow?.place ?? null) as PlaceInput | null,
          timeZone: burrow?.timeZone ?? 'UTC',
        },
        () => svc.haWeatherFor(enabledSources),
      );

  const groups: HouseGroup[] = groupRows.map((g) => ({
    id: g.id,
    name: g.name,
    kind: g.kind,
    position: g.position,
    externalFloorId: g.externalFloorId,
  }));

  const rooms: HouseRoom[] = roomRows.map((r) => ({
    id: r.id,
    groupId: r.groupId,
    name: r.name,
    icon: r.icon,
    position: r.position,
    externalAreaId: r.externalAreaId,
  }));

  const scenes: HouseScene[] = sceneRows
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((s) => ({
      id: s.id,
      name: s.name,
      roomId: s.roomId,
      icon: s.icon,
      position: s.position,
      actions: s.actions,
      seenWith: 'use',
      actedWith: 'use',
    }));

  const now = services.clock();
  const timeZone = burrow?.timeZone ?? 'UTC';
  const baseSnapshot: HouseSnapshot = {
    houseId: house.id,
    serverStartId: svc.serverStartId,
    name: house.name,
    revision: house.revision,
    liveVersion,
    temperatureUnit: house.temperatureUnit,
    timeZone,
    climateLimits: normalizeStoredLimits(house.climateLimits, house.temperatureUnit),
    insideSensorIds: house.insideSensorIds,
    groups,
    rooms,
    devices: assembledDevices,
    scenes,
    outsideWeather,
    gridPower,
    needsLookCount: 0,
    people,
    now: now.toISOString(),
    sourceIds: enabledSources.map((s) => s.id),
    ...(startingSourceIds.length > 0 ? { startingSourceIds } : {}),
    sourcesNotAnswering,
  };

  if (options.includeAlerts === false) {
    return baseSnapshot;
  }

  const evaluated = evaluateHouseAlerts(baseSnapshot, now);
  const activeAlerts = await filterHouseAlertsByWatch(services, burrowId, baseSnapshot, evaluated, now);
  return {
    ...baseSnapshot,
    alerts: activeAlerts,
    needsLookCount: activeAlerts.length,
  };
}

async function attachLightCauses(
  services: Services,
  houseId: string,
  lights: readonly {
    capability: HouseCapability;
    sourceId: string;
    connectionId: string;
    entityId: string;
    lastChanged: string;
    contextId: string | null;
  }[],
): Promise<void> {
  const svc = houseServiceFor(services);
  const now = services.clock();

  // Load confirmed HA user → Whombat person mappings once.
  const confirmedRows = await services.db
    .select({
      haUserId: housePeopleMap.haUserId,
      principalShortName: principals.shortName,
      principalName: principals.name,
    })
    .from(housePeopleMap)
    .innerJoin(principals, eq(principals.id, housePeopleMap.principalId))
    .where(and(eq(housePeopleMap.houseId, houseId), eq(housePeopleMap.confirmed, true)));

  const confirmedUsers = new Map<string, string>();
  for (const r of confirmedRows) confirmedUsers.set(r.haUserId, r.principalShortName ?? r.principalName);

  // Batch lookup matching Whombat action records by HA context id.
  const ctxIds = [...new Set(lights.map((l) => l.contextId).filter((c): c is string => Boolean(c)))];
  const actionByCtx = new Map<string, WhombatActionCause>();
  if (ctxIds.length > 0) {
    const rows = await services.db
      .select({
        actionId: houseActions.id,
        haContextId: houseActions.haContextId,
        actorShortName: principals.shortName,
        actorName: principals.name,
      })
      .from(houseActions)
      .innerJoin(principals, eq(principals.id, houseActions.actorId))
      .where(and(eq(houseActions.houseId, houseId), inArray(houseActions.haContextId, ctxIds)));
    for (const r of rows) {
      if (r.haContextId) {
        actionByCtx.set(r.haContextId, {
          actionId: r.actionId,
          haContextId: r.haContextId,
          actorName: r.actorShortName ?? r.actorName,
        });
      }
    }
  }

  await Promise.all(
    lights.map(async (light) => {
      const whombatAction = light.contextId ? (actionByCtx.get(light.contextId) ?? null) : null;
      const logbookEntries =
        whombatAction || !light.contextId
          ? []
          : await svc.ha.fetchLogbook(
              light.sourceId,
              light.connectionId,
              light.entityId,
              light.lastChanged,
              light.contextId,
            );
      light.capability.state.cause = resolveLightCause({
        entityId: light.entityId,
        lastChanged: light.lastChanged,
        contextId: light.contextId,
        now,
        whombatAction,
        logbookEntries,
        confirmedUsers,
      });
    }),
  );
}

const ACTION_SETTLE_PAD_MS = 60_000;
const RUNNING_AUTOMATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function attachNativeLightCauses(
  services: Services,
  burrowId: string,
  houseId: string,
  sceneRows: readonly { id: string; actions: HouseSceneAction[] }[],
  lights: readonly {
    capability: HouseCapability;
    deviceId: string;
    capabilityId: string;
    lastChanged: string;
  }[],
): Promise<void> {
  const now = services.clock();
  const parsedMs = lights.map((l) => Date.parse(l.lastChanged)).filter((ms) => Number.isFinite(ms));
  if (parsedMs.length === 0) {
    for (const light of lights) {
      light.capability.state.cause = resolveNativeLightCause({
        lastChanged: light.lastChanged,
        now,
        actions: [],
        automationRuns: [],
      });
    }
    return;
  }

  const minSinceMs = Math.min(...parsedMs);
  const maxSinceMs = Math.max(...parsedMs);
  const deviceIds = [...new Set(lights.map((l) => l.deviceId))];
  const capabilityIds = [...new Set(lights.map((l) => l.capabilityId))];
  const minWindow = new Date(minSinceMs - NATIVE_CAUSE_BEFORE_MS);
  const maxWindow = new Date(maxSinceMs + NATIVE_CAUSE_AFTER_MS);

  const [actionRows, runRows, sequenceRows] = await Promise.all([
    services.db
      .select({
        actionId: houseActions.id,
        deviceId: houseActions.deviceId,
        capabilityId: houseActions.capabilityId,
        action: houseActions.action,
        state: houseActions.state,
        createdAt: houseActions.createdAt,
        settledAt: houseActions.settledAt,
        actorShortName: principals.shortName,
        actorName: principals.name,
      })
      .from(houseActions)
      .innerJoin(principals, eq(principals.id, houseActions.actorId))
      .where(
        and(
          eq(houseActions.houseId, houseId),
          inArray(houseActions.deviceId, deviceIds),
          inArray(houseActions.capabilityId, capabilityIds),
          ne(houseActions.state, 'failed'),
          gte(houseActions.createdAt, new Date(minSinceMs - NATIVE_CAUSE_BEFORE_MS - ACTION_SETTLE_PAD_MS)),
          lte(houseActions.createdAt, maxWindow),
        ),
      ),
    services.db
      .select({
        runId: automationRuns.id,
        automationName: automations.name,
        definition: automationRuns.definition,
        status: automationRuns.status,
        createdAt: automationRuns.createdAt,
        startedAt: automationRuns.startedAt,
        finishedAt: automationRuns.finishedAt,
      })
      .from(automationRuns)
      .innerJoin(automations, eq(automations.id, automationRuns.automationId))
      .where(
        and(
          eq(automationRuns.burrowId, burrowId),
          lte(automationRuns.startedAt, maxWindow),
          or(
            gte(automationRuns.finishedAt, minWindow),
            and(
              isNull(automationRuns.finishedAt),
              gte(automationRuns.startedAt, new Date(minSinceMs - RUNNING_AUTOMATION_MAX_AGE_MS)),
            ),
          ),
        ),
      ),
    services.db
      .select({ id: houseSequences.id, definition: houseSequences.definition })
      .from(houseSequences)
      .where(eq(houseSequences.houseId, houseId)),
  ]);

  const actionsByCap = new Map<string, NativeWhombatActionCandidate[]>();
  for (const r of actionRows) {
    const key = `${r.deviceId}\0${r.capabilityId}`;
    const list = actionsByCap.get(key) ?? [];
    list.push({
      actionId: r.actionId,
      actorName: r.actorShortName ?? r.actorName,
      action: r.action,
      state: r.state,
      createdAtMs: r.createdAt.getTime(),
      settledAtMs: r.settledAt ? r.settledAt.getTime() : null,
    });
    actionsByCap.set(key, list);
  }

  const houseRuns = runRows.filter((r) => Boolean(r.definition?.house));
  const stepsByRun = new Map<string, { name: string; state: string; output: unknown; atMs: number }[]>();
  if (houseRuns.length > 0) {
    const stepRows = await services.db
      .select({
        runId: automationRunSteps.runId,
        name: automationRunSteps.name,
        state: automationRunSteps.state,
        output: automationRunSteps.output,
        startedAt: automationRunSteps.startedAt,
        finishedAt: automationRunSteps.finishedAt,
      })
      .from(automationRunSteps)
      .where(
        inArray(
          automationRunSteps.runId,
          houseRuns.map((r) => r.runId),
        ),
      );
    for (const s of stepRows) {
      const at = s.finishedAt ?? s.startedAt;
      if (!at) continue;
      const list = stepsByRun.get(s.runId) ?? [];
      list.push({ name: s.name, state: s.state, output: s.output, atMs: at.getTime() });
      stepsByRun.set(s.runId, list);
    }
  }

  const sceneMap = new Map(sceneRows.map((s) => [s.id, s.actions]));
  const seqMap = new Map(sequenceRows.map((s) => [s.id, s.definition]));

  for (const light of lights) {
    const key = `${light.deviceId}\0${light.capabilityId}`;
    const actions = actionsByCap.get(key) ?? [];
    const target = { deviceId: light.deviceId, capabilityId: light.capabilityId };
    const automationCandidates: NativeAutomationRunCandidate[] = [];
    for (const run of houseRuns) {
      const program = run.definition?.house;
      if (!program) continue;
      const recordedSteps = stepsByRun.get(run.runId) ?? [];
      let topLevelKinds: Set<'capability' | 'scene'> | null = null;
      const getTopLevelKinds = (): Set<'capability' | 'scene'> => {
        if (!topLevelKinds) {
          topLevelKinds = houseProgramTopLevelLightOnKinds(program, target, {
            scenes: sceneMap,
            sequences: seqMap,
          });
        }
        return topLevelKinds;
      };

      const matchingTimestamps: number[] = [];
      for (const s of recordedSteps) {
        const match = stepOutputLightOnMatch(s, target);
        if (match === 'matched') {
          matchingTimestamps.push(s.atMs);
        } else if (
          match === 'legacy' &&
          (s.state === 'succeeded' || s.state === 'uncertain') &&
          (s.name === 'capability' || s.name === 'scene') &&
          getTopLevelKinds().has(s.name)
        ) {
          matchingTimestamps.push(s.atMs);
        }
      }

      if (recordedSteps.length > 0 && matchingTimestamps.length === 0) continue;
      if (recordedSteps.length === 0 && getTopLevelKinds().size === 0) continue;

      const startedAt = run.startedAt ?? run.createdAt;
      automationCandidates.push({
        automationName: run.automationName,
        status: run.status,
        startedAtMs: startedAt.getTime(),
        finishedAtMs: run.finishedAt ? run.finishedAt.getTime() : null,
        stepTimestampsMs: matchingTimestamps,
        hasRecordedSteps: recordedSteps.length > 0,
      });
    }
    light.capability.state.cause = resolveNativeLightCause({
      lastChanged: light.lastChanged,
      now,
      actions,
      automationRuns: automationCandidates,
    });
  }
}
