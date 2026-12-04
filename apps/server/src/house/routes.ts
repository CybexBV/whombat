/**
 * Route handlers for all `api.house.*` endpoints (owner minor 42, members minor 46, Home Assistant inventory minor 47,
 * native setup `HOUSE_NATIVE_MINOR`, the alarm `HOUSE_ALARM_MINOR`, bringing Home Assistant automations over
 * `HOUSE_HA_AUTOMATIONS_MINOR`, moving devices off Home Assistant `HOUSE_MOVING_MINOR`, Apple Home
 * `HOUSE_APPLE_HOME_MINOR` and history and energy `HOUSE_HISTORY_MINOR`).
 *
 * Every mutation commits through the pipeline (`ok(await services.pipeline.commit(...))`). Older apps
 * below `HOUSE_MINOR` (owners) or `HOUSE_MEMBERS_MINOR` (members) get `{ exists: false }` from
 * `house.status` and `not_found` from every other op; apps below `HOUSE_INVENTORY_MINOR` get `not_found` from
 * `house.inventory.*`, apps below `HOUSE_NATIVE_MINOR` from `house.native.*`, and apps below each later part's minor
 * from its ops.
 */
import {
  api,
  buildHouseHaLookupIndex,
  evaluateScheduleHelper,
  type HouseHaPlainSummary,
  isImportLeftoversHelperKind,
  projectSceneById,
  summarizeHouseSequence,
  usesImportLeftoversHouseAutomationModel,
} from '@whombat/core';
import { HOUSE_IMPORT_LEFTOVERS_MINOR } from '@whombat/protocol/session';
import { asc, eq } from 'drizzle-orm';
import { burrows, houseHelpers, houseScenes, houseSequences } from '../db/schema/index';
import { burrowLocale } from '../i18n/locale';
import { notFound } from '../lib/errors';
import { ok, type RouteDef, route } from '../routes/define';
import {
  houseViewerFor,
  protocolKnowsHouse,
  protocolKnowsHouseAlarm,
  protocolKnowsHouseAutomations,
  protocolKnowsHouseFor,
  protocolKnowsHouseMembers,
  protocolKnowsHouseNative,
  protocolKnowsHousePresenceAlerts,
  protocolKnowsHouseScenes,
  protocolKnowsHouseScenesFor,
  requireHouseOwner,
} from './access';
import { readHouseAlarmSettings } from './alarm-reads';
import {
  readHouseAppleHome,
  readHouseAppleHomeDevices,
  readHouseAppleHomeFromHa,
  resetHouseAppleHome,
  setHouseAppleHome,
  unpairHouseAppleHome,
} from './apple-home';
import {
  houseAutomationHelperSet,
  houseAutomationPresenceSet,
  houseAutomationSequenceSet,
  houseAutomationSetWatch,
} from './automations-commands';
import { readHouseAutomationWatchChecks } from './automations-watch';
import {
  discoverConnectionsForHouse,
  discoverNativeInstancesForHouse,
  houseAct,
  houseAlarmSet,
  houseDevicesSet,
  houseDoor,
  houseForYouSet,
  housePeopleSet,
  housePermissionsSet,
  housePresenceSet,
  houseRemove,
  houseRoomsSet,
  houseSceneRemove,
  houseSceneRun,
  houseSceneSet,
  houseSetup,
} from './commands';
import { readHouseEnergyCandidates, readHouseEnergyPicks, setHouseEnergyPicks } from './energy-picks';
import { loadHaTranslationContext } from './ha-automations-context';
import {
  importHouseHaAutomations,
  readHouseHaAutomationDetail,
  readHouseHaAutomations,
  refreshHouseHaAutomations,
  removeHouseHaAutomation,
  setHouseHaAlarmPanel,
  setHouseHaAutomationEnabled,
  switchOffHouseHaAutomationInHa,
} from './ha-automations-reads';
import { requestHouseHistoryImport } from './history-import';
import { readHouseCapabilityHistory, readHouseEnergy, readHouseHistoryImports } from './history-reads';
import {
  decideHouseInventory,
  readHouseInventory,
  readHouseInventoryRelated,
  refreshHouseInventory,
  setHouseInventoryToken,
} from './inventory-reads';
import {
  checkHouseMove,
  confirmHouseMove,
  getHouseMove,
  listHouseMoves,
  prepareHouseMove,
  readHouseMoveMatches,
  readHouseMovePreview,
  rollbackHouseMove,
  switchHouseMove,
} from './moving';
import { releaseHouseNative } from './native-release';
import {
  beginHouseNativeSetup,
  cancelHouseNativeSetup,
  configureHouseNativeInstance,
  continueHouseNativeSetup,
  readHouseNativeFound,
  readHouseNativeInstances,
  removeHouseNativeDevice,
  removeHouseNativeInstance,
  requireHouseServiceReleaseGate,
} from './native-setup';
import { readHousePresence } from './presence';
import {
  previewHouseSetup,
  readHouseDevice,
  readHouseDevices,
  readHouseOverview,
  readHouseRoom,
  readHouseScenes,
  readHouseSettings,
  readHouseStatus,
} from './reads';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';
import { readHouseCameraImage } from './stills';
import { readHouseHaNeeds, removeHouseHa, setHouseHaPaused } from './switch-off';

function detachPreDiscovered(
  services: import('../services').Services,
  sources: readonly { sourceId: string; engine: string }[] | undefined,
): void {
  if (!sources?.length) return;
  const svc = houseServiceFor(services);
  for (const s of sources) {
    if (s.engine === 'homeassistant') svc.ha.detachSource(s.sourceId);
    else if (s.engine === 'victron') svc.victron.detachSource(s.sourceId);
    else if (s.engine === 'native') svc.native.detachSource(s.sourceId);
    else if (s.engine === 'protect') svc.protect.detachSource(s.sourceId);
  }
}

export const houseRoutes: RouteDef[] = [
  route(api.house.status, async ({ services, access, protocolMinor }) => {
    return readHouseStatus(services, access, protocolMinor);
  }),

  route(api.house.overview, async ({ services, access, protocolMinor, roomScreen }) => {
    return readHouseOverview(services, access, protocolMinor, { roomScreen });
  }),

  route(api.house.room, async ({ services, access, params, query, protocolMinor }) => {
    return readHouseRoom(services, access, params.roomId, query, protocolMinor);
  }),

  route(api.house.device, async ({ services, access, params, query, protocolMinor }) => {
    return readHouseDevice(services, access, params.deviceId, query, protocolMinor);
  }),

  route(api.house.act, async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseFor(access.principal, protocolMinor)) throw notFound('House');
    const viewer = await houseViewerFor(services.db, access, protocolMinor);
    if (!viewer) {
      if (access.principal.memberAccess !== null) throw notFound('House');
      await requireHouseOwner(services.db, access);
    }
    return ok(
      await services.pipeline.commit(houseAct, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house.door, async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseFor(access.principal, protocolMinor)) throw notFound('House');
    const viewer = await houseViewerFor(services.db, access, protocolMinor);
    if (!viewer) {
      if (access.principal.memberAccess !== null) throw notFound('House');
      await requireHouseOwner(services.db, access);
    }
    return ok(
      await services.pipeline.commit(houseDoor, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house.scenes, async ({ services, access, query, protocolMinor }) => {
    return readHouseScenes(services, access, query, protocolMinor);
  }),

  route(api.house['scene.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseScenes(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    const saved = ok(
      await services.pipeline.commit(
        houseSceneSet,
        { ...body, ...(protocolMinor !== undefined ? { protocolMinor } : {}) },
        {
          burrowId: access.burrow.id,
          actorId: access.principal.id,
        },
      ),
    );
    const snapshot = await loadHouseSnapshot(services, access.burrow.id);
    if (!snapshot) throw notFound('House');
    const scene = projectSceneById(snapshot, saved.sceneId, { role: 'owner' });
    if (!scene) throw notFound('Scene');
    return { scene, revision: saved.revision };
  }),

  route(api.house['scene.remove'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseScenes(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseSceneRemove, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['scene.run'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseScenesFor(access.principal, protocolMinor)) throw notFound('House');
    // A member runs only what their House permissions let them use: the command plans the run for their view.
    const viewer = await houseViewerFor(services.db, access, protocolMinor);
    if (!viewer) {
      if (access.principal.memberAccess !== null) throw notFound('House');
      await requireHouseOwner(services.db, access);
    }
    return ok(
      await services.pipeline.commit(houseSceneRun, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['forYou.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseFor(access.principal, protocolMinor)) throw notFound('House');
    const viewer = await houseViewerFor(services.db, access, protocolMinor);
    if (!viewer) {
      if (access.principal.memberAccess !== null) throw notFound('House');
      await requireHouseOwner(services.db, access);
    }
    ok(
      await services.pipeline.commit(houseForYouSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
    const overview = await readHouseOverview(services, access, protocolMinor);
    return { tiles: overview.forYou };
  }),

  route(api.house.settings, async ({ services, access, protocolMinor }) => {
    return readHouseSettings(services, access, protocolMinor);
  }),

  route(api.house.devices, async ({ services, access, query, protocolMinor }) => {
    return readHouseDevices(services, access, query, protocolMinor);
  }),

  route(api.house.preview, async ({ services, access, protocolMinor }) => {
    return previewHouseSetup(services, access, protocolMinor);
  }),

  route(api.house.setup, async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    if (body.nativeInstanceIds?.length) {
      if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
      await requireHouseServiceReleaseGate(services);
    }
    // Pre-discover selected connections and native instances outside the burrow write lock.
    const [connSources, nativeSources] = await Promise.all([
      discoverConnectionsForHouse(services, access.burrow.id, body.connectionIds),
      body.nativeInstanceIds?.length
        ? discoverNativeInstancesForHouse(services, body.nativeInstanceIds)
        : Promise.resolve([]),
    ]);
    const sources = [...connSources, ...nativeSources];
    try {
      ok(
        await services.pipeline.commit(
          houseSetup,
          { name: body.name, sources, ...(body.deviceClasses ? { deviceClasses: body.deviceClasses } : {}) },
          { burrowId: access.burrow.id, actorId: access.principal.id },
        ),
      );
    } catch (err) {
      detachPreDiscovered(services, sources);
      throw err;
    }
    const settings = await readHouseSettings(services, access, protocolMinor);
    return {
      houseId: settings.houseId,
      name: settings.name,
      revision: settings.revision,
      sources: settings.sources,
      groups: settings.groups,
      rooms: settings.rooms,
      counts: settings.counts,
    };
  }),

  route(api.house.remove, async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseRemove, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['rooms.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    if (body.addNativeInstanceIds?.length) {
      if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
      await requireHouseServiceReleaseGate(services);
    }
    const [addedConns, addedNative] = await Promise.all([
      body.addConnectionIds?.length
        ? discoverConnectionsForHouse(services, access.burrow.id, body.addConnectionIds)
        : Promise.resolve([]),
      body.addNativeInstanceIds?.length
        ? discoverNativeInstancesForHouse(services, body.addNativeInstanceIds)
        : Promise.resolve([]),
    ]);
    const combinedAdded = [...addedConns, ...addedNative];
    const addSources = combinedAdded.length > 0 ? combinedAdded : undefined;
    try {
      ok(
        await services.pipeline.commit(
          houseRoomsSet,
          {
            revision: body.revision,
            name: body.name,
            temperatureUnit: body.temperatureUnit,
            groups: body.groups,
            rooms: body.rooms,
            insideSensorIds: body.insideSensorIds,
            climateLimits: body.climateLimits,
            spot: body.spot,
            addSources,
            removeSourceIds: body.removeSourceIds,
          },
          { burrowId: access.burrow.id, actorId: access.principal.id },
        ),
      );
    } catch (err) {
      detachPreDiscovered(services, addSources);
      throw err;
    }
    const settings = await readHouseSettings(services, access, protocolMinor);
    return {
      revision: settings.revision,
      name: settings.name,
      temperatureUnit: settings.temperatureUnit,
      groups: settings.groups,
      rooms: settings.rooms,
      insideSensorIds: settings.insideSensorIds,
      climateLimits: settings.climateLimits,
      ...(settings.spot !== undefined ? { spot: settings.spot } : {}),
      sources: settings.sources,
    };
  }),

  // "Remove" here hides a device from the house and never unpairs it (older apps send it); unpairing a native
  // device is `house.native.deviceRemove`.
  route(api.house['devices.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseDevicesSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['people.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(housePeopleSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['permissions.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseMembers(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(housePermissionsSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house.presence, async ({ services, access, protocolMinor, roomScreen }) => {
    return readHousePresence(services, access, { protocolMinor, roomScreen });
  }),

  route(api.house['presence.set'], async ({ services, access, body, protocolMinor, roomScreen }) => {
    if (roomScreen || !protocolKnowsHousePresenceAlerts(protocolMinor)) throw notFound('House');
    return ok(
      await services.pipeline.commit(housePresenceSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['inventory.read'], async ({ services, access, query, protocolMinor }) => {
    return readHouseInventory(services, access, query, protocolMinor);
  }),

  route(api.house['inventory.refresh'], async ({ services, access, body, protocolMinor }) => {
    return refreshHouseInventory(services, access, body, protocolMinor);
  }),

  route(api.house['inventory.token'], async ({ services, access, body, protocolMinor }) => {
    return setHouseInventoryToken(services, access, body, protocolMinor);
  }),

  route(api.house['inventory.decide'], async ({ services, access, body, protocolMinor }) => {
    return decideHouseInventory(services, access, body, protocolMinor);
  }),

  route(api.house['inventory.related'], async ({ services, access, query, protocolMinor }) => {
    return readHouseInventoryRelated(services, access, query, protocolMinor);
  }),

  route(api.house['ha.needs'], async ({ services, access, query, protocolMinor }) => {
    return readHouseHaNeeds(services, access, query, protocolMinor);
  }),

  route(api.house['ha.pause'], async ({ services, access, body, protocolMinor }) => {
    return setHouseHaPaused(services, access, body, protocolMinor);
  }),

  route(api.house['ha.remove'], async ({ services, access, body, protocolMinor }) => {
    return removeHouseHa(services, access, body, protocolMinor);
  }),

  route(api.house.image, async ({ services, access, params, query, protocolMinor }) => {
    return readHouseCameraImage(services, access, params.capabilityId, {
      size: query.size,
      protocolMinor,
    });
  }),

  route(api.house['native.found'], async ({ services, access, query, protocolMinor }) => {
    return readHouseNativeFound(services, access, query.integration, protocolMinor);
  }),

  route(api.house['native.setupBegin'], async ({ services, access, body, protocolMinor, sessionKey }) => {
    return beginHouseNativeSetup(services, access, body, protocolMinor, sessionKey);
  }),

  route(api.house['native.setupContinue'], async ({ services, access, body, protocolMinor, sessionKey }) => {
    return continueHouseNativeSetup(services, access, body.setupId, body.answer, protocolMinor, sessionKey);
  }),

  route(api.house['native.setupCancel'], async ({ services, access, body, protocolMinor }) => {
    return cancelHouseNativeSetup(services, access, body.setupId, protocolMinor);
  }),

  route(api.house['native.instances'], async ({ services, access, protocolMinor }) => {
    return readHouseNativeInstances(services, access, protocolMinor);
  }),

  route(api.house['native.instanceRemove'], async ({ services, access, body, protocolMinor }) => {
    return removeHouseNativeInstance(services, access, body.instanceId, protocolMinor);
  }),

  route(api.house['native.configure'], async ({ services, access, body, protocolMinor }) => {
    return configureHouseNativeInstance(services, access, body, protocolMinor);
  }),

  route(api.house['native.release'], async ({ services, access, protocolMinor }) => {
    return releaseHouseNative(services, access, protocolMinor);
  }),

  route(api.house['automations.helpers'], async ({ services, access, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    const [rows, [burrowRow]] = await Promise.all([
      services.db
        .select({ definition: houseHelpers.definition, state: houseHelpers.state })
        .from(houseHelpers)
        .where(eq(houseHelpers.burrowId, access.burrow.id))
        .orderBy(asc(houseHelpers.id)),
      services.db
        .select({ timeZone: burrows.timeZone })
        .from(burrows)
        .where(eq(burrows.id, access.burrow.id)),
    ]);
    const knowsNew = protocolMinor === undefined || protocolMinor >= HOUSE_IMPORT_LEFTOVERS_MINOR;
    const timeZone = burrowRow?.timeZone ?? 'UTC';
    const nowMs = services.clock().getTime();
    const helpers = rows
      .filter((r) => knowsNew || !isImportLeftoversHelperKind(r.definition.kind))
      .map((r) => {
        if (r.definition.kind === 'schedule' && r.state.kind === 'schedule') {
          const liveOn = evaluateScheduleHelper(r.definition, nowMs, timeZone);
          if (liveOn !== r.state.on) {
            return { definition: r.definition, state: { ...r.state, on: liveOn } };
          }
        }
        return r;
      });
    return { helpers };
  }),

  route(api.house['automations.helperSet'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseAutomationHelperSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['automations.sequences'], async ({ services, access, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    const knowsNew = protocolMinor === undefined || protocolMinor >= HOUSE_IMPORT_LEFTOVERS_MINOR;
    const rows = await services.db
      .select({ definition: houseSequences.definition })
      .from(houseSequences)
      .where(eq(houseSequences.burrowId, access.burrow.id))
      .orderBy(asc(houseSequences.id));
    const sequences = rows
      .map((r) => r.definition)
      .filter(
        (seq) =>
          knowsNew ||
          !usesImportLeftoversHouseAutomationModel({
            revision: 1,
            triggers: [],
            conditions: [],
            steps: seq.steps,
            mode: 'ignore',
            maxRunsPerHour: 1,
          }),
      );
    if (!knowsNew) return { sequences };
    const summaries: Record<string, HouseHaPlainSummary> = {};
    if (sequences.length > 0) {
      try {
        const { houseId, ctx } = await loadHaTranslationContext(
          services.db,
          access.burrow.id,
          services.clock().getTime(),
        );
        const [helperRows, sceneRows] = await Promise.all([
          services.db
            .select({ definition: houseHelpers.definition })
            .from(houseHelpers)
            .where(eq(houseHelpers.burrowId, access.burrow.id)),
          services.db
            .select({ id: houseScenes.id, name: houseScenes.name })
            .from(houseScenes)
            .where(eq(houseScenes.houseId, houseId)),
        ]);
        const index = buildHouseHaLookupIndex(ctx);
        for (const h of helperRows) {
          index.helperById.set(h.definition.id, {
            kind: 'helper',
            haEntityId: h.definition.id,
            haSourceId: null,
            name: h.definition.name,
            status: 'can_move',
            changes: [],
            reasons: [],
            definition: h.definition,
            initialState: null,
            selectOptionMap: null,
            summary: { triggers: [], conditions: [], steps: [] },
          });
        }
        for (const sc of sceneRows) {
          index.sceneById.set(sc.id, {
            kind: 'scene',
            haEntityId: sc.id,
            haSourceId: null,
            name: sc.name,
            configReadable: true,
            status: 'can_move',
            changes: [],
            reasons: [],
            scene: null,
            summary: { triggers: [], conditions: [], steps: [] },
          });
        }
        for (const seq of sequences) {
          index.scriptById.set(seq.id, {
            kind: 'script',
            haEntityId: seq.id,
            haSourceId: null,
            name: seq.name,
            configReadable: true,
            sourceMode: null,
            status: 'can_move',
            changes: [],
            reasons: [],
            sequence: seq,
            dependencies: [],
            summary: { triggers: [], conditions: [], steps: [] },
          });
        }
        for (const seq of sequences) {
          summaries[seq.id] = summarizeHouseSequence(seq, index);
        }
      } catch {
        // Without a house yet, return sequences without summaries.
      }
    }
    return { sequences, summaries };
  }),

  route(api.house['automations.sequenceSet'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseAutomationSequenceSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['automations.presenceSet'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseAutomationPresenceSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['automations.watch'], async ({ services, access, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    const locale = await burrowLocale(services, access.burrow.id);
    return { checks: await readHouseAutomationWatchChecks(services.db, access.burrow.id, locale) };
  }),

  route(api.house['automations.setWatch'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseAutomations(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
    return ok(
      await services.pipeline.commit(houseAutomationSetWatch, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
  }),

  route(api.house['native.deviceRemove'], async ({ services, access, body, protocolMinor }) => {
    return removeHouseNativeDevice(services, access, body.deviceId, protocolMinor);
  }),

  route(api.house['alarm.get'], async ({ services, access, protocolMinor }) => {
    return readHouseAlarmSettings(services, access, protocolMinor);
  }),

  route(api.house['alarm.set'], async ({ services, access, body, protocolMinor }) => {
    if (!protocolKnowsHouseAlarm(protocolMinor)) throw notFound('House alarm');
    await requireHouseOwner(services.db, access);
    ok(
      await services.pipeline.commit(houseAlarmSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
    );
    return readHouseAlarmSettings(services, access, protocolMinor);
  }),

  route(api.house['haAutomations.read'], async ({ services, access, query, protocolMinor }) => {
    return readHouseHaAutomations(services, access, query, protocolMinor);
  }),

  route(api.house['haAutomations.detail'], async ({ services, access, query, protocolMinor }) => {
    return readHouseHaAutomationDetail(services, access, query, protocolMinor);
  }),

  route(api.house['haAutomations.refresh'], async ({ services, access, body, protocolMinor }) => {
    return refreshHouseHaAutomations(services, access, body, protocolMinor);
  }),

  route(api.house['haAutomations.import'], async ({ services, access, body, protocolMinor }) => {
    return importHouseHaAutomations(services, access, body, protocolMinor);
  }),

  route(api.house['haAutomations.setEnabled'], async ({ services, access, body, protocolMinor }) => {
    return setHouseHaAutomationEnabled(services, access, body, protocolMinor);
  }),

  route(api.house['haAutomations.switchOffHa'], async ({ services, access, body, protocolMinor }) => {
    return switchOffHouseHaAutomationInHa(services, access, body, protocolMinor);
  }),

  route(api.house['haAutomations.remove'], async ({ services, access, body, protocolMinor }) => {
    return removeHouseHaAutomation(services, access, body, protocolMinor);
  }),

  route(api.house['haAutomations.alarmPanel'], async ({ services, access, body, protocolMinor }) => {
    return setHouseHaAlarmPanel(services, access, body, protocolMinor);
  }),

  route(api.house['move.matches'], async ({ services, access, query, protocolMinor }) => {
    return readHouseMoveMatches(services, access, query, protocolMinor);
  }),

  route(api.house['move.preview'], async ({ services, access, query, protocolMinor }) => {
    return readHouseMovePreview(services, access, query, protocolMinor);
  }),

  route(api.house['move.list'], async ({ services, access, query, protocolMinor }) => {
    return listHouseMoves(services, access, query, protocolMinor);
  }),

  route(api.house['move.get'], async ({ services, access, params, protocolMinor }) => {
    return getHouseMove(services, access, params.moveId, protocolMinor);
  }),

  route(api.house['move.prepare'], async ({ services, access, body, protocolMinor }) => {
    return prepareHouseMove(services, access, body, protocolMinor);
  }),

  route(api.house['move.switch'], async ({ services, access, params, protocolMinor }) => {
    return switchHouseMove(services, access, params.moveId, protocolMinor);
  }),

  route(api.house['move.check'], async ({ services, access, params, protocolMinor }) => {
    return checkHouseMove(services, access, params.moveId, protocolMinor);
  }),

  route(api.house['move.confirm'], async ({ services, access, params, protocolMinor }) => {
    return confirmHouseMove(services, access, params.moveId, protocolMinor);
  }),

  route(api.house['move.rollback'], async ({ services, access, params, protocolMinor }) => {
    return rollbackHouseMove(services, access, params.moveId, protocolMinor);
  }),

  route(api.house.appleHome, async ({ services, access, query, protocolMinor }) => {
    return readHouseAppleHome(services, access, protocolMinor, query.code === true);
  }),

  route(api.house['appleHome.set'], async ({ services, access, body, protocolMinor }) => {
    return setHouseAppleHome(services, access, body, protocolMinor);
  }),

  route(api.house['appleHome.devices'], async ({ services, access, query, protocolMinor }) => {
    return readHouseAppleHomeDevices(services, access, query, protocolMinor);
  }),

  route(api.house['appleHome.fromHa'], async ({ services, access, protocolMinor }) => {
    return readHouseAppleHomeFromHa(services, access, protocolMinor);
  }),

  route(api.house['appleHome.unpair'], async ({ services, access, body, protocolMinor }) => {
    return unpairHouseAppleHome(services, access, body.controllerId, protocolMinor);
  }),

  route(api.house['appleHome.reset'], async ({ services, access, protocolMinor }) => {
    return resetHouseAppleHome(services, access, protocolMinor);
  }),

  route(api.house.history, async ({ services, access, params, query, protocolMinor }) => {
    return readHouseCapabilityHistory(services, access, params.capabilityId, query, protocolMinor);
  }),

  route(api.house.energy, async ({ services, access, query, protocolMinor }) => {
    return readHouseEnergy(services, access, query, protocolMinor);
  }),

  route(api.house['history.import'], async ({ services, access, body, protocolMinor }) => {
    return requestHouseHistoryImport(services, access, body, protocolMinor);
  }),

  route(api.house['history.imports'], async ({ services, access, query, protocolMinor }) => {
    return readHouseHistoryImports(services, access, query, protocolMinor);
  }),

  route(api.house['energy.picks'], async ({ services, access, protocolMinor }) => {
    return readHouseEnergyPicks(services, access, protocolMinor);
  }),

  route(api.house['energy.candidates'], async ({ services, access, query, protocolMinor }) => {
    return readHouseEnergyCandidates(services, access, query, protocolMinor);
  }),

  route(api.house['energy.picks.set'], async ({ services, access, body, protocolMinor }) => {
    return setHouseEnergyPicks(services, access, body, protocolMinor);
  }),
];
