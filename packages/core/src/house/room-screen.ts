/**
 * Pure room-screen safety checks and room-scoped projection for Whombat House.
 *
 * A room screen belongs to one room, is always showing (never locked), and sees only:
 * - its own room's lights, everyday blinds (never door/garage/gate covers), safe scenes,
 *   and room temperature/humidity summary;
 * - outside weather and clock/time zone;
 * - an optional camera still only when the owner explicitly chose one for that screen;
 * - outage notices only for sources behind the devices visible on that screen.
 *
 * Doors, locks, alarms, people/causes, other rooms, Technical, calendar, and Dusty are always excluded.
 */
import {
  HOUSE_SCENE_ACTIONS_MAX,
  type HouseActionCommand,
  type HouseCapability,
  type HouseDevice,
  type HouseRoomScreenCamera,
  type HouseRoomScreenScene,
  type HouseRoomScreenState,
  type HouseRoomSummary,
  type HouseScene,
  type HouseSnapshot,
  type HouseSourceNotAnswering,
  type HouseStatus,
  type HouseSummaryLine,
  type HouseTempUnit,
  type HouseWatchedRoomUpdate,
  type ProjectedHouseCapability,
  type ProjectedHouseDevice,
} from '../domain/house.js';
import {
  convertTemp,
  houseClassInputOf,
  houseClassOf,
  houseDeviceClassOf,
  parseTempUnit,
} from './classify.js';

const LIGHT_ACTION_KINDS: ReadonlySet<HouseActionCommand['kind']> = new Set([
  'toggle',
  'turn_on',
  'turn_off',
  'set_brightness',
  'set_color_temp',
  'set_color',
]);

/**
 * True when `cap` on `device` is an allowed room-screen control (a light or an everyday cover in a placed room, never
 * hidden/gone, never a door/lock/alarm/switch/thermostat or a cover kept to the owner).
 */
export function isRoomScreenVisibleCapability(
  device: Pick<HouseDevice, 'placement' | 'hidden' | 'gone' | 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'readOnly' | 'meta'>,
): boolean {
  if (device.placement !== 'room' || device.hidden || device.gone) return false;
  if (cap.meta.doorKind !== null && cap.meta.doorKind !== undefined) return false;
  if (cap.seenWith !== 'see') return false;
  if (cap.kind === 'light') return true;
  if (cap.kind === 'cover') {
    return (
      houseClassOf({
        ...houseClassInputOf(cap),
        deviceClass: device.deviceClass,
        ownerSetClass: device.ownerSetClass,
      }) === 'everyday'
    );
  }
  return false;
}

/**
 * True when a room screen may send actions to `cap` on `device` (must also be writable everyday control).
 */
export function isRoomScreenActableCapability(
  device: Pick<HouseDevice, 'placement' | 'hidden' | 'gone' | 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'readOnly' | 'meta'>,
): boolean {
  if (!isRoomScreenVisibleCapability(device, cap)) return false;
  return !cap.readOnly && cap.actedWith === 'use';
}

/**
 * True when `action` is permitted for a room screen on `cap`.
 */
export function isRoomScreenActionAllowed(
  cap: Pick<HouseCapability, 'kind'>,
  action: HouseActionCommand,
): boolean {
  if (cap.kind === 'light') return LIGHT_ACTION_KINDS.has(action.kind);
  if (cap.kind === 'cover') return action.kind === 'set_cover';
  return false;
}

/**
 * True when `scene` is safe for a room screen in `roomId`:
 * - scoped to `roomId` (or roomless with every step inside `roomId`);
 * - has at least one inspectable Whombat action (opaque external scenes/scripts are never safe);
 * - has everyday `actedWith: 'use'`;
 * - every single action targets a non-hidden, non-gone device in `roomId` and an actable light or blind
 *   with an action that a room screen itself is allowed to run.
 */
export function isSafeRoomScreenScene(
  scene: HouseScene,
  snapshot: Pick<HouseSnapshot, 'devices'>,
  roomId: string | null,
): boolean {
  if (!roomId) return false;
  if (scene.roomId !== null && scene.roomId !== roomId) return false;
  if ((scene.seenWith !== 'see' && scene.seenWith !== 'use') || scene.actedWith !== 'use') return false;
  if (scene.alsoSeenWith?.some((gate) => gate !== 'see' && gate !== 'use')) return false;
  const steps = scene.actions;
  if (!steps || steps.length === 0 || steps.length > HOUSE_SCENE_ACTIONS_MAX) return false;

  const deviceById = new Map(snapshot.devices.map((d) => [d.id, d]));
  for (const step of steps) {
    const dev = deviceById.get(step.deviceId);
    if (dev?.placement !== 'room' || dev.roomId !== roomId) return false;
    const cap = dev.capabilities.find((c) => c.id === step.capabilityId);
    if (!cap) return false;
    if (!isRoomScreenActableCapability(dev, cap)) return false;
    if (!isRoomScreenActionAllowed(cap, step.action)) return false;
  }
  return true;
}

/** Strips any cause/person attribution from a capability state before exposing it on a room screen. */
function scrubRoomScreenState(state: HouseCapability['state']): HouseCapability['state'] {
  const { cause: _cause, ...rest } = state;
  return rest;
}

function projectRoomScreenCapability(
  device: HouseDevice,
  cap: HouseCapability,
): ProjectedHouseCapability | null {
  if (!isRoomScreenVisibleCapability(device, cap)) return null;
  return {
    id: cap.id,
    kind: cap.kind,
    name: cap.name,
    ...(cap.meta.nameKey ? { nameKey: cap.meta.nameKey } : {}),
    ...(cap.meta.nameNumber != null ? { nameNumber: cap.meta.nameNumber } : {}),
    ...(cap.meta.phase ? { phase: cap.meta.phase } : {}),
    available: cap.available,
    readOnly: cap.readOnly,
    canAct: isRoomScreenActableCapability(device, cap),
    canActMode: false,
    meta: cap.meta,
    state: scrubRoomScreenState(cap.state),
  };
}

function roomScreenDeviceStatus(caps: readonly ProjectedHouseCapability[]): HouseStatus | null {
  const light = caps.find((c) => c.available && c.kind === 'light');
  if (light) {
    if (light.state.on === true) {
      return {
        kind: 'on',
        ...(light.state.lastChanged ? { since: light.state.lastChanged } : {}),
      };
    }
    if (light.state.on === false) {
      return {
        kind: 'off',
        ...(light.state.lastChanged ? { since: light.state.lastChanged } : {}),
      };
    }
  }
  const cover = caps.find((c) => c.available && c.kind === 'cover' && c.state.coverState);
  if (cover?.state.coverState) {
    const position =
      cover.state.coverState === 'open' &&
      typeof cover.state.position === 'number' &&
      cover.state.position < 100
        ? cover.state.position
        : undefined;
    return {
      kind: 'cover',
      state: cover.state.coverState,
      ...(position !== undefined ? { position } : {}),
      ...(cover.state.lastChanged ? { since: cover.state.lastChanged } : {}),
    };
  }
  return caps.some((c) => !c.available) ? { kind: 'unavailable' } : null;
}

function projectRoomScreenDevice(device: HouseDevice): ProjectedHouseDevice | null {
  if (device.placement !== 'room' || device.hidden || device.gone) return null;
  const projectedCaps = device.capabilities
    .map((cap) => projectRoomScreenCapability(device, cap))
    .filter((c): c is ProjectedHouseCapability => c !== null);
  if (projectedCaps.length === 0) return null;

  const anyAvailable = projectedCaps.some((c) => c.available);
  return {
    id: device.id,
    placement: 'room',
    roomId: device.roomId,
    name: device.name,
    ...(device.nameKey ? { nameKey: device.nameKey } : {}),
    ...(device.nameNumber != null ? { nameNumber: device.nameNumber } : {}),
    deviceClass: houseDeviceClassOf(device, device.capabilities.map(houseClassInputOf)),
    available: device.available && anyAvailable,
    stale: device.stale,
    capabilities: projectedCaps,
    extraReadingCount: 0,
  };
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
}

function roomTemperatureAndHumidity(
  snapshot: HouseSnapshot,
  roomId: string,
  houseUnit: HouseTempUnit,
): { temperature: number | null; tempUnit: HouseTempUnit | null; humidity: number | null } {
  const temps: number[] = [];
  const humidities: number[] = [];
  for (const dev of snapshot.devices) {
    if (dev.placement !== 'room' || dev.roomId !== roomId || dev.hidden || dev.gone) continue;
    for (const cap of dev.capabilities) {
      if (!cap.available || cap.seenWith !== 'see') continue;
      const dc = cap.meta.deviceClass?.toLowerCase();
      if (cap.kind === 'sensor' && dc === 'temperature') {
        const val = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
        if (typeof val === 'number' && Number.isFinite(val)) {
          const capUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
          temps.push(convertTemp(val, capUnit, houseUnit));
        }
      } else if (cap.kind === 'climate' && typeof cap.state.temperature === 'number') {
        const capUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
        temps.push(convertTemp(cap.state.temperature, capUnit, houseUnit));
      } else if (cap.kind === 'sensor' && dc === 'humidity') {
        const val = typeof cap.state.value === 'number' ? cap.state.value : null;
        if (typeof val === 'number' && Number.isFinite(val)) humidities.push(val);
      }
    }
  }
  const temperature = average(temps);
  return {
    temperature,
    tempUnit: temperature !== null ? houseUnit : null,
    humidity: average(humidities),
  };
}

export interface RoomScreenProjectionMeta {
  screenId: string;
  screenName: string;
  burrowId: string;
  roomId: string | null;
  now: string;
  camera: HouseRoomScreenCamera | null;
  cameraSourceId?: string | null;
}

export interface RoomScreenRoomProjection {
  room: HouseRoomSummary | null;
  devices: ProjectedHouseDevice[];
  scenes: HouseRoomScreenScene[];
  sourcesNotAnswering: HouseSourceNotAnswering[];
}

/** Projects only the room screen's assigned room: its lights, blinds, safe scenes, temp/humidity, and room outages. */
export function projectRoomScreenRoom(
  snapshot: HouseSnapshot,
  roomId: string | null,
  extraSourceIds: readonly string[] = [],
): RoomScreenRoomProjection {
  const room = roomId ? (snapshot.rooms.find((r) => r.id === roomId) ?? null) : null;
  const visibleSourceIds = new Set<string>(extraSourceIds);

  if (!room) {
    return {
      room: null,
      devices: [],
      scenes: [],
      sourcesNotAnswering: snapshot.sourcesNotAnswering.filter((s) => visibleSourceIds.has(s.sourceId)),
    };
  }

  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const roomDevices = snapshot.devices
    .filter((d) => d.placement === 'room' && d.roomId === room.id && !d.hidden && !d.gone)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name));

  const devices: ProjectedHouseDevice[] = [];
  let lightsOn = 0;
  let lightsTotal = 0;
  let stale = false;

  for (const dev of roomDevices) {
    const projected = projectRoomScreenDevice(dev);
    if (!projected) continue;
    visibleSourceIds.add(dev.source.sourceId);
    if (projected.stale) stale = true;
    for (const cap of projected.capabilities) {
      if (cap.kind === 'light' && cap.available) {
        lightsTotal += 1;
        if (cap.state.on === true) lightsOn += 1;
      }
    }
    devices.push(projected);
  }

  // Include sources of temperature/humidity sensors contributing to this room's summary.
  for (const dev of roomDevices) {
    const hasTempOrHum = dev.capabilities.some(
      (c) =>
        c.seenWith === 'see' &&
        (c.kind === 'climate' ||
          (c.kind === 'sensor' &&
            (c.meta.deviceClass?.toLowerCase() === 'temperature' ||
              c.meta.deviceClass?.toLowerCase() === 'humidity'))),
    );
    if (hasTempOrHum) visibleSourceIds.add(dev.source.sourceId);
  }

  const { temperature, tempUnit, humidity } = roomTemperatureAndHumidity(snapshot, room.id, houseUnit);
  const firstCoverStatus =
    lightsTotal === 0
      ? devices
          .flatMap((d) => d.capabilities)
          .find((c) => c.available && c.kind === 'cover' && c.state.coverState)
        ? roomScreenDeviceStatus(devices.flatMap((d) => d.capabilities))
        : null
      : null;

  const summary: HouseRoomSummary = {
    id: room.id,
    groupId: room.groupId,
    name: room.name,
    icon: room.icon,
    position: room.position,
    lightsOn,
    lightsTotal,
    temperature,
    tempUnit,
    humidity,
    ...(firstCoverStatus ? { status: firstCoverStatus } : {}),
    deviceCount: devices.length,
    stale,
  };

  const scenes: HouseRoomScreenScene[] = snapshot.scenes
    .filter((scene) => isSafeRoomScreenScene(scene, snapshot, room.id))
    .map((scene) => ({
      id: scene.id,
      name: scene.name,
      roomId: room.id,
      actionCount: scene.actions?.length ?? 0,
    }));

  const sourcesNotAnswering = snapshot.sourcesNotAnswering.filter((s) => visibleSourceIds.has(s.sourceId));

  return { room: summary, devices, scenes, sourcesNotAnswering };
}

/** Projects the full room-scoped `screen.house.state` response. */
export function projectRoomScreenState(
  snapshot: HouseSnapshot,
  meta: RoomScreenProjectionMeta,
): HouseRoomScreenState {
  const extraSources = meta.cameraSourceId ? [meta.cameraSourceId] : [];
  const projected = projectRoomScreenRoom(snapshot, meta.roomId, extraSources);
  return {
    screen: {
      id: meta.screenId,
      name: meta.screenName,
      roomId: projected.room?.id ?? null,
      roomName: projected.room?.name ?? null,
    },
    burrowId: meta.burrowId,
    houseId: snapshot.houseId,
    houseName: snapshot.name,
    serverStartId: snapshot.serverStartId ?? 'srv_unknown',
    revision: snapshot.revision,
    liveVersion: snapshot.liveVersion ?? 1,
    now: meta.now,
    timeZone: snapshot.timeZone ?? 'UTC',
    room: projected.room,
    devices: projected.devices,
    scenes: projected.scenes,
    weather: snapshot.outsideWeather,
    camera: meta.camera,
    sourcesNotAnswering: projected.sourcesNotAnswering,
  };
}

/**
 * Projects a strictly room-scoped `house.update` payload for a room screen's read-only `house` subscription:
 * carries only this room's lights count, outside weather, this room's summary, changed allowed room devices,
 * and room-scoped outages. `doors` and `technical` are always `null`.
 */
export function projectRoomScreenLiveSection(
  snapshot: HouseSnapshot,
  roomId: string | null,
  extraSourceIds: readonly string[] = [],
): {
  summary: HouseSummaryLine;
  rooms: HouseRoomSummary[];
  watchedRoom: HouseWatchedRoomUpdate | null;
  doors: null;
  technical: null;
  sourcesNotAnswering: HouseSourceNotAnswering[];
} {
  const projected = projectRoomScreenRoom(snapshot, roomId, extraSourceIds);
  const summary: HouseSummaryLine = {
    lightsOn: projected.room?.lightsOn ?? 0,
    lightsTotal: projected.room?.lightsTotal ?? 0,
    insideTemp: null,
    outsideWeather: snapshot.outsideWeather,
    gridPower: null,
    needsLookCount: null,
  };
  return {
    summary,
    rooms: projected.room ? [projected.room] : [],
    watchedRoom: projected.room
      ? {
          room: projected.room,
          devices: projected.devices,
          sourcesNotAnswering: projected.sourcesNotAnswering,
        }
      : null,
    doors: null,
    technical: null,
    sourcesNotAnswering: projected.sourcesNotAnswering,
  };
}
