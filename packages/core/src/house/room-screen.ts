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
 * Beyond its room, only what the owner put on it by hand: doors, gates and locks (never an alarm or a code lock's
 * buttons), whole-house scenes of lights and everyday blinds, and one calendar. People, causes, Technical and Dusty are
 * always excluded.
 */
import {
  HOUSE_SCENE_ACTIONS_MAX,
  type HouseActionCommand,
  type HouseCapability,
  type HouseDevice,
  type HouseDoorSummary,
  type HouseRoomSummary,
  type HouseScene,
  type HouseSnapshot,
  type HouseSourceNotAnswering,
  type HouseStatus,
  type HouseSummaryLine,
  type HouseTempUnit,
  type HouseViewer,
  type HouseWatchedRoomUpdate,
  type ProjectedHouseCapability,
  type ProjectedHouseDevice,
} from '../domain/house.js';
import {
  HOUSE_ROOM_SCREEN_DOOR_COMMANDS,
  HOUSE_ROOM_SCREEN_DOORS_MAX,
  type HouseRoomScreenCalendar,
  type HouseRoomScreenCamera,
  type HouseRoomScreenPickedScene,
  type HouseRoomScreenScene,
  type HouseRoomScreenState,
} from '../domain/house-room-screens.js';
import {
  convertTemp,
  houseClassInputOf,
  houseClassOf,
  houseDeviceClassOf,
  parseTempUnit,
} from './classify.js';
import { buildDoorSummary, projectDevice } from './project.js';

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
 * Whom a room screen is for its owner-picked doors: someone who may see House and its doors, and nothing more (no
 * everyday controls, cameras, alerts or Technical). A door it can't see this way can't be put on a screen.
 */
export const ROOM_SCREEN_DOOR_VIEWER: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: false, doors: true, cameras: false, alerts: false, technical: false },
};

/** What the owner's door and scene picks are judged on: the house's devices, its rooms' names and its scenes. */
export interface RoomScreenPickWorld {
  devices: readonly HouseDevice[];
  rooms: readonly { id: string; name: string }[];
  climateLimits: HouseSnapshot['climateLimits'];
  temperatureUnit?: HouseTempUnit | undefined;
  scenes?: readonly HouseScene[];
}

const ROOM_SCREEN_DOOR_KINDS: ReadonlySet<string> = new Set(['lock', 'cover', 'pulse']);
const ROOM_SCREEN_DOOR_COMMAND_SET: ReadonlySet<string> = new Set(HOUSE_ROOM_SCREEN_DOOR_COMMANDS);

/** The most door controls a room screen's state carries: a device can have more than one (a gate with its lock). */
const ROOM_SCREEN_DOOR_CONTROLS_MAX = HOUSE_ROOM_SCREEN_DOORS_MAX * 2;

/**
 * The doors, gates and locks of `deviceIds` as a room screen shows them, in the owner's order: each as House's Doors
 * and gates list shows it to someone who may see doors, with only the commands a room screen may send (lock, unlock,
 * open, close, stop; none on a lock that needs a code, never an alarm). Devices that aren't such a door now are left out,
 * and no more controls than the screen's state may carry.
 */
export function projectRoomScreenDoors(
  snapshot: RoomScreenPickWorld,
  deviceIds: readonly string[],
): HouseDoorSummary[] {
  if (deviceIds.length === 0) return [];
  const byId = new Map(snapshot.devices.map((d) => [d.id, d]));
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const allCapsById = new Map<string, HouseCapability>();
  for (const d of snapshot.devices) for (const c of d.capabilities) allCapsById.set(c.id, c);
  const out: HouseDoorSummary[] = [];
  for (const id of new Set(deviceIds)) {
    const raw = byId.get(id);
    if (!raw) continue;
    const projected = projectDevice(raw, ROOM_SCREEN_DOOR_VIEWER, {
      houseLimits: snapshot.climateLimits,
      houseTempUnit: snapshot.temperatureUnit ?? 'C',
      allCapsById,
      mode: 'all',
    });
    if (!projected) continue;
    const roomName = raw.roomId ? (roomNames.get(raw.roomId) ?? null) : null;
    for (const cap of projected.allCapabilities) {
      const door = buildDoorSummary(projected.device, cap, roomName);
      if (!door || !ROOM_SCREEN_DOOR_KINDS.has(door.doorKind)) continue;
      const actions = door.needsCode
        ? []
        : door.actions.filter((a) => ROOM_SCREEN_DOOR_COMMAND_SET.has(a.kind));
      out.push({ ...door, actions, canAct: door.canAct && actions.length > 0 });
      if (out.length >= ROOM_SCREEN_DOOR_CONTROLS_MAX) return out;
    }
  }
  return out;
}

/**
 * Whether a room screen may send `action` to a capability whose door kind the server read inside the commit: a door
 * command only, to a door, gate or lock the owner put on the screen, never an alarm, never a lock that needs a code.
 */
export function roomScreenDoorActionAllowed(
  pickedDeviceIds: readonly string[],
  deviceId: string,
  doorKind: string | null,
  action: HouseActionCommand,
  needsCode: boolean,
): boolean {
  if (action.kind !== 'door' || needsCode) return false;
  if (doorKind === null || !ROOM_SCREEN_DOOR_KINDS.has(doorKind)) return false;
  if (!ROOM_SCREEN_DOOR_COMMAND_SET.has(action.command)) return false;
  return pickedDeviceIds.includes(deviceId);
}

/** Whether a room screen may put `device` on its doors: it has a door, gate or lock a room screen can show. */
export function isRoomScreenDoorDevice(snapshot: RoomScreenPickWorld, deviceId: string): boolean {
  return projectRoomScreenDoors(snapshot, [deviceId]).length > 0;
}

/**
 * True when the owner may put stored `scene` on a room screen as a whole-house scene: the same step-by-step check as
 * a room's own scenes on the screen (lights and everyday blinds only, never a door), in any room the owner placed
 * them.
 */
export function isSafeWholeHouseScene(
  scene: HouseScene,
  snapshot: Pick<RoomScreenPickWorld, 'devices'>,
): boolean {
  if ((scene.seenWith !== 'see' && scene.seenWith !== 'use') || scene.actedWith !== 'use') return false;
  if (scene.alsoSeenWith?.some((gate) => gate !== 'see' && gate !== 'use')) return false;
  const steps = scene.actions;
  if (!steps || steps.length === 0 || steps.length > HOUSE_SCENE_ACTIONS_MAX) return false;
  const deviceById = new Map(snapshot.devices.map((d) => [d.id, d]));
  for (const step of steps) {
    const dev = deviceById.get(step.deviceId);
    if (dev?.placement !== 'room' || !dev.roomId) return false;
    const cap = dev.capabilities.find((c) => c.id === step.capabilityId);
    if (!cap) return false;
    if (!isRoomScreenActableCapability(dev, cap)) return false;
    if (!isRoomScreenActionAllowed(cap, step.action)) return false;
  }
  return true;
}

/** The whole-house scenes of `sceneIds` a room screen shows now, in the owner's order; unsafe ones left out. */
export function projectRoomScreenPickedScenes(
  snapshot: Pick<RoomScreenPickWorld, 'devices' | 'rooms' | 'scenes'>,
  sceneIds: readonly string[],
): HouseRoomScreenPickedScene[] {
  const byId = new Map((snapshot.scenes ?? []).map((s) => [s.id, s]));
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const out: HouseRoomScreenPickedScene[] = [];
  for (const id of new Set(sceneIds)) {
    const scene = byId.get(id);
    if (!scene || !isSafeWholeHouseScene(scene, snapshot)) continue;
    out.push({
      id: scene.id,
      name: scene.name,
      roomName: scene.roomId ? (roomNames.get(scene.roomId) ?? null) : null,
      actionCount: scene.actions?.length ?? 0,
    });
  }
  return out;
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
  /** The doors, gates and locks the owner put on the screen. */
  doorDeviceIds?: readonly string[];
  /** The whole-house scenes the owner put on the screen. */
  sceneIds?: readonly string[];
  /** The owner's calendar the screen shows, as read now. */
  calendar?: HouseRoomScreenCalendar | null;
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
  const doors = projectRoomScreenDoors(snapshot, meta.doorDeviceIds ?? []);
  const extraSources = [
    ...(meta.cameraSourceId ? [meta.cameraSourceId] : []),
    ...roomScreenDoorSourceIds(snapshot, doors),
  ];
  const projected = projectRoomScreenRoom(snapshot, meta.roomId, extraSources);
  // A scene of the room that the owner also picked shows once, with the picked ones.
  const pickedScenes = projectRoomScreenPickedScenes(snapshot, meta.sceneIds ?? []);
  const picked = new Set(pickedScenes.map((s) => s.id));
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
    scenes: projected.scenes.filter((s) => !picked.has(s.id)),
    weather: snapshot.outsideWeather,
    camera: meta.camera,
    sourcesNotAnswering: projected.sourcesNotAnswering,
    doors,
    pickedScenes,
    calendar: meta.calendar ?? null,
  };
}

/** The sources behind the doors a room screen shows, so it hears when one isn't answering. */
export function roomScreenDoorSourceIds(
  snapshot: Pick<RoomScreenPickWorld, 'devices'>,
  doors: readonly Pick<HouseDoorSummary, 'deviceId'>[],
): string[] {
  if (doors.length === 0) return [];
  const ids = new Set(doors.map((d) => d.deviceId));
  return [...new Set(snapshot.devices.filter((d) => ids.has(d.id)).map((d) => d.source.sourceId))];
}

/**
 * Projects a strictly room-scoped `house.update` payload for a room screen's read-only `house` subscription:
 * carries only this room's lights count, outside weather, this room's summary, changed allowed room devices,
 * the doors the owner put on the screen (`null` when none), and outages for what it shows. `technical` is always
 * `null`.
 */
export function projectRoomScreenLiveSection(
  snapshot: HouseSnapshot,
  roomId: string | null,
  extraSourceIds: readonly string[] = [],
  doorDeviceIds: readonly string[] = [],
): {
  summary: HouseSummaryLine;
  rooms: HouseRoomSummary[];
  watchedRoom: HouseWatchedRoomUpdate | null;
  doors: HouseDoorSummary[] | null;
  technical: null;
  sourcesNotAnswering: HouseSourceNotAnswering[];
} {
  // Only the doors the owner put on the screen; a screen without any hears none, as before.
  const doors = doorDeviceIds.length > 0 ? projectRoomScreenDoors(snapshot, doorDeviceIds) : null;
  const projected = projectRoomScreenRoom(snapshot, roomId, [
    ...extraSourceIds,
    ...roomScreenDoorSourceIds(snapshot, doors ?? []),
  ]);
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
    doors,
    technical: null,
    sourcesNotAnswering: projected.sourcesNotAnswering,
  };
}
