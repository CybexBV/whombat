/**
 * Route handlers for all `api.house.*` endpoints (owner minor 42, members minor 45, Home Assistant inventory minor 46).
 *
 * Every mutation commits through the pipeline (`ok(await services.pipeline.commit(...))`). Older apps
 * below `HOUSE_MINOR` (owners) or `HOUSE_MEMBERS_MINOR` (members) get `{ exists: false }` from
 * `house.status` and `not_found` from every other op; apps below `HOUSE_INVENTORY_MINOR` get `not_found` from
 * `house.inventory.*`.
 */
import { api, projectSceneById } from '@whombat/core';
import { notFound } from '../lib/errors';
import { ok, type RouteDef, route } from '../routes/define';
import {
  houseViewerFor,
  protocolKnowsHouse,
  protocolKnowsHouseFor,
  protocolKnowsHouseMembers,
  protocolKnowsHousePresenceAlerts,
  protocolKnowsHouseScenes,
  requireHouseOwner,
} from './access';
import {
  discoverConnectionsForHouse,
  houseAct,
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
import {
  decideHouseInventory,
  readHouseInventory,
  readHouseInventoryRelated,
  refreshHouseInventory,
  setHouseInventoryToken,
} from './inventory-reads';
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

function detachPreDiscovered(
  services: import('../services').Services,
  sources: readonly { sourceId: string; engine: string }[] | undefined,
): void {
  if (!sources?.length) return;
  const svc = houseServiceFor(services);
  for (const s of sources) {
    if (s.engine === 'homeassistant') svc.ha.detachSource(s.sourceId);
    else if (s.engine === 'victron') svc.victron.detachSource(s.sourceId);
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
      await services.pipeline.commit(houseSceneSet, body, {
        burrowId: access.burrow.id,
        actorId: access.principal.id,
      }),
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
    if (!protocolKnowsHouseScenes(protocolMinor)) throw notFound('House');
    await requireHouseOwner(services.db, access);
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
    // Pre-discover selected connections outside the burrow write lock.
    const sources = await discoverConnectionsForHouse(services, access.burrow.id, body.connectionIds);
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
    const addSources = body.addConnectionIds?.length
      ? await discoverConnectionsForHouse(services, access.burrow.id, body.addConnectionIds)
      : undefined;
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

  route(api.house.image, async ({ services, access, params, query, protocolMinor }) => {
    return readHouseCameraImage(services, access, params.capabilityId, {
      size: query.size,
      protocolMinor,
    });
  }),
];
