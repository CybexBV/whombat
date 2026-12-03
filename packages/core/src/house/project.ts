/**
 * Pure viewer projection for Whombat House.
 *
 * Every read, tile, room summary, count, and live frame passes through projection first so a viewer only
 * sees capabilities they have permission for, and every count or summary is derived strictly from the
 * projected view.
 */
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  HOUSE_FOR_YOU_MAX,
  type HouseActionCommand,
  type HouseCapability,
  type HouseCapabilityGate,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseDeviceDetail,
  type HouseDoorSummary,
  type HouseMemberPermissions,
  type HouseOverview,
  type HouseOverviewGroup,
  type HouseReadingSummary,
  type HouseRoomDetail,
  type HouseRoomSummary,
  type HouseSnapshot,
  type HouseSummaryLine,
  type HouseTechnicalDevice,
  type HouseTempUnit,
  type HouseTile,
  type HouseTileRef,
  type HouseViewer,
  type ProjectedHouseCapability,
  type ProjectedHouseDevice,
} from '../domain/house.js';
import { effectiveClimateLimits, withinClimateLimits } from './classify.js';
import { doorActionsForCapability } from './doors.js';

/** Maximum number of primary readings shown on a room or Technical card before "More detail". */
export const MAX_PRIMARY_READINGS = 4;

/** Enforces the rule that every other member permission requires `see`. */
export function normalizeHousePermissions(permissions: HouseMemberPermissions): HouseMemberPermissions {
  if (!permissions.see) return { ...EMPTY_HOUSE_PERMISSIONS };
  return { ...permissions };
}

/** Effective permissions of a viewer (owner holds every permission; members require `see`). */
export function viewerPermissions(viewer: HouseViewer): HouseMemberPermissions {
  if (viewer.role === 'owner') return { ...FULL_HOUSE_PERMISSIONS };
  return normalizeHousePermissions(viewer.permissions);
}

/** True when this viewer has access to House at all (owner, or member with `see`). */
export function viewerHasHouse(viewer: HouseViewer): boolean {
  return viewer.role === 'owner' || viewer.permissions.see;
}

/** True when `viewer` satisfies a capability permission gate. */
export function viewerCanPass(viewer: HouseViewer, gate: HouseCapabilityGate): boolean {
  if (gate === 'none') return false;
  if (gate === 'owner') return viewer.role === 'owner';
  if (viewer.role === 'owner') return true;
  if (!viewer.permissions.see) return false;
  return viewer.permissions[gate];
}

export function viewerCanSeeCapability(viewer: HouseViewer, cap: Pick<HouseCapability, 'seenWith'>): boolean {
  return viewerCanPass(viewer, cap.seenWith);
}

export function viewerCanActCapability(
  viewer: HouseViewer,
  cap: Pick<HouseCapability, 'readOnly' | 'actedWith' | 'modeActedWith' | 'meta'>,
  action?: HouseActionCommand,
  limits?: HouseClimateLimits | null,
): boolean {
  if (cap.readOnly) return false;
  if (action?.kind === 'set_climate_mode') {
    const modeGate = cap.modeActedWith ?? 'owner';
    return viewerCanPass(viewer, modeGate);
  }
  if (!viewerCanPass(viewer, cap.actedWith)) return false;
  if (action?.kind === 'set_temperature') {
    // Members are bounded by the owner's climate limits; device min/max always hold.
    const checkLimits =
      viewer.role === 'owner'
        ? { minTemp: cap.meta.min ?? null, maxTemp: cap.meta.max ?? null }
        : (limits ?? null);
    if (!withinClimateLimits(action.temperature, checkLimits)) return false;
  }
  if (action?.kind === 'door') {
    const actions = doorActionsForCapability(cap);
    return actions.some((a) => a.kind === action.command);
  }
  return true;
}

function isReadingCapability(cap: HouseCapability): boolean {
  return cap.kind === 'sensor' || cap.kind === 'binary' || cap.kind === 'energy';
}

function toTempUnit(unit: string | null | undefined): HouseTempUnit | null {
  if (!unit) return null;
  const u = unit.trim();
  if (u === '°F' || u === 'F') return 'F';
  if (u === '°C' || u === 'C') return 'C';
  return null;
}

function resolvePulseContact(
  cap: HouseCapability,
  allCapsById: ReadonlyMap<string, HouseCapability>,
  viewer: HouseViewer,
): boolean | null {
  if (cap.meta.doorKind !== 'pulse') return cap.state.contactOpen ?? null;
  const contactId = cap.meta.pairedContactId;
  if (!contactId) return null;
  const contact = allCapsById.get(contactId);
  if (!contact || !viewerCanSeeCapability(viewer, contact)) return null;
  if (!contact.available) return null;
  if (typeof contact.state.contactOpen === 'boolean') return contact.state.contactOpen;
  if (typeof contact.state.on === 'boolean') return contact.state.on;
  return null;
}

/** Projects a single capability for `viewer`, or returns null if the viewer cannot see it. */
export function projectCapability(
  cap: HouseCapability,
  viewer: HouseViewer,
  opts: {
    deviceLimits: HouseClimateLimits | null;
    houseLimits: HouseClimateLimits | null;
    allCapsById?: ReadonlyMap<string, HouseCapability>;
  },
): ProjectedHouseCapability | null {
  if (!viewerCanSeeCapability(viewer, cap)) return null;
  const limits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(opts.deviceLimits, opts.houseLimits, cap.meta.min, cap.meta.max)
      : undefined;
  const canAct = !cap.state.stale && cap.available && viewerCanActCapability(viewer, cap);
  const canActMode =
    cap.kind === 'climate'
      ? !cap.state.stale && cap.available && viewerCanPass(viewer, cap.modeActedWith ?? 'owner')
      : undefined;
  const doorActions = cap.meta.doorKind ? (canAct ? doorActionsForCapability(cap) : []) : undefined;

  let state = cap.state;
  // A pulse door shows state only from its paired contact sensor, never its own switch state.
  if (cap.meta.doorKind === 'pulse') {
    const contactOpen = opts.allCapsById ? resolvePulseContact(cap, opts.allCapsById, viewer) : null;
    state = { ...cap.state, on: null, contactOpen };
  }

  return {
    id: cap.id,
    kind: cap.kind,
    name: cap.name,
    available: cap.available,
    readOnly: cap.readOnly,
    canAct,
    ...(canActMode !== undefined ? { canActMode } : {}),
    ...(limits !== undefined ? { climateLimits: limits } : {}),
    ...(doorActions !== undefined ? { doorActions } : {}),
    meta: cap.meta,
    state,
  };
}

/**
 * Projects a device for `viewer`. Returns null if the device is hidden, gone, or has no capabilities
 * visible to `viewer`. When `mode` is `'primary'`, only controls and up to `MAX_PRIMARY_READINGS`
 * readings that matter are returned, with `extraReadingCount` reporting the rest.
 */
export function projectDevice(
  device: HouseDevice,
  viewer: HouseViewer,
  opts: {
    houseLimits: HouseClimateLimits | null;
    allCapsById?: ReadonlyMap<string, HouseCapability>;
    mode?: 'primary' | 'all';
  },
): { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] } | null {
  if (device.hidden || device.gone) return null;
  const visible: { raw: HouseCapability; projected: ProjectedHouseCapability }[] = [];
  for (const cap of device.capabilities) {
    const p = projectCapability(cap, viewer, {
      deviceLimits: device.climateLimits,
      houseLimits: opts.houseLimits,
      allCapsById: opts.allCapsById,
    });
    if (p) visible.push({ raw: cap, projected: p });
  }
  if (visible.length === 0) return null;

  const controls: ProjectedHouseCapability[] = [];
  const primaryReadings: ProjectedHouseCapability[] = [];
  let extraReadings = 0;

  for (const item of visible) {
    if (!isReadingCapability(item.raw)) {
      controls.push(item.projected);
    } else if (item.raw.meta.matter !== false && primaryReadings.length < MAX_PRIMARY_READINGS) {
      primaryReadings.push(item.projected);
    } else {
      extraReadings += 1;
    }
  }

  const allCapabilities = visible.map((v) => v.projected);
  const shown = opts.mode === 'all' ? allCapabilities : [...controls, ...primaryReadings];

  return {
    device: {
      id: device.id,
      placement: device.placement,
      roomId: device.roomId,
      name: device.name,
      deviceClass: device.deviceClass,
      available: device.available,
      stale: device.stale,
      capabilities: shown,
      extraReadingCount: extraReadings,
    },
    allCapabilities,
  };
}

function indexCapabilities(devices: readonly HouseDevice[]): Map<string, HouseCapability> {
  const map = new Map<string, HouseCapability>();
  for (const d of devices) {
    for (const c of d.capabilities) map.set(c.id, c);
  }
  return map;
}

function summarizeRoom(
  room: HouseSnapshot['rooms'][number],
  projectedDevices: readonly { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[],
): HouseRoomSummary {
  let lightsOn = 0;
  let lightsTotal = 0;
  let tempSum = 0;
  let tempCount = 0;
  let tempUnit: HouseTempUnit | null = null;
  let humidity: number | null = null;
  let stale = false;

  for (const entry of projectedDevices) {
    if (entry.device.stale) stale = true;
    for (const cap of entry.allCapabilities) {
      if (cap.kind === 'light') {
        lightsTotal += 1;
        if (cap.state.on === true) lightsOn += 1;
      } else if (
        (cap.kind === 'sensor' && cap.meta.deviceClass === 'temperature') ||
        cap.kind === 'climate'
      ) {
        const val =
          cap.kind === 'climate'
            ? cap.state.temperature
            : typeof cap.state.value === 'number'
              ? cap.state.value
              : cap.state.temperature;
        if (typeof val === 'number' && Number.isFinite(val) && cap.available) {
          tempSum += val;
          tempCount += 1;
          tempUnit ??= toTempUnit(cap.state.unit ?? cap.meta.unit) ?? 'C';
        }
      } else if (cap.kind === 'sensor' && cap.meta.deviceClass === 'humidity' && humidity === null) {
        if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value) && cap.available) {
          humidity = Math.round(cap.state.value);
        }
      }
    }
  }

  return {
    id: room.id,
    groupId: room.groupId,
    name: room.name,
    icon: room.icon,
    position: room.position,
    lightsOn,
    lightsTotal,
    temperature: tempCount > 0 ? Math.round((tempSum / tempCount) * 10) / 10 : null,
    tempUnit: tempCount > 0 ? (tempUnit ?? 'C') : null,
    humidity,
    deviceCount: projectedDevices.length,
    stale,
  };
}

function buildDoorSummary(
  device: ProjectedHouseDevice,
  cap: ProjectedHouseCapability,
  roomName: string | null,
): HouseDoorSummary | null {
  const doorKind = cap.meta.doorKind;
  if (!doorKind) return null;
  let open: boolean | null = null;
  let locked: boolean | null = null;
  if (doorKind === 'lock') {
    locked = cap.state.lockState === 'locked' ? true : cap.state.lockState === 'unlocked' ? false : null;
  } else if (doorKind === 'cover') {
    open =
      cap.state.coverState === 'open' || cap.state.coverState === 'opening'
        ? true
        : cap.state.coverState === 'closed'
          ? false
          : typeof cap.state.position === 'number'
            ? cap.state.position > 0
            : null;
  } else if (doorKind === 'pulse') {
    open = typeof cap.state.contactOpen === 'boolean' ? cap.state.contactOpen : null;
  }

  return {
    deviceId: device.id,
    capabilityId: cap.id,
    roomId: device.roomId,
    roomName,
    name: cap.name || device.name,
    doorKind,
    open,
    locked,
    alarmState: doorKind === 'alarm' ? (cap.state.alarmState ?? null) : null,
    needsCode: Boolean(cap.meta.needsCode),
    available: cap.available,
    stale: cap.state.stale,
    canAct: cap.canAct && (cap.doorActions?.length ?? 0) > 0,
    actions: cap.doorActions ?? [],
  };
}

function buildTechnicalDevice(
  raw: HouseDevice,
  projected: { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] },
): HouseTechnicalDevice {
  const readings: HouseReadingSummary[] = [];
  let extra = 0;
  for (const cap of projected.allCapabilities) {
    const val =
      cap.state.value ??
      cap.state.powerW ??
      cap.state.energyKwh ??
      cap.state.temperature ??
      cap.state.on ??
      null;
    const isMatter = cap.meta.matter !== false;
    if (isMatter && readings.length < MAX_PRIMARY_READINGS) {
      readings.push({
        capabilityId: cap.id,
        kind: cap.kind,
        name: cap.name,
        deviceClass: cap.meta.deviceClass,
        value: val,
        unit: cap.state.unit ?? cap.meta.unit,
        available: cap.available,
        stale: cap.state.stale,
      });
    } else {
      extra += 1;
    }
  }
  return {
    deviceId: projected.device.id,
    name: projected.device.name,
    engine: raw.source.engine,
    available: projected.device.available,
    stale: projected.device.stale,
    readings,
    extraReadingCount: extra,
  };
}

function computeInsideTemp(
  snapshot: HouseSnapshot,
  visibleCapsById: ReadonlyMap<string, ProjectedHouseCapability>,
): HouseSummaryLine['insideTemp'] {
  if (snapshot.insideSensorIds.length === 0) return null;
  let sum = 0;
  let count = 0;
  let unit: HouseTempUnit = 'C';
  let stale = false;
  for (const capId of snapshot.insideSensorIds) {
    const cap = visibleCapsById.get(capId);
    if (!cap?.available) continue;
    const val =
      typeof cap.state.value === 'number'
        ? cap.state.value
        : typeof cap.state.temperature === 'number'
          ? cap.state.temperature
          : null;
    if (val === null || !Number.isFinite(val)) continue;
    sum += val;
    count += 1;
    unit = toTempUnit(cap.state.unit ?? cap.meta.unit) ?? unit;
    if (cap.state.stale) stale = true;
  }
  if (count === 0) return null;
  return { value: Math.round((sum / count) * 10) / 10, unit, stale };
}

function projectForYouTiles(
  refs: readonly HouseTileRef[],
  viewer: HouseViewer,
  ctx: {
    roomsById: ReadonlyMap<string, HouseRoomSummary>;
    devicesById: ReadonlyMap<string, { device: ProjectedHouseDevice; roomName: string | null }>;
    doorsByCapId: ReadonlyMap<string, HouseDoorSummary>;
    scenesById: ReadonlyMap<string, HouseSnapshot['scenes'][number]>;
    technical: HouseTechnicalDevice[] | null;
    gridPower: HouseSummaryLine['gridPower'];
  },
): HouseTile[] {
  const tiles: HouseTile[] = [];
  for (const ref of refs) {
    if (tiles.length >= HOUSE_FOR_YOU_MAX) break;
    if (ref.kind === 'room') {
      const room = ctx.roomsById.get(ref.roomId);
      if (!room) continue;
      tiles.push({
        kind: 'room',
        roomId: room.id,
        name: room.name,
        icon: room.icon,
        lightsOn: room.lightsOn,
        lightsTotal: room.lightsTotal,
        temperature: room.temperature,
        tempUnit: room.tempUnit,
        stale: room.stale,
      });
    } else if (ref.kind === 'device') {
      const found = ctx.devicesById.get(ref.deviceId);
      if (!found) continue;
      const primary = found.device.capabilities[0];
      if (!primary) continue;
      const valueText =
        primary.state.value !== undefined && primary.state.value !== null
          ? `${primary.state.value}${(primary.state.unit ?? primary.meta.unit) ? ` ${primary.state.unit ?? primary.meta.unit}` : ''}`
          : primary.state.temperature !== undefined && primary.state.temperature !== null
            ? `${primary.state.temperature}°`
            : null;
      tiles.push({
        kind: 'device',
        deviceId: found.device.id,
        roomId: found.device.roomId,
        roomName: found.roomName,
        name: found.device.name,
        capabilityId: primary.id,
        capabilityKind: primary.kind,
        on: primary.state.on ?? null,
        available: primary.available,
        stale: primary.state.stale,
        canAct: primary.canAct,
        valueText,
      });
    } else if (ref.kind === 'door') {
      const door = ctx.doorsByCapId.get(ref.capabilityId);
      if (!door || door.deviceId !== ref.deviceId) continue;
      tiles.push({
        kind: 'door',
        deviceId: door.deviceId,
        capabilityId: door.capabilityId,
        name: door.name,
        doorKind: door.doorKind,
        open: door.open,
        locked: door.locked,
        available: door.available,
        stale: door.stale,
        canAct: door.canAct,
        actions: door.actions,
      });
    } else if (ref.kind === 'scene') {
      const scene = ctx.scenesById.get(ref.sceneId);
      if (!scene || !viewerCanPass(viewer, scene.seenWith)) continue;
      tiles.push({
        kind: 'scene',
        sceneId: scene.id,
        name: scene.name,
        canAct: viewerCanPass(viewer, scene.actedWith),
      });
    } else if (ref.kind === 'technical') {
      if (!ctx.technical) continue;
      tiles.push({
        kind: 'technical',
        deviceCount: ctx.technical.length,
        gridPowerW: ctx.gridPower?.watts ?? null,
        gridDirection: ctx.gridPower?.direction ?? null,
        stale: ctx.technical.some((t) => t.stale) || Boolean(ctx.gridPower?.stale),
      });
    }
  }
  return tiles;
}

/** Projects the full house overview for `viewer`, or returns null when the viewer has no House access. */
export function projectOverview(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  forYouRefs: readonly HouseTileRef[] = [],
): HouseOverview | null {
  if (!viewerHasHouse(viewer)) return null;

  const allCapsById = indexCapabilities(snapshot.devices);
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const roomDevices = new Map<
    string,
    { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[]
  >();
  const devicesById = new Map<string, { device: ProjectedHouseDevice; roomName: string | null }>();
  const visibleCapsById = new Map<string, ProjectedHouseCapability>();
  const doorsList: HouseDoorSummary[] = [];
  const doorsByCapId = new Map<string, HouseDoorSummary>();
  const technicalList: HouseTechnicalDevice[] = [];

  const canSeeDoors = viewerCanPass(viewer, 'doors');
  const canSeeTechnical = viewerCanPass(viewer, 'technical');
  const canSeeAlerts = viewerCanPass(viewer, 'alerts');

  for (const raw of snapshot.devices) {
    const projected = projectDevice(raw, viewer, {
      houseLimits: snapshot.climateLimits,
      allCapsById,
      mode: 'primary',
    });
    if (!projected) continue;

    const roomName = raw.roomId ? (roomNames.get(raw.roomId) ?? null) : null;
    devicesById.set(raw.id, { device: projected.device, roomName });
    for (const cap of projected.allCapabilities) visibleCapsById.set(cap.id, cap);

    if (raw.placement === 'room' && raw.roomId) {
      const list = roomDevices.get(raw.roomId) ?? [];
      list.push(projected);
      roomDevices.set(raw.roomId, list);
    } else if (raw.placement === 'technical' && canSeeTechnical) {
      technicalList.push(buildTechnicalDevice(raw, projected));
    }

    if (canSeeDoors && raw.placement !== 'unplaced') {
      for (const cap of projected.allCapabilities) {
        const door = buildDoorSummary(projected.device, cap, roomName);
        if (door) {
          doorsList.push(door);
          doorsByCapId.set(cap.id, door);
        }
      }
    }
  }

  const roomsById = new Map<string, HouseRoomSummary>();
  let totalLightsOn = 0;
  let totalLights = 0;

  for (const room of snapshot.rooms) {
    const summary = summarizeRoom(room, roomDevices.get(room.id) ?? []);
    roomsById.set(room.id, summary);
    totalLightsOn += summary.lightsOn;
    totalLights += summary.lightsTotal;
  }

  const roomGroups = snapshot.groups
    .filter((g) => g.kind === 'rooms')
    .sort((a, b) => a.position - b.position);

  const groups: HouseOverviewGroup[] = roomGroups.map((g) => ({
    id: g.id,
    name: g.name,
    position: g.position,
    rooms: snapshot.rooms
      .filter((r) => r.groupId === g.id)
      .sort((a, b) => a.position - b.position)
      .map((r) => roomsById.get(r.id) as HouseRoomSummary),
  }));

  const gridPower = canSeeTechnical ? snapshot.gridPower : null;
  const summary: HouseSummaryLine = {
    lightsOn: totalLightsOn,
    lightsTotal: totalLights,
    insideTemp: computeInsideTemp(snapshot, visibleCapsById),
    outsideWeather: snapshot.outsideWeather,
    gridPower,
    needsLookCount: canSeeAlerts ? snapshot.needsLookCount : null,
  };

  const scenesById = new Map(snapshot.scenes.map((s) => [s.id, s]));
  const forYou = projectForYouTiles(forYouRefs, viewer, {
    roomsById,
    devicesById,
    doorsByCapId,
    scenesById,
    technical: canSeeTechnical ? technicalList : null,
    gridPower,
  });

  return {
    houseId: snapshot.houseId,
    name: snapshot.name,
    revision: snapshot.revision,
    summary,
    forYou,
    groups,
    doors: canSeeDoors ? doorsList : null,
    technical: canSeeTechnical ? technicalList : null,
    sourcesNotAnswering: snapshot.sourcesNotAnswering,
  };
}

/** Projects a single room sheet for `viewer`, or returns null when the room is not visible. */
export function projectRoom(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
): HouseRoomDetail | null {
  if (!viewerHasHouse(viewer)) return null;
  const room = snapshot.rooms.find((r) => r.id === roomId);
  if (!room) return null;

  const allCapsById = indexCapabilities(snapshot.devices);
  const projectedEntries: { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[] =
    [];

  for (const raw of snapshot.devices) {
    if (raw.placement !== 'room' || raw.roomId !== roomId) continue;
    const projected = projectDevice(raw, viewer, {
      houseLimits: snapshot.climateLimits,
      allCapsById,
      mode: 'primary',
    });
    if (projected) projectedEntries.push(projected);
  }

  return {
    room: summarizeRoom(room, projectedEntries),
    devices: projectedEntries.map((e) => e.device),
    sourcesNotAnswering: snapshot.sourcesNotAnswering,
  };
}

/** Projects a single device with its readings ("More detail"), paged so huge devices stay under the session limit. */
export function projectDeviceDetail(
  snapshot: HouseSnapshot,
  deviceId: string,
  viewer: HouseViewer,
  page: { offset?: number; limit?: number } = {},
): HouseDeviceDetail | null {
  if (!viewerHasHouse(viewer)) return null;
  const raw = snapshot.devices.find((d) => d.id === deviceId);
  if (!raw) return null;

  const allCapsById = indexCapabilities(snapshot.devices);
  const projected = projectDevice(raw, viewer, {
    houseLimits: snapshot.climateLimits,
    allCapsById,
    mode: 'primary',
  });
  if (!projected) return null;

  const totalReadings = projected.allCapabilities.length;
  const offset = Math.max(0, page.offset ?? 0);
  const limit = Math.max(1, page.limit ?? 60);
  const slice = projected.allCapabilities.slice(offset, offset + limit);
  const nextCursor = offset + slice.length < totalReadings ? String(offset + slice.length) : null;

  return {
    device: projected.device,
    allReadings: slice,
    totalReadings,
    nextCursor,
    sourcesNotAnswering: snapshot.sourcesNotAnswering,
  };
}
